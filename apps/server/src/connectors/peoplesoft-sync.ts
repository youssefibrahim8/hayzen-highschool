import {
  HayzenRpcError,
  type ClassMeeting,
  type Connection,
  type CourseId,
  type ExamEvent,
  type Source,
  type SourceId,
  type StudentProfile,
  type SyncProgressEvent,
  type UniversityId,
} from "@hayzen/contracts";
import {
  buildPeopleSoftPostback,
  computeCgpaSummary,
  findPeopleSoftAction,
  isPeopleSoftNotAuthorized,
  isPeopleSoftSessionExpired,
  isSsoLogoutUrl,
  parsePeopleSoftAcademicRequirements,
  parsePeopleSoftClassSchedule,
  parsePeopleSoftCourseHistory,
  parsePeopleSoftExamSchedule,
  parsePeopleSoftForm,
  parsePeopleSoftStudentCenterHolds,
  parsePeopleSoftTermOptions,
  rankPeopleSoftTerms,
  transitionConnection,
  type PeopleSoftAdvisementDriverConfig,
  type PeopleSoftCsDriverConfig,
  type PeopleSoftTermOption,
  type UniversityProfile,
} from "@hayzen/core";
import type { BrightspaceBridge, PortalFetchResult, SemesterStore } from "../interfaces.js";

/**
 * Oracle PeopleSoft Campus Solutions sync (uOttawa uoCampus), the PeopleSoft counterpart of the
 * Banner phase in `university-sync.ts`. It reuses the SIS (`banner_sis`) and degree-audit
 * (`uachieve_audit`) connection rows, which the UI labels "SIS Portal" and "Degree Audit".
 *
 * PeopleSoft keeps page state on the server (ICStateNum), so every request runs strictly in
 * sequence: GET a component, then post its own form back. Term grids are re-opened with a fresh
 * GET before each new postback.
 */

export interface PeopleSoftSyncContext {
  readonly store: SemesterStore;
  readonly fetchPortalPage: NonNullable<BrightspaceBridge["fetchPortalPage"]>;
  readonly universityId: UniversityId;
  readonly uni: UniversityProfile;
  readonly syncedAt: string;
  readonly emit: (event: SyncProgressEvent) => void;
  readonly signal?: AbortSignal | undefined;
  readonly lookupCourseId: (code: string) => CourseId | undefined;
  readonly normCode: (code: string) => string;
}

type Origin = { readonly origin: string; readonly componentBase: string };

/** Same-origin path under `componentBase` for a component name or a form action; null when it points anywhere else. */
export function peopleSoftPath(cfg: Origin, target: string): string | null {
  const raw = target.trim();
  if (!raw || /\p{Cc}/u.test(raw) || /^(?:\/\/|\/\\|\\)/.test(raw)) return null;
  let url: URL;
  try {
    url =
      /^[a-z][a-z0-9+.-]*:/i.test(raw) || raw.startsWith("/")
        ? new URL(raw, cfg.origin)
        : new URL(`${cfg.componentBase}${raw}`, cfg.origin);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.origin !== new URL(cfg.origin).origin) return null;
  if (!url.pathname.startsWith(cfg.componentBase) || isSsoLogoutUrl(url.href)) return null;
  return `${url.pathname}${url.search}`;
}

const SIS_STEPS = 5;

class SessionLost extends Error {}

function makePortal(ctx: PeopleSoftSyncContext, cfg: Origin, entryComponent: string) {
  const entryUrl = `${cfg.origin}${cfg.componentBase}${entryComponent}`;
  return async (target: string, post?: string): Promise<PortalFetchResult> => {
    if (ctx.signal?.aborted)
      throw new HayzenRpcError("Unavailable", `${ctx.uni.portalName} sync cancelled.`);
    const path = peopleSoftPath(cfg, target);
    if (!path) throw new HayzenRpcError("Invalid", "Blocked unsafe or cross-origin portal target.");
    const res = await ctx.fetchPortalPage(
      ctx.universityId,
      {
        entryUrl,
        expectedOrigin: cfg.origin,
        path,
        method: post === undefined ? "GET" : "POST",
        ...(post === undefined ? {} : { body: post }),
      },
      ctx.signal,
    );
    if (res.redirectedToSso || res.status === 401 || isPeopleSoftSessionExpired(res.html))
      throw new SessionLost();
    return res;
  };
}

type Portal = ReturnType<typeof makePortal>;

/**
 * Opens a component that starts with a term grid and returns the page for one term. Tries the
 * ranked terms in order (at most `maxTerms`) until `accept` says the page has what we need.
 */
