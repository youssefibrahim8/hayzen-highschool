import { execFile, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import type { ChatMessage, ReasoningEffort, SourceId } from "@hayzen/contracts";
import {
  computeCgpaSummary,
  describeAvailabilityWindow,
  evaluateCourseGrades,
  findFreeStudySlots,
  formatDueLabel,
  resolveEffectiveAssessmentState,
  selectRecentAnnouncements,
  selectToday,
  universityLetterGrade,
} from "@hayzen/core";
import type { SemesterStore } from "../interfaces.js";
import type { ToolExecutionResult } from "../tools/registry.js";
import {
  codexImages,
  openCodexTurnTransport,
  type CliToolDescriptor,
  type CodexTurnTransport,
} from "./local-cli-mcp.js";

export type LocalCliProviderId = "claude_cli" | "agy_cli" | "codex_cli";

export function isLocalCliProvider(id: string): id is LocalCliProviderId {
  return id === "claude_cli" || id === "agy_cli" || id === "codex_cli";
}

interface ResolvedBinary {
  readonly command: string;
  readonly prefixArgs: ReadonlyArray<string>;
  readonly shell: boolean;
}

const SAFE_CLI_MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,127}$/;

/**
 * Unwraps npm's Windows `.cmd` wrapper shims to invoke the underlying Node entrypoint directly
 * with `shell: false`, avoiding `cmd.exe` shell metacharacter injection and spaces-in-path bugs.
 */
function resolveWindowsCommand(cmdPath: string): ResolvedBinary {
  const lower = cmdPath.toLowerCase();
  if (!lower.endsWith(".cmd") && !lower.endsWith(".bat")) {
    return { command: cmdPath, prefixArgs: [], shell: false };
  }
  try {
    const content = readFileSync(cmdPath, "utf8").slice(0, 4096);
    const match = content.match(/"%(?:dp0%|~dp0)[\\/]?([^"\r\n]+?\.(?:[cm]?js))"/i);
    if (match?.[1]) {
      const target = resolve(dirname(cmdPath), match[1]);
      if (existsSync(target)) {
        return { command: process.execPath, prefixArgs: [target], shell: false };
      }
    }
  } catch {
    // Fall through to shell execution with strict allowlisted args only
  }
  return { command: cmdPath, prefixArgs: [], shell: true };
}

function resolveCandidatePaths(id: LocalCliProviderId): ReadonlyArray<string> {
  const home = homedir();
  if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA ?? join(home, "AppData", "Local");
    const appData = process.env.APPDATA ?? join(home, "AppData", "Roaming");
    if (id === "claude_cli")
      return [join(home, ".local", "bin", "claude.exe"), "claude.exe", "claude"];
    if (id === "agy_cli") return [join(localAppData, "agy", "bin", "agy.exe"), "agy.exe", "agy"];
    return [join(appData, "npm", "codex.cmd"), "codex.cmd", "codex.exe", "codex"];
  }
  if (id === "claude_cli")
    return [join(home, ".local", "bin", "claude"), "/usr/local/bin/claude", "claude"];
  if (id === "agy_cli") return [join(home, ".local", "bin", "agy"), "/usr/local/bin/agy", "agy"];
  return [join(home, ".local", "bin", "codex"), "/usr/local/bin/codex", "codex"];
}

const execFileAsync = promisify(execFile);

function cliEnvironment(command: string): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env.CLAUDECODE;
  delete env.ELECTRON_RUN_AS_NODE;
  delete env[TURN_MCP_ENV];
  if (command === process.execPath && process.versions.electron) env.ELECTRON_RUN_AS_NODE = "1";
  return env;
}

interface ExecResult {
  readonly ok: boolean;
  readonly stdout: string;
  readonly stderr: string;
}

/**
 * Runs a short probe without blocking the event loop: the server shares Electron's main process,
 * so a synchronous spawn here would freeze the window while first-run setup looks for CLIs.
 */
async function execProbe(
  command: string,
  args: ReadonlyArray<string>,
  options: { readonly timeout: number; readonly shell?: boolean; readonly cwd?: string },
): Promise<ExecResult> {
  try {
    const { stdout, stderr } = await execFileAsync(command, [...args], {
      encoding: "utf8",
      timeout: options.timeout,
      windowsHide: true,
      env: cliEnvironment(command),
      ...(options.shell ? { shell: true } : {}),
      ...(options.cwd ? { cwd: options.cwd } : {}),
    });
    return { ok: true, stdout, stderr };
  } catch {
    return { ok: false, stdout: "", stderr: "" };
  }
}

const resolvedCliCache = new Map<string, { bin: ResolvedBinary | null; at: number }>();
const CLI_CACHE_TTL_MS = 60_000;

