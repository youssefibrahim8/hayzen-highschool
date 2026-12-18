import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import type { ConnectionProvider, RpcServerFrame, SyncProgressEvent } from "@hayzen/contracts";
import { createBrightspaceService } from "./brightspace/sync.js";
import { buildSemesterContext } from "./ai/local-cli.js";
import { syncUniversityAll } from "./connectors/university-sync.js";
import type {
  AiService,
  BrightspaceBridge,
  PortalFetchOptions,
  PortalFetchResult,
} from "./interfaces.js";
import { startRpcServer } from "./rpc/ws-server.js";
import { createDevFileSecretStore } from "./secrets/file-secret-store.js";
import { createSqliteSemesterStore } from "./store/sqlite-store.js";
import { HAYZEN_TOOLS } from "./tools/registry.js";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "hayzen-sync-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

const stubAi: AiService = {
  listProviders: async () => [],
  saveProvider: async () => {
    throw new Error("not used");
  },
  testProvider: async () => ({ ok: true, message: "ok" }),
  removeProvider: async () => {
    throw new Error("not used");
  },
  chatGptStatus: async () => ({ signedIn: false, inProgress: false }),
  chatGptSignIn: async () => ({ signedIn: false, inProgress: false }),
  chatGptSignOut: async () => ({ signedIn: false, inProgress: false }),
  async *streamChat() {
    // noop
  },
  cancelChat: () => false,
};

function makeWorkingBrightspaceJsonHandler(onCall?: (path: string) => void) {
  return async (_uni: string, path: string) => {
    onCall?.(path);
    if (path === "/d2l/api/versions/") {
      return {
        status: 200,
        isJson: true,
        redirectedToSso: false,
        data: [
          { ProductCode: "lp", LatestVersion: "1.45" },
          { ProductCode: "le", LatestVersion: "1.75" },
        ],
      };
    }
    if (path.includes("/enrollments/myenrollments/")) {
      const nowYear = new Date().getFullYear();
      return {
        status: 200,
        isJson: true,
        redirectedToSso: false,
        data: {
          PagingInfo: { HasMoreItems: false, Bookmark: "" },
          Items: [
            {
              OrgUnit: {
                Id: 100001,
                Name: `SYNTH 1001 A Synthetic Course Fall ${nowYear}`,
                Code: `SYNTH1001A_${nowYear}`,
              },
              Access: {
                IsActive: true,
                CanAccess: true,
                StartDate: `${nowYear}-09-01T00:00:00Z`,
                EndDate: `${nowYear}-12-20T00:00:00Z`,
              },
            },
          ],
        },
      };
    }
    return { status: 200, isJson: true, redirectedToSso: false, data: [] };
  };
}