async function openTermPage<T>(
  portal: Portal,
  component: string,
  parse: (html: string) => T,
  accept: (parsed: T) => boolean,
  opts: { readonly preferredCode?: string | undefined; readonly maxTerms: number },
): Promise<{ parsed: T; option: PeopleSoftTermOption | null } | null> {
  const open = async (): Promise<PortalFetchResult> => {
    const res = await portal(component);
    if (res.status !== 200)
      throw new HayzenRpcError("Unavailable", `${component} returned HTTP ${res.status}.`);
    if (isPeopleSoftNotAuthorized(res.html))
      throw new HayzenRpcError("Unavailable", `${component} is not available to this account.`);
    return res;
  };
  let page = await open();
  const options = parsePeopleSoftTermOptions(page.html);
  // Students with a single term go straight to the results page.
  if (options.length === 0) {
    const parsed = parse(page.html);
    return accept(parsed) ? { parsed, option: null } : null;
  }
  const ranked = rankPeopleSoftTerms(options);
  if (opts.preferredCode) {
    const i = ranked.findIndex((o) => o.term?.code === opts.preferredCode);
    if (i > 0) ranked.unshift(...ranked.splice(i, 1));
  }
  for (const [n, option] of ranked.slice(0, opts.maxTerms).entries()) {
    if (n > 0) page = await open(); // fresh ICStateNum for the next postback
    const form = parsePeopleSoftForm(page.html);
    if (!form) return null;
    const go = findPeopleSoftAction(page.html, "SSR_PB_GO") ?? "DERIVED_SSS_SCT_SSR_PB_GO";
    const res = await portal(
      form.action ?? component,
      buildPeopleSoftPostback(form, go, { [option.radioName]: option.value }),
    );
    if (res.status !== 200 || isPeopleSoftNotAuthorized(res.html)) {
      const why = res.status === 200 ? "not authorized" : `HTTP ${res.status}`;
      throw new HayzenRpcError("Unavailable", `${component} returned ${why} for ${option.label}.`);
    }
    const parsed = parse(res.html);
    if (accept(parsed)) return { parsed, option };
  }
  return null;
}