export async function resolveLocalCliBinary(
  id: LocalCliProviderId,
): Promise<ResolvedBinary | null> {
  const cacheKey = `${id}\0${homedir()}\0${process.env.APPDATA ?? ""}\0${process.env.LOCALAPPDATA ?? ""}\0${process.env.PATH ?? ""}`;
  const cached = resolvedCliCache.get(cacheKey);
  if (cached && Date.now() - cached.at < CLI_CACHE_TTL_MS) {
    if (
      !cached.bin ||
      (!cached.bin.command.includes("/") && !cached.bin.command.includes("\\")) ||
      existsSync(cached.bin.command)
    ) {
      return cached.bin;
    }
  }
  const candidates = resolveCandidatePaths(id);
  for (const candidate of candidates) {
    if (candidate.includes("/") || candidate.includes("\\")) {
      if (existsSync(candidate)) {
        const bin = resolveWindowsCommand(candidate);
        resolvedCliCache.set(cacheKey, { bin, at: Date.now() });
        return bin;
      }
      continue;
    }
    const probe = await execProbe(process.platform === "win32" ? "where" : "which", [candidate], {
      timeout: 3000,
    });
    if (probe.ok && probe.stdout.trim()) {
      const first = probe.stdout.trim().split(/\r?\n/)[0]?.trim();
      if (first) {
        const bin = resolveWindowsCommand(first);
        resolvedCliCache.set(cacheKey, { bin, at: Date.now() });
        return bin;
      }
    }
  }
  resolvedCliCache.set(cacheKey, { bin: null, at: Date.now() });
  return null;
}

const codexNativeCache = new Map<string, { ok: boolean; at: number }>();

/** Only use native MCP/vision when the installed CLI can isolate this turn and accept images. */
export async function codexNativeAvailable(): Promise<boolean> {
  const bin = await resolveLocalCliBinary("codex_cli");
  if (!bin || bin.shell) return false;
  const key = JSON.stringify([bin.command, bin.prefixArgs]);
  const cached = codexNativeCache.get(key);
  if (cached && Date.now() - cached.at < CLI_CACHE_TTL_MS) return cached.ok;
  const help = await execProbe(bin.command, [...bin.prefixArgs, "exec", "--help"], {
    timeout: 5_000,
    cwd: tmpdir(),
  });
  const ok =
    help.ok &&
    ["--ephemeral", "--ignore-user-config", "--image"].every((flag) => help.stdout.includes(flag));
  codexNativeCache.set(key, { ok, at: Date.now() });
  return ok;
}

const TURN_MCP_ENV = "HAYZEN_TURN_MCP_CAPABILITY";
const CODEX_DISABLED_FEATURES = [
  "shell_tool",
  "skill_mcp_dependency_install",
  "unified_exec",
  "hooks",
  "plugins",
  "apps",
  "tool_suggest",
  "browser_use",
  "computer_use",
  "image_generation",
  "view_image",
  "multi_agent",
  "multi_agent_v2",
  "mentions_v2",
] as const;

function codexTurnArgs(transport: CodexTurnTransport): string[] {
  return [
    "--ephemeral",
    "--ignore-user-config",
    "-c",
    'approval_policy="never"',
    "-c",
    'web_search="disabled"',
    "-c",
    "project_doc_max_bytes=0",
    "-c",
    "mcp_servers.hayzen.url=" + JSON.stringify(transport.url),
    "-c",
    'mcp_servers.hayzen.bearer_token_env_var="' + TURN_MCP_ENV + '"',
    "-c",
    "mcp_servers.hayzen.required=true",
    ...CODEX_DISABLED_FEATURES.flatMap((feature) => ["--disable", feature]),
    // The positional '-' precedes the variadic --image option, so it remains the stdin prompt.
    "-",
    ...transport.imagePaths.flatMap((path) => ["--image", path]),
  ];
}

export async function probeLocalCli(
  id: LocalCliProviderId,
): Promise<{ ok: boolean; message: string; models?: string[] }> {
  const bin = await resolveLocalCliBinary(id);
  if (!bin) {
    const name = id === "claude_cli" ? "claude" : id === "agy_cli" ? "agy" : "codex";
    return {
      ok: false,
      message: `Could not find \`${name}\` on this computer. Install and sign in to ${name} first.`,
    };
  }
  const res = await execProbe(bin.command, [...bin.prefixArgs, "--version"], {
    timeout: 5000,
    shell: bin.shell,
    cwd: tmpdir(),
  });
  const firstLine = `${res.stdout ?? ""}\n${res.stderr ?? ""}`
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l.length > 0);
  if (!res.ok) {
    return {
      ok: false,
      message: "Found the CLI, but its version check failed. Check it in a terminal and retry.",
    };
  }
  const models = id === "claude_cli" ? ["default", "sonnet", "opus", "haiku"] : ["default"];
  return {
    ok: true,
    message: `Detected local CLI (${firstLine ?? bin.command}). Sign-in is checked when you send a message.`,
    models,
  };
}