describe("truthful multi-platform sync & single-SSO connect", () => {
  it("records audit failures truthfully and tags every progress event with platform", async () => {
    const dir = makeTempDir();
    const store = createSqliteSemesterStore({ dataDir: dir });
    let endSyncCount = 0;

    const bridge: BrightspaceBridge = {
      openSignInWindow: async () => undefined,
      checkSession: async () => true,
      beginSync: async () => undefined,
      endSync: async () => {
        endSyncCount += 1;
      },
      fetchJson: makeWorkingBrightspaceJsonHandler(),
      fetchPortalPage: async (_uni, opts: PortalFetchOptions): Promise<PortalFetchResult> => {
        if (opts.expectedOrigin === "https://central.carleton.ca") {
          return {
            status: 200,
            html: `<html><select name="term_in"><option value="202630">Fall 2026</option></select></html>`,
            finalUrl: `${opts.expectedOrigin}${opts.path}`,
            redirectedToSso: false,
          };
        }
        // Simulate Degree Audit SSO redirect failure
        return {
          status: 401,
          html: "",
          finalUrl: "https://cufed.carleton.ca/adfs/ls/",
          redirectedToSso: true,
        };
      },
      clearSession: async () => undefined,
    };

    try {
      const brightspace = createBrightspaceService({ store, bridge });
      const events: SyncProgressEvent[] = [];
      brightspace.subscribeProgress((e) => events.push(e));

      const result = await syncUniversityAll({
        store,
        bridge,
        brightspace,
        universityId: "carleton",
        onProgress: brightspace.emitProgress,
      });

      const byProvider = new Map(result.connections.map((c) => [c.provider, c]));
      expect(byProvider.get("brightspace")?.state).toBe("connected");
      expect(byProvider.get("brightspace")?.lastSuccessAt).toBeTruthy();
      expect(byProvider.get("banner_sis")?.state).toBe("connected");
      expect(byProvider.get("banner_sis")?.lastSuccessAt).toBeTruthy();
      // Audit failure MUST be recorded instead of staying "Not connected"
      expect(byProvider.get("uachieve_audit")?.state).toBe("needs_reauth");
      expect(byProvider.get("uachieve_audit")?.error).toMatch(/myAudit|degree audit/i);
      // No row left syncing
      expect(result.connections.every((c) => c.state !== "syncing")).toBe(true);
      // Every progress event names its platform
      expect(events.length).toBeGreaterThan(0);
      expect(events.every((e) => e.platform !== undefined)).toBe(true);
      expect(new Set(events.map((e) => e.platform))).toEqual(
        new Set(["brightspace", "banner_sis", "uachieve_audit"]),
      );
      expect(endSyncCount).toBeGreaterThan(0);
    } finally {
      await store.close();
    }
  }, 30_000);

  it("stops swallowing Brightspace errors while still recording truthful states for every platform", async () => {
    const dir = makeTempDir();
    const store = createSqliteSemesterStore({ dataDir: dir });

    const bridge: BrightspaceBridge = {
      openSignInWindow: async () => undefined,
      checkSession: async () => true,
      endSync: async () => undefined,
      fetchJson: async () => ({
        status: 503,
        data: null,
        isJson: false,
        redirectedToSso: false,
      }),
      fetchPortalPage: async (_uni, opts) => {
        if (opts.expectedOrigin === "https://carleton.uachieve.com") {
          throw new Error("Audit host unreachable");
        }
        return { status: 502, html: "", finalUrl: opts.entryUrl, redirectedToSso: false };
      },
      clearSession: async () => undefined,
    };

    try {
      const brightspace = createBrightspaceService({ store, bridge });
      await expect(
        syncUniversityAll({
          store,
          bridge,
          brightspace,
          universityId: "carleton",
          onProgress: brightspace.emitProgress,
        }),
      ).rejects.toThrow(/HTTP 503/);

      const sem = await store.getSemester();
      const byProvider = new Map(sem.connections.map((c) => [c.provider, c]));
      expect(byProvider.get("brightspace")?.state).toBe("error");
      expect(byProvider.get("brightspace")?.error).toMatch(/HTTP 503/);
      expect(byProvider.get("banner_sis")?.state).toBe("error");
      expect(byProvider.get("banner_sis")?.error).toMatch(/HTTP 502/);
      expect(byProvider.get("uachieve_audit")?.state).toBe("error");
      expect(byProvider.get("uachieve_audit")?.error).toMatch(/Audit host unreachable/);
      expect(sem.connections.every((c) => c.state !== "syncing")).toBe(true);
    } finally {
      await store.close();
    }
  });

  it("silently establishes SIS and audit sessions after sign-in and supports per-platform sign-in via brightspace.connect RPC", async () => {
    const dir = makeTempDir();
    const store = createSqliteSemesterStore({ dataDir: dir });
    const secrets = createDevFileSecretStore(dir);
    const openedPlatforms: Array<ConnectionProvider | undefined> = [];
    const warmedOrigins: string[] = [];
    let endSyncCalled = 0;

    const bridge: BrightspaceBridge = {
      openSignInWindow: async (_uni, platform) => {
        openedPlatforms.push(platform);
      },
      checkSession: async () => true,
      endSync: async () => {
        endSyncCalled += 1;
      },
      fetchJson: makeWorkingBrightspaceJsonHandler(),
      fetchPortalPage: async (_uni, opts) => {
        warmedOrigins.push(opts.expectedOrigin);
        return {
          status: 200,
          html: "<html><body>OK</body></html>",
          finalUrl: `${opts.expectedOrigin}${opts.path}`,
          redirectedToSso: false,
        };
      },
      clearSession: async () => undefined,
    };

    const brightspace = createBrightspaceService({ store, bridge });
    const rpc = await startRpcServer({
      version: "2.0.0-test",
      store,
      secrets,
      brightspace,
      bridge,
      ai: stubAi,
    });

    const callRpc = (method: string, params: Record<string, unknown>) =>
      new Promise<RpcServerFrame>((resolve, reject) => {
        const ws = new WebSocket(`${rpc.wsUrl}?token=${rpc.token}`, {
          headers: { Origin: "app://hayzen" },
        });
        ws.once("error", reject);
        ws.once("open", () => {
          ws.send(JSON.stringify({ type: "request", id: "req-1", method, params }));
        });
        ws.once("message", (data) => {
          ws.close();
          resolve(JSON.parse(String(data)) as RpcServerFrame);
        });
      });

    try {
      // 1. Default brightspace.connect warms Brightspace, SIS, and Audit in one sign-in
      const conn = await brightspace.connect("carleton");
      expect(conn.provider).toBe("brightspace");
      expect(conn.state).toBe("connected");
      expect(warmedOrigins).toEqual([
        "https://central.carleton.ca",
        "https://carleton.uachieve.com",
      ]);
      expect(endSyncCalled).toBeGreaterThan(0);

      const sem = await store.getSemester();
      const byProvider = new Map(sem.connections.map((c) => [c.provider, c]));
      expect(byProvider.get("brightspace")?.state).toBe("connected");
      expect(byProvider.get("banner_sis")?.state).toBe("connected");
      expect(byProvider.get("uachieve_audit")?.state).toBe("connected");

      // 2. Per-platform sign-in via brightspace.connect({ universityId, platform: "banner_sis" })
      const sisResp = await callRpc("brightspace.connect", {
        universityId: "carleton",
        platform: "banner_sis",
      });
      expect(sisResp.type).toBe("response");
      if (sisResp.type === "response" && sisResp.ok) {
        expect((sisResp.result as { provider: string; state: string }).provider).toBe("banner_sis");
        expect((sisResp.result as { provider: string; state: string }).state).toBe("connected");
      }
      expect(openedPlatforms).toEqual(["brightspace", "banner_sis"]);

      // 3. Invalid platform rejected cleanly with Invalid error code
      const badResp = await callRpc("brightspace.connect", {
        universityId: "carleton",
        platform: "invalid_platform",
      });
      expect(badResp.type).toBe("response");
      if (badResp.type === "response") {
        expect(badResp.ok).toBe(false);
        if (!badResp.ok) expect(badResp.error.code).toBe("Invalid");
      }
    } finally {
      await rpc.close();
      await store.close();
    }
  });

  it("caps per-course Brightspace D2L concurrency at 2", async () => {
    const dir = makeTempDir();
    const store = createSqliteSemesterStore({ dataDir: dir });
    let activeCourseFetches = 0;
    let peakCourseFetches = 0;
    const baseFetch = makeWorkingBrightspaceJsonHandler();

    const bridge: BrightspaceBridge = {
      openSignInWindow: async () => undefined,
      checkSession: async () => true,
      beginSync: async () => undefined,
      endSync: async () => undefined,
      fetchJson: async (uni, path) => {
        const isCourseCall = /\/d2l\/api\/le\/\d+\.\d+\/\d+\//.test(path);
        if (isCourseCall) {
          activeCourseFetches += 1;
          peakCourseFetches = Math.max(peakCourseFetches, activeCourseFetches);
          await new Promise((r) => setTimeout(r, 20));
        }
        try {
          return await baseFetch(uni, path);
        } finally {
          if (isCourseCall) activeCourseFetches -= 1;
        }
      },
      clearSession: async () => undefined,
    };

    try {
      const brightspace = createBrightspaceService({ store, bridge });
      await brightspace.syncNow("carleton");
      expect(peakCourseFetches).toBeGreaterThan(0);
      expect(peakCourseFetches).toBeLessThanOrEqual(2);
    } finally {
      await store.close();
    }
  });

  it("merges companion Brightspace lab shells under parent course, syncs Banner captiontext timetable, and backfills course instructor", async () => {
    const dir = makeTempDir();
    const store = createSqliteSemesterStore({ dataDir: dir });
    const nowYear = new Date().getFullYear();
    const nowMonth = new Date().getMonth() + 1;
    const termSuffix = nowMonth <= 4 ? "10" : nowMonth <= 8 ? "20" : "30";
    const termSeason = nowMonth <= 4 ? "Winter" : nowMonth <= 8 ? "Summer" : "Fall";
    const activeTermCode = `${nowYear}${termSuffix}`;
    const startIso = new Date(Date.now() - 20 * 86_400_000).toISOString();
    const endIso = new Date(Date.now() + 20 * 86_400_000).toISOString();

    const bridge: BrightspaceBridge = {
      openSignInWindow: async () => undefined,
      checkSession: async () => true,
      beginSync: async () => undefined,
      endSync: async () => undefined,
      clearSession: async () => undefined,
      fetchJson: async (_uni, path) => {
        if (path === "/d2l/api/versions/") {
          return {
            status: 200,
            isJson: true,
            redirectedToSso: false,
            data: [
              { ProductCode: "lp", LatestVersion: "1.45" },
              { ProductCode: "le", LatestVersion: "1.74" },
            ],
          };
        }
        if (path.includes("/enrollments/myenrollments/")) {
          return {
            status: 200,
            isJson: true,
            redirectedToSso: false,
            data: {
              Items: [
                {
                  OrgUnit: {
                    Id: 77001,
                    Name: `SYSC2310A Intro to Digital Systems (LEC) ${termSeason} ${nowYear}`,
                    Code: `34476.${activeTermCode}`,
                    Type: { Id: 3 },
                  },
                  Access: { CanAccess: true, IsActive: true, StartDate: startIso, EndDate: endIso },
                },
                {
                  OrgUnit: {
                    Id: 77002,
                    Name: "SYSC2310L4E Intro to Digital Systems",
                    Code: `34477.${activeTermCode}`,
                    Type: { Id: 3 },
                  },
                  Access: { CanAccess: true, IsActive: true, StartDate: startIso, EndDate: endIso },
                },
              ],
              PagingInfo: { Bookmark: null, HasMoreItems: false },
            },
          };
        }
        if (path.includes("/77001/dropbox/folders/")) {
          return {
            status: 200,
            isJson: true,
            redirectedToSso: false,
            data: [{ Id: 11, Name: "Assignment 5", DueDate: endIso }],
          };
        }
        if (path.includes("/77002/dropbox/folders/")) {
          return {
            status: 200,
            isJson: true,
            redirectedToSso: false,
            data: [{ Id: 22, Name: "Lab 6", DueDate: endIso }],
          };
        }
        return { status: 200, isJson: true, redirectedToSso: false, data: [] };
      },
      fetchPortalPage: async (_uni, opts) => {
        if (opts.expectedOrigin === "https://central.carleton.ca") {
          if (opts.path.includes("bwskfshd.P_CrseSchdDetl") && opts.method === "GET") {
            return {
              status: 200,
              finalUrl: `${opts.expectedOrigin}${opts.path}`,
              redirectedToSso: false,
              html: `
                <form action="/prod/bwcklibs.P_StoreTerm" method="post">
                  <input type="hidden" name="calling_proc_name" value="bwskfshd.P_CrseSchdDetl" />
                  <select name="term_in">
                    <option value="${nowYear + 1}10">Winter ${nowYear + 1}</option>
                    <option value="${activeTermCode}">${termSeason} ${nowYear} (View only)</option>
                  </select>
                </form>
              `,
            };
          }
          if (opts.path.includes("bwcklibs.P_StoreTerm") && opts.method === "POST") {
            expect(opts.body).toContain(`term_in=${activeTermCode}`);
            expect(opts.body).toContain("calling_proc_name=bwskfshd.P_CrseSchdDetl");
            return {
              status: 200,
              finalUrl: `${opts.expectedOrigin}/prod/bwskfshd.P_CrseSchdDetl`,
              redirectedToSso: false,
              html: `
                <table class="plaintable"><tr><td>
                  <table class="datadisplaytable">
                    <caption class="captiontext">Intro to Digital Systems - SYSC 2310 - A</caption>
                    <tr><th class="ddlabel">Associated Term:</th><td class="dddefault">${termSeason} ${nowYear}</td></tr>
                    <tr><th class="ddlabel">CRN:</th><td class="dddefault">34476</td></tr>
                    <tr><th class="ddlabel">Assigned Instructor:</th><td class="dddefault">Dr. Grace Hopper (<abbr title="Primary">P</abbr>)</td></tr>
                  </table>
                  <table class="datadisplaytable">
                    <caption class="captiontext">Scheduled Meeting Times</caption>
                    <tr><th>Type</th><th>Time</th><th>Days</th><th>Where</th><th>Date Range</th><th>Schedule Type</th><th>Instructors</th></tr>
                    <tr><td>Class</td><td>2:35 pm - 3:55 pm</td><td>TR</td><td>ME 3275</td><td>Sep 09, ${nowYear} - Dec 08, ${nowYear}</td><td>Lecture</td><td>Dr. Grace Hopper (<abbr title="Primary">P</abbr>)</td></tr>
                  </table>
                </td></tr></table>
              `,
            };
          }
          return {
            status: 200,
            finalUrl: `${opts.expectedOrigin}${opts.path}`,
            redirectedToSso: false,
            html: "<html><body></body></html>",
          };
        }
        return {
          status: 200,
          finalUrl: `${opts.expectedOrigin}${opts.path}`,
          redirectedToSso: false,
          html: "<html><body></body></html>",
        };
      },
    };

    try {
      const brightspace = createBrightspaceService({ store, bridge });
      const res = await syncUniversityAll({ store, bridge, brightspace, universityId: "carleton" });
      expect(res.coursesSynced).toBe(1);
      expect(res.meetingsSynced).toBe(2);

      const sem = await store.getSemester();
      expect(sem.courses).toHaveLength(1);
      expect(sem.courses[0]!.code).toBe("SYSC 2310");
      expect(sem.courses[0]!.name).toBe("Intro to Digital Systems");
      expect(sem.courses[0]!.instructor).toBe("Dr. Grace Hopper");
      expect(sem.assessments.map((a) => a.title).sort()).toEqual(["Assignment 5", "Lab 6"]);
      expect(sem.assessments.every((a) => a.courseId === sem.courses[0]!.id)).toBe(true);
      expect(sem.meetings).toHaveLength(2);
      expect(sem.meetings.every((m) => m.courseId === sem.courses[0]!.id)).toBe(true);
    } finally {
      await store.close();
    }
  });

  it("learns submission status, feedback, instructor and unread counts from Brightspace and keeps the student's edits on resync", async () => {
    const dir = makeTempDir();
    const store = createSqliteSemesterStore({ dataDir: dir });
    const startIso = new Date(Date.now() - 30 * 86_400_000).toISOString();
    const endIso = new Date(Date.now() + 30 * 86_400_000).toISOString();
    const pastDue = new Date(Date.now() - 5 * 86_400_000).toISOString();
    const futureDue = new Date(Date.now() + 5 * 86_400_000).toISOString();
    const nowYear = new Date().getFullYear();
    const paths: string[] = [];
    let labCompleted = true;
    const ok = (data: unknown) => ({ status: 200, isJson: true, redirectedToSso: false, data });

    const bridge: BrightspaceBridge = {
      openSignInWindow: async () => undefined,
      checkSession: async () => true,
      beginSync: async () => undefined,
      endSync: async () => undefined,
      clearSession: async () => undefined,
      fetchJson: async (_uni, path) => {
        paths.push(path);
        if (path === "/d2l/api/versions/") {
          return ok([
            { ProductCode: "lp", LatestVersion: "1.64" },
            { ProductCode: "le", LatestVersion: "1.100" },
          ]);
        }
        if (path.includes("/enrollments/myenrollments/")) {
          return ok({
            Items: [
              {
                OrgUnit: {
                  Id: 500,
                  Name: `SYNTH 1001 A Synthetic Course Fall ${nowYear}`,
                  Code: `SYNTH1001A_${nowYear}`,
                  Type: { Id: 3 },
                },
                Access: { CanAccess: true, IsActive: true, StartDate: startIso, EndDate: endIso },
              },
            ],
            PagingInfo: { Bookmark: null, HasMoreItems: false },
          });
        }
        if (path.includes("/content/myItems/")) {
          expect(path).toContain("orgUnitIdsCSV=500");
          return ok({
            Objects: [
              {
                OrgUnitId: "500",
                ItemId: 1,
                ActivityType: 3,
                ItemName: "Lab 1 Report",
                DueDate: pastDue,
                DateCompleted: labCompleted ? pastDue : null,
                IsExempt: false,
              },
              {
                OrgUnitId: "500",
                ItemId: 2,
                ActivityType: 4,
                ItemName: "Quiz 1",
                DueDate: futureDue,
                DateCompleted: null,
                IsExempt: false,
              },
            ],
            Next: null,
          });
        }
        if (path.endsWith("/500/dropbox/folders/")) {
          return ok([
            { Id: 11, Name: "Lab 1 Report", DueDate: pastDue, GradeItemId: 901 },
            { Id: 12, Name: "Essay", DueDate: futureDue },
          ]);
        }
        if (path.endsWith("/500/quizzes/")) {
          return ok({
            Objects: [{ QuizId: 31, Name: "Quiz 1", DueDate: futureDue, IsActive: true }],
          });
        }
        if (path.endsWith("/500/grades/values/myGradeValues/")) {
          return ok([
            {
              GradeObjectIdentifier: "901",
              GradeObjectName: "Lab 1 (report)",
              GradeObjectType: 1,
              PointsNumerator: 8,
              PointsDenominator: 10,
              DisplayedGrade: "80 %",
              Comments: { Text: "Clear diagrams. Label your axes next time.", Html: "" },
            },
          ]);
        }
        if (path.endsWith("/500/updates/myUpdates")) {
          return ok({ UnreadAssignmentFeedback: 2, UnreadDiscussions: 5, UnattemptedQuizzes: 1 });
        }
        if (path.includes("/500/classlist/")) {
          expect(path).toContain("/classlist/paged/?roleId=109");
          return ok({
            Objects: [
              { RoleId: 109, DisplayName: "Ada Example", Email: "ada@example.edu" },
              { RoleId: 110, DisplayName: "A Classmate", Email: "classmate@example.edu" },
            ],
          });
        }
        return ok([]);
      },
    };

    try {
      const brightspace = createBrightspaceService({ store, bridge });
      await brightspace.syncNow("carleton");
      let sem = await store.getSemester();
      const byTitle = (t: string) => sem.assessments.find((a) => a.title === t)!;

      expect(paths.some((p) => p.includes("/classlist/") && !p.includes("roleId="))).toBe(false);
      expect(sem.courses[0]).toMatchObject({
        instructor: "Ada Example",
        email: "ada@example.edu",
        lmsUpdates: { unreadFeedback: 2, unreadDiscussions: 5, unattemptedQuizzes: 1 },
      });
      expect(JSON.stringify(sem)).not.toContain("classmate@example.edu");

      // Graded through its GradeItemId even though the gradebook names it differently.
      expect(byTitle("Lab 1 Report")).toMatchObject({
        state: "graded",
        score: 80,
        submissionTracked: true,
        submittedAt: new Date(pastDue).toISOString(),
        feedback: "Clear diagrams. Label your axes next time.",
      });
      expect(sem.assessments.filter((a) => a.title.startsWith("Lab 1"))).toHaveLength(1);
      expect(byTitle("Quiz 1")).toMatchObject({ state: "upcoming", submissionTracked: true });
      expect(byTitle("Quiz 1").url).toBe(
        "https://brightspace.carleton.ca/d2l/lms/quizzing/user/quiz_summary.d2l?qi=31&ou=500",
      );
      expect(byTitle("Essay").submissionTracked).toBeUndefined();
      expect(byTitle("Essay").url).toBe(
        "https://brightspace.carleton.ca/d2l/lms/dropbox/user/folder_submit_files.d2l?db=12&ou=500",
      );

      // The student marks the untracked essay handed in, renames the course and adds a note…
      await store.updateAssessment({
        id: byTitle("Essay").id,
        state: "submitted",
        notes: "Printed copy to TA",
      });
      await store.updateAssessment({ id: byTitle("Quiz 1").id, state: "submitted" });
      await store.updateCourse({ id: sem.courses[0]!.id, name: "My synthetic course" });

      // …and the next sync keeps all of it, except where Brightspace knows better.
      labCompleted = false;
      await brightspace.syncNow("carleton");
      sem = await store.getSemester();
      expect(byTitle("Essay")).toMatchObject({ state: "submitted", notes: "Printed copy to TA" });
      expect(byTitle("Quiz 1").state).toBe("upcoming");
      expect(byTitle("Lab 1 Report").state).toBe("graded");
      expect(sem.courses[0]!.name).toBe("My synthetic course");
    } finally {
      await store.close();
    }
  }, 30_000);

  it("reconciles stale connected rows to needs_reauth when cookies are absent and short-circuits shared-SSO portals on Unauthorized", async () => {
    const dir = makeTempDir();
    const store = createSqliteSemesterStore({ dataDir: dir });
    const now = new Date().toISOString();
    await store.saveConnection({
      provider: "brightspace",
      universityId: "carleton",
      state: "connected",
      lastSuccessAt: now,
      lastAttemptAt: now,
      courseCount: 4,
    });
    await store.saveConnection({
      provider: "banner_sis",
      universityId: "carleton",
      state: "connected",
      lastSuccessAt: now,
      lastAttemptAt: now,
      courseCount: 4,
    });
    await store.saveConnection({
      provider: "uachieve_audit",
      universityId: "carleton",
      state: "connected",
      lastSuccessAt: now,
      lastAttemptAt: now,
      courseCount: 1,
    });

    let portalCalls = 0;
    const bridge: BrightspaceBridge = {
      openSignInWindow: async () => undefined,
      checkSession: async () => false,
      hasSessionCookies: async () => false,
      beginSync: async () => undefined,
      endSync: async () => undefined,
      clearSession: async () => undefined,
      fetchJson: async () => ({ status: 401, data: null, isJson: false, redirectedToSso: true }),
      fetchPortalPage: async () => {
        portalCalls += 1;
        return { status: 401, html: "", finalUrl: "", redirectedToSso: true };
      },
    };

    try {
      const brightspace = createBrightspaceService({ store, bridge });
      // 1. Instant cookie-jar reconciliation replaces fake green badges with needs_reauth while keeping lastSuccessAt
      await brightspace.reconcileSessionState("carleton");
      const reconciled = await store.getSemester();
      for (const p of ["brightspace", "banner_sis", "uachieve_audit"] as const) {
        const c = reconciled.connections.find((x) => x.provider === p);
        expect(c?.state).toBe("needs_reauth");
        expect(c?.lastSuccessAt).toBe(now);
      }

      // 2. When Brightspace fails with Unauthorized on shared-SSO Carleton, Banner & uAchieve short-circuit without portal calls
      await expect(
        syncUniversityAll({ store, bridge, brightspace, universityId: "carleton" }),
      ).rejects.toThrow(/expired|sign in/i);
      expect(portalCalls).toBe(0);
    } finally {
      await store.close();
    }
  });

  it("keeps Banner data read before the session expired but reports needs_reauth, not connected", async () => {
    const dir = makeTempDir();
    const store = createSqliteSemesterStore({ dataDir: dir });
    const nowYear = new Date().getFullYear();
    const nowMonth = new Date().getMonth() + 1;
    const termSuffix = nowMonth <= 4 ? "10" : nowMonth <= 8 ? "20" : "30";
    const termSeason = nowMonth <= 4 ? "Winter" : nowMonth <= 8 ? "Summer" : "Fall";
    const activeTermCode = `${nowYear}${termSuffix}`;
    const startIso = new Date(Date.now() - 20 * 86_400_000).toISOString();
    const endIso = new Date(Date.now() + 20 * 86_400_000).toISOString();
    const ok = (data: unknown) => ({ status: 200, isJson: true, redirectedToSso: false, data });
    const page = (
      opts: PortalFetchOptions,
      html: string,
      redirectedToSso = false,
    ): PortalFetchResult => ({
      status: 200,
      finalUrl: `${opts.expectedOrigin}${opts.path}`,
      redirectedToSso,
      html,
    });
    const bridge: BrightspaceBridge = {
      openSignInWindow: async () => undefined,
      checkSession: async () => true,
      beginSync: async () => undefined,
      endSync: async () => undefined,
      clearSession: async () => undefined,
      fetchJson: async (_uni, path) => {
        if (path === "/d2l/api/versions/") {
          return ok([
            { ProductCode: "lp", LatestVersion: "1.45" },
            { ProductCode: "le", LatestVersion: "1.74" },
          ]);
        }
        if (path.includes("/enrollments/myenrollments/")) {
          return ok({
            Items: [
              {
                OrgUnit: {
                  Id: 77001,
                  Name: `SYSC2310A Intro to Digital Systems (LEC) ${termSeason} ${nowYear}`,
                  Code: `34476.${activeTermCode}`,
                  Type: { Id: 3 },
                },
                Access: { CanAccess: true, IsActive: true, StartDate: startIso, EndDate: endIso },
              },
            ],
            PagingInfo: { Bookmark: null, HasMoreItems: false },
          });
        }
        return ok([]);
      },
      fetchPortalPage: async (_uni, opts) => {
        if (opts.expectedOrigin !== "https://central.carleton.ca")
          return page(opts, "<html><body></body></html>");
        if (opts.path.includes("bwskfshd.P_CrseSchdDetl") && opts.method === "GET") {
          return page(
            opts,
            `
            <form action="/prod/bwcklibs.P_StoreTerm" method="post">
              <input type="hidden" name="calling_proc_name" value="bwskfshd.P_CrseSchdDetl" />
              <select name="term_in"><option value="${activeTermCode}">${termSeason} ${nowYear}</option></select>
            </form>`,
          );
        }
        if (opts.path.includes("bwcklibs.P_StoreTerm") && opts.method === "POST") {
          return page(
            opts,
            `
            <table class="datadisplaytable">
              <caption class="captiontext">Intro to Digital Systems - SYSC 2310 - A</caption>
              <tr><th class="ddlabel">CRN:</th><td class="dddefault">34476</td></tr>
            </table>
            <table class="datadisplaytable">
              <caption class="captiontext">Scheduled Meeting Times</caption>
              <tr><th>Type</th><th>Time</th><th>Days</th><th>Where</th><th>Date Range</th><th>Schedule Type</th><th>Instructors</th></tr>
              <tr><td>Class</td><td>2:35 pm - 3:55 pm</td><td>TR</td><td>ME 3275</td><td>Sep 09, ${nowYear} - Dec 08, ${nowYear}</td><td>Lecture</td><td>TBA</td></tr>
            </table>`,
          );
        }
        if (opts.path.includes("bwskogrd."))
          return page(opts, "<html><body>Sign in</body></html>", true);
        return page(opts, "<html><body></body></html>");
      },
    };

    try {
      const brightspace = createBrightspaceService({ store, bridge });
      const res = await syncUniversityAll({ store, bridge, brightspace, universityId: "carleton" });
      const banner = res.connections.find((c) => c.provider === "banner_sis");
      expect(banner?.state).toBe("needs_reauth");
      expect(banner?.error).toMatch(/expired/);
      const sem = await store.getSemester();
      expect(sem.meetings.length).toBeGreaterThan(0);
      expect(sem.connections.find((c) => c.provider === "banner_sis")?.state).toBe("needs_reauth");
    } finally {
      await store.close();
    }
  });

  it("proposes a moved Brightspace due date once, and never again after the student dismisses it", async () => {
    const dir = makeTempDir();
    const store = createSqliteSemesterStore({ dataDir: dir });
    const nowYear = new Date().getFullYear();
    const startIso = new Date(Date.now() - 30 * 86_400_000).toISOString();
    const endIso = new Date(Date.now() + 30 * 86_400_000).toISOString();
    const firstDue = new Date(Date.now() + 5 * 86_400_000).toISOString();
    const movedDue = new Date(Date.now() + 9 * 86_400_000).toISOString();
    let due = firstDue;
    const ok = (data: unknown) => ({ status: 200, isJson: true, redirectedToSso: false, data });
    const bridge: BrightspaceBridge = {
      openSignInWindow: async () => undefined,
      checkSession: async () => true,
      beginSync: async () => undefined,
      endSync: async () => undefined,
      clearSession: async () => undefined,
      fetchJson: async (_uni, path) => {
        if (path === "/d2l/api/versions/") {
          return ok([
            { ProductCode: "lp", LatestVersion: "1.64" },
            { ProductCode: "le", LatestVersion: "1.100" },
          ]);
        }
        if (path.includes("/enrollments/myenrollments/")) {
          return ok({
            Items: [
              {
                OrgUnit: {
                  Id: 500,
                  Name: `SYNTH 1001 A Synthetic Course Fall ${nowYear}`,
                  Code: `SYNTH1001A_${nowYear}`,
                  Type: { Id: 3 },
                },
                Access: { CanAccess: true, IsActive: true, StartDate: startIso, EndDate: endIso },
              },
            ],
            PagingInfo: { Bookmark: null, HasMoreItems: false },
          });
        }
        if (path.endsWith("/500/dropbox/folders/"))
          return ok([{ Id: 12, Name: "Essay", DueDate: due }]);
        return ok([]);
      },
    };

    try {
      const brightspace = createBrightspaceService({ store, bridge });
      await brightspace.syncNow("carleton");
      due = movedDue;
      await brightspace.syncNow("carleton");
      await brightspace.syncNow("carleton");
      let sem = await store.getSemester();
      const pending = sem.changes.filter((c) => c.status === "pending" && c.field === "due");
      expect(pending).toHaveLength(1);

      await store.dismissChange(pending[0]!.id);
      await brightspace.syncNow("carleton");
      sem = await store.getSemester();
      expect(sem.changes.filter((c) => c.status === "pending")).toHaveLength(0);
      expect(sem.changes).toHaveLength(1);
    } finally {
      await store.close();
    }
  }, 30_000);
  it("proposes a Brightspace due time that moved within the same day instead of silently keeping the old time", async () => {
    const dir = makeTempDir();
    const store = createSqliteSemesterStore({ dataDir: dir });
    const nowYear = new Date().getFullYear();
    const startIso = new Date(Date.now() - 30 * 86_400_000).toISOString();
    const endIso = new Date(Date.now() + 30 * 86_400_000).toISOString();
    const day = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10);
    let due = `${day}T20:00:00-05:00`;
    const ok = (data: unknown) => ({ status: 200, isJson: true, redirectedToSso: false, data });
    const bridge: BrightspaceBridge = {
      openSignInWindow: async () => undefined,
      checkSession: async () => true,
      beginSync: async () => undefined,
      endSync: async () => undefined,
      clearSession: async () => undefined,
      fetchJson: async (_uni, path) => {
        if (path === "/d2l/api/versions/") {
          return ok([
            { ProductCode: "lp", LatestVersion: "1.64" },
            { ProductCode: "le", LatestVersion: "1.100" },
          ]);
        }
        if (path.includes("/enrollments/myenrollments/")) {
          return ok({
            Items: [
              {
                OrgUnit: {
                  Id: 500,
                  Name: `SYNTH 1001 A Synthetic Course Fall ${nowYear}`,
                  Code: `SYNTH1001A_${nowYear}`,
                  Type: { Id: 3 },
                },
                Access: { CanAccess: true, IsActive: true, StartDate: startIso, EndDate: endIso },
              },
            ],
            PagingInfo: { Bookmark: null, HasMoreItems: false },
          });
        }
        if (path.endsWith("/500/dropbox/folders/"))
          return ok([{ Id: 12, Name: "Essay", DueDate: due }]);
        return ok([]);
      },
    };

    try {
      const brightspace = createBrightspaceService({ store, bridge });
      await brightspace.syncNow("carleton");
      const before = (await store.getSemester()).assessments.find((a) => a.title === "Essay")!.due;
      due = `${day}T12:00:00-05:00`;
      await brightspace.syncNow("carleton");
      const sem = await store.getSemester();
      const pending = sem.changes.filter((c) => c.status === "pending" && c.field === "due");
      expect(pending).toHaveLength(1);
      expect(pending[0]!.oldDisplay).not.toBe(pending[0]!.newDisplay);
      expect(sem.assessments.find((a) => a.title === "Essay")!.due).toEqual(before);
    } finally {
      await store.close();
    }
  }, 30_000);

  it("budgets Brightspace requests by shell count so a full timetable with labs still syncs", async () => {
    const dir = makeTempDir();
    const store = createSqliteSemesterStore({ dataDir: dir });
    const nowYear = new Date().getFullYear();
    const nowMonth = new Date().getMonth() + 1;
    const termSuffix = nowMonth <= 4 ? "10" : nowMonth <= 8 ? "20" : "30";
    const termSeason = nowMonth <= 4 ? "Winter" : nowMonth <= 8 ? "Summer" : "Fall";
    const startIso = new Date(Date.now() - 20 * 86_400_000).toISOString();
    const endIso = new Date(Date.now() + 20 * 86_400_000).toISOString();
    const access = { CanAccess: true, IsActive: true, StartDate: startIso, EndDate: endIso };
    // Ten lectures, each with its own lab shell: 20 shells at 8 reads each, plus instructors.
    const items = Array.from({ length: 10 }, (_, i) => [
      {
        OrgUnit: {
          Id: 81000 + i,
          Name: `SYNT10${i}0A Synthetic Topic ${i} (LEC) ${termSeason} ${nowYear}`,
          Code: `5100${i}.${nowYear}${termSuffix}`,
          Type: { Id: 3 },
        },
        Access: access,
      },
      {
        OrgUnit: {
          Id: 82000 + i,
          Name: `SYNT10${i}0L4E Synthetic Topic ${i}`,
          Code: `5200${i}.${nowYear}${termSuffix}`,
          Type: { Id: 3 },
        },
        Access: access,
      },
    ]).flat();
    const ok = (data: unknown) => ({ status: 200, isJson: true, redirectedToSso: false, data });
    const bridge: BrightspaceBridge = {
      openSignInWindow: async () => undefined,
      checkSession: async () => true,
      beginSync: async () => undefined,
      endSync: async () => undefined,
      clearSession: async () => undefined,
      fetchJson: async (_uni, path) => {
        if (path === "/d2l/api/versions/") {
          return ok([
            { ProductCode: "lp", LatestVersion: "1.64" },
            { ProductCode: "le", LatestVersion: "1.100" },
          ]);
        }
        if (path.includes("/enrollments/myenrollments/")) {
          return ok({ Items: items, PagingInfo: { Bookmark: null, HasMoreItems: false } });
        }
        return ok([]);
      },
    };
    // Skip the 250 ms politeness pause so 180-odd requests stay fast.
    const realSetTimeout = globalThis.setTimeout;
    const pacing = vi
      .spyOn(globalThis, "setTimeout")
      .mockImplementation(((fn: () => void, ms?: number) =>
        realSetTimeout(fn, ms === 250 ? 0 : ms)) as never);

    try {
      const brightspace = createBrightspaceService({ store, bridge });
      const result = await brightspace.syncNow("carleton");
      expect(result.coursesSynced).toBe(10);
      expect(result.connection.state).toBe("connected");
    } finally {
      pacing.mockRestore();
      await store.close();
    }
  }, 30_000);

  it("persists Brightspace announcements and availability windows end to end and exposes them to AI context and tools", async () => {
    const dir = makeTempDir();
    const store = createSqliteSemesterStore({ dataDir: dir });
    const nowMs = Date.now();
    const nowYear = new Date(nowMs).getFullYear();
    const startIso = new Date(nowMs - 20 * 86_400_000).toISOString();
    const endIso = new Date(nowMs + 20 * 86_400_000).toISOString();
    const opensTomorrowIso = new Date(nowMs + 24 * 3_600_000).toISOString();
    const dueInTwoDaysIso = new Date(nowMs + 48 * 3_600_000).toISOString();
    const closesInFourDaysIso = new Date(nowMs + 96 * 3_600_000).toISOString();
    const postedRecentIso = new Date(nowMs - 6 * 3_600_000).toISOString();
    const ok = (data: unknown) => ({ status: 200, isJson: true, redirectedToSso: false, data });

    const bridge: BrightspaceBridge = {
      openSignInWindow: async () => undefined,
      checkSession: async () => true,
      beginSync: async () => undefined,
      endSync: async () => undefined,
      clearSession: async () => undefined,
      fetchJson: async (_uni, path) => {
        if (path === "/d2l/api/versions/") {
          return ok([
            { ProductCode: "lp", LatestVersion: "1.64" },
            { ProductCode: "le", LatestVersion: "1.100" },
          ]);
        }
        if (path.includes("/enrollments/myenrollments/")) {
          return ok({
            Items: [
              {
                OrgUnit: {
                  Id: 610,
                  Name: `SYNTH 2002 A Synthetic Lab Fall ${nowYear}`,
                  Code: `SYNTH2002A_${nowYear}`,
                  Type: { Id: 3 },
                },
                Access: { CanAccess: true, IsActive: true, StartDate: startIso, EndDate: endIso },
              },
            ],
            PagingInfo: { Bookmark: null, HasMoreItems: false },
          });
        }
        if (path.endsWith("/610/news/")) {
          return ok([
            {
              Id: 9001,
              Title: "Quiz 3 opens tomorrow",
              Body: {
                Html: "<p>Review <b>Lecture 4</b> before opening the quiz.</p><script>bad()</script>",
              },
              StartDate: postedRecentIso,
              CreatedBy: "classmate@example.edu",
              IsHidden: false,
              IsPublished: true,
            },
          ]);
        }
        if (path.endsWith("/610/dropbox/folders/")) {
          return ok([
            {
              Id: 41,
              Name: "Report 1",
              DueDate: dueInTwoDaysIso,
              Availability: { StartDate: startIso, EndDate: closesInFourDaysIso },
            },
          ]);
        }
        if (path.endsWith("/610/quizzes/")) {
          return ok({
            Objects: [
              {
                QuizId: 51,
                Name: "Quiz 3",
                IsActive: true,
                StartDate: opensTomorrowIso,
                DueDate: dueInTwoDaysIso,
                EndDate: dueInTwoDaysIso,
              },
            ],
          });
        }
        if (path.endsWith("/610/updates/myUpdates")) {
          return ok({ UnreadAssignmentFeedback: 1, UnreadDiscussions: 0, UnattemptedQuizzes: 2 });
        }
        return ok([]);
      },
    };

    try {
      const brightspace = createBrightspaceService({ store, bridge });
      await brightspace.syncNow("carleton");

      const sem = await store.getSemester();
      expect(sem.announcements).toHaveLength(1);
      expect(sem.announcements[0]).toMatchObject({
        courseId: "course_bs_610",
        title: "Quiz 3 opens tomorrow",
        body: "Review Lecture 4 before opening the quiz.",
        externalId: "610:news:9001",
        sourceId: "src_bs_610_ann_9001",
      });
      expect(JSON.stringify(sem.announcements)).not.toContain("classmate@example.edu");
      expect(JSON.stringify(sem.announcements)).not.toContain("<script>");

      const quiz = sem.assessments.find((a) => a.title === "Quiz 3")!;
      expect(quiz.availableFrom?.instant).toBe(opensTomorrowIso);
      expect(quiz.closesAt?.instant).toBe(dueInTwoDaysIso);

      const report = sem.assessments.find((a) => a.title === "Report 1")!;
      expect(report.closesAt?.instant).toBe(closesInFourDaysIso);

      // Student adds a note and resyncs: note survives alongside availability window
      await store.updateAssessment({ id: report.id, notes: "Include benchmark table" });
      await brightspace.syncNow("carleton");
      const resynced = await store.getSemester();
      expect(resynced.assessments.find((a) => a.title === "Report 1")).toMatchObject({
        notes: "Include benchmark table",
        closesAt: { instant: closesInFourDaysIso },
      });
      expect(resynced.announcements).toHaveLength(1);

      // AI local-cli context exposes announcements, availability windows, and unattempted quizzes
      const ctx = await buildSemesterContext(store);
      expect(ctx.contextText).toContain("RECENT COURSE ANNOUNCEMENTS:");
      expect(ctx.contextText).toContain("Quiz 3 opens tomorrow");
      expect(ctx.contextText).toContain("2 unattempted quizzes");
      expect(ctx.contextText).toMatch(/Opens /);
      expect(ctx.sourceIds).toContain("src_bs_610_ann_9001");

      // Shared AI/MCP tools expose announcements & availability windows
      const getTodayTool = HAYZEN_TOOLS.find((t) => t.name === "get_today")!;
      const todayRes = await getTodayTool.execute({}, store);
      const todayData = todayRes.data as {
        recentAnnouncements: Array<{ title: string }>;
        urgentAssessments: Array<{ title: string; availability?: string }>;
      };
      expect(todayData.recentAnnouncements.map((a) => a.title)).toContain("Quiz 3 opens tomorrow");
      expect(todayData.urgentAssessments.find((a) => a.title === "Quiz 3")?.availability).toMatch(
        /^Opens /,
      );

      const getCourseTool = HAYZEN_TOOLS.find((t) => t.name === "get_course")!;
      const courseRes = await getCourseTool.execute({ courseCode: "SYNTH 2002" }, store);
      expect(
        (courseRes.data as { announcements: Array<{ title: string }> }).announcements,
      ).toHaveLength(1);

      const searchTool = HAYZEN_TOOLS.find((t) => t.name === "search_semester")!;
      const searchRes = await searchTool.execute({ query: "Lecture 4" }, store);
      expect(
        (searchRes.data as { announcements: Array<{ title: string }> }).announcements,
      ).toHaveLength(1);
    } finally {
      await store.close();
    }
  }, 30_000);

  it("enters uAchieve /selfservice directly and treats HTML-encoded SAMLRequest bounces as needs_reauth", async () => {
    const dir = makeTempDir();
    const store = createSqliteSemesterStore({ dataDir: dir });
    const auditEntryUrls: string[] = [];
    const samlBounceHtml = `
      <html xmlns="http://www.w3.org/1999/xhtml">
        <body onload="document.forms[0].submit()">
          <form action="https&#x3a;&#x2f;&#x2f;cufed.carleton.ca&#x2f;adfs&#x2f;ls&#x2f;" method="post">
            <input type="hidden" name="SAMLRequest" value="PD94bWwgdmVyc2lvbj0iMS4wIi8+" />
          </form>
        </body>
      </html>
    `;

    const ok = (data: unknown) => ({ status: 200, data, isJson: true, redirectedToSso: false });
    const bridge: BrightspaceBridge = {
      openSignInWindow: async () => undefined,
      checkSession: async () => true,
      clearSession: async () => undefined,
      fetchJson: async (_uni, apiPath) => {
        if (apiPath.includes("/d2l/api/versions/")) {
          return ok([
            { ProductCode: "lp", LatestVersion: "1.45" },
            { ProductCode: "le", LatestVersion: "1.75" },
          ]);
        }
        if (apiPath.includes("/enrollments/myenrollments/")) {
          return ok({ PagingInfo: { Bookmark: null, HasMoreItems: false }, Items: [] });
        }
        return ok([]);
      },
      fetchPortalPage: async (_uni, opts) => {
        if (opts.expectedOrigin === "https://carleton.uachieve.com") {
          auditEntryUrls.push(opts.entryUrl);
          return {
            status: 200,
            html: samlBounceHtml,
            finalUrl: "https://carleton.uachieve.com/selfservice/saml/login;jsessionid=ABC",
            redirectedToSso: false,
          };
        }
        return {
          status: 200,
          html: "<html></html>",
          finalUrl: opts.entryUrl,
          redirectedToSso: false,
        };
      },
    };

    try {
      const brightspace = createBrightspaceService({ store, bridge });
      const res = await syncUniversityAll({ store, brightspace, bridge, universityId: "carleton" });
      expect(auditEntryUrls).toEqual(["https://carleton.uachieve.com/selfservice/audit/list.html"]);
      const auditConn = res.connections.find((c) => c.provider === "uachieve_audit");
      expect(auditConn?.state).toBe("needs_reauth");
    } finally {
      await store.close();
    }
  }, 30_000);
});

