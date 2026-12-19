import { z } from "zod";
import {
  HayzenRpcError,
  type Announcement,
  type Assessment,
  type Connection,
  type ConnectionProvider,
  type Course,
  type CourseMaterial,
  type DueAt,
  type Source,
  type SyncProgressEvent,
  type UniversityId,
} from "@hayzen/contracts";
import {
  createCompletionLookup,
  extractCompanionShellInfo,
  extractRegisteredCourseCodes,
  selectCurrentTermCourseGroups,
  finalizeInterruptedConnection,
  getUniversity,
  lmsName,
  getLocalParts,
  auditEntryUrl,
  isBannerSessionExpired,
  isPeopleSoftSessionExpired,
  sisEntryUrl,
  KeyedLock,
  mapWithConcurrency,
  markConnectionSyncing,
  MAX_ANNOUNCEMENTS_PER_COURSE,
  parseBrightspaceInstructors,
  parseBrightspaceMyItems,
  parseBrightspaceUpdates,
  sameOriginNextPath,
  transitionConnection,
  type CompletionLookup,
  type LmsCompletion,
} from "@hayzen/core";
import type { BrightspaceBridge, ProposeChangeInput, SemesterStore } from "../interfaces.js";
import { syncMoodleLms } from "../connectors/moodle-sync.js";
import { syncCanvasLms } from "../connectors/canvas-sync.js";
import { incomingCourseTerm, singleAcademicTerm } from "../db/term-archive.js";
import { parseBrightspaceContentToc } from "../materials/service.js";
import {
  enrollmentToCourse,
  parseBrightspaceEnrollments,
  parseBrightspaceGradebook,
  parseCourseBrightspacePayload,
} from "./parser.js";

/** Local wall-clock due ("2026-10-15 23:59", or the date alone when no time is known), so a same-day time move still counts as a change. */
function dueDisplay(due: DueAt | undefined): string {
  if (!due) return "";
  if (!due.dateOnly && due.instant && Number.isFinite(Date.parse(due.instant))) {
    const local = getLocalParts(new Date(due.instant), due.tz);
    return `${local.date} ${local.time}`;
  }
  return due.date ?? due.instant ?? "";
}

class SsoReauthRequiredError extends Error {
  constructor() {
    super("Brightspace session expired — please sign in again.");
    this.name = "SsoReauthRequiredError";
  }
}

const ALLOWED_D2L_PATH = /^\/d2l\/api\/(?:versions\/|(?:lp|le)\/\d+\.\d+\/)/;
/** Request floor per sync; raised once the shells are known (see `requestLimit` in syncNow). */
const REQUEST_LIMIT = 160;
const SHELL_PATHS = 8;
const MY_ITEMS_PAGES = 6;

export interface BrightspaceService {
  readonly status: () => Promise<Connection>;
  /** Fast, zero-window cookie check to transition stale `connected` rows to `needs_reauth` when cookies are gone. */
  readonly reconcileSessionState: (universityId?: UniversityId) => Promise<void>;
  readonly connect: (
    universityId?: UniversityId,
    platform?: ConnectionProvider,
  ) => Promise<Connection>;
  readonly syncNow: (
    universityId?: UniversityId,
    signal?: AbortSignal,
  ) => Promise<{ connection: Connection; coursesSynced: number; changesProposed: number }>;
  readonly disconnect: () => Promise<Connection>;
  readonly subscribeProgress: (listener: (event: SyncProgressEvent) => void) => () => void;
  readonly emitProgress: (event: SyncProgressEvent) => void;
  /** Serializes multi-platform sync/connect operations and suppresses cookie reconciliation while active. */
  readonly runExclusiveOperation?: <T>(fn: () => Promise<T>) => Promise<T>;
}

