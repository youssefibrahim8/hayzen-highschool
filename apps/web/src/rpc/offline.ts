import { HayzenRpcError, THEME_PACK_MAX_INSTALLED } from "@hayzen/contracts/protocol";
import type {
  AppSettings,
  Assessment,
  AssessmentId,
  Change,
  ReceiptId,
  RpcInput,
  RpcOutput,
  SemesterView,
  Task,
  TaskId,
  ThemePack,
} from "@hayzen/contracts";
import {
  createDemoSemester,
  listUniversitySummaries,
  semesterCalendarFile,
  validateThemePack,
} from "@hayzen/core";
import { DEFAULT_NOTIFICATION_PREFS } from "~/lib/notifications";
import type {
  RpcTransport,
  StreamHandlers,
  StreamMethodName,
  TransportStatus,
  UnaryMethodName,
} from "./client";
import { OfflineStudyData } from "./offline-study";

/** The look survives a reload in the preview: palette, installed theme packs and the one in use. */
const OFFLINE_LOOK_KEY = "hayzen.offline.look";
type OfflineLook = Pick<AppSettings, "themeId" | "installedThemes" | "themePackId">;

/** Reads the saved look back, dropping any theme that no longer validates (the file is untrusted). */
export function readOfflineLook(raw: string | null): Partial<OfflineLook> {
  if (!raw) return {};
  try {
    const v = JSON.parse(raw) as Record<string, unknown>;
    const installedThemes = Array.isArray(v.installedThemes)
      ? v.installedThemes
          .map((t) => validateThemePack(t))
          .filter((r): r is { ok: true; pack: ThemePack } => r.ok)
          .map((r) => r.pack)
          .slice(0, THEME_PACK_MAX_INSTALLED)
      : [];
    const themePackId =
      typeof v.themePackId === "string" && installedThemes.some((t) => t.id === v.themePackId)
        ? v.themePackId
        : null;
    const stock = [
      "hayzen",
      "classic",
      "paper",
      "grove",
      "ocean",
      "ember",
      "iris",
      "rose",
    ] as const;
    const themeId = stock.find((id) => id === v.themeId);
    return { installedThemes, themePackId, ...(themeId ? { themeId } : {}) };
  } catch {
    return {};
  }
}

/**
 * Offline preview: used ONLY when `vite dev` runs with no Hayzen server to talk to.
 * It keeps an in-memory copy of the demo semester so the UI can be explored, labels itself
 * everywhere as "Offline preview", and refuses anything that needs the real server
 * (Brightspace, AI, MCP, data export) with an honest `Unavailable` error.
 * Course materials, annotations and flashcards run against in-memory demo data (`offline-study.ts`).
 */
export class OfflinePreviewTransport implements RpcTransport {
  readonly mode = "offline" as const;
  readonly status: TransportStatus = { kind: "closed" };
  private semester: SemesterView = createDemoSemester();
  private readonly study = new OfflineStudyData(this.semester.courses);
  private settings: AppSettings = {
    calmMode: false,
    theme: "dark",
    themeId: "hayzen",
    installedThemes: [],
    themePackId: null,
    contrast: "standard",
    textSize: "default",
    clock: "12h",
    reminders: false,
    backgroundSync: false,
    notifications: { ...DEFAULT_NOTIFICATION_PREFS },
    timezone: "America/Toronto",
    universityId: "carleton",
    mcpEnabled: false,
    shareUsage: null,
    onboardingCompletedAt: null,
    ...readOfflineLook(readStorage(OFFLINE_LOOK_KEY)),
  };
  private readonly revisionListeners = new Set<(e: RpcOutput<"semester.subscribe">) => void>();
  private snapshots = new Map<string, unknown>();
  private seq = 0;

  onStatus(): () => void {
    return () => undefined;
  }

  fileUrl(sha256: string): string | null {
    return this.study.fileUrl(sha256);
  }

  private bump(): void {
    this.semester = { ...this.semester, revision: this.semester.revision + 1 };
    const evt = { revision: this.semester.revision, origin: this.semester.origin };
    for (const l of this.revisionListeners) queueMicrotask(() => l(evt));
  }

  private id(prefix: string): string {
    this.seq += 1;
    return `${prefix}_preview_${Date.now().toString(36)}${this.seq}`;
  }

  private unavailable(what: string): never {
    throw new HayzenRpcError(
      "Unavailable",
      `${what} needs the Hayzen desktop app. This is an offline preview.`,
    );
  }