/**
 * Builds a grounded academic context snapshot from SQLite using deterministic @hayzen/core math
 * so local subscription CLIs (Claude Code / Antigravity / Codex) answer with verified [S:id] citations
 * and never invent grades or deadlines.
 */
export async function buildSemesterContext(store: SemesterStore): Promise<{
  readonly contextText: string;
  readonly sourceIds: ReadonlyArray<SourceId>;
}> {
  const [semester, settings, materials, anns, dueCards, archived] = await Promise.all([
    store.getSemester(),
    store.getSettings(),
    typeof store.listMaterials === "function"
      ? store.listMaterials().catch(() => [])
      : Promise.resolve([]),
    typeof store.listAnnotations === "function"
      ? store.listAnnotations().catch(() => [])
      : Promise.resolve([]),
    typeof store.listFlashcards === "function"
      ? store.listFlashcards({ dueOnly: true }).catch(() => [])
      : Promise.resolve([]),
    store.listArchivedTerms?.().catch(() => []) ?? Promise.resolve([]),
  ]);
  const now = new Date();
  const today = selectToday(semester, now, settings.timezone);

  const lines: string[] = [
    `=== HAYZEN SEMESTER CONTEXT (${semester.origin.toUpperCase()} · ${semester.termLabel}) ===`,
    `Local date: ${today.localDate} (${today.weekday}) · Timezone: ${settings.timezone}`,
    "",
    ...(archived.length
      ? [
          "Archived past terms (read-only snapshots; the courses and grades below are for the live term only): " +
            archived.map((a) => a.label).join(", "),
          "",
        ]
      : []),
    "COURSES & DETERMINISTIC GRADE STANDING (computed by code — never redo math differently):",
  ];

  const allowedSources = new Set<SourceId>();
  const existingSourceIds = new Set<SourceId>(semester.sources.map((s) => s.id));
  const includeSource = (sid: SourceId) => {
    if (existingSourceIds.has(sid)) allowedSources.add(sid);
  };

  for (const c of semester.courses) {
    const asmt = semester.assessments.filter((a) => a.courseId === c.id);
    const grades = evaluateCourseGrades(c, asmt, 85);
    const cur =
      grades.summary.currentPercent !== null
        ? `${grades.summary.currentPercent.toFixed(1)}% (${universityLetterGrade(grades.summary.currentPercent, c.universityId)})`
        : "No graded work yet";
    const required = grades.summary.requiredForTarget;
    let req = grades.summary.complete ? "no open items" : "weights incomplete";
    if (grades.examBlocked) req = "course minimum missed";
    else if (required !== null) {
      if (required > 100) req = "impossible (>100%)";
      else if (grades.planInputs) req = `${required.toFixed(2)}% on each remaining item`;
      else
        req = `${required.toFixed(1)}% needed on remaining ${grades.summary.remainingWeight.toFixed(0)}% for 85%`;
    }
    const updatesBits: string[] = [];
    if ((c.lmsUpdates?.unreadFeedback ?? 0) > 0)
      updatesBits.push(`${c.lmsUpdates!.unreadFeedback} unread feedback`);
    if ((c.lmsUpdates?.unreadDiscussions ?? 0) > 0)
      updatesBits.push(`${c.lmsUpdates!.unreadDiscussions} unread posts`);
    if ((c.lmsUpdates?.unattemptedQuizzes ?? 0) > 0)
      updatesBits.push(`${c.lmsUpdates!.unattemptedQuizzes} unattempted quizzes`);
    const updatesStr = updatesBits.length ? ` | LMS: ${updatesBits.join(", ")}` : "";
    lines.push(
      `- ${c.code}: ${c.name} | Standing: ${cur} | Graded: ${grades.summary.gradedWeight.toFixed(0)}% | For 85%: ${req}${updatesStr}`,
    );
    if (c.syllabus)
      lines.push("  Consolidated syllabus: " + JSON.stringify(c.syllabus).slice(0, 1500));
    const droppedSet = new Set<string>(grades.droppedAssessmentIds);
    for (const a of asmt) {
      const dueStr = formatDueLabel(a.due, now, settings.timezone);
      const effectiveState = resolveEffectiveAssessmentState(a, now, settings.timezone);
      const scoreStr = a.score !== null ? `score=${a.score}%` : effectiveState;
      const avail = describeAvailabilityWindow(a, now, settings.timezone);
      const availStr = avail ? ` | ${avail.label}` : "";
      const droppedTag = droppedSet.has(a.id) ? " [DROPPED]" : "";
      const wStr = a.weight !== null ? `${a.weight}%` : "unweighted";
      for (const sid of a.sourceIds) includeSource(sid);
      const cites = a.sourceIds.length
        ? ` sources=[${a.sourceIds.map((s) => `S:${s}`).join(", ")}]`
        : "";
      lines.push(
        `    * ${a.title} (${a.kind}) | due: ${dueStr}${availStr} | weight: ${wStr} | ${scoreStr}${droppedTag}${cites}`,
      );
    }
  }

  if (semester.meetings.length > 0) {
    lines.push("", "WEEKLY CLASS TIMETABLE:");
    for (const m of semester.meetings.slice(0, 30)) {
      lines.push(
        `- ${m.day} ${m.startTime}-${m.endTime} | ${m.courseCode ?? m.courseId}${m.section ? `-${m.section}` : ""} (${m.kind}) | Room: ${m.location ?? "TBA"}${m.instructor ? ` | ${m.instructor}` : ""}`,
      );
    }
    const freeSlots = findFreeStudySlots(semester.meetings, { minDurationMinutes: 90 }).slice(
      0,
      12,
    );
    if (freeSlots.length > 0) {
      lines.push(
        "  Open study blocks (>=90m): " +
          freeSlots.map((s) => `${s.day} ${s.startTime}-${s.endTime}`).join(", "),
      );
    }
  }

  if ((semester.exams?.length ?? 0) > 0) {
    lines.push("", "OFFICIAL EXAM SCHEDULE:");
    for (const ex of semester.exams ?? []) {
      for (const sid of ex.sourceIds) includeSource(sid);
      const cites = ex.sourceIds.length ? ` ${ex.sourceIds.map((s) => `[S:${s}]`).join(" ")}` : "";
      lines.push(
        `- ${ex.date} ${ex.deferral?.timeTba ? "time TBA" : ex.startTime + "-" + ex.endTime} | ${ex.courseCode}${ex.section ? `-${ex.section}` : ""} (${ex.examType}${ex.deferral ? ", local " + ex.deferral.status : ""}) | Bldg/Rm: ${ex.location ?? "TBA"}${ex.rows ? ` · Rows: ${ex.rows}` : ""} · ${ex.delivery}${cites}`,
      );
    }
  }

  if (semester.profile || (semester.transcript?.length ?? 0) > 0) {
    const cgpa = computeCgpaSummary(semester.transcript ?? [], semester.universityId);
    lines.push("", "STUDENT PROFILE, OFFICIAL TRANSCRIPT & DETERMINISTIC CGPA:");
    if (semester.profile) {
      lines.push(
        `- Program: ${semester.profile.program ?? "Unknown"} | Major: ${semester.profile.major ?? "Unknown"} | Standing: ${semester.profile.academicStanding ?? "Unknown"}`,
      );
    }
    if (cgpa.cumulativeGpa !== null) {
      lines.push(
        `- Cumulative GPA: ${cgpa.cumulativeGpa}/${cgpa.gpaScale} | Earned Credits: ${cgpa.totalEarnedCredits} | Recent terms: ${cgpa.terms
          .slice(0, 4)
          .map((t) => `${t.termLabel}=${t.termGpa ?? "N/A"}`)
          .join(", ")}`,
      );
    }
    for (const tr of (semester.transcript ?? []).slice(0, 16)) {
      lines.push(
        `    * ${tr.termLabel} · ${tr.courseCode} (${tr.title}): ${tr.finalGrade} (${tr.earnedCredits} cr)`,
      );
    }
  }

  if ((semester.holds?.length ?? 0) > 0) {
    lines.push("", "ADMINISTRATIVE HOLDS:");
    for (const h of semester.holds ?? []) {
      lines.push(`- ${h.holdType}: ${h.reason} (blocks registration: ${h.blocksRegistration})`);
    }
  }

  if (semester.degreeAudit) {
    const a = semester.degreeAudit;
    lines.push("", "DEGREE AUDIT (official university degree audit):");
    lines.push(
      `- ${a.program ?? "Program"} | Overall GPA: ${a.overallGpa ?? "N/A"} | Major GPA: ${a.majorGpa ?? "N/A"} | Credits: ${a.earnedCredits ?? "?"}/${a.requiredCredits ?? "?"}`,
    );
    for (const req of a.requirements.slice(0, 15)) {
      const rem = req.remainingCourses.length
        ? ` | remaining: ${req.remainingCourses.join(", ")}`
        : "";
      lines.push(
        `    * [${req.status.toUpperCase()}] ${req.title}${req.summary ? ` — ${req.summary}` : ""}${rem}`,
      );
    }
  }

  if (today.pendingChanges.length > 0) {
    lines.push("", "PENDING CHANGES IN INBOX (awaiting student approval):");
    for (const chg of today.pendingChanges) {
      for (const sid of chg.sourceIds) includeSource(sid);
      const cites = chg.sourceIds.map((s) => `[S:${s}]`).join(" ");
      lines.push(
        `- ${chg.entityTitle} (${chg.field}): ${chg.oldDisplay} -> ${chg.newDisplay} | ${chg.reason} ${cites}`,
      );
    }
  }

  if (today.openTasks.length > 0) {
    lines.push("", "OPEN TASKS:");
    for (const t of today.openTasks.slice(0, 15)) {
      lines.push(`- ${t.title} (due: ${formatDueLabel(t.due, now, settings.timezone)})`);
    }
  }

  const allAnnouncements = semester.announcements ?? [];
  const recentAnnouncements = selectRecentAnnouncements(allAnnouncements, now, 14);
  const shownAnnouncements = (
    recentAnnouncements.length > 0
      ? recentAnnouncements
      : allAnnouncements.filter((a) => !a.dismissed)
  ).slice(0, 12);
  if (shownAnnouncements.length > 0) {
    const courseById = new Map(semester.courses.map((c) => [c.id, c]));
    lines.push("", "RECENT COURSE ANNOUNCEMENTS:");
    for (const ann of shownAnnouncements) {
      if (ann.sourceId) includeSource(ann.sourceId);
      const code = courseById.get(ann.courseId)?.code ?? ann.courseId;
      const cite =
        ann.sourceId && existingSourceIds.has(ann.sourceId) ? ` [S:${ann.sourceId}]` : "";
      const snippet = ann.body.replace(/\s+/g, " ").slice(0, 260);
      lines.push(
        `- ${ann.postedAt.slice(0, 10)} | ${code} | ${ann.title}${snippet ? `: "${snippet}"` : ""}${cite}`,
      );
    }
  }

  const includedSources = semester.sources.slice(0, 20);
  for (const s of includedSources) allowedSources.add(s.id);
  if (includedSources.length > 0) {
    lines.push("", "ARCHIVED SOURCES (cite inline as [S:<id>] using ONLY these exact IDs):");
    for (const s of includedSources) {
      lines.push(
        `- [S:${s.id}] (${s.authority}, ${s.location}) ${s.title}: "${s.quote.replace(/\s+/g, " ").slice(0, 200)}"`,
      );
    }
  }

  if (materials.length > 0) {
    lines.push("", "COURSE MATERIALS (PDFs & Notes):");
    for (const m of materials.slice(0, 20)) {
      lines.push(
        `- ${m.title} (${m.fileName}, ${m.pageCount}p, ${m.downloadState}) [M:${m.id}:p1]`,
      );
    }
  }
  if (anns.length > 0) {
    lines.push("", "STUDENT HIGHLIGHTS & NOTES (from Desktop & iPad):");
    for (const a of anns.slice(0, 20)) {
      lines.push(
        `- [${a.tag}/${a.color}] [M:${a.materialId}:p${a.pageNumber}] ${a.quote ? `"${a.quote.slice(0, 140)}" ` : ""}${(a.comment ?? a.ocrText ?? "").slice(0, 220)}`,
      );
    }
  }
  if (dueCards.length > 0) {
    lines.push("", `FLASHCARDS DUE NOW: ${dueCards.length} card(s) ready for FSRS review.`);
  }

  return {
    contextText: lines.join("\n"),
    sourceIds: [...allowedSources],
  };
}

