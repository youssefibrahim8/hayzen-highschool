import { createHash } from "node:crypto";
import {
  HayzenRpcError,
  type ClassroomStatus,
  type Connection,
  type SyncProgressEvent,
  type UniversityId,
} from "@hayzen/contracts";
import {
  buildClassroomSync,
  finalizeInterruptedConnection,
  KeyedLock,
  mapWithConcurrency,
  markConnectionSyncing,
  parseClassroomAnnouncements,
  parseClassroomCourses,
  parseClassroomCourseWork,
  parseClassroomSubmissions,
  selectActiveClassroomCourses,
  transitionConnection,
  type ClassroomAnnouncement,
  type ClassroomCourse,
  type ClassroomCourseWork,
  type ClassroomSubmission,
} from "@hayzen/core";
import type { SemesterStore } from "../interfaces.js";
import type { GoogleClassroomAuth } from "./google-oauth.js";

const API = "https://classroom.googleapis.com/v1/";
/** Hard cap on API calls per sync so a huge account (or a paging bug) can't run away. */
const REQUEST_LIMIT = 400;
const MAX_PAGES = 5;
/** Active courses considered before the staleness filter (newest first). */
const MAX_CANDIDATE_COURSES = 40;

export interface ClassroomSyncResult {
  readonly connection: Connection;
  readonly coursesSynced: number;
  readonly changesProposed: number;
}

export interface ClassroomService {
  readonly status: () => Promise<ClassroomStatus>;
  /** Opens Google sign-in in the system browser, then runs a first sync. */
  readonly connect: () => Promise<ClassroomStatus>;
  readonly cancelConnect: () => Promise<ClassroomStatus>;
  readonly syncNow: (signal?: AbortSignal) => Promise<ClassroomSyncResult>;
  readonly disconnect: () => Promise<ClassroomStatus>;
  /** True when tokens are stored, so `university.syncAll` should include Classroom. */
  readonly isLinked: () => Promise<boolean>;
}

/** Maps a Classroom API error body to a message a student (or maintainer) can act on. */
export function describeClassroomApiError(
  status: number,
  body: unknown,
): { code: "Unauthorized" | "Unavailable"; message: string } {
  const err =
    body && typeof body === "object"
      ? (body as { error?: { message?: unknown; status?: unknown } }).error
      : undefined;
  const message = typeof err?.message === "string" ? err.message : "";
  if (status === 401)
    return {
      code: "Unauthorized",
      message: "Your Google Classroom connection expired. Connect it again.",
    };
  if (status === 403) {
    if (/ClassroomApiDisabled/i.test(message)) {
      return {
        code: "Unavailable",
        message:
          "Your school has turned off Google Classroom access for apps. Ask your school, or add your work to Hayzen by hand.",
      };
    }
    if (/has not been used|is disabled|SERVICE_DISABLED|accessNotConfigured/i.test(message)) {
      return {
        code: "Unavailable",
        message: "This build's Google project doesn't have the Classroom API turned on.",
      };
    }
    if (/insufficient|scope/i.test(message)) {
      return {
        code: "Unauthorized",
        message:
          "Hayzen is missing a Classroom permission. Connect Google Classroom again and allow access.",
      };
    }
    return { code: "Unavailable", message: "Google Classroom refused access for this account." };
  }
  if (status === 429)
    return {
      code: "Unavailable",
      message: "Google Classroom is rate-limiting requests. Try again in a few minutes.",
    };
  return { code: "Unavailable", message: `Google Classroom returned HTTP ${status}.` };
}