/** Timetable, exams, transcript/CGPA and holds from PeopleSoft Student Self Service. */
export async function syncPeopleSoftSis(
  ctx: PeopleSoftSyncContext,
  sis: PeopleSoftCsDriverConfig,
  prevSis: Connection | undefined,
): Promise<{ meetingsSynced: number; examsSynced: number; transcriptCoursesSynced: number }> {
  const { uni, universityId, syncedAt, emit, store } = ctx;
  const portal = makePortal(ctx, sis, sis.studentCenter);
  const urlOf = (component: string) => `${sis.origin}${sis.componentBase}${component}`;
  const none = { meetingsSynced: 0, examsSynced: 0, transcriptCoursesSynced: 0 };
  const saveState = async (kind: "needs_reauth" | "error", error: string, done: number) => {
    await store.saveConnection(
      transitionConnection(prevSis, "banner_sis", universityId, {
        kind,
        attemptAt: syncedAt,
        error,
      })!,
    );
    emit({ platform: "banner_sis", phase: kind, message: error, done, total: SIS_STEPS });
  };

  const sources: Source[] = [];
  let meetings: ClassMeeting[] = [];
  let termLabel: string | undefined;
  let termCode: string | undefined;
  let step = 0;
  try {
    // 1. Timetable: current term first, then the next one (between terms the next one is what matters).
    emit({
      platform: "banner_sis",
      phase: "fetching",
      message: `Syncing ${uni.portalName} timetable…`,
      done: 0,
      total: SIS_STEPS,
    });
    const resolveCourseId = (code: string): CourseId =>
      ctx.lookupCourseId(code) ?? (`course_banner_${ctx.normCode(code).toLowerCase()}` as CourseId);
    const schedule = await openTermPage(
      portal,
      sis.classSchedule,
      (html) => parsePeopleSoftClassSchedule(html, resolveCourseId),
      (p) => p.courses.some((c) => c.meetings.length > 0),
      { maxTerms: 2 },
    );
    if (schedule) {
      const { courses, term } = schedule.parsed;
      meetings = courses.flatMap((c) => c.meetings);
      termLabel = term?.label ?? schedule.option?.term?.label;
      termCode = term?.code ?? schedule.option?.term?.code;
      sources.push({
        id: `src_ps_sched_${termCode ?? "cur"}` as SourceId,
        kind: "banner_schedule",
        title: `${uni.portalName} Class Schedule (${termLabel ?? "Current Term"})`,
        quote: courses
          .map(
            (c) =>
              `${c.courseCode}: ${c.meetings.map((m) => `${m.day} ${m.startTime}-${m.endTime} ${m.location ?? ""}`.trim()).join(", ")}`,
          )
          .join(" | ")
          .slice(0, 3000),
        location: `${uni.portalName} · My Class Schedule`,
        url: urlOf(sis.classSchedule),
        observedAt: syncedAt,
        authority: "official",
      });
    }

    // 2. Exams for the same term (midterms included when the university publishes them).
    step = 1;
    let exams: ExamEvent[] = [];
    if (sis.examSchedule) {
      emit({
        platform: "banner_sis",
        phase: "fetching",
        message: `Syncing official exam schedule from ${uni.portalName}…`,
        done: 1,
        total: SIS_STEPS,
      });
      const examSourceId = `src_ps_exams_${termCode ?? "cur"}` as SourceId;
      const found = await openTermPage(
        portal,
        sis.examSchedule,
        (html) =>
          parsePeopleSoftExamSchedule(html, {
            sourceId: examSourceId,
            courseIdLookup: ctx.lookupCourseId,
          }),
        (list) => list.length > 0,
        { preferredCode: termCode, maxTerms: 1 },
      );
      exams = found?.parsed ?? [];
      if (exams.length > 0) {
        sources.push({
          id: examSourceId,
          kind: "banner_exam",
          title: `${uni.portalName} Official Exam Schedule`,
          quote: exams
            .map(
              (e) =>
                `${e.courseCode} (${e.examType}): ${e.date} ${e.startTime}-${e.endTime} @ ${e.location ?? "TBA"}`,
            )
            .join(" | ")
            .slice(0, 3000),
          location: `${uni.portalName} · My Exam Schedule`,
          url: urlOf(sis.examSchedule),
          observedAt: syncedAt,
          authority: "official",
        });
      }
    }

    // 3. Transcript and CGPA from My Course History (one page, every term).
    step = 2;
    emit({
      platform: "banner_sis",
      phase: "fetching",
      message: `Syncing official grades & CGPA from ${uni.portalName}…`,
      done: 2,
      total: SIS_STEPS,
    });
    const history = await portal(sis.courseHistory);
    if (history.status !== 200 || isPeopleSoftNotAuthorized(history.html)) {
      throw new HayzenRpcError(
        "Unavailable",
        `My Course History returned ${history.status === 200 ? "not authorized" : `HTTP ${history.status}`}.`,
      );
    }
    const transcript = parsePeopleSoftCourseHistory(history.html, {
      gradePoints: uni.gradePoints,
      failingGrades: uni.failingGrades ?? ["F"],
      zeroPointGrades: uni.zeroPointGrades ?? [],
    });
    let profile: StudentProfile | undefined;
    if (transcript.length > 0) {
      const cgpa = computeCgpaSummary(transcript, universityId);
      profile = {
        registrationWindows: [],
        ...(cgpa.cumulativeGpa !== null ? { cumulativeGpa: cgpa.cumulativeGpa } : {}),
        gpaScale: cgpa.gpaScale,
        totalEarnedCredits: cgpa.totalEarnedCredits,
      };
      sources.push({
        id: "src_ps_grades" as SourceId,
        kind: "banner_grades",
        title: `${uni.portalName} Official Final Grades`,
        quote: `Cumulative GPA: ${cgpa.cumulativeGpa ?? "N/A"}/${cgpa.gpaScale} · Earned credits: ${cgpa.totalEarnedCredits} across ${transcript.length} graded courses.`,
        location: `${uni.portalName} · My Course History`,
        url: urlOf(sis.courseHistory),
        observedAt: syncedAt,
        authority: "official",
      });
    }

    // 4. Holds from the Student Center. `null` (page missing or unreadable) keeps the holds Hayzen already has.
    step = 3;
    emit({
      platform: "banner_sis",
      phase: "fetching",
      message: `Checking holds on ${uni.portalName}…`,
      done: 3,
      total: SIS_STEPS,
    });
    const center = await portal(sis.studentCenter);
    const holds = center.status === 200 ? parsePeopleSoftStudentCenterHolds(center.html) : null;

    const saved = await store.applySisSync({
      universityId,
      meetings,
      exams,
      transcript,
      holds: holds ?? [],
      holdsSynced: holds !== null,
      ...(profile ? { profile } : {}),
      sources,
      termLabel,
      syncedAt,
    });
    emit({
      platform: "banner_sis",
      phase: "done",
      message: `Synced ${saved.meetingsSynced} class meetings${termLabel ? ` (${termLabel})` : ""} and ${saved.examsSynced} exams from ${uni.portalName}.`,
      done: SIS_STEPS,
      total: SIS_STEPS,
    });
    return saved;
  } catch (err) {
    if (err instanceof SessionLost) {
      await saveState(
        "needs_reauth",
        `Could not auto-authenticate ${uni.portalName}. Sign in again to refresh SSO.`,
        step,
      );
    } else {
      await saveState(
        "error",
        err instanceof Error ? err.message : `${uni.portalName} sync failed.`,
        step,
      );
    }
    return none;
  }
}