/** Extract text deltas from Claude / Antigravity / Codex NDJSON streaming lines. */
function extractDeltaFromJsonLine(
  id: LocalCliProviderId,
  parsed: Record<string, unknown>,
): string | null {
  // Claude stream-json partial messages: { type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "..." } } }
  if (parsed.type === "stream_event" && parsed.event && typeof parsed.event === "object") {
    const ev = parsed.event as Record<string, unknown>;
    if (ev.type === "content_block_delta" && ev.delta && typeof ev.delta === "object") {
      const d = ev.delta as Record<string, unknown>;
      if (d.type === "text_delta" && typeof d.text === "string") return d.text;
    }
    return null;
  }
  // Direct text delta (agy / generic stream-json)
  if (typeof parsed.delta === "string") return parsed.delta;
  if (
    parsed.delta &&
    typeof parsed.delta === "object" &&
    typeof (parsed.delta as { text?: unknown }).text === "string"
  ) {
    return (parsed.delta as { text: string }).text;
  }
  // Codex exec --json item events
  if (
    id === "codex_cli" &&
    parsed.type === "item.completed" &&
    parsed.item &&
    typeof parsed.item === "object"
  ) {
    const item = parsed.item as Record<string, unknown>;
    if (item.type === "agent_message" && typeof item.text === "string") return item.text;
  }
  // Antigravity stream-json message/chunk shapes
  if (id === "agy_cli") {
    if (parsed.type === "message" || parsed.type === "assistant") {
      if (typeof parsed.content === "string") return parsed.content;
      if (typeof parsed.text === "string") return parsed.text;
    }
    if (parsed.type === "result" && typeof parsed.result === "string") return parsed.result;
  }
  return null;
}