export function createClassroomService(deps: {
  readonly store: SemesterStore;
  readonly auth: GoogleClassroomAuth;
  readonly emitProgress?: ((event: SyncProgressEvent) => void) | undefined;
  readonly fetch?: typeof globalThis.fetch | undefined;
}): ClassroomService {
  const fetchImpl = deps.fetch ?? globalThis.fetch;
  const lock = new KeyedLock();
  const emit = deps.emitProgress ?? (() => undefined);

  const currentConnection = async (): Promise<{
    conn: Connection | undefined;
    universityId: UniversityId;
  }> => {
    const [sem, settings] = await Promise.all([deps.store.getSemester(), deps.store.getSettings()]);
    return {
      conn: sem.connections.find((c) => c.provider === "google_classroom"),
      universityId: settings.universityId,
    };
  };

  const status = async (): Promise<ClassroomStatus> => {
    const { conn, universityId } = await currentConnection();
    const creds = await deps.auth.readCredentials();
    let connection: Connection;
    if (creds) {
      connection = conn ?? {
        provider: "google_classroom",
        universityId,
        state: "connected",
        courseCount: 0,
      };
    } else if (conn && (conn.state === "connected" || conn.state === "syncing")) {
      // Tokens were revoked or expired for good (Google said invalid_grant): be honest about it.
      connection = { ...conn, state: "needs_reauth", error: "Connect Google Classroom again." };
    } else {
      connection = conn ?? {
        provider: "google_classroom",
        universityId,
        state: "disconnected",
        courseCount: 0,
      };
    }
    return {
      connection,
      configured: deps.auth.configured,
      ...(creds?.email ? { email: creds.email } : {}),
      inProgress: deps.auth.inProgress(),
    };
  };

  const syncBody = async (signal?: AbortSignal): Promise<ClassroomSyncResult> => {
    const { conn: prev, universityId } = await currentConnection();
    const settings = await deps.store.getSettings();
    const startedAt = new Date().toISOString();
    await deps.store.saveConnection(
      markConnectionSyncing(prev, "google_classroom", universityId, startedAt),
    );
    let requests = 0;

    const get = async (path: string, optional = false): Promise<unknown> => {
      if (signal?.aborted)
        throw new HayzenRpcError("Conflict", "Google Classroom sync was cancelled.");
      if (++requests > REQUEST_LIMIT)
        throw new HayzenRpcError("Unavailable", "Google Classroom sync hit its request limit.");
      let forceRefresh = false;
      for (let attempt = 0; attempt < 3; attempt++) {
        const token = await deps.auth.getAccessToken({ forceRefresh });
        let res: Response;
        try {
          const timeout = AbortSignal.timeout(30_000);
          res = await fetchImpl(`${API}${path}`, {
            headers: { authorization: `Bearer ${token}`, accept: "application/json" },
            signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
          });
        } catch {
          if (signal?.aborted)
            throw new HayzenRpcError("Conflict", "Google Classroom sync was cancelled.");
          throw new HayzenRpcError(
            "Unavailable",
            "Couldn't reach Google Classroom. Check your connection.",
          );
        }
        if (res.ok) return res.json();
        const body: unknown = await res.json().catch(() => null);
        if (res.status === 401 && !forceRefresh) {
          forceRefresh = true;
          continue;
        }
        if ((res.status === 429 || res.status >= 500) && attempt < 2) {
          await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
          continue;
        }
        if (optional && (res.status === 403 || res.status === 404)) return null;
        const { code, message } = describeClassroomApiError(res.status, body);
        throw new HayzenRpcError(code, message);
      }
      throw new HayzenRpcError("Unavailable", "Google Classroom didn't respond. Try again later.");
    };

    const paged = async <T>(
      basePath: string,
      parse: (raw: unknown) => { items: T[]; nextPageToken?: string },
      optional = false,
      maxPages = MAX_PAGES,
    ): Promise<T[]> => {
      const out: T[] = [];
      let token: string | undefined;
      const seen = new Set<string>();
      for (let p = 0; p < maxPages; p++) {
        const sep = basePath.includes("?") ? "&" : "?";
        const raw = await get(
          `${basePath}${token ? `${sep}pageToken=${encodeURIComponent(token)}` : ""}`,
          optional,
        );
        if (raw === null) break;
        const page = parse(raw);
        out.push(...page.items);
        if (!page.nextPageToken || seen.has(page.nextPageToken)) break;
        seen.add(page.nextPageToken);
        token = page.nextPageToken;
      }
      return out;
    };

    try {
      emit({
        platform: "google_classroom",
        phase: "discovering",
        message: "Finding your Google Classroom classes…",
        done: 0,
        total: 1,
      });
      const allCourses = (
        await paged<ClassroomCourse>(
          "courses?studentId=me&courseStates=ACTIVE&pageSize=100",
          parseClassroomCourses,
        )
      )
        .sort((a, b) =>
          (b.updateTime ?? b.creationTime ?? "").localeCompare(
            a.updateTime ?? a.creationTime ?? "",
          ),
        )
        .slice(0, MAX_CANDIDATE_COURSES);

      const workByCourse = new Map<string, ClassroomCourseWork[]>();
      await mapWithConcurrency(allCourses, 2, async (c, i) => {
        emit({
          platform: "google_classroom",
          phase: "fetching",
          message: `Reading ${c.name}…`,
          done: i,
          total: allCourses.length,
        });
        const work = await paged<ClassroomCourseWork>(
          `courses/${encodeURIComponent(c.id)}/courseWork?courseWorkStates=PUBLISHED&pageSize=100`,
          parseClassroomCourseWork,
          true,
        );
        workByCourse.set(c.id, work);
      });

      const now = new Date();
      const selected = selectActiveClassroomCourses(allCourses, workByCourse, { now });
      const submissionsByCourse = new Map<string, ClassroomSubmission[]>();
      const announcementsByCourse = new Map<string, ClassroomAnnouncement[]>();
      await mapWithConcurrency(selected, 2, async (c, i) => {
        emit({
          platform: "google_classroom",
          phase: "fetching",
          message: `Reading your work in ${c.name}…`,
          done: i,
          total: selected.length,
        });
        const id = encodeURIComponent(c.id);
        submissionsByCourse.set(
          c.id,
          await paged<ClassroomSubmission>(
            `courses/${id}/courseWork/-/studentSubmissions?userId=me&pageSize=100`,
            parseClassroomSubmissions,
            true,
          ),
        );
        announcementsByCourse.set(
          c.id,
          await paged<ClassroomAnnouncement>(
            `courses/${id}/announcements?announcementStates=PUBLISHED&orderBy=updateTime%20desc&pageSize=25`,
            parseClassroomAnnouncements,
            true,
            1,
          ),
        );
      });

      emit({
        platform: "google_classroom",
        phase: "reconciling",
        message: "Saving Google Classroom…",
        done: selected.length,
        total: selected.length,
      });
      const built = buildClassroomSync({
        courses: selected,
        workByCourse,
        submissionsByCourse,
        announcementsByCourse,
        universityId,
        timezone: settings.timezone,
        now,
        hash: (t) => createHash("sha256").update(t).digest("hex"),
      });
      const syncedAt = new Date().toISOString();
      const saved = await deps.store.applyBrightspaceSync({
        universityId,
        idPrefix: "gc",
        courses: built.courses,
        assessments: built.assessments,
        announcements: built.announcements,
        sources: built.sources,
        proposedChanges: [],
        syncedAt,
      });
      const { conn } = await currentConnection();
      emit({
        platform: "google_classroom",
        phase: "done",
        message: `Synced ${saved.coursesSynced} Google Classroom ${saved.coursesSynced === 1 ? "class" : "classes"}.`,
        done: 1,
        total: 1,
      });
      return {
        connection: conn ?? {
          provider: "google_classroom",
          universityId,
          state: "connected",
          courseCount: saved.coursesSynced,
        },
        coursesSynced: saved.coursesSynced,
        changesProposed: saved.changesProposed,
      };
    } catch (err) {
      const attemptAt = new Date().toISOString();
      const message = err instanceof Error ? err.message : "Google Classroom sync failed.";
      const { conn } = await currentConnection().catch(() => ({ conn: undefined }));
      const reauth = err instanceof HayzenRpcError && err.code === "Unauthorized";
      const next = transitionConnection(conn ?? prev, "google_classroom", universityId, {
        kind: reauth ? "needs_reauth" : "error",
        attemptAt,
        error: message.slice(0, 500),
      });
      if (next) await deps.store.saveConnection(next).catch(() => undefined);
      emit({
        platform: "google_classroom",
        phase: reauth ? "needs_reauth" : "error",
        message,
        done: 0,
        total: 1,
      });
      throw err;
    } finally {
      const { conn } = await currentConnection().catch(() => ({ conn: undefined }));
      if (conn?.state === "syncing") {
        await deps.store
          .saveConnection(
            finalizeInterruptedConnection(
              conn,
              new Date().toISOString(),
              "Google Classroom sync was interrupted.",
            ),
          )
          .catch(() => undefined);
      }
    }
  };

  const syncNow = (signal?: AbortSignal) => lock.run("classroom-sync", () => syncBody(signal));

  return {
    status,
    isLinked: async () => (await deps.auth.readCredentials()) !== null,

    async connect() {
      const { conn: prev, universityId } = await currentConnection();
      await deps.store.saveConnection({
        provider: "google_classroom",
        universityId,
        state: "waiting_for_signin",
        ...(prev?.lastSuccessAt ? { lastSuccessAt: prev.lastSuccessAt } : {}),
        courseCount: prev?.courseCount ?? 0,
      });
      try {
        await deps.auth.signIn();
      } catch (err) {
        const message = err instanceof Error ? err.message : "Google sign-in failed.";
        const cancelled = err instanceof HayzenRpcError && err.code === "Conflict";
        await deps.store.saveConnection(
          cancelled
            ? {
                provider: "google_classroom",
                universityId,
                state: prev?.state === "connected" ? "connected" : "disconnected",
                courseCount: prev?.courseCount ?? 0,
                ...(prev?.lastSuccessAt ? { lastSuccessAt: prev.lastSuccessAt } : {}),
              }
            : transitionConnection(prev, "google_classroom", universityId, {
                kind: "error",
                attemptAt: new Date().toISOString(),
                error: message.slice(0, 500),
              })!,
        );
        throw err;
      }
      // Signed in: a failed first sync still leaves Classroom linked, and the row says why.
      await syncNow().catch(() => undefined);
      return status();
    },

    async cancelConnect() {
      deps.auth.cancelSignIn();
      return status();
    },

    syncNow,

    async disconnect() {
      return lock.run("classroom-sync", async () => {
        await deps.auth.signOut();
        const { conn, universityId } = await currentConnection();
        // Synced classes stay (like Brightspace); only the link and tokens go.
        await deps.store.saveConnection({
          provider: "google_classroom",
          universityId,
          state: "disconnected",
          courseCount: conn?.courseCount ?? 0,
        });
        return status();
      });
    },
  };
}