/** Degree audit from PeopleSoft Academic Advisement ("My Academic Requirements"). */
export async function syncPeopleSoftAudit(
  ctx: PeopleSoftSyncContext,
  audit: PeopleSoftAdvisementDriverConfig,
  prevAudit: Connection | undefined,
): Promise<void> {
  const { uni, universityId, syncedAt, emit, store } = ctx;
  const portal = makePortal(ctx, audit, audit.academicRequirements);
  const save = async (
    outcome: Parameters<typeof transitionConnection>[3],
    message: string,
    phase: SyncProgressEvent["phase"],
    done: number,
  ) => {
    await store.saveConnection(
      transitionConnection(prevAudit, "uachieve_audit", universityId, outcome)!,
    );
    emit({ platform: "uachieve_audit", phase, message, done, total: 2 });
  };
  emit({
    platform: "uachieve_audit",
    phase: "connecting",
    message: `Reading academic requirements from ${uni.portalName}…`,
    done: 0,
    total: 2,
  });
  try {
    const first = await portal(audit.academicRequirements);
    if (first.status !== 200 || isPeopleSoftNotAuthorized(first.html)) {
      const msg = `Academic requirements returned ${first.status === 200 ? "no report" : `HTTP ${first.status}`}.`;
      return await save({ kind: "error", attemptAt: syncedAt, error: msg }, msg, "error", 0);
    }
    // Satisfied groups arrive collapsed without a status; "Expand All" shows every one.
    let html = first.html;
    const form = parsePeopleSoftForm(html);
    const expand = findPeopleSoftAction(html, "_EXPAND_ALL");
    if (form && expand) {
      emit({
        platform: "uachieve_audit",
        phase: "fetching",
        message: "Expanding every requirement…",
        done: 1,
        total: 2,
      });
      const expanded = await portal(
        form.action ?? audit.academicRequirements,
        buildPeopleSoftPostback(form, expand),
      );
      // A collapsed report hides the status of satisfied groups, so never save it as the audit.
      if (expanded.status !== 200 || isPeopleSoftNotAuthorized(expanded.html)) {
        throw new HayzenRpcError(
          "Unavailable",
          `Expanding academic requirements returned ${expanded.status === 200 ? "not authorized" : `HTTP ${expanded.status}`}.`,
        );
      }
      html = expanded.html;
    }
    const sourceId = "src_ps_audit" as SourceId;
    const summary = parsePeopleSoftAcademicRequirements(html, sourceId);
    if (summary.requirements.length === 0) {
      return await save(
        { kind: "connected", syncedAt, courseCount: 0 },
        "Connected to academic requirements (no report found yet).",
        "done",
        2,
      );
    }
    await store.applyAuditSync({
      universityId,
      degreeAudit: summary,
      sources: [
        {
          id: sourceId,
          kind: "uachieve_audit",
          title: `Academic Requirements (${uni.shortName})`,
          quote: `Units: ${summary.earnedCredits ?? "?"}/${summary.requiredCredits ?? "?"} · ${summary.requirements.filter((r) => r.status !== "complete").length} requirements still open.`,
          location: `${uni.portalName} · My Academic Requirements`,
          url: `${audit.origin}${audit.componentBase}${audit.academicRequirements}`,
          observedAt: syncedAt,
          authority: "official",
        },
      ],
      syncedAt,
    });
    emit({
      platform: "uachieve_audit",
      phase: "done",
      message: `Synced degree audit (${summary.requirements.length} requirements).`,
      done: 2,
      total: 2,
    });
  } catch (err) {
    if (err instanceof SessionLost) {
      const msg =
        "Could not auto-authenticate academic requirements. Sign in again to refresh SSO.";
      await save({ kind: "needs_reauth", attemptAt: syncedAt, error: msg }, msg, "needs_reauth", 0);
    } else {
      const msg = err instanceof Error ? err.message : "Degree audit sync failed.";
      await save({ kind: "error", attemptAt: syncedAt, error: msg }, msg, "error", 0);
    }
  }
}
