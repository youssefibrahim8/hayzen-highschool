import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { CourseId } from "@hayzen/contracts";
import { getUniversity, MAX_ANNOUNCEMENTS_PER_COURSE, registerUniversity } from "@hayzen/core";
import {
  canvasAnnouncementsPath,
  canvasAssignmentsPath,
  canvasCoursesPath,
} from "@hayzen/core/canvas";
import { createBrightspaceService } from "../brightspace/sync.js";
import type { BrightspaceBridge, BrightspaceFetchResult } from "../interfaces.js";
import { startRpcServer } from "../rpc/ws-server.js";
import { createDevFileSecretStore } from "../secrets/file-secret-store.js";
import { createSqliteSemesterStore } from "../store/sqlite-store.js";
import { cleanupTempDirs, connectRpc, makeTempDir, stubAi } from "../test-support.js";
import { syncUniversityAll } from "./university-sync.js";

const origin = "https://canvas.example.invalid";
const id = "synthetic-canvas";
const assignmentPath = canvasAssignmentsPath("9102");
const timestamp = "2026-10-10T05:00:00.000Z";
const canvasCourse = {
  id: "9102",
  course_code: "SYN 1001",
  name: "Synthetic Design",
  term: { name: "Fall 2026" },
};
const row = {
  id: "3702",
  name: "Design memo",
  points_possible: 20,
  due_at: timestamp,
  submission: { score: 18, grade: "18", posted_at: "2026-10-15T12:00:00Z" },
};
const announcement = {
  id: "77",
  context_code: "course_9102",
  title: "New handout",
  message: "<p>Available now</p>",
  posted_at: "2026-10-01T12:00:00Z",
};

const response = (
  data: unknown,
  extra: Partial<BrightspaceFetchResult> = {},
): BrightspaceFetchResult => ({
  status: 200,
  isJson: true,
  redirectedToSso: false,
  data,
  ...extra,
});

beforeAll(() => {
  const baseline = getUniversity();
  registerUniversity({
    id,
    name: "Synthetic Canvas College",
    shortName: "Synthetic",
    domain: "example.invalid",
    portalUrl: origin,
    portalName: "Synthetic Portal",
    courseExample: "SYN 1001",
    gpaMaximum: baseline.gpaMaximum,
    gradePoints: baseline.gradePoints,
    letterGrades: baseline.letterGrades,
    lms: { driver: "canvas_lms", origin, timeZone: "America/Vancouver" },
  });
});
afterEach(cleanupTempDirs);

async function setup(fetch: BrightspaceBridge["fetchJson"]) {
  const dir = makeTempDir();
  const store = createSqliteSemesterStore({ dataDir: dir });
  const bridge: BrightspaceBridge = {
    openSignInWindow: async () => undefined,
    checkSession: async () => true,
    clearSession: async () => undefined,
    fetchJson: vi.fn(fetch),
    endSync: vi.fn(async () => undefined),
  };
  await store.updateSettings({ universityId: id });
  const brightspace = createBrightspaceService({ store, bridge });
  const sync = () => syncUniversityAll({ store, bridge, brightspace, universityId: id });
  return { store, bridge, brightspace, dir, sync };
}