/**
 * Spawns the student's locally authenticated CLI (`claude`, `agy`, or `codex`) for a single turn,
 * streams response text deltas live, and kills the subprocess on completion or cancellation (0 MB idle RAM).
 */
/** The flags that set reasoning effort on a CLI that takes one. Codex tops out at xhigh. */
export function effortArgs(id: LocalCliProviderId, effort: ReasoningEffort | undefined): string[] {
  if (!effort) return [];
  if (id === "claude_cli") return ["--effort", effort];
  if (id === "codex_cli")
    return ["-c", `model_reasoning_effort=${effort === "max" ? "xhigh" : effort}`];
  return [];
}

export function parseCliToolCall(
  raw: string,
): { name: string; args: Record<string, unknown> } | null {
  if (!raw.trim().startsWith("HAYZEN_TOOL ")) return null;
  try {
    const value = JSON.parse(raw.trim().slice(12));
    return typeof value?.name === "string" &&
      value.args &&
      typeof value.args === "object" &&
      !Array.isArray(value.args)
      ? { name: value.name, args: value.args }
      : null;
  } catch {
    return null;
  }
}

export function reportedUsage(event: Record<string, unknown>) {
  if (event.type !== "result" && event.type !== "turn.completed") return;
  const u = event.usage as Record<string, unknown> | undefined;
  const valid = (n: unknown): n is number =>
    typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
  if (!valid(u?.input_tokens) || !valid(u?.output_tokens)) return;
  const cache = [u.cache_read_input_tokens, u.cache_creation_input_tokens]
    .filter(valid)
    .reduce((a, b) => a + b, 0);
  const cached = u.cached_input_tokens ?? u.cache_read_input_tokens;
  return {
    input: u.input_tokens + cache,
    output: u.output_tokens,
    cached: valid(cached) ? cached : undefined,
    reasoning: valid(u.reasoning_output_tokens) ? u.reasoning_output_tokens : undefined,
    imageTokens: valid(u.image_tokens) ? u.image_tokens : undefined,
  };
}