// ── uOttawa uoCampus (PeopleSoft Campus Solutions) ──────────────────────────────
// Synthetic pages shaped like the real uoCampus HTML; no real student data.

const PS_ORIGIN = "https://www.uocampus.uottawa.ca";
const PS_BASE = "/psc/csprpr9www/EMPLOYEE/SA/c/SA_LEARNER_SERVICES.";
const psSpan = (id: string, text: string) =>
  `<DIV id='win0div${id}'><span class='PSEDITBOX_DISPONLY' id='${id}' >${text}</span></DIV>`;
const psForm = (component: string, inner: string) => `<html><body>
<form id='${component}' name='win0' method='post' action="${PS_ORIGIN}${PS_BASE}${component}.GBL" class='PSForm'>
<input type='hidden' name='ICStateNum' id='ICStateNum' value='2' />
<input type='hidden' name='ICAction' id='ICAction' value='None' />
<input type='hidden' name='ICSID' id='ICSID' value='sid' />
${inner}</form></body></html>`;

function currentPsTermLabel(now = new Date()): string {
  const m = now.getMonth();
  return `${now.getFullYear()} ${m <= 3 ? "Winter" : m <= 7 ? "Spring/Summer" : "Fall"} Term`;
}

function psTermGrid(component: string, labelField: string, labels: string[]): string {
  return psForm(
    component,
    labels
      .map(
        (l, i) =>
          `<input class='PSRADIOBUTTON' type='radio' name='SSR_DUMMY_RECV1$sels$0' id='SSR_DUMMY_RECV1$sels$${i}$$0' value='${i}' />${psSpan(`${labelField}$${i}`, l)}`,
      )
      .join("\n") +
      `<input type='button' name='DERIVED_SSS_SCT_SSR_PB_GO' id='DERIVED_SSS_SCT_SSR_PB_GO' value='Continue' class='PSPUSHBUTTON' />`,
  );
}