describe("Canvas via university.syncAll", () => {
  it("saves a local paginated, deduplicated and cited semester through the desktop RPC", async () => {
    let due: string | null = row.due_at;
    const state = await setup(async (universityId, path) => {
      expect(universityId).toBe(id);
      if (path === canvasCoursesPath)
        return response([canvasCourse], { link: `<${origin}${path}&page=2>; rel="next"` });
      if (path === canvasCoursesPath + "&page=2") return response([canvasCourse]);
      if (path === assignmentPath)
        return response([{ ...row, due_at: due }], {
          link: `<${origin}${path}&page=2>; rel="next"`,
        });
      if (path === assignmentPath + "&page=2")
        return response([
          { ...row, due_at: due },
          { id: 3703, name: "Lab" },
        ]);
      if (path === canvasAnnouncementsPath("9102")) return response([announcement]);
      throw new Error("Unexpected fixture request");
    });
    const { bridge, store, brightspace, dir } = state;
    // Seed a Brightspace course in the same store. Canvas never prunes another LMS's data.
    await store.applyBrightspaceSync({
      universityId: "carleton",
      courses: [
        {
          id: "course_bs_old" as CourseId,
          code: "OLD",
          color: "moss",
          universityId: "carleton",
          name: "Other LMS data",
          term: "Winter 2026",
        },
      ],
      assessments: [],
      sources: [],
      proposedChanges: [],
      syncedAt: timestamp,
    });
    const rpc = await startRpcServer({
      version: "2.0-test",
      dataDir: dir,
      store,
      secrets: createDevFileSecretStore(dir),
      brightspace,
      bridge,
      ai: stubAi,
    });
    const client = await connectRpc(rpc.wsUrl, rpc.token);
    try {
      const first = await client.call("university.syncAll", { universityId: id });
      expect(first).toMatchObject({
        ok: true,
        result: {
          coursesSynced: 1,
          changesProposed: 0,
          connections: [{ state: "connected", universityId: id }],
        },
      });
      const saved = await client.call("semester.get", {});
      expect(saved).toMatchObject({
        ok: true,
        result: {
          courses: expect.arrayContaining([
            expect.objectContaining({ id: "course_bs_old" }),
            expect.objectContaining({
              id: `course_canvas_${id}_9102`,
              lmsUrl: `${origin}/courses/9102`,
            }),
          ]),
          assessments: expect.arrayContaining([
            expect.objectContaining({
              id: `asmt_canvas_${id}_9102_3702`,
              state: "graded",
              score: 90,
              weight: null,
              due: expect.objectContaining({ instant: timestamp }),
            }),
            expect.objectContaining({ id: `asmt_canvas_${id}_9102_3703`, score: null }),
          ]),
          announcements: [expect.objectContaining({ body: "Available now" })],
        },
      });
      const source = await client.call("source.get", {
        id: `src_canvas_assignment_${id}_9102_3702`,
      });
      expect(source).toMatchObject({
        ok: true,
        result: { kind: "canvas_assignment", quote: expect.stringContaining("18 / 20 points") },
      });
      due = "2026-10-11T05:00:00.000Z";
      expect(await client.call("university.syncAll", { universityId: id })).toMatchObject({
        ok: true,
        result: { coursesSynced: 1, changesProposed: 1 },
      });
      const semester = await store.getSemester();
      expect(semester.assessments).toHaveLength(2);
      expect(semester.assessments.find(({ title }) => title === row.name)?.due?.instant).toBe(
        timestamp,
      );
      expect(semester.changes).toEqual([
        expect.objectContaining({
          field: "due",
          proposedBy: "canvas_sync",
          newValue: expect.objectContaining({ instant: due }),
        }),
      ]);
      expect(await client.call("university.syncAll", { universityId: id })).toMatchObject({
        ok: true,
        result: { changesProposed: 0 },
      });
      const proposed = semester.changes[0]!;
      expect(proposed.oldDisplay).toBe("2026-10-09 22:00");
      expect(proposed.newDisplay).toBe("2026-10-10 22:00");
      expect(await client.call("change.approve", { id: proposed.id })).toMatchObject({ ok: true });

      due = null;
      expect(await client.call("university.syncAll", { universityId: id })).toMatchObject({
        ok: true,
        result: { changesProposed: 1 },
      });
      const removed = (await store.getSemester()).changes.find(
        (event) => event.status === "pending",
      )!;
      expect(removed).toMatchObject({ field: "due", newValue: null, newDisplay: "No due date" });
      expect(await client.call("change.approve", { id: removed.id })).toMatchObject({ ok: true });
      expect(
        (await store.getSemester()).assessments.find(({ title }) => title === row.name)?.due,
      ).toBeUndefined();

      due = "2026-10-12T05:00:00.000Z";
      expect(await client.call("university.syncAll", { universityId: id })).toMatchObject({
        ok: true,
        result: { changesProposed: 1 },
      });
      const readded = (await store.getSemester()).changes.find(
        (event) => event.status === "pending",
      )!;
      expect(readded).toMatchObject({ field: "due", oldValue: null, oldDisplay: "No due date" });
      expect(await client.call("change.approve", { id: readded.id })).toMatchObject({ ok: true });
      expect(
        (await store.getSemester()).assessments.find(({ title }) => title === row.name)?.due
          ?.instant,
      ).toBe(due);
    } finally {
      client.close();
      await rpc.close();
      await store.close();
    }
  });

  it("does not save a partial snapshot after a signed-out response", async () => {
    const { store, sync, bridge } = await setup(async (_uni, path) => {
      if (path === canvasCoursesPath) return response([canvasCourse]);
      return response(null, { redirectedToSso: true, status: 302, isJson: false });
    });
    try {
      await expect(sync()).rejects.toMatchObject({ code: "Unauthorized" });
      expect(await store.getConnection()).toMatchObject({ state: "needs_reauth", courseCount: 0 });
      expect((await store.getSemester()).courses.some((course) => course.universityId === id)).toBe(
        false,
      );
      expect(bridge.endSync).toHaveBeenCalled();
    } finally {
      await store.close();
    }
  });

  it("retries short 429 and negative-bucket 403 rate limits, skips forbidden notices, and caps announcements", async () => {
    let coursesAttempts = 0;
    let asmtAttempts = 0;
    const secondCourse = { ...canvasCourse, id: "9103", term: { name: "Winter 2027" } };
    const manyAnnouncements = Array.from(
      { length: MAX_ANNOUNCEMENTS_PER_COURSE + 5 },
      (_, idx) => ({
        ...announcement,
        id: String(100 + idx),
        title: `Notice ${idx + 1}`,
        posted_at: new Date(Date.UTC(2026, 9, 1, idx)).toISOString(),
      }),
    );
    const { store, sync } = await setup(async (_uni, path) => {
      if (path === canvasCoursesPath)
        return ++coursesAttempts === 1
          ? response(null, { status: 429, retryAfter: "0" })
          : response([canvasCourse, secondCourse]);
      if (path === assignmentPath)
        return ++asmtAttempts === 1
          ? response(null, { status: 403, rateLimitRemaining: "-1.5", retryAfter: "0" })
          : response([row]);
      if (path === canvasAssignmentsPath("9103")) return response([]);
      if (path === canvasAnnouncementsPath("9102")) return response(manyAnnouncements);
      return response(null, { status: 403 });
    });
    try {
      expect(await sync()).toMatchObject({ coursesSynced: 2 });
      expect(coursesAttempts).toBe(2);
      expect(asmtAttempts).toBe(2);
      const { announcements } = await store.getSemester();
      expect(announcements).toHaveLength(MAX_ANNOUNCEMENTS_PER_COURSE);
      expect(announcements[0]?.title).toBe(`Notice ${MAX_ANNOUNCEMENTS_PER_COURSE + 5}`);
    } finally {
      await store.close();
    }
  });

  it("halts paging rather than following out-of-scope links or cycles", async () => {
    const { store, sync, bridge } = await setup(async (_uni, path) =>
      response([canvasCourse], { link: `<${origin}${path}>; rel="next"` }),
    );
    try {
      await expect(sync()).rejects.toThrow(/repeated pages/);
      expect(bridge.fetchJson).toHaveBeenCalledTimes(1);
      expect(await store.getConnection()).toMatchObject({ state: "error", courseCount: 0 });
    } finally {
      await store.close();
    }
  });
});
