import {
  HayzenRpcError,
  type ClassMeeting,
  type Connection,
  type CourseId,
  type ExamEvent,
  type Source,
  type SourceId,
  type StudentHold,
  type StudentProfile,
  type SyncProgressEvent,
  type TranscriptCourse,
  type UniversityId,
} from "@hayzen/contracts";
import {
  computeCgpaSummary,
  finalizeInterruptedConnection,
  getUniversity,
  inspectBannerPageStructure,
  isBannerSessionExpired,
  isSsoLogoutUrl,
  markConnectionSyncing,
  parseBannerDetailSchedule,
  parseBannerFinalGrades,
  parseBannerHolds,
  parseBannerMetaRefresh,
  parseBannerRegStatus,
  parseBannerTermForm,
  parseBannerTermOptions,
  parseCarletonExamSchedule,
  parseUAchieveAuditHtml,
  parseUAchieveLatestAuditLink,
  rankBannerTermOptions,
  transitionConnection,
} from "@hayzen/core";
import type { BrightspaceService } from "../brightspace/sync.js";
import {
  syncPeopleSoftAudit,
  syncPeopleSoftSis,
  type PeopleSoftSyncContext,
} from "./peoplesoft-sync.js";
import type { BrightspaceBridge, SemesterStore } from "../interfaces.js";

export interface UniversitySyncResult {
  readonly connections: Connection[];
  readonly coursesSynced: number;
  readonly meetingsSynced: number;
  readonly examsSynced: number;
  readonly transcriptCoursesSynced: number;
  readonly changesProposed: number;
}

const normCode = (s: string): string => s.replace(/[^A-Za-z0-9]/g, "").toUpperCase();

/**
 * Resolves a portal path/action/href strictly within `expectedOrigin` (`https:` only),
 * rejecting protocol-relative (`//`), backslash-relative (`/\`), cross-origin hosts, and logout bounces.
 */
function resolveSameOriginPortalPath(
  expectedOrigin: string,
  baseDir: string,
  candidate: string,
): string | null {
  const trimmed = candidate.trim();
  if (!trimmed || /\p{Cc}/u.test(trimmed)) return null;
  if (/^(?:\/\/|\/\\|\\)/.test(trimmed)) return null;
  let expected: URL;
  try {
    expected = new URL(expectedOrigin);
  } catch {
    return null;
  }
  if (expected.protocol !== "https:") return null;
  const normalizedBase = baseDir.endsWith("/") ? baseDir : `${baseDir}/`;
  let resolved: URL;
  try {
    if (trimmed.startsWith("/")) {
      resolved = new URL(trimmed, expected.origin);
    } else if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
      resolved = new URL(trimmed);
    } else {
      resolved = new URL(trimmed, `${expected.origin}${normalizedBase}`);
    }
  } catch {
    return null;
  }
  if (resolved.protocol !== "https:" || resolved.origin !== expected.origin) return null;
  if (isSsoLogoutUrl(resolved.href)) return null;
  return `${resolved.pathname}${resolved.search}`;
}

/**
 * Single-SSO multi-platform orchestrator:
 * 1. Brightspace D2L (courses, live grades, assignments, quizzes, announcements)
 * 2. Ellucian Banner SSB (weekly class meetings with buildings/rooms/CRNs, official exam schedule
 *    with seat rows, official final grades & CGPA, program/standing, registration holds)
 * 3. CollegeSource uAchieve (degree audit requirements & graduation progress)
 *
 * Truthfulness guarantees:
 * - Every configured platform ends each sync in `connected` (with `lastSuccessAt`), `needs_reauth`
 *   (with `error`), or `error` (with `error`). Unconfigured platforms are untouched (`not_configured`).
 * - No platform row may remain in `syncing` after sync finishes, throws, or aborts.
 * - Brightspace errors are never silently swallowed; audit failures are always persisted.
 * - Every progress event is tagged with `platform` so the UI can bind progress to its row.
 * - All Banner requests run strictly sequentially so Banner's rotating SESSID stays valid,
 *   and `p_idm_logout` is NEVER followed so the shared university SSO cookie survives.
 */