export type CliUsage = NonNullable<ReturnType<typeof reportedUsage>>;

interface LocalCliInput {
  readonly onUsage?: (counts: CliUsage) => void;
  readonly id: LocalCliProviderId;
  readonly model: string;
  readonly effort?: ReasoningEffort | undefined;
  readonly systemPrompt: string;
  readonly contextText: string;
  readonly history: ReadonlyArray<Pick<ChatMessage, "role" | "content">>;
  readonly prompt: string;
  readonly toolTranscript?: string | undefined;
  readonly signal: AbortSignal;
}

export async function* streamLocalCliChat(
  input: LocalCliInput,
  codexTurn?: CodexTurnTransport,
): AsyncGenerator<string> {
  const bin = await resolveLocalCliBinary(input.id);
  if (!bin) {
    throw new Error(`Local CLI for ${input.id} is not installed or not on PATH.`);
  }

  if (codexTurn && (input.id !== "codex_cli" || bin.shell)) {
    throw new Error("Codex native tools require a shell-free Codex executable.");
  }

  const historyBlock =
    input.history.length > 0
      ? [
          "",
          "RECENT CONVERSATION:",
          ...input.history.map((m) => `${m.role === "user" ? "Student" : "Hayzen"}: ${m.content}`),
        ].join("\n")
      : "";

  const fullPrompt = [
    input.systemPrompt,
    "",
    input.contextText,
    historyBlock,
    "",
    `Student: ${input.prompt}`,
    ...(input.toolTranscript ? ["", "TOOL RESULTS THIS TURN:", input.toolTranscript] : []),
    "",
    codexTurn
      ? "Use only the direct tools advertised by Hayzen MCP for current records and pending Inbox proposals. The general tool dispatcher and research browser are not available here. Cite only [S:<sourceId>] markers supplied in this turn. Answer in chat; do not inspect the filesystem."
      : "Answer or request a Hayzen tool as instructed. Cite verified [S:<sourceId>] markers. Do not run shell commands or inspect local files.",
  ].join("\n");

  const rawModel = input.model?.trim();
  const useModel = rawModel && rawModel !== "default" ? rawModel : undefined;
  if (useModel && !SAFE_CLI_MODEL_RE.test(useModel)) {
    throw new Error("Invalid model identifier for local CLI provider.");
  }

  let args: string[];
  let sendViaStdin = true;
  if (input.id === "claude_cli") {
    args = [
      "-p",
      "--output-format",
      "stream-json",
      "--verbose",
      "--include-partial-messages",
      "--tools",
      "",
      ...(useModel ? ["--model", useModel] : []),
      ...effortArgs(input.id, input.effort),
    ];
  } else if (input.id === "agy_cli") {
    if (bin.shell) {
      throw new Error(
        "Refusing to pass prompt arguments through a shell wrapper for agy_cli. Install the native agy executable.",
      );
    }
    // agy requires --print <prompt> as the flag value rather than reading stdin; cap length for Windows CreateProcess.
    const maxArgPrompt = process.platform === "win32" ? 24_000 : 120_000;
    const boundedPrompt =
      fullPrompt.length > maxArgPrompt
        ? `${fullPrompt.slice(0, maxArgPrompt - 2000)}\n...\nStudent: ${input.prompt.slice(0, 1800)}`
        : fullPrompt;
    sendViaStdin = false;
    args = [
      "--output-format",
      "text",
      "--disable-slash-commands",
      ...(useModel ? ["--model", useModel] : []),
      "--print",
      boundedPrompt,
    ];
  } else {
    args = [
      "exec",
      "--sandbox",
      "read-only",
      "--skip-git-repo-check",
      "--json",
      ...(useModel ? ["--model", useModel] : []),
      ...effortArgs(input.id, input.effort),
      ...(codexTurn ? codexTurnArgs(codexTurn) : ["-"]),
    ];
  }

  if (input.signal.aborted) {
    return;
  }

  // With shell: true Node joins argv unquoted, so an empty value (claude's `--tools ""`) would vanish and a
  // command path with spaces would split. Every remaining arg is a fixed flag or SAFE_CLI_MODEL_RE-validated.
  const spawnCommand = bin.shell && /\s/.test(bin.command) ? `"${bin.command}"` : bin.command;
  const spawnArgs = [...bin.prefixArgs, ...args].map((a) => (bin.shell && a === "" ? '""' : a));
  const detachGroup = process.platform !== "win32";
  const child = spawn(spawnCommand, spawnArgs, {
    stdio: ["pipe", "pipe", "pipe"],
    shell: bin.shell,
    detached: detachGroup,
    windowsHide: true,
    cwd: codexTurn?.cwd ?? tmpdir(),
    env: codexTurn
      ? { ...cliEnvironment(bin.command), [TURN_MCP_ENV]: codexTurn.secret }
      : cliEnvironment(bin.command),
  });

  const queue: string[] = [];
  let done = false;
  let exitErr: Error | null = null;
  let wake: (() => void) | null = null;
  const notify = () => {
    if (wake) {
      const fn = wake;
      wake = null;
      fn();
    }
  };

  const childExited = new Promise<void>((resolve) => {
    child.once("close", () => resolve());
    child.once("error", () => resolve());
  });

  // Attach error handlers immediately so spawn failures or early-exit EPIPE never crash the process.
  child.on("error", (err) => {
    exitErr = err;
    done = true;
    notify();
  });
  child.stdin.on("error", () => {
    // Ignore EPIPE if child exits before consuming stdin
  });

  let killTimer: ReturnType<typeof setTimeout> | undefined;
  let stopping = false;
  const killProcessTree = (sig: NodeJS.Signals) => {
    if (detachGroup && child.pid) {
      try {
        process.kill(-child.pid, sig);
        return;
      } catch {
        // Process group already exited; fall through to direct kill.
      }
    }
    try {
      child.kill(sig);
    } catch {
      // ignore
    }
  };
  const stopChild = () => {
    if (stopping || child.exitCode !== null || child.signalCode !== null) return;
    stopping = true;
    if (process.platform === "win32" && child.pid) {
      execFile("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true }, () => {
        if (child.exitCode === null && child.signalCode === null) killProcessTree("SIGTERM");
      });
      return;
    }
    killProcessTree("SIGTERM");
    // A CLI that ignores SIGTERM must not outlive the turn.
    killTimer = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) killProcessTree("SIGKILL");
    }, 3_000);
    killTimer.unref();
  };
  const onAbort = () => {
    stopChild();
    done = true;
    notify();
  };
  input.signal.addEventListener("abort", onAbort, { once: true });

  let stderrBuf = "";
  let jsonErrorMsg = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => {
    if (stderrBuf.length < 4000) stderrBuf += chunk;
    if (input.id === "agy_cli" && /Authentication required/i.test(stderrBuf)) {
      jsonErrorMsg =
        "Antigravity CLI (`agy`) needs sign-in. Run `agy` once in your terminal to log in with Google.";
      stopChild();
    }
  });

  if (sendViaStdin) {
    child.stdin.write(fullPrompt, "utf8");
  }
  child.stdin.end();

  let lineBuf = "";
  let emittedAny = false;
  let fallbackResultText = "";

  const processJsonLine = (rawLine: string) => {
    const trimmed = rawLine.trim();
    if (!trimmed) return;
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      const counts = reportedUsage(parsed);
      if (counts) input.onUsage?.(counts);
      if (parsed.type === "result" && typeof parsed.result === "string") {
        fallbackResultText = parsed.result;
      }
      if (parsed.type === "turn.failed" && parsed.error && typeof parsed.error === "object") {
        const msg = (parsed.error as { message?: unknown }).message;
        if (typeof msg === "string" && msg.trim()) jsonErrorMsg = msg.trim();
      } else if (
        parsed.type === "error" &&
        typeof parsed.message === "string" &&
        parsed.message.trim()
      ) {
        jsonErrorMsg = parsed.message.trim();
      }
      const delta = extractDeltaFromJsonLine(input.id, parsed);
      if (delta) {
        emittedAny = true;
        queue.push(delta);
        notify();
      }
    } catch {
      // Non-JSON status line; ignore unless plain output
    }
  };

  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    if (input.id === "agy_cli") {
      // Plain text streaming directly from `agy --print --output-format text`
      if (chunk) {
        emittedAny = true;
        queue.push(chunk);
        notify();
      }
      return;
    }

    lineBuf += chunk;
    const lines = lineBuf.split(/\r?\n/);
    lineBuf = lines.pop() ?? "";
    for (const rawLine of lines) {
      processJsonLine(rawLine);
    }
  });

  child.on("close", (code) => {
    if (killTimer) clearTimeout(killTimer);
    if (input.id !== "agy_cli" && lineBuf.trim()) {
      processJsonLine(lineBuf);
      lineBuf = "";
    }
    if (!emittedAny && fallbackResultText) {
      queue.push(fallbackResultText);
      emittedAny = true;
    }
    if ((code !== 0 || jsonErrorMsg) && !input.signal.aborted) {
      const detail =
        jsonErrorMsg || stderrBuf.trim().split(/\r?\n/).slice(-3).join(" ").slice(0, 300);
      exitErr = new Error(detail || `${input.id} exited with code ${String(code)}.`);
    }
    done = true;
    notify();
  });

  try {
    while (!done || queue.length > 0) {
      if (queue.length > 0) {
        yield queue.shift()!;
        continue;
      }
      await new Promise<void>((resolve) => {
        wake = resolve;
      });
    }
    if (exitErr) throw exitErr;
  } finally {
    input.signal.removeEventListener("abort", onAbort);
    if (child.exitCode === null && child.signalCode === null) stopChild();
    if (process.platform === "win32" && child.exitCode === null && child.signalCode === null) {
      await Promise.race([
        childExited,
        new Promise<void>((resolve) => setTimeout(resolve, 2_000).unref()),
      ]);
    }
  }
}