function makeUoCampusPortal(opts: {
  readonly lose?: "schedule";
  readonly fail?: "history" | "expand";
}) {
  const calls: Array<{
    method: string;
    path: string;
    entryUrl: string;
    body?: string | undefined;
  }> = [];
  const term = currentPsTermLabel();
  const pages = {
    scheduleGrid: psTermGrid("SSR_SSENRL_LIST", "TERM_CAR", ["2019 Fall Term", term]),
    schedule: psForm(
      "SSR_SSENRL_LIST",
      `${psSpan("DERIVED_REGFRM1_SSR_STDNTKEY_DESCR$11$", `${term} | Undergraduate | University of Ottawa`)}
<table><tr><td class='PAGROUPDIVIDER' align='left'>SYNTH 1001 - A SYNTHETIC COURSE</td></tr></table>
${psSpan("STATUS$0", "Enrolled")}
${psSpan("DERIVED_CLS_DTL_CLASS_NBR$0", "4242")}${psSpan("MTG_SECTION$0", "A00")}${psSpan("MTG_COMP$0", "Lecture")}
${psSpan("MTG_SCHED$0", "MoWe 10:00AM - 11:20AM")}${psSpan("MTG_LOC$0", "1 Example St (EXM) 101")}
${psSpan("DERIVED_CLS_DTL_SSR_INSTR_LONG$0", "Pat Example")}${psSpan("MTG_DATES$0", "09/09/2026 - 12/09/2026")}`,
    ),
    examGrid: psTermGrid("SSR_SSENRL_EXAM_L", "TERM_VAL", [term]),
    exams: psForm(
      "SSR_SSENRL_EXAM_L",
      `${psSpan("CLASS_NAME$0", "SYNTH 1001-A00<br />\r (4242)")}${psSpan("DERIVED_REGFRM1_DESCR45$0", "A SYNTHETIC COURSE (Lecture)")}
${psSpan("EXAM_TYPE1$0", "Final")}${psSpan("UO_SSEXMSCH1_VW_EXAM_DT$0", "12/14/2026")}
${psSpan("DERIVED_REGFRM1_SSR_MTG_SCHED_LONG$0", "9:00AM - 12:00PM")}${psSpan("DERIVED_REGFRM1_SSR_MTG_LOC_LONG$0", "1 Example St (GYM) A")}`,
    ),
    history: psForm(
      "SSS_MY_CRSEHIST",
      `${psSpan("CRSE_NAME$0", "SYNTH 1000")}${psSpan("CRSE_LINK$0", "EARLIER COURSE")}${psSpan("CRSE_TERM$0", "2025 Fall Term")}
<DIV id='win0divDERIVED_SSS_HST_SSR_GRADE_LONG$0'><span class="ps-label">A</span></DIV>${psSpan("CRSE_UNITS$0", "3.00")}
<DIV id='win0divCRSE_STATUS$0'><img src="/x.gif" alt="Taken"></DIV>`,
    ),
    center: psForm(
      "SSS_STUDENT_CENTER",
      `<a id='DERIVED_SSS_SCL_LS_PORT_HOLDS_LINK'>Holds</a>${psSpan("DERIVED_SSS_SCL_DESCR1$94$", "No Holds.")}<a id='DERIVED_SSS_SCL_LS_PORT_TODO_LINK'>To Do List</a>`,
    ),
    requirements: psForm(
      "SAA_SS_DPR_ADB",
      `<input type='button' name='DERIVED_SAA_DPR_SSS_EXPAND_ALL' id='DERIVED_SAA_DPR_SSS_EXPAND_ALL' value='Expand All' class='PSPUSHBUTTON' />`,
    ),
    requirementsExpanded: psForm(
      "SAA_SS_DPR_ADB",
      `<a class='PSHYPERLINK PTCOLLAPSE_ARROW' title='Collapse section Total Units Summary - 120 units' name='DERIVED_SAA_DPR_GROUPBOX1$0' id='DERIVED_SAA_DPR_GROUPBOX1$0'>x</a>
<p><span class=PSLONGEDITBOX><strong>Not Satisfied: &nbsp;</strong>Complete the required units.</span></p>
<span class=PSLONGEDITBOX><ul><LI>Units:  120.00 required, 3.00 taken, 117.00 needed</ul></span>`,
    ),
  };
  const fetchPortalPage = async (
    _uni: string,
    o: PortalFetchOptions,
  ): Promise<PortalFetchResult> => {
    calls.push({ method: o.method ?? "GET", path: o.path, entryUrl: o.entryUrl, body: o.body });
    const ok = (html: string): PortalFetchResult => ({
      status: 200,
      html,
      finalUrl: `${PS_ORIGIN}${o.path}`,
      redirectedToSso: false,
    });
    if (o.expectedOrigin !== PS_ORIGIN)
      return { status: 404, html: "", finalUrl: "", redirectedToSso: false };
    const component = o.path
      .slice(o.path.lastIndexOf(".", o.path.length - 5) + 1)
      .replace(/\.GBL.*$/, "");
    const post = o.method === "POST";
    switch (component) {
      case "SSR_SSENRL_LIST":
        if (opts.lose === "schedule")
          return {
            status: 401,
            html: "",
            finalUrl: "https://login.microsoftonline.com/x/saml2",
            redirectedToSso: true,
          };
        return ok(post ? pages.schedule : pages.scheduleGrid);
      case "SSR_SSENRL_EXAM_L":
        return ok(post ? pages.exams : pages.examGrid);
      case "SSS_MY_CRSEHIST":
        if (opts.fail === "history")
          return {
            status: 500,
            html: "",
            finalUrl: `${PS_ORIGIN}${o.path}`,
            redirectedToSso: false,
          };
        return ok(pages.history);
      case "SSS_STUDENT_CENTER":
        return ok(pages.center);
      case "SAA_SS_DPR_ADB":
        if (post && opts.fail === "expand")
          return {
            status: 500,
            html: "",
            finalUrl: `${PS_ORIGIN}${o.path}`,
            redirectedToSso: false,
          };
        return ok(post ? pages.requirementsExpanded : pages.requirements);
      default:
        return { status: 404, html: "", finalUrl: "", redirectedToSso: false };
    }
  };
  return { calls, fetchPortalPage };
}