  private resolve(
    change: Change,
    status: Change["status"],
    action: "approve" | "dismiss" | "undo",
  ) {
    const receiptId = this.id("rcpt") as ReceiptId;
    const updated: Change = { ...change, status, receiptId, resolvedAt: new Date().toISOString() };
    this.semester = {
      ...this.semester,
      changes: this.semester.changes.map((c) => (c.id === change.id ? updated : c)),
    };
    this.bump();
    return {
      change: updated,
      receipt: {
        id: receiptId,
        changeId: change.id,
        action,
        previousSnapshot: null,
        appliedAt: new Date().toISOString(),
      },
    };
  }

  private patchAssessment(id: string, patch: Partial<Assessment>): Assessment {
    const existing = this.semester.assessments.find((a) => a.id === id);
    if (!existing) throw new HayzenRpcError("NotFound", "Assessment not found.");
    const next = { ...existing, ...patch } as Assessment;
    this.semester = {
      ...this.semester,
      assessments: this.semester.assessments.map((a) => (a.id === id ? next : a)),
    };
    return next;
  }

  private applyChangeField(change: Change, value: unknown): void {
    if (change.field === "syllabus") {
      const course = this.semester.courses.find((c) => c.id === change.entityId);
      if (course) {
        if (value == null) delete course.syllabus;
        else course.syllabus = value as NonNullable<typeof course.syllabus>;
      }
      return;
    }
    if (change.entityType !== "assessment") return;
    const field = change.field;
    if (
      field === "due" ||
      field === "weight" ||
      field === "score" ||
      field === "title" ||
      field === "state" ||
      field === "notes"
    ) {
      this.patchAssessment(change.entityId, { [field]: value } as Partial<Assessment>);
    }
  }

  async call<M extends UnaryMethodName>(method: M, input?: RpcInput<M>): Promise<RpcOutput<M>> {
    const out = await this.handle(method, (input ?? {}) as Record<string, unknown>);
    return structuredClone(out) as RpcOutput<M>;
  }