export function createBrightspaceService(deps: {
  readonly store: SemesterStore;
  readonly bridge: BrightspaceBridge | null;
}): BrightspaceService {
  const lock = new KeyedLock();
  const progressListeners = new Set<(event: SyncProgressEvent) => void>();
  const versionsCache = new Map<UniversityId, { lp: string; le: string; at: number }>();
  const VERSIONS_TTL_MS = 60 * 60 * 1000;
  let activeOperations = 0;

  const emit = (event: SyncProgressEvent) => {
    for (const fn of progressListeners) {
      try {
        fn(event);
      } catch {
        // Ignore subscriber error
      }
    }
  };

  const resolveUniversity = async (requested?: UniversityId): Promise<UniversityId> => {
    if (requested) return requested;
    const settings = await deps.store.getSettings();
    return settings.universityId;
  };

  const reconcileSessionState = async (requestedUniversity?: UniversityId): Promise<void> => {
    if (!deps.bridge?.hasSessionCookies || activeOperations > 0) return;
    const universityId = await resolveUniversity(requestedUniversity);
    const sem = await deps.store.getSemester();
    const stale = sem.connections.filter(
      (conn) =>
        conn.universityId === universityId &&
        (conn.state === "connected" ||
          conn.state === "syncing" ||
          conn.state === "waiting_for_signin"),
    );
    if (stale.length === 0) return;

    const hasCookies = await deps.bridge.hasSessionCookies(universityId).catch(() => true);
    if (hasCookies) return;

    const now = new Date().toISOString();
    const uni = getUniversity(universityId);
    for (const conn of stale) {
      await deps.store.saveConnection(
        transitionConnection(conn, conn.provider, universityId, {
          kind: "needs_reauth",
          attemptAt: now,
          error: `Sign in to ${uni.shortName} to sync.`,
        })!,
      );
    }
  };

  return {
    reconcileSessionState,

    async status() {
      await reconcileSessionState().catch(() => undefined);
      return deps.store.getConnection();
    },

    subscribeProgress(listener) {
      progressListeners.add(listener);
      return () => {
        progressListeners.delete(listener);
      };
    },

    emitProgress: emit,

    async runExclusiveOperation<T>(fn: () => Promise<T>): Promise<T> {
      return lock.run("university-sync", async () => {
        activeOperations += 1;
        try {
          return await fn();
        } finally {
          activeOperations = Math.max(0, activeOperations - 1);
        }
      });
    },

    async connect(requestedUniversity, requestedPlatform) {
      return lock.run("university-sync", async () => {
        if (!deps.bridge) {
          throw new HayzenRpcError(
            "Unavailable",
            "The embedded university browser is available in the Hayzen Desktop app.",
          );
        }
        const universityId = await resolveUniversity(requestedUniversity);
        await deps.store.updateSettings({ universityId });
        const uni = getUniversity(universityId);
        const targetPlatform: ConnectionProvider = requestedPlatform ?? "brightspace";
        if (targetPlatform === "google_classroom") {
          throw new HayzenRpcError(
            "Invalid",
            "Google Classroom connects through classroom.connect, not the school sign-in window.",
          );
        }
        if (targetPlatform === "brightspace" && !uni.lms) {
          throw new HayzenRpcError(
            "Invalid",
            `${uni.name} has no school LMS to sign in to. Connect Google Classroom instead.`,
          );
        }

        const prevSemester = await deps.store.getSemester();
        const prevByProvider = new Map(
          prevSemester.connections
            .filter((c) => c.universityId === universityId)
            .map((c) => [c.provider, c]),
        );
        const prevTarget = prevByProvider.get(targetPlatform);

        const waiting: Connection = {
          provider: targetPlatform,
          universityId,
          state: "waiting_for_signin",
          ...(prevTarget?.lastSuccessAt ? { lastSuccessAt: prevTarget.lastSuccessAt } : {}),
          lastAttemptAt: new Date().toISOString(),
          courseCount: prevTarget?.courseCount ?? 0,
        };
        await deps.store.saveConnection(waiting);

        activeOperations += 1;
        try {
          await deps.bridge.openSignInWindow(universityId, targetPlatform);
          const now = new Date().toISOString();

          // 1. Verify Brightspace session in the shared cookie jar
          const prevBs = prevByProvider.get("brightspace");
          const bsSignedIn = await deps.bridge.checkSession(universityId);
          let bsConn: Connection;
          if (bsSignedIn) {
            bsConn = transitionConnection(prevBs, "brightspace", universityId, {
              kind: "connected",
              syncedAt: now,
              courseCount: prevBs?.courseCount ?? 0,
            })!;
          } else if (targetPlatform === "brightspace") {
            bsConn = {
              provider: "brightspace",
              universityId,
              state: "disconnected",
              ...(prevBs?.lastSuccessAt ? { lastSuccessAt: prevBs.lastSuccessAt } : {}),
              lastAttemptAt: now,
              courseCount: prevBs?.courseCount ?? 0,
            };
          } else {
            bsConn = transitionConnection(prevBs, "brightspace", universityId, {
              kind: "needs_reauth",
              attemptAt: now,
              error: `${lmsName(uni)} session still needs sign-in.`,
            })!;
          }
          bsConn = await deps.store.saveConnection(bsConn);

          let sisConn: Connection | undefined = prevByProvider.get("banner_sis");
          let auditConn: Connection | undefined = prevByProvider.get("uachieve_audit");

          // 2. Silently establish SIS and Degree Audit sessions using the same SSO cookie jar
          //    before reporting connected, so one sign-in covers every platform.
          const shouldWarmPortals =
            Boolean(deps.bridge.fetchPortalPage) &&
            (bsSignedIn || targetPlatform !== "brightspace");
          if (shouldWarmPortals && deps.bridge.fetchPortalPage) {
            try {
              if (uni.sis) {
                const sis = uni.sis;
                const prevSis = prevByProvider.get("banner_sis");
                const isPeopleSoft = sis.driver === "peoplesoft_cs";
                const sessionExpired = isPeopleSoft
                  ? isPeopleSoftSessionExpired
                  : isBannerSessionExpired;
                const path = isPeopleSoft
                  ? `${sis.componentBase}${sis.studentCenter}`
                  : `${sis.basePath.replace(/\/$/, "")}/${(sis.detailScheduleProc ?? "bwskfshd.P_CrseSchdDetl").replace(/^\//, "")}`;
                try {
                  const res = await deps.bridge.fetchPortalPage(universityId, {
                    entryUrl: sisEntryUrl(uni)!,
                    expectedOrigin: sis.origin,
                    path,
                    method: "GET",
                    // Banner only: a stale SESSID would bounce through p_idm_logout. PeopleSoft re-enters cleanly.
                    clearOriginCookiesBeforeEntry: !isPeopleSoft,
                  });
                  if (!res.redirectedToSso && res.status === 200 && !sessionExpired(res.html)) {
                    sisConn = await deps.store.saveConnection(
                      transitionConnection(prevSis, "banner_sis", universityId, {
                        kind: "connected",
                        syncedAt: now,
                        courseCount: prevSis?.courseCount ?? 0,
                      })!,
                    );
                  } else if (
                    res.redirectedToSso ||
                    res.status === 401 ||
                    sessionExpired(res.html)
                  ) {
                    sisConn = await deps.store.saveConnection(
                      transitionConnection(prevSis, "banner_sis", universityId, {
                        kind: "needs_reauth",
                        attemptAt: now,
                        error: `Could not auto-authenticate ${uni.portalName}. Sign in again to refresh SSO.`,
                      })!,
                    );
                  } else {
                    sisConn = await deps.store.saveConnection(
                      transitionConnection(prevSis, "banner_sis", universityId, {
                        kind: "error",
                        attemptAt: now,
                        error: `${uni.portalName} returned HTTP ${res.status}.`,
                      })!,
                    );
                  }
                } catch (err) {
                  sisConn = await deps.store.saveConnection(
                    transitionConnection(prevSis, "banner_sis", universityId, {
                      kind: "error",
                      attemptAt: now,
                      error:
                        err instanceof Error
                          ? err.message
                          : `Failed to establish ${uni.portalName} session.`,
                    })!,
                  );
                }
              }

              if (uni.audit) {
                const audit = uni.audit;
                const prevAudit = prevByProvider.get("uachieve_audit");
                const auditUrl = auditEntryUrl(uni)!;
                try {
                  const res = await deps.bridge.fetchPortalPage(universityId, {
                    entryUrl: auditUrl,
                    expectedOrigin: audit.origin,
                    path: auditUrl.slice(audit.origin.length),
                    method: "GET",
                  });
                  const samlBounce =
                    /name\s*=\s*["'](?:SAMLRequest|SAMLResponse|wresult)["']/i.test(
                      res.html.slice(0, 4000),
                    ) ||
                    (audit.driver === "peoplesoft_cs" && isPeopleSoftSessionExpired(res.html));
                  if (!res.redirectedToSso && !samlBounce && res.status === 200) {
                    auditConn = await deps.store.saveConnection(
                      transitionConnection(prevAudit, "uachieve_audit", universityId, {
                        kind: "connected",
                        syncedAt: now,
                        courseCount: prevAudit?.courseCount ?? 0,
                      })!,
                    );
                  } else if (res.redirectedToSso || samlBounce || res.status === 401) {
                    auditConn = await deps.store.saveConnection(
                      transitionConnection(prevAudit, "uachieve_audit", universityId, {
                        kind: "needs_reauth",
                        attemptAt: now,
                        error:
                          "Could not auto-authenticate degree audit. Sign in again to refresh SSO.",
                      })!,
                    );
                  } else {
                    auditConn = await deps.store.saveConnection(
                      transitionConnection(prevAudit, "uachieve_audit", universityId, {
                        kind: "error",
                        attemptAt: now,
                        error: `Degree audit returned HTTP ${res.status}.`,
                      })!,
                    );
                  }
                } catch (err) {
                  auditConn = await deps.store.saveConnection(
                    transitionConnection(prevAudit, "uachieve_audit", universityId, {
                      kind: "error",
                      attemptAt: now,
                      error:
                        err instanceof Error
                          ? err.message
                          : "Failed to establish degree audit session.",
                    })!,
                  );
                }
              }
            } finally {
              await deps.bridge.endSync?.().catch(() => undefined);
            }
          }

          if (targetPlatform === "banner_sis" && sisConn) return sisConn;
          if (targetPlatform === "uachieve_audit" && auditConn) return auditConn;
          return bsConn;
        } finally {
          activeOperations = Math.max(0, activeOperations - 1);
          const latest = await deps.store.getSemester().catch(() => null);
          if (latest) {
            const stuck = latest.connections.find(
              (c) => c.provider === targetPlatform && c.state === "waiting_for_signin",
            );
            if (stuck) {
              await deps.store
                .saveConnection(
                  finalizeInterruptedConnection(
                    stuck,
                    new Date().toISOString(),
                    "Sign-in was interrupted.",
                  ),
                )
                .catch(() => undefined);
            }
          }
        }
      });
    },

    async syncNow(requestedUniversity, signal) {
      return lock.run("brightspace-sync", async () => {
        if (!deps.bridge) {
          throw new HayzenRpcError(
            "Unavailable",
            "The embedded university browser is available in the Hayzen Desktop app.",
          );
        }
        const universityId = await resolveUniversity(requestedUniversity);
        const settings = await deps.store.getSettings();
        const uni = getUniversity(universityId);
        const previous = await deps.store.getConnection();
        const prevConn = previous.universityId === universityId ? previous : undefined;
        const attemptAt = new Date().toISOString();

        await deps.store.saveConnection(
          markConnectionSyncing(prevConn, "brightspace", universityId, attemptAt),
        );
        activeOperations += 1;
        emit({
          platform: "brightspace",
          phase: "connecting",
          message: `Checking ${lmsName(uni)} session…`,
          done: 0,
          total: 1,
        });

        let requestCount = 0;
        let requestLimit = REQUEST_LIMIT;
        const MIN_D2L_SPACING_MS = 50;
        let nextSlotAt = 0;
        const getD2l = async (path: string, optional = false): Promise<unknown> => {
          if (signal?.aborted) throw new HayzenRpcError("Unavailable", "Sync cancelled.");
          if (!ALLOWED_D2L_PATH.test(path)) {
            throw new HayzenRpcError("Invalid", `Blocked non-D2L path: ${path}`);
          }
          if (++requestCount > requestLimit) {
            throw new HayzenRpcError("Unavailable", "Reached per-sync Brightspace request cap.");
          }
          // Polite minimum spacing so campus Brightspace never rate-limits without adding fixed sleep on top of slow RTTs.
          const nowMs = Date.now();
          const waitMs = Math.max(0, nextSlotAt - nowMs);
          nextSlotAt = Math.max(nowMs, nextSlotAt) + MIN_D2L_SPACING_MS;
          if (waitMs > 0) {
            await new Promise((r) => setTimeout(r, waitMs));
          }
          const res = await deps.bridge!.fetchJson(universityId, path, signal);
          if (res.redirectedToSso || res.status === 401 || (res.status === 200 && !res.isJson)) {
            throw new SsoReauthRequiredError();
          }
          if (optional && (res.status === 403 || res.status === 404)) {
            return null;
          }
          if (res.status !== 200) {
            throw new HayzenRpcError(
              "Unavailable",
              `Brightspace returned HTTP ${res.status} on ${path}. Previous data is preserved.`,
            );
          }
          return res.data;
        };

        try {
          await deps.bridge.beginSync?.(universityId);
          if (uni.lms?.driver === "canvas_lms" || uni.lms?.driver === "moodle_lms") {
            const saved =
              uni.lms.driver === "moodle_lms"
                ? await syncMoodleLms(uni.lms, universityId, deps.bridge, deps.store, signal)
                : await syncCanvasLms({
                    config: uni.lms,
                    universityId,
                    bridge: deps.bridge,
                    store: deps.store,
                    signal,
                    emit,
                  });
            const connection = await deps.store.getConnection();
            emit({
              platform: "brightspace",
              phase: "done",
              message: `Synced ${saved.coursesSynced} ${lmsName(uni)} courses (${saved.changesProposed} new changes).`,
              done: saved.coursesSynced,
              total: saved.coursesSynced,
            });
            return { connection, ...saved };
          }
          const cachedVer = versionsCache.get(universityId);
          let lp: string | undefined;
          let le: string | undefined;
          if (cachedVer && Date.now() - cachedVer.at < VERSIONS_TTL_MS) {
            lp = cachedVer.lp;
            le = cachedVer.le;
          } else {
            const versionsRaw = await getD2l("/d2l/api/versions/");
            const versions = z
              .array(
                z.object({
                  ProductCode: z.string(),
                  LatestVersion: z.string().regex(/^\d+\.\d+$/),
                }),
              )
              .parse(versionsRaw);
            lp = versions.find((v) => v.ProductCode === "lp")?.LatestVersion;
            le = versions.find((v) => v.ProductCode === "le")?.LatestVersion;
            if (lp && le) {
              versionsCache.set(universityId, { lp, le, at: Date.now() });
            }
          }
          if (!lp || !le) {
            throw new HayzenRpcError("Unavailable", "Brightspace API versions unavailable.");
          }

          emit({
            platform: "brightspace",
            phase: "discovering",
            message: "Discovering enrolled courses…",
            done: 0,
            total: 1,
          });
          const allEnrollments = [];
          let bookmark = "";
          const seenBookmarks = new Set<string>();
          for (let page = 0; page < 8; page++) {
            const raw = await getD2l(
              `/d2l/api/lp/${lp}/enrollments/myenrollments/?orgUnitTypeId=3${
                bookmark ? `&bookmark=${encodeURIComponent(bookmark)}` : ""
              }`,
            );
            const parsed = parseBrightspaceEnrollments(raw);
            allEnrollments.push(...parsed.enrollments);
            if (!parsed.hasMore || !parsed.bookmark || seenBookmarks.has(parsed.bookmark)) break;
            seenBookmarks.add(parsed.bookmark);
            bookmark = parsed.bookmark;
          }

          const existingSemester = await deps.store.getSemester();
          const isRealDb = existingSemester.origin === "real";
          const syncNowDate = new Date();
          const registeredCourseCodes = isRealDb
            ? extractRegisteredCourseCodes({
                meetings: existingSemester.meetings,
                exams: existingSemester.exams,
                now: syncNowDate,
                tz: settings.timezone,
              })
            : new Set<string>();
          const courseGroups = selectCurrentTermCourseGroups(allEnrollments, {
            now: syncNowDate,
            timezone: settings.timezone,
            registeredCourseCodes,
          });
          const courses: Course[] = courseGroups.map((g, idx) =>
            enrollmentToCourse(g.primary, idx, universityId),
          );
          // Never carry a prior attempt's user-approved due date into a new term
          // just because a provider happens to reuse its assessment ID.
          const priorTerm =
            singleAcademicTerm(existingSemester.termLabel)?.label ??
            incomingCourseTerm(existingSemester.courses);
          const nextTerm = incomingCourseTerm(courses);
          const existingById =
            isRealDb && (!priorTerm || !nextTerm || priorTerm === nextTerm)
              ? new Map(existingSemester.assessments.map((a) => [a.id, a]))
              : new Map<string, Assessment>();
          const allAssessments: Assessment[] = [];
          const allAnnouncements: Announcement[] = [];
          const allSources: Source[] = [];
          const allMaterials: CourseMaterial[] = [];
          const proposedChanges: ProposeChangeInput[] = [];
          const retiredAssessments: Array<{ id: Assessment["id"]; into: Assessment["id"] }> = [];
          const observedAt = new Date().toISOString();

          // One "Work To Do" read covers every shell: it says which dropboxes and quizzes the
          // student already completed, so Hayzen never asks them to mark work submitted by hand.
          const shellOrgIds = courseGroups.flatMap((g) => [
            g.primary.orgId,
            ...g.companions.map((c) => c.orgId),
          ]);
          // Companion lab/tutorial shells are not capped, so a fixed cap made a full timetable fail every
          // sync. Budget exactly what the reads below can use; runaway paging is still bounded.
          requestLimit = Math.max(
            REQUEST_LIMIT,
            requestCount +
              Math.ceil(shellOrgIds.length / 20) * MY_ITEMS_PAGES +
              shellOrgIds.length * SHELL_PATHS +
              courseGroups.length * Math.min(3, uni.lms?.instructorRoleIds?.length ?? 0),
          );
          let completions: CompletionLookup | undefined;
          try {
            const isoSecond = (ms: number) =>
              new Date(ms).toISOString().replace(/\.\d{3}Z$/, ".000Z");
            const windowStart = isoSecond(syncNowDate.getTime() - 240 * 86_400_000);
            const windowEnd = isoSecond(syncNowDate.getTime() + 240 * 86_400_000);
            const found: LmsCompletion[] = [];
            for (let at = 0; at < shellOrgIds.length; at += 20) {
              const csv = shellOrgIds.slice(at, at + 20).join(",");
              let path: string | null =
                `/d2l/api/le/${le}/content/myItems/?orgUnitIdsCSV=${encodeURIComponent(csv)}` +
                `&startDateTime=${encodeURIComponent(windowStart)}&endDateTime=${encodeURIComponent(windowEnd)}`;
              for (let page = 0; path && page < MY_ITEMS_PAGES; page++) {
                const raw = await getD2l(path, true);
                if (!raw) break;
                const parsed = parseBrightspaceMyItems(raw);
                found.push(...parsed.items);
                path = parsed.next
                  ? sameOriginNextPath(parsed.next, uni.brightspaceOrigin ?? "")
                  : null;
              }
            }
            completions = createCompletionLookup(found);
          } catch (err) {
            // Completion is a bonus: without it items fall back to date-based status and manual marking.
            if (err instanceof SsoReauthRequiredError || signal?.aborted) throw err;
          }

          const instructorRoleIds = (uni.lms?.instructorRoleIds ?? []).slice(0, 3);
          const fetchShellPayload = async (
            targetCourse: Course,
            shellOrgId: string,
            includeInstructors = false,
          ) => {
            const basePaths = [
              `/d2l/api/le/${le}/${shellOrgId}/news/`,
              `/d2l/api/le/${le}/${shellOrgId}/dropbox/folders/`,
              `/d2l/api/le/${le}/${shellOrgId}/quizzes/`,
              `/d2l/api/le/${le}/${shellOrgId}/grades/values/myGradeValues/`,
              `/d2l/api/le/${le}/${shellOrgId}/grades/setup/`,
              `/d2l/api/le/${le}/${shellOrgId}/grades/categories/`,
              `/d2l/api/le/${le}/${shellOrgId}/content/toc`,
              `/d2l/api/le/${le}/${shellOrgId}/updates/myUpdates`,
            ];
            const rolePaths = includeInstructors
              ? instructorRoleIds.map(
                  (roleId) => `/d2l/api/le/${le}/${shellOrgId}/classlist/paged/?roleId=${roleId}`,
                )
              : [];
            const responses = await mapWithConcurrency([...basePaths, ...rolePaths], 2, (path) =>
              getD2l(path, true).catch((err) => {
                if (err instanceof SsoReauthRequiredError || signal?.aborted) throw err;
                // Instructor classlist lookups are best-effort; rethrow only on non-classlist errors
                if (path.includes("/classlist/")) return null;
                throw err;
              }),
            );
            const [
              announcementsRaw,
              assignmentsRaw,
              quizzesRaw,
              gradesRaw,
              gradeSetup,
              gradeCats,
              contentTocRaw,
              updatesRaw,
            ] = responses;
            let staff: { instructor?: string; email?: string } = {};
            if (includeInstructors && instructorRoleIds.length > 0) {
              const rows: unknown[] = [];
              for (const raw of responses.slice(basePaths.length)) {
                const list = (raw as { Objects?: unknown } | null)?.Objects;
                if (Array.isArray(list)) rows.push(...list);
              }
              staff = parseBrightspaceInstructors(rows, instructorRoleIds);
            }
            if (contentTocRaw) {
              const tocMaterials = parseBrightspaceContentToc(
                contentTocRaw,
                targetCourse.id,
                shellOrgId,
                observedAt,
                uni.brightspaceOrigin ?? "",
              );
              allMaterials.push(...tocMaterials);
            }
            const gradebook = parseBrightspaceGradebook(gradeSetup, gradeCats);
            // Pass a cloned course scoped to shellOrgId so companion lab/tutorial shells
            // never collide with parent source IDs or mutate the parent course's grading rules.
            const shellCourse: Course = { ...targetCourse, brightspaceOrgId: shellOrgId };
            const updates = parseBrightspaceUpdates(updatesRaw);
            const parsedShell = parseCourseBrightspacePayload({
              course: shellCourse,
              universityId,
              timezone: settings.timezone,
              observedAt,
              announcementsRaw,
              assignmentsRaw,
              quizzesRaw,
              gradesRaw,
              gradebook,
              ...(completions ? { completions } : {}),
            });
            return { ...parsedShell, updates, staff };
          };

          for (let i = 0; i < courses.length; i++) {
            const course = courses[i]!;
            const group = courseGroups[i]!;
            const orgId = course.brightspaceOrgId!;
            emit({
              platform: "brightspace",
              phase: "fetching",
              message:
                group.companions.length > 0
                  ? `Reading ${course.code} (+ lab/tutorial)…`
                  : `Reading ${course.code}…`,
              done: i,
              total: courses.length,
            });

            const parsed = await fetchShellPayload(course, orgId, true);
            const staff = parsed.staff;
            let unreadFeedback = parsed.updates?.unreadFeedback ?? 0;
            let unreadDiscussions = parsed.updates?.unreadDiscussions ?? 0;
            let unattemptedQuizzes = parsed.updates?.unattemptedQuizzes ?? 0;
            courses[i] = {
              ...course,
              ...(parsed.grading ? { grading: parsed.grading } : {}),
              ...(staff.instructor ? { instructor: staff.instructor } : {}),
              ...(staff.email ? { email: staff.email } : {}),
            };
            allSources.push(...parsed.sources);
            retiredAssessments.push(...parsed.absorbed);
            const courseAnnouncements: Announcement[] = [...parsed.announcements];
            const seenAnnSignatures = new Set(
              courseAnnouncements.map((a) => `${a.title.trim().toLowerCase()}|${a.postedAt}`),
            );
            const courseAssessments: Assessment[] = [...parsed.assessments];
            const primaryTitles = new Set(
              courseAssessments.map((a) => a.title.trim().toLowerCase()),
            );
            const primaryWeightSum = courseAssessments.reduce((sum, a) => sum + (a.weight ?? 0), 0);

            // Merge companion Lab/Tutorial Brightspace shells (e.g. SYSC2310L4E) cleanly under the parent course
            for (const comp of group.companions) {
              const compInfo =
                extractCompanionShellInfo(comp.rawName ?? comp.name) ??
                extractCompanionShellInfo(comp.rawCode ?? comp.code);
              const compLabel = compInfo ? `${compInfo.kind} ${compInfo.section}` : comp.code;
              emit({
                platform: "brightspace",
                phase: "fetching",
                message: `Reading ${course.code} (${compLabel})…`,
                done: i,
                total: courses.length,
              });
              const compParsed = await fetchShellPayload(course, comp.orgId);
              unreadFeedback += compParsed.updates?.unreadFeedback ?? 0;
              unreadDiscussions += compParsed.updates?.unreadDiscussions ?? 0;
              unattemptedQuizzes += compParsed.updates?.unattemptedQuizzes ?? 0;
              allSources.push(...compParsed.sources);
              for (const r of compParsed.absorbed) {
                retiredAssessments.push({
                  id: `${r.id}_c${comp.orgId}` as Assessment["id"],
                  into: `${r.into}_c${comp.orgId}` as Assessment["id"],
                });
              }
              for (const ann of compParsed.announcements) {
                const sig = `${ann.title.trim().toLowerCase()}|${ann.postedAt}`;
                if (seenAnnSignatures.has(sig)) continue;
                seenAnnSignatures.add(sig);
                courseAnnouncements.push(ann);
              }
              const compWeightSum = compParsed.assessments.reduce(
                (sum, a) => sum + (a.weight ?? 0),
                0,
              );
              // Only preserve companion weights if combining with parent does not inflate total weight past 105%
              const preserveWeights = primaryWeightSum + compWeightSum <= 105;
              for (const a of compParsed.assessments) {
                if (primaryTitles.has(a.title.trim().toLowerCase())) continue;
                primaryTitles.add(a.title.trim().toLowerCase());
                const noteSuffix = `From ${compLabel}`;
                courseAssessments.push({
                  ...a,
                  id: `${a.id}_c${comp.orgId}` as Assessment["id"],
                  weight: preserveWeights ? a.weight : null,
                  notes: a.notes ? `${a.notes} · ${noteSuffix}` : noteSuffix,
                });
              }
            }

            courseAnnouncements.sort((a, b) => Date.parse(b.postedAt) - Date.parse(a.postedAt));
            allAnnouncements.push(...courseAnnouncements.slice(0, MAX_ANNOUNCEMENTS_PER_COURSE));

            if (parsed.updates || group.companions.length > 0) {
              courses[i] = {
                ...courses[i]!,
                lmsUpdates: { unreadFeedback, unreadDiscussions, unattemptedQuizzes, observedAt },
              };
            }

            // Reconcile against existing assessments: propose Inbox changes instead of silently overwriting dates/weights
            for (const fresh of courseAssessments) {
              const prev = existingById.get(fresh.id);
              if (prev) {
                const prevDueDate = dueDisplay(prev.due);
                const freshDueDate = dueDisplay(fresh.due);
                if (prevDueDate && freshDueDate && prevDueDate !== freshDueDate) {
                  proposedChanges.push({
                    courseId: course.id,
                    entityType: "assessment",
                    entityId: prev.id,
                    entityTitle: prev.title,
                    field: "due",
                    oldValue: prev.due,
                    newValue: fresh.due,
                    oldDisplay: prevDueDate,
                    newDisplay: freshDueDate,
                    reason: `Brightspace updated the due date for ${prev.title}.`,
                    proposedBy: "brightspace_sync",
                    sourceIds: fresh.sourceIds,
                  });
                  // Keep previous due date until the student approves in Inbox!
                  allAssessments.push({
                    ...fresh,
                    ...(prev.due ? { due: prev.due } : {}),
                  });
                  continue;
                }
              }
              allAssessments.push(fresh);
            }
          }

          emit({
            platform: "brightspace",
            phase: "reconciling",
            message: "Saving organized semester…",
            done: courses.length,
            total: courses.length,
          });

          const saved = await deps.store.applyBrightspaceSync({
            universityId,
            courses,
            assessments: allAssessments,
            announcements: allAnnouncements,
            sources: allSources,
            materials: allMaterials,
            proposedChanges,
            retiredAssessments,
            syncedAt: observedAt,
          });

          const connection = await deps.store.getConnection();
          emit({
            platform: "brightspace",
            phase: "done",
            message: `Synced ${saved.coursesSynced} courses (${saved.changesProposed} new changes).`,
            done: courses.length,
            total: courses.length,
          });
          return {
            connection,
            coursesSynced: saved.coursesSynced,
            changesProposed: saved.changesProposed,
          };
        } catch (err) {
          if (
            err instanceof SsoReauthRequiredError ||
            (err instanceof HayzenRpcError && err.code === "Unauthorized")
          ) {
            const reauthConn = transitionConnection(prevConn, "brightspace", universityId, {
              kind: "needs_reauth",
              attemptAt,
              error: err.message,
            })!;
            await deps.store.saveConnection(reauthConn);
            emit({
              platform: "brightspace",
              phase: "needs_reauth",
              message: err.message,
              done: 0,
              total: 1,
            });
            throw new HayzenRpcError("Unauthorized", err.message);
          }
          const msg = err instanceof Error ? err.message : `${lmsName(uni)} sync failed.`;
          await deps.store.saveConnection(
            transitionConnection(prevConn, "brightspace", universityId, {
              kind: "error",
              attemptAt,
              error: msg,
            })!,
          );
          emit({ platform: "brightspace", phase: "error", message: msg, done: 0, total: 1 });
          throw err;
        } finally {
          activeOperations = Math.max(0, activeOperations - 1);
          await deps.bridge.endSync?.().catch(() => undefined);
          const current = await deps.store.getConnection().catch(() => null);
          if (current && current.state === "syncing") {
            await deps.store
              .saveConnection(
                finalizeInterruptedConnection(
                  current,
                  new Date().toISOString(),
                  signal?.aborted
                    ? `${lmsName(uni)} sync cancelled.`
                    : `${lmsName(uni)} sync did not complete.`,
                ),
              )
              .catch(() => undefined);
          }
        }
      });
    },

    async disconnect() {
      return lock.run("university-sync", async () => {
        const prev = await deps.store.getConnection();
        const sem = await deps.store.getSemester();
        if (deps.bridge) {
          await deps.bridge.clearSession(prev.universityId);
        }
        for (const conn of sem.connections) {
          // Google Classroom has its own Google sign-in; disconnecting the school leaves it linked.
          if (conn.provider !== "brightspace" && conn.provider !== "google_classroom") {
            await deps.store.saveConnection({
              provider: conn.provider,
              universityId: prev.universityId,
              state: "disconnected",
              courseCount: 0,
            });
          }
        }
        return deps.store.saveConnection({
          provider: "brightspace",
          universityId: prev.universityId,
          state: "disconnected",
          courseCount: 0,
        });
      });
    },
  };
}