export type NativeCliEvent =
  | { type: "text-delta"; delta: string }
  | { type: "tool-call"; id: string; name: string; args: Record<string, unknown> }
  | {
      type: "tool-result";
      id: string;
      name: string;
      args: Record<string, unknown>;
      result: ToolExecutionResult;
    };

/**
 * One ephemeral Codex process stays alive across every native MCP call and its answer.
 * Hayzen remains the only source of durable conversation history, including edits and provider switches.
 */
export async function* streamNativeCodex(
  input: Omit<LocalCliInput, "id" | "contextText" | "toolTranscript"> & {
    readonly images: ReturnType<typeof codexImages>;
    readonly tools: readonly CliToolDescriptor[];
    readonly limit: number;
    readonly execute: (
      name: string,
      args: Record<string, unknown>,
      id: string,
    ) => Promise<ToolExecutionResult>;
  },
): AsyncGenerator<NativeCliEvent> {
  if (input.signal.aborted) return;
  const local = new AbortController();
  const signal = AbortSignal.any([input.signal, local.signal]);
  const queue: NativeCliEvent[] = [];
  let next: (() => void) | undefined;
  const wake = () => {
    next?.();
    next = undefined;
  };
  const enqueue = (event: NativeCliEvent) => {
    if (signal.aborted) return;
    queue.push(event);
    wake();
  };
  const transport = await openCodexTurnTransport({
    images: input.images,
    tools: input.tools,
    limit: input.limit,
    signal,
    call: async (name, args) => {
      const id = randomUUID();
      enqueue({ type: "tool-call", id, name, args });
      let result: ToolExecutionResult;
      try {
        result = await input.execute(name, args, id);
      } catch {
        result = {
          data: { error: "Hayzen tool execution failed" },
          sourceIds: [],
          summary: "Tool failed",
        };
      }
      enqueue({ type: "tool-result", id, name, args, result });
      return result.data;
    },
  });
  let done = false;
  let failure: unknown;
  signal.addEventListener("abort", wake, { once: true });
  const producer = (async () => {
    try {
      for await (const delta of streamLocalCliChat(
        {
          ...input,
          id: "codex_cli",
          contextText: "Use Hayzen tools for current academic data relevant to the student.",
          signal,
        },
        transport,
      )) {
        enqueue({ type: "text-delta", delta });
      }
    } catch (error) {
      failure = error;
    } finally {
      done = true;
      wake();
    }
  })();

  try {
    while (!signal.aborted && (!done || queue.length)) {
      const event = queue.shift();
      if (event) yield event;
      else
        await new Promise<void>((resolve) => {
          next = resolve;
        });
    }
    if (failure && !signal.aborted) throw failure;
  } finally {
    signal.removeEventListener("abort", wake);
    local.abort();
    try {
      await producer;
    } finally {
      await transport.dispose();
    }
  }
}