  private async handle(method: UnaryMethodName, p: Record<string, unknown>): Promise<unknown> {
    const study = await this.study.handle(method, p);
    if (study.handled) return study.value;
    switch (method) {
      case "server.hello":
        return {
          version: "offline-preview",
          protocolVersion: 0,
          origin: this.semester.origin,
          capabilities: { embeddedBrowser: false, safeStorage: false, mcp: false },
        };
      case "terms.list":
        return [];
      case "terms.read":
      case "terms.study":
      case "terms.page":
        throw new Error("No archived terms in this local demo.");
      case "semester.get":
        return this.semester;
      case "analytics.preview":
        return { available: false, enabled: false, pending: [] };
      case "settings.get":
        return this.settings;
      case "settings.update": {
        const patch = p as Partial<AppSettings>;
        this.settings = {
          ...this.settings,
          ...patch,
          ...(patch.notifications
            ? { notifications: { ...this.settings.notifications, ...patch.notifications } }
            : {}),
        };
        const { themeId, installedThemes, themePackId } = this.settings;
        writeStorage(
          OFFLINE_LOOK_KEY,
          JSON.stringify({ themeId, installedThemes, themePackId } satisfies OfflineLook),
        );
        return this.settings;
      }
      case "source.get": {
        const src = this.semester.sources.find((s) => s.id === p.id);
        if (!src) throw new HayzenRpcError("NotFound", "Source not found.");
        return src;
      }
      case "task.create": {
        const task: Task = {
          id: this.id("task") as TaskId,
          title: String(p.title),
          done: false,
          createdAt: new Date().toISOString(),
          ...(p.courseId ? { courseId: p.courseId as Task["courseId"] & string } : {}),
          ...(p.due ? { due: p.due as NonNullable<Task["due"]> } : {}),
        } as Task;
        this.semester = { ...this.semester, tasks: [...this.semester.tasks, task] };
        this.bump();
        return task;
      }
      case "task.toggle": {
        const t = this.semester.tasks.find((x) => x.id === p.id);
        if (!t) throw new HayzenRpcError("NotFound", "Task not found.");
        const done = typeof p.done === "boolean" ? p.done : !t.done;
        const next: Task = {
          ...t,
          done,
          ...(done ? { completedAt: new Date().toISOString() } : {}),
        };
        if (!done) delete (next as { completedAt?: string }).completedAt;
        this.semester = {
          ...this.semester,
          tasks: this.semester.tasks.map((x) => (x.id === t.id ? next : x)),
        };
        this.bump();
        return next;
      }
      case "task.update": {
        const t = this.semester.tasks.find((x) => x.id === p.id);
        if (!t) throw new HayzenRpcError("NotFound", "Task not found.");
        const next = { ...t } as Record<string, unknown>;
        if (typeof p.title === "string") next.title = p.title;
        for (const k of ["courseId", "due"] as const) {
          if (p[k] === null) delete next[k];
          else if (p[k] !== undefined) next[k] = p[k];
        }
        this.semester = {
          ...this.semester,
          tasks: this.semester.tasks.map((x) => (x.id === t.id ? (next as Task) : x)),
        };
        this.bump();
        return next;
      }
      case "assessment.delete": {
        const a = this.semester.assessments.find((x) => x.id === p.id);
        if (!a) return { deleted: false };
        if (a.brightspaceKey || a.sourceIds.length > 0) {
          throw new HayzenRpcError(
            "Invalid",
            "This assessment comes from your university and would return on the next sync. Mark it excused instead.",
          );
        }
        this.semester = {
          ...this.semester,
          assessments: this.semester.assessments.filter((x) => x.id !== a.id),
        };
        this.bump();
        return { deleted: true };
      }
      case "task.delete":
        this.semester = {
          ...this.semester,
          tasks: this.semester.tasks.filter((x) => x.id !== p.id),
        };
        this.bump();
        return { deleted: true };
      case "assessment.update": {
        const { id, ...rest } = p;
        const patch: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(rest))
          if (v !== undefined) patch[k] = v === null && k === "due" ? undefined : v;
        const next = this.patchAssessment(String(id), patch as Partial<Assessment>);
        this.bump();
        return next;
      }
      case "assessment.create": {
        const a: Assessment = {
          id: this.id("asmt") as AssessmentId,
          courseId: p.courseId as Assessment["courseId"],
          title: String(p.title),
          kind: p.kind as Assessment["kind"],
          weight: (p.weight as number | null | undefined) ?? null,
          score: null,
          state: "upcoming",
          sourceIds: [],
          ...(p.due ? { due: p.due as NonNullable<Assessment["due"]> } : {}),
          ...(typeof p.notes === "string" && p.notes ? { notes: p.notes } : {}),
          ...(p.categoryId
            ? { categoryId: p.categoryId as NonNullable<Assessment["categoryId"]> }
            : {}),
        };
        this.semester = { ...this.semester, assessments: [...this.semester.assessments, a] };
        this.bump();
        return a;
      }
      case "change.approve": {
        const c = this.semester.changes.find((x) => x.id === p.id);
        if (!c || c.status !== "pending")
          throw new HayzenRpcError("Conflict", "That change is no longer pending.");
        const entity = this.semester.assessments.find((a) => a.id === c.entityId);
        if (entity) this.snapshots.set(c.id, structuredClone(entity));
        this.applyChangeField(c, c.newValue);
        return this.resolve(c, "approved", "approve");
      }
      case "change.dismiss": {
        const c = this.semester.changes.find((x) => x.id === p.id);
        if (!c || c.status !== "pending")
          throw new HayzenRpcError("Conflict", "That change is no longer pending.");
        return this.resolve(c, "dismissed", "dismiss");
      }
      case "change.undo": {
        const c = this.semester.changes.find((x) => x.id === p.id);
        if (!c || (c.status !== "approved" && c.status !== "dismissed" && c.status !== "undone")) {
          throw new HayzenRpcError("Conflict", "Only resolved changes can be undone.");
        }
        const reopen = c.status === "dismissed" || c.status === "undone";
        if (c.status === "approved" && c.field === "syllabus") this.applyChangeField(c, c.oldValue);
        const snap = this.snapshots.get(c.id) as Assessment | undefined;
        if (c.status === "approved" && snap) {
          this.semester = {
            ...this.semester,
            assessments: this.semester.assessments.map((a) => (a.id === snap.id ? snap : a)),
          };
        }
        const res = this.resolve(c, reopen ? "pending" : "undone", "undo");
        if (!reopen) return res;
        const { receiptId: _r, resolvedAt: _t, ...rest } = res.change;
        const reopened = rest as Change;
        this.semester = {
          ...this.semester,
          changes: this.semester.changes.map((x) => (x.id === c.id ? reopened : x)),
        };
        return { ...res, change: reopened };
      }
      case "demo.load":
        this.semester = { ...createDemoSemester(), revision: this.semester.revision + 1 };
        this.study.seed(this.semester.courses);
        this.bump();
        return this.semester;
      case "demo.clear":
        this.semester = {
          ...this.semester,
          origin: "real",
          termLabel: "",
          courses: [],
          assessments: [],
          meetings: [],
          exams: [],
          transcript: [],
          holds: [],
          tasks: [],
          announcements: [],
          changes: [],
          sources: [],
          connections: [],
        };
        this.study.clear();
        delete (this.semester as { profile?: unknown }).profile;
        delete (this.semester as { degreeAudit?: unknown }).degreeAudit;
        this.bump();
        return this.semester;
      case "university.list":
        return listUniversitySummaries();
      case "university.syncAll":
        return this.unavailable("Syncing your university");
      case "chat.thread.delete":
        // The preview never stores threads, so there is nothing to delete.
        return { deleted: false };
      case "brightspace.status":
        return (
          this.semester.connections[0] ?? {
            provider: "brightspace",
            universityId: this.settings.universityId,
            state: "disconnected",
            courseCount: 0,
          }
        );
      case "chat.threads.list":
        return [];
      case "mcp.status":
        return { enabled: false, hasToken: false, toolCount: 0 };
      case "ai.chatgpt.status":
        return { signedIn: false, inProgress: false };
      case "brightspace.connect":
      case "brightspace.syncNow":
      case "brightspace.disconnect":
        return this.unavailable("Connecting your LMS");
      case "classroom.status":
      case "classroom.cancelConnect":
        return {
          connection: this.semester.connections.find((c) => c.provider === "google_classroom") ?? {
            provider: "google_classroom",
            universityId: this.settings.universityId,
            state: "disconnected",
            courseCount: 0,
          },
          configured: false,
          inProgress: false,
        };
      case "classroom.connect":
      case "classroom.syncNow":
      case "classroom.disconnect":
        return this.unavailable("Connecting Google Classroom");
      case "ai.providers.list":
      case "ai.provider.save":
      case "ai.provider.test":
      case "ai.provider.remove":
      case "ai.chatgpt.signIn":
      case "ai.chatgpt.signOut":
        return this.unavailable("AI providers");
      case "study.record":
      case "chat.thread.get":
      case "chat.cancel":
        return this.unavailable("Ask Hayzen");
      case "mcp.setEnabled":
      case "mcp.revealConfig":
        return this.unavailable("The local MCP server");
      case "lectureAudio.status":
      case "lectureAudio.save":
      case "lectureAudio.playback":
      case "lectureAudio.delete":
        return this.unavailable("Lecture audio");
      case "data.export":
      case "data.wipeAll":
        return this.unavailable("Managing saved data");
      case "course.update": {
        const c = this.semester.courses.find((x) => x.id === p.id);
        if (!c) throw new HayzenRpcError("NotFound", "Course not found.");
        const { id: _id, ...rest } = p;
        const next = { ...c } as Record<string, unknown>;
        for (const [k, v] of Object.entries(rest)) if (v !== undefined) next[k] = v;
        this.semester = {
          ...this.semester,
          courses: this.semester.courses.map((x) => (x.id === c.id ? (next as typeof c) : x)),
        };
        this.bump();
        return next;
      }
      case "calendar.exportIcs":
        return semesterCalendarFile(this.semester, { now: new Date(), tz: this.settings.timezone });
      case "notifications.test":
        return { shown: false };
      case "chat.thread.rename":
      case "chat.thread.pin":
        throw new HayzenRpcError("NotFound", "The offline preview doesn't keep threads.");
    }
  }

  stream<M extends StreamMethodName>(
    method: M,
    _input: RpcInput<M>,
    handlers: StreamHandlers<M>,
  ): () => void {
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      handlers.onError?.(
        new HayzenRpcError(
          "Unavailable",
          `${method === "chat.send" ? "Ask Hayzen" : method} needs the Hayzen desktop app. This is an offline preview.`,
        ),
      );
    });
    return () => {
      cancelled = true;
    };
  }

  subscribe<M extends StreamMethodName>(
    method: M,
    input: RpcInput<M>,
    onEvent: (event: RpcOutput<M>) => void,
  ): () => void {
    if (method === "annotations.subscribe") {
      return this.study.subscribe(
        input as RpcInput<"annotations.subscribe">,
        onEvent as (e: RpcOutput<"annotations.subscribe">) => void,
      );
    }
    if (method !== "semester.subscribe") return () => undefined;
    const l = onEvent as (e: RpcOutput<"semester.subscribe">) => void;
    this.revisionListeners.add(l);
    return () => this.revisionListeners.delete(l);
  }
}

function readStorage(key: string): string | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string): void {
  try {
    if (typeof localStorage !== "undefined") localStorage.setItem(key, value);
  } catch {
    // storage unavailable: the preview simply forgets on reload
  }
}