export async function syncUniversityAll(deps: {
  readonly store: SemesterStore;
  readonly bridge: BrightspaceBridge | null;
  readonly brightspace: BrightspaceService;
  readonly universityId?: UniversityId | undefined;
  readonly onProgress?: ((event: SyncProgressEvent) => void) | undefined;
  readonly signal?: AbortSignal | undefined;
}): Promise<UniversitySyncResult> {
  const runBody = async (): Promise<UniversitySyncResult> => {
    const settings = await deps.store.getSettings();
    const universityId = deps.universityId ?? settings.universityId;
    const uni = getUniversity(universityId);
    const emit = deps.onProgress ?? (() => undefined);

    let coursesSynced = 0;
    let changesProposed = 0;
    let meetingsSynced = 0;
    let examsSynced = 0;
    let transcriptCoursesSynced = 0;
    let brightspaceError: unknown = null;

    try {
      // Phase 1: Brightspace LMS sync
      if (uni.lms) {
        try {
          const bs = await deps.brightspace.syncNow(universityId, deps.signal);
          coursesSynced = bs.coursesSynced;
          changesProposed = bs.changesProposed;
        } catch (err) {
          // Record error instead of swallowing; still attempt configured portals if not aborted
          // so every platform row gets a truthful terminal state.
          brightspaceError = err;
        }
      }

      if (!deps.bridge?.fetchPortalPage || deps.signal?.aborted) {
        if (brightspaceError) throw brightspaceError;
        const sem = await deps.store.getSemester();
        return {
          connections: sem.connections,
          coursesSynced,
          meetingsSynced,
          examsSynced,
          transcriptCoursesSynced,
          changesProposed,
        };
      }

      const syncedAt = new Date().toISOString();
      const semester = await deps.store.getSemester();
      const prevByProvider = new Map(semester.connections.map((c) => [c.provider, c]));

      // Short-circuit shared-SSO portals immediately when Brightspace just failed with Unauthorized:
      // avoids wasting 30+ seconds retrying Banner and myAudit against an already-expired SSO session.
      const sharedSsoExpired =
        Boolean(uni.ssoIdpHost) &&
        brightspaceError instanceof HayzenRpcError &&
        brightspaceError.code === "Unauthorized";
      if (sharedSsoExpired) {
        const ssoMsg = `Sign in to ${uni.shortName} to refresh SSO.`;
        if (uni.sis) {
          const prevSis = prevByProvider.get("banner_sis");
          await deps.store.saveConnection(
            transitionConnection(prevSis, "banner_sis", universityId, {
              kind: "needs_reauth",
              attemptAt: syncedAt,
              error: ssoMsg,
            })!,
          );
          emit({
            platform: "banner_sis",
            phase: "needs_reauth",
            message: ssoMsg,
            done: 0,
            total: 5,
          });
        }
        if (uni.audit) {
          const prevAudit = prevByProvider.get("uachieve_audit");
          await deps.store.saveConnection(
            transitionConnection(prevAudit, "uachieve_audit", universityId, {
              kind: "needs_reauth",
              attemptAt: syncedAt,
              error: ssoMsg,
            })!,
          );
          emit({
            platform: "uachieve_audit",
            phase: "needs_reauth",
            message: ssoMsg,
            done: 0,
            total: 2,
          });
        }
        throw brightspaceError;
      }

      const courseIdByCode = new Map<string, CourseId>();
      for (const c of semester.courses) {
        courseIdByCode.set(normCode(c.code), c.id);
      }
      const lookupCourseId = (code: string): CourseId | undefined =>
        courseIdByCode.get(normCode(code));

      const peopleSoft: PeopleSoftSyncContext = {
        store: deps.store,
        fetchPortalPage: deps.bridge.fetchPortalPage,
        universityId,
        uni,
        syncedAt,
        emit,
        signal: deps.signal,
        lookupCourseId,
        normCode,
      };

      // Phase 2 (PeopleSoft Campus Solutions, e.g. uOttawa uoCampus): same outcomes as the Banner phase below.
      if (uni.sis?.driver === "peoplesoft_cs" && !deps.signal?.aborted) {
        const prevSis = prevByProvider.get("banner_sis");
        await deps.store.saveConnection(
          markConnectionSyncing(prevSis, "banner_sis", universityId, syncedAt),
        );
        emit({
          platform: "banner_sis",
          phase: "connecting",
          message: `Connecting to ${uni.portalName} via shared SSO…`,
          done: 0,
          total: 5,
        });
        const saved = await syncPeopleSoftSis(peopleSoft, uni.sis, prevSis);
        meetingsSynced = saved.meetingsSynced;
        examsSynced = saved.examsSynced;
        transcriptCoursesSynced = saved.transcriptCoursesSynced;
      }

      // Phase 2: Ellucian Banner SSB (Timetable, Exams, Official Grades, Registration Status, Holds)
      if (uni.sis?.driver === "ellucian_banner_ssb" && !deps.signal?.aborted) {
        const sis = uni.sis;
        const prevSis = prevByProvider.get("banner_sis");
        const base = sis.basePath.replace(/\/$/, "");
        const resolvePortalPath = (rawProcOrPath: string): string => {
          const resolved = resolveSameOriginPortalPath(sis.origin, `${base}/`, rawProcOrPath);
          if (!resolved) {
            throw new HayzenRpcError("Invalid", `Blocked unsafe or cross-origin portal target.`);
          }
          return resolved;
        };
        const portal = (
          proc: string,
          opts?: { method?: "GET" | "POST"; body?: string; clearOrigin?: boolean },
        ) =>
          deps.bridge!.fetchPortalPage!(
            universityId,
            {
              entryUrl: sis.ssoEntryUrl,
              expectedOrigin: sis.origin,
              path: resolvePortalPath(proc),
              method: opts?.method ?? "GET",
              body: opts?.body,
              clearOriginCookiesBeforeEntry: opts?.clearOrigin,
            },
            deps.signal,
          );

        await deps.store.saveConnection(
          markConnectionSyncing(prevSis, "banner_sis", universityId, syncedAt),
        );
        emit({
          platform: "banner_sis",
          phase: "connecting",
          message: `Connecting to ${uni.portalName} via shared SSO…`,
          done: 0,
          total: 5,
        });

        try {
          const schedProc = sis.detailScheduleProc ?? "bwskfshd.P_CrseSchdDetl";
          const termPage = await portal(schedProc, { clearOrigin: true });
          if (deps.signal?.aborted) {
            throw new HayzenRpcError("Unavailable", `${uni.portalName} sync cancelled.`);
          }
          if (
            termPage.redirectedToSso ||
            termPage.status === 401 ||
            isBannerSessionExpired(termPage.html)
          ) {
            const msg = `Could not auto-authenticate ${uni.portalName}. Sign in again to refresh SSO.`;
            await deps.store.saveConnection(
              transitionConnection(prevSis, "banner_sis", universityId, {
                kind: "needs_reauth",
                attemptAt: syncedAt,
                error: msg,
              })!,
            );
            emit({
              platform: "banner_sis",
              phase: "needs_reauth",
              message: msg,
              done: 0,
              total: 5,
            });
          } else if (termPage.status !== 200) {
            const msg = `${uni.portalName} returned HTTP ${termPage.status}.`;
            await deps.store.saveConnection(
              transitionConnection(prevSis, "banner_sis", universityId, {
                kind: "error",
                attemptAt: syncedAt,
                error: msg,
              })!,
            );
            emit({ platform: "banner_sis", phase: "error", message: msg, done: 0, total: 5 });
          } else {
            const sources: Source[] = [];
            const termOptions = parseBannerTermOptions(termPage.html);
            const rankedTerms = rankBannerTermOptions(termOptions, new Date());
            let activeTerm = rankedTerms[0];

            const resolveCourseId = (code: string): CourseId =>
              lookupCourseId(code) ?? (`course_banner_${normCode(code).toLowerCase()}` as CourseId);

            let meetings: ClassMeeting[] = [];
            let termLabel: string | undefined = activeTerm?.label;

            // 1. Check if Banner already rendered the Student Detail Schedule on the initial GET
            const directParsed = parseBannerDetailSchedule(termPage.html, resolveCourseId);
            if (directParsed.some((c) => c.meetings.length > 0)) {
              meetings = directParsed.flatMap((c) => c.meetings);
              const firstTerm = directParsed.find((c) => c.termLabel)?.termLabel;
              if (firstTerm) termLabel = firstTerm;
              sources.push({
                id: `src_banner_sched_${activeTerm?.code ?? "cur"}` as SourceId,
                kind: "banner_schedule",
                title: `${uni.portalName} Detailed Timetable (${termLabel ?? "Current Term"})`,
                quote: directParsed
                  .map(
                    (c) =>
                      `${c.courseCode}-${c.section} (CRN ${c.crn}): ${c.meetings.map((m) => `${m.day} ${m.startTime}-${m.endTime} ${m.location ?? ""}`).join(", ")}`,
                  )
                  .join(" | ")
                  .slice(0, 3000),
                location: `${uni.portalName} · Student Detail Schedule`,
                url: `${sis.origin}${base}/${schedProc}`,
                observedAt: syncedAt,
                authority: "official",
              });
            } else if (rankedTerms.length > 0) {
              const termForm = parseBannerTermForm(termPage.html);
              const termPostTarget = termForm?.action || schedProc;
              let lastSchedDiag = "";
              // 2. Try up to the top 3 ranked terms (current season first, e.g. Fall 2026 = 202630) until meetings are found
              for (const candidate of rankedTerms.slice(0, 3)) {
                emit({
                  platform: "banner_sis",
                  phase: "fetching",
                  message: `Syncing ${uni.portalName} timetable (${candidate.label})…`,
                  done: 1,
                  total: 5,
                });
                const params = new URLSearchParams({
                  ...termForm?.hiddenFields,
                  term_in: candidate.code,
                });
                let schedRes = await portal(termPostTarget, {
                  method: "POST",
                  body: params.toString(),
                });
                if (schedRes.redirectedToSso || isBannerSessionExpired(schedRes.html)) {
                  lastSchedDiag = `post=${termPostTarget} status=${schedRes.status} redirected=${schedRes.redirectedToSso} expired=${isBannerSessionExpired(schedRes.html)}`;
                  continue;
                }
                // If Banner used bwcklibs.P_StoreTerm and returned a meta-refresh to the schedule proc, follow it once.
                const refreshTarget = parseBannerMetaRefresh(schedRes.html);
                if (refreshTarget) {
                  const followed = await portal(refreshTarget, { method: "GET" });
                  if (!followed.redirectedToSso && !isBannerSessionExpired(followed.html)) {
                    schedRes = followed;
                  }
                }
                let parsedCourses = parseBannerDetailSchedule(schedRes.html, resolveCourseId);
                // If P_StoreTerm stored the term in Banner's session without rendering the schedule yet, fetch schedProc now.
                if (parsedCourses.length === 0 && termPostTarget !== schedProc) {
                  const directAfterStore = await portal(schedProc, { method: "GET" });
                  if (
                    !directAfterStore.redirectedToSso &&
                    !isBannerSessionExpired(directAfterStore.html)
                  ) {
                    schedRes = directAfterStore;
                    parsedCourses = parseBannerDetailSchedule(
                      directAfterStore.html,
                      resolveCourseId,
                    );
                  }
                }
                const candidateMeetings = parsedCourses.flatMap((c) => c.meetings);
                if (candidateMeetings.length > 0) {
                  activeTerm = candidate;
                  termLabel = parsedCourses.find((c) => c.termLabel)?.termLabel || candidate.label;
                  meetings = candidateMeetings;
                  sources.push({
                    id: `src_banner_sched_${candidate.code}` as SourceId,
                    kind: "banner_schedule",
                    title: `${uni.portalName} Detailed Timetable (${termLabel})`,
                    quote: parsedCourses
                      .map(
                        (c) =>
                          `${c.courseCode}-${c.section} (CRN ${c.crn}): ${c.meetings.map((m) => `${m.day} ${m.startTime}-${m.endTime} ${m.location ?? ""}`).join(", ")}`,
                      )
                      .join(" | ")
                      .slice(0, 3000),
                    location: `${uni.portalName} · Student Detail Schedule`,
                    url: `${sis.origin}${base}/${schedProc}`,
                    observedAt: syncedAt,
                    authority: "official",
                  });
                  break;
                } else if (!lastSchedDiag) {
                  const info = inspectBannerPageStructure(schedRes.html);
                  lastSchedDiag = `post=${termPostTarget} status=${schedRes.status} title="${info.title}" tables=${info.tableCount} dd=${info.dataTableCount} mtgText=${info.hasMeetingTimesText} courses=${parsedCourses.length} termSelect=${info.hasTermSelect}`;
                }
              }
              if (meetings.length === 0 && lastSchedDiag) {
                emit({
                  platform: "banner_sis",
                  phase: "fetching",
                  message: `No timetable meetings parsed (${lastSchedDiag}).`,
                  done: 1,
                  total: 5,
                });
              }
            }

            // Exam Schedule
            let exams: ExamEvent[] = [];
            if (sis.examListProc) {
              emit({
                platform: "banner_sis",
                phase: "fetching",
                message: `Syncing official exam schedule from ${uni.portalName}…`,
                done: 2,
                total: 5,
              });
              let examRes = await portal(sis.examListProc, { method: "POST", body: "" });
              if (!examRes.redirectedToSso && !isBannerSessionExpired(examRes.html)) {
                const examSourceId = `src_banner_exams_${activeTerm?.code ?? "cur"}` as SourceId;
                exams = parseCarletonExamSchedule(examRes.html, {
                  sourceId: examSourceId,
                  courseIdLookup: lookupCourseId,
                });
                if (exams.length === 0 && activeTerm) {
                  const examForm = parseBannerTermForm(examRes.html);
                  if (examForm) {
                    const examParams = new URLSearchParams({
                      ...examForm.hiddenFields,
                      term_in: activeTerm.code,
                    });
                    examRes = await portal(examForm.action || sis.examListProc, {
                      method: "POST",
                      body: examParams.toString(),
                    });
                    if (!examRes.redirectedToSso && !isBannerSessionExpired(examRes.html)) {
                      exams = parseCarletonExamSchedule(examRes.html, {
                        sourceId: examSourceId,
                        courseIdLookup: lookupCourseId,
                      });
                    }
                  }
                }
                if (exams.length > 0) {
                  sources.push({
                    id: examSourceId,
                    kind: "banner_exam",
                    title: `${uni.portalName} Official Exam Schedule`,
                    quote: exams
                      .map(
                        (e) =>
                          `${e.courseCode} (${e.examType}): ${e.date} ${e.startTime}-${e.endTime} @ ${e.location ?? "TBA"}${e.rows ? ` rows ${e.rows}` : ""}`,
                      )
                      .join(" | ")
                      .slice(0, 3000),
                    location: `${uni.portalName} · myExam Schedule`,
                    url: `${sis.origin}${base}/${sis.examListProc}`,
                    observedAt: syncedAt,
                    authority: "official",
                  });
                }
              }
            }

            // Official Final Grades (up to 6 recent completed terms for CGPA & transcript)
            let profileMerged: StudentProfile = { registrationWindows: [] };
            let hasProfileData = false;
            let bannerExpiredMidSync = false;
            const transcript: TranscriptCourse[] = [];
            const gradesTermProc = sis.gradesTermProc ?? "bwskogrd.P_ViewTermGrde";
            const gradesViewProc = sis.gradesViewProc ?? "bwskogrd.P_ViewGrde";
            emit({
              platform: "banner_sis",
              phase: "fetching",
              message: `Syncing official grades & CGPA from ${uni.portalName}…`,
              done: 3,
              total: 5,
            });
            const gradesTermRes = await portal(gradesTermProc);
            if (gradesTermRes.redirectedToSso || isBannerSessionExpired(gradesTermRes.html)) {
              bannerExpiredMidSync = true;
            } else {
              const gradeTerms = parseBannerTermOptions(gradesTermRes.html).slice(0, 6);
              const cachedByTerm = new Map<string, TranscriptCourse[]>();
              if (semester.origin === "real") {
                for (const c of semester.transcript ?? []) {
                  const arr = cachedByTerm.get(c.termCode) ?? [];
                  arr.push(c);
                  cachedByTerm.set(c.termCode, arr);
                }
              }
              for (let idx = 0; idx < gradeTerms.length; idx++) {
                const gt = gradeTerms[idx]!;
                if (deps.signal?.aborted) break;
                // Reuse already-synced older completed terms (keep the 2 most recent terms fresh).
                const cached = idx >= 2 ? cachedByTerm.get(gt.code) : undefined;
                if (
                  cached &&
                  cached.length > 0 &&
                  cached.every(
                    (c) =>
                      c.finalGrade &&
                      !/^(?:IP|IN\s*PROGRESS|DEF|INC|I|GNA|NR|CIP|CTN|T)$/i.test(
                        c.finalGrade.trim(),
                      ),
                  )
                ) {
                  transcript.push(...cached);
                  continue;
                }
                const grRes = await portal(gradesViewProc, {
                  method: "POST",
                  body: new URLSearchParams({ term_in: gt.code }).toString(),
                });
                if (grRes.redirectedToSso || isBannerSessionExpired(grRes.html)) {
                  bannerExpiredMidSync = true;
                  break;
                }
                const parsed = parseBannerFinalGrades(grRes.html, gt.code, gt.label);
                if (Object.keys(parsed.profile).length > 0) hasProfileData = true;
                profileMerged = { ...profileMerged, ...parsed.profile };
                transcript.push(...parsed.courses);
              }
              if (transcript.length > 0 && !bannerExpiredMidSync) {
                const cgpa = computeCgpaSummary(transcript, universityId);
                hasProfileData = true;
                profileMerged = {
                  ...profileMerged,
                  ...(cgpa.cumulativeGpa !== null ? { cumulativeGpa: cgpa.cumulativeGpa } : {}),
                  gpaScale: cgpa.gpaScale,
                  totalEarnedCredits: cgpa.totalEarnedCredits,
                };
                sources.push({
                  id: `src_banner_grades` as SourceId,
                  kind: "banner_grades",
                  title: `${uni.portalName} Official Final Grades`,
                  quote: `Cumulative GPA: ${cgpa.cumulativeGpa ?? "N/A"}/${cgpa.gpaScale} · Earned credits: ${cgpa.totalEarnedCredits} across ${transcript.length} graded courses.`,
                  location: `${uni.portalName} · Display Grades`,
                  url: `${sis.origin}${base}/${gradesTermProc}`,
                  observedAt: syncedAt,
                  authority: "official",
                });
              }
            }

            if (deps.signal?.aborted) {
              throw new HayzenRpcError("Unavailable", `${uni.portalName} sync cancelled.`);
            }

            // Registration status + holds
            emit({
              platform: "banner_sis",
              phase: "fetching",
              message: `Checking academic standing & holds on ${uni.portalName}…`,
              done: 4,
              total: 5,
            });
            if (activeTerm && !bannerExpiredMidSync) {
              const regRes = await portal(sis.regStatusProc ?? "bwskrsta.P_RegsStatusDisp", {
                method: "POST",
                body: new URLSearchParams({ term_in: activeTerm.code }).toString(),
              });
              if (regRes.redirectedToSso || isBannerSessionExpired(regRes.html)) {
                bannerExpiredMidSync = true;
              } else {
                const regProfile = parseBannerRegStatus(regRes.html);
                if (Object.keys(regProfile).length > 0) hasProfileData = true;
                profileMerged = { ...profileMerged, ...regProfile };
              }
            }
            let holds: StudentHold[] = [];
            let holdsSynced = false;
            if (!bannerExpiredMidSync) {
              const holdRes = await portal(sis.holdsProc ?? "bwskoacc.P_ViewHold");
              if (holdRes.redirectedToSso || isBannerSessionExpired(holdRes.html)) {
                bannerExpiredMidSync = true;
              } else if (holdRes.status === 200) {
                holds = parseBannerHolds(holdRes.html);
                holdsSynced = true;
              }
            }

            if (deps.signal?.aborted) {
              throw new HayzenRpcError("Unavailable", `${uni.portalName} sync cancelled.`);
            }

            const markBannerExpired = async () => {
              const msg = `${uni.portalName} session expired during sync. Sign in again to refresh SSO.`;
              await deps.store.saveConnection(
                transitionConnection(prevSis, "banner_sis", universityId, {
                  kind: "needs_reauth",
                  attemptAt: syncedAt,
                  error: msg,
                })!,
              );
              emit({
                platform: "banner_sis",
                phase: "needs_reauth",
                message: msg,
                done: 4,
                total: 5,
              });
            };
            if (
              bannerExpiredMidSync &&
              meetings.length === 0 &&
              exams.length === 0 &&
              transcript.length === 0 &&
              !holdsSynced
            ) {
              await markBannerExpired();
            } else {
              const sisSaved = await deps.store.applySisSync({
                universityId,
                meetings,
                exams,
                transcript,
                holds,
                holdsSynced,
                ...(hasProfileData ? { profile: profileMerged } : {}),
                sources,
                termLabel,
                syncedAt,
              });
              meetingsSynced = sisSaved.meetingsSynced;
              examsSynced = sisSaved.examsSynced;
              transcriptCoursesSynced = sisSaved.transcriptCoursesSynced;
              if (bannerExpiredMidSync) {
                // Keep what was read before the session expired, but never report the row as connected.
                await markBannerExpired();
              } else {
                emit({
                  platform: "banner_sis",
                  phase: "done",
                  message: `Synced ${meetingsSynced} class meetings${termLabel ? ` (${termLabel})` : ""} and ${examsSynced} exams from ${uni.portalName}.`,
                  done: 5,
                  total: 5,
                });
              }
            }
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : `${uni.portalName} sync failed.`;
          await deps.store.saveConnection(
            transitionConnection(prevSis, "banner_sis", universityId, {
              kind: "error",
              attemptAt: syncedAt,
              error: msg,
            })!,
          );
          emit({ platform: "banner_sis", phase: "error", message: msg, done: 0, total: 5 });
        }
      }

      // Phase 3 (PeopleSoft Academic Advisement, e.g. uOttawa My Academic Requirements)
      if (uni.audit?.driver === "peoplesoft_cs" && !deps.signal?.aborted) {
        const prevAudit = prevByProvider.get("uachieve_audit");
        await deps.store.saveConnection(
          markConnectionSyncing(prevAudit, "uachieve_audit", universityId, syncedAt),
        );
        await syncPeopleSoftAudit(peopleSoft, uni.audit, prevAudit);
      }

      // Phase 3: CollegeSource uAchieve Degree Audit (e.g. Carleton myAudit)
      if (uni.audit?.driver === "uachieve_audit" && !deps.signal?.aborted) {
        const audit = uni.audit;
        const prevAudit = prevByProvider.get("uachieve_audit");
        await deps.store.saveConnection(
          markConnectionSyncing(prevAudit, "uachieve_audit", universityId, syncedAt),
        );
        emit({
          platform: "uachieve_audit",
          phase: "connecting",
          message: "Syncing degree audit (myAudit) via shared SSO…",
          done: 0,
          total: 2,
        });

        try {
          // uAchieve deploys /dashboard and /selfservice as separate SAML SPs with separate JSESSIONID paths;
          // enter /selfservice directly so SAML mints the /selfservice session instead of only /dashboard.
          const auditEntryUrl = `${audit.origin}${audit.listPath}`;
          const listRes = await deps.bridge.fetchPortalPage(
            universityId,
            {
              entryUrl: auditEntryUrl,
              expectedOrigin: audit.origin,
              path: audit.listPath,
              method: "GET",
            },
            deps.signal,
          );
          if (deps.signal?.aborted) {
            throw new HayzenRpcError("Unavailable", "Degree audit sync cancelled.");
          }
          const isSamlBounceHtml = (html: string): boolean =>
            /name\s*=\s*["'](?:SAMLRequest|SAMLResponse|wresult)["']/i.test(html.slice(0, 4000));
          if (listRes.redirectedToSso || listRes.status === 401 || isSamlBounceHtml(listRes.html)) {
            const msg =
              "Could not auto-authenticate degree audit (myAudit). Sign in again to refresh SSO.";
            await deps.store.saveConnection(
              transitionConnection(prevAudit, "uachieve_audit", universityId, {
                kind: "needs_reauth",
                attemptAt: syncedAt,
                error: msg,
              })!,
            );
            emit({
              platform: "uachieve_audit",
              phase: "needs_reauth",
              message: msg,
              done: 0,
              total: 2,
            });
          } else if (listRes.status !== 200) {
            const msg = `Degree audit (myAudit) returned HTTP ${listRes.status}.`;
            await deps.store.saveConnection(
              transitionConnection(prevAudit, "uachieve_audit", universityId, {
                kind: "error",
                attemptAt: syncedAt,
                error: msg,
              })!,
            );
            emit({ platform: "uachieve_audit", phase: "error", message: msg, done: 0, total: 2 });
          } else {
            const readHref = parseUAchieveLatestAuditLink(listRes.html);
            if (readHref) {
              emit({
                platform: "uachieve_audit",
                phase: "fetching",
                message: "Reading latest degree audit (myAudit)…",
                done: 1,
                total: 2,
              });
              const resolvedPath = resolveSameOriginPortalPath(
                audit.origin,
                "/selfservice/audit/",
                readHref,
              );
              if (!resolvedPath) {
                throw new HayzenRpcError(
                  "Invalid",
                  "Blocked unsafe or cross-origin degree audit link.",
                );
              }
              const readRes = await deps.bridge.fetchPortalPage(
                universityId,
                {
                  entryUrl: auditEntryUrl,
                  expectedOrigin: audit.origin,
                  path: resolvedPath,
                  method: "GET",
                },
                deps.signal,
              );
              if (
                readRes.redirectedToSso ||
                readRes.status === 401 ||
                isSamlBounceHtml(readRes.html)
              ) {
                const msg =
                  "Degree audit session expired while reading audit. Sign in again to refresh SSO.";
                await deps.store.saveConnection(
                  transitionConnection(prevAudit, "uachieve_audit", universityId, {
                    kind: "needs_reauth",
                    attemptAt: syncedAt,
                    error: msg,
                  })!,
                );
                emit({
                  platform: "uachieve_audit",
                  phase: "needs_reauth",
                  message: msg,
                  done: 1,
                  total: 2,
                });
              } else if (readRes.status !== 200) {
                const msg = `Could not read degree audit (HTTP ${readRes.status}).`;
                await deps.store.saveConnection(
                  transitionConnection(prevAudit, "uachieve_audit", universityId, {
                    kind: "error",
                    attemptAt: syncedAt,
                    error: msg,
                  })!,
                );
                emit({
                  platform: "uachieve_audit",
                  phase: "error",
                  message: msg,
                  done: 1,
                  total: 2,
                });
              } else {
                const auditSourceId = "src_uachieve_latest" as SourceId;
                const summary = parseUAchieveAuditHtml(readRes.html, auditSourceId);
                await deps.store.applyAuditSync({
                  universityId,
                  degreeAudit: summary,
                  sources: [
                    {
                      id: auditSourceId,
                      kind: "uachieve_audit",
                      title: `Degree Audit (${summary.program ?? uni.shortName})`,
                      quote: `Overall GPA: ${summary.overallGpa ?? "N/A"} · Earned: ${summary.earnedCredits ?? "?"}/${summary.requiredCredits ?? "?"} credits · ${summary.requirements.filter((r) => r.status !== "complete").length} requirements still open.`,
                      location: "myAudit (uAchieve)",
                      url: audit.dashboardUrl,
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
              }
            } else {
              await deps.store.saveConnection(
                transitionConnection(prevAudit, "uachieve_audit", universityId, {
                  kind: "connected",
                  syncedAt,
                  courseCount: 0,
                })!,
              );
              emit({
                platform: "uachieve_audit",
                phase: "done",
                message: "Connected to degree audit (no audits found yet).",
                done: 2,
                total: 2,
              });
            }
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : "Degree audit sync failed.";
          await deps.store.saveConnection(
            transitionConnection(prevAudit, "uachieve_audit", universityId, {
              kind: "error",
              attemptAt: syncedAt,
              error: msg,
            })!,
          );
          emit({ platform: "uachieve_audit", phase: "error", message: msg, done: 0, total: 2 });
        }
      }
    } finally {
      await deps.bridge?.endSync?.().catch(() => undefined);
      // Guarantee no platform row ever remains stuck in `syncing` after throw, abort, or partial failure.
      const latest = await deps.store.getSemester().catch(() => null);
      if (latest) {
        const cleanupAt = new Date().toISOString();
        const reason = deps.signal?.aborted ? "Sync cancelled." : "Sync did not complete.";
        for (const conn of latest.connections) {
          if (conn.state === "syncing") {
            await deps.store
              .saveConnection(finalizeInterruptedConnection(conn, cleanupAt, reason))
              .catch(() => undefined);
          }
        }
      }
    }

    // Stop swallowing Brightspace errors: rethrow after all configured platforms have recorded truthful states.
    if (brightspaceError) {
      throw brightspaceError;
    }

    const updated = await deps.store.getSemester();
    return {
      connections: updated.connections,
      coursesSynced,
      meetingsSynced,
      examsSynced,
      transcriptCoursesSynced,
      changesProposed,
    };
  };
  return deps.brightspace.runExclusiveOperation
    ? deps.brightspace.runExclusiveOperation(runBody)
    : runBody();
}