describe("uOttawa uoCampus (PeopleSoft) sync", () => {
  it("syncs timetable, exams, transcript, holds and academic requirements with sequential postbacks", async () => {
    const dir = makeTempDir();
    const store = createSqliteSemesterStore({ dataDir: dir });
    const portal = makeUoCampusPortal({});
    const bridge: BrightspaceBridge = {
      openSignInWindow: async () => undefined,
      checkSession: async () => true,
      clearSession: async () => undefined,
      fetchJson: makeWorkingBrightspaceJsonHandler(),
      fetchPortalPage: portal.fetchPortalPage,
    };
    try {
      const brightspace = createBrightspaceService({ store, bridge });
      const res = await syncUniversityAll({ store, bridge, brightspace, universityId: "uottawa" });
      const byProvider = new Map(res.connections.map((c) => [c.provider, c]));
      expect(byProvider.get("banner_sis")?.state).toBe("connected");
      expect(byProvider.get("uachieve_audit")?.state).toBe("connected");

      const sem = await store.getSemester();
      expect(sem.meetings.map((m) => `${m.courseCode} ${m.day} ${m.startTime} ${m.crn}`)).toEqual([
        "SYNTH 1001 Mon 10:00 4242",
        "SYNTH 1001 Wed 10:00 4242",
      ]);
      // The schedule course is the Brightspace course, linked by code.
      expect(sem.meetings[0]!.courseId).toBe(sem.courses.find((c) => c.code === "SYNTH 1001")?.id);
      expect(sem.exams.map((e) => `${e.courseCode} ${e.examType} ${e.date} ${e.location}`)).toEqual(
        ["SYNTH 1001 Final 2026-12-14 1 Example St (GYM) A"],
      );
      expect(sem.transcript.map((t) => `${t.courseCode} ${t.finalGrade} ${t.gpaHours}`)).toEqual([
        "SYNTH 1000 A 3",
      ]);
      expect(sem.profile).toMatchObject({ cumulativeGpa: 9, gpaScale: 10, totalEarnedCredits: 3 });
      expect(sem.holds).toEqual([]);
      expect(sem.degreeAudit?.requirements.map((r) => `${r.title} ${r.status}`)).toEqual([
        "Total Units Summary - 120 units incomplete",
      ]);
      expect(
        sem.sources.some(
          (s) =>
            s.kind === "banner_schedule" && s.url != null && new URL(s.url).origin === PS_ORIGIN,
        ),
      ).toBe(true);

      // Every request stays on uoCampus, enters through the Student Center or the audit page, and the
      // term postback carries the page's own state plus the chosen (current) term row.
      expect(portal.calls.map((c) => `${c.method} ${c.path.replace(PS_BASE, "")}`)).toEqual([
        "GET SSR_SSENRL_LIST.GBL",
        "POST SSR_SSENRL_LIST.GBL",
        "GET SSR_SSENRL_EXAM_L.GBL",
        "POST SSR_SSENRL_EXAM_L.GBL",
        "GET SSS_MY_CRSEHIST.GBL",
        "GET SSS_STUDENT_CENTER.GBL",
        "GET SAA_SS_DPR_ADB.GBL",
        "POST SAA_SS_DPR_ADB.GBL",
      ]);
      expect(portal.calls[0]!.entryUrl).toBe(`${PS_ORIGIN}${PS_BASE}SSS_STUDENT_CENTER.GBL`);
      const schedulePost = new URLSearchParams(portal.calls[1]!.body);
      expect(schedulePost.get("ICAction")).toBe("DERIVED_SSS_SCT_SSR_PB_GO");
      expect(schedulePost.get("ICSID")).toBe("sid");
      expect(schedulePost.get("SSR_DUMMY_RECV1$sels$0")).toBe("1");
      expect(new URLSearchParams(portal.calls[7]!.body).get("ICAction")).toBe(
        "DERIVED_SAA_DPR_SSS_EXPAND_ALL",
      );
    } finally {
      await store.close();
    }
  }, 30_000);

  it("reports a uoCampus page failure as an error instead of a partial sync", async () => {
    for (const fail of ["history", "expand"] as const) {
      const dir = makeTempDir();
      const store = createSqliteSemesterStore({ dataDir: dir });
      const portal = makeUoCampusPortal({ fail });
      const bridge: BrightspaceBridge = {
        openSignInWindow: async () => undefined,
        checkSession: async () => true,
        clearSession: async () => undefined,
        fetchJson: makeWorkingBrightspaceJsonHandler(),
        fetchPortalPage: portal.fetchPortalPage,
      };
      try {
        const brightspace = createBrightspaceService({ store, bridge });
        const res = await syncUniversityAll({
          store,
          bridge,
          brightspace,
          universityId: "uottawa",
        });
        const byProvider = new Map(res.connections.map((c) => [c.provider, c]));
        const sem = await store.getSemester();
        if (fail === "history") {
          expect(byProvider.get("banner_sis")?.state).toBe("error");
          expect(byProvider.get("banner_sis")?.error).toMatch(/Course History.*500/);
          expect(byProvider.get("uachieve_audit")?.state).toBe("connected");
        } else {
          // A collapsed report hides satisfied groups, so it is never saved as the audit.
          expect(byProvider.get("uachieve_audit")?.state).toBe("error");
          expect(sem.degreeAudit).toBeUndefined();
          expect(byProvider.get("banner_sis")?.state).toBe("connected");
        }
      } finally {
        await store.close();
      }
    }
  }, 30_000);

  it("marks uoCampus as needing sign-in when SSO bounces, without touching other rows' truth", async () => {
    const dir = makeTempDir();
    const store = createSqliteSemesterStore({ dataDir: dir });
    const portal = makeUoCampusPortal({ lose: "schedule" });
    const bridge: BrightspaceBridge = {
      openSignInWindow: async () => undefined,
      checkSession: async () => true,
      clearSession: async () => undefined,
      fetchJson: makeWorkingBrightspaceJsonHandler(),
      fetchPortalPage: portal.fetchPortalPage,
    };
    try {
      const brightspace = createBrightspaceService({ store, bridge });
      const res = await syncUniversityAll({ store, bridge, brightspace, universityId: "uottawa" });
      const byProvider = new Map(res.connections.map((c) => [c.provider, c]));
      expect(byProvider.get("brightspace")?.state).toBe("connected");
      expect(byProvider.get("banner_sis")?.state).toBe("needs_reauth");
      expect(byProvider.get("banner_sis")?.error).toMatch(/uoCampus/);
      expect(byProvider.get("uachieve_audit")?.state).toBe("connected");
      expect(res.connections.every((c) => c.state !== "syncing")).toBe(true);
    } finally {
      await store.close();
    }
  }, 30_000);
});
