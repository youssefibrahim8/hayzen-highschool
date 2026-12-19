import { afterEach, expect, it, vi } from "vitest";
import { getUniversity, registerUniversity } from "@hayzen/core";
import { moodleCoursesCall, isMoodleCall } from "@hayzen/core/moodle";
import { createBrightspaceService } from "../brightspace/sync.js";
import type { BrightspaceBridge } from "../interfaces.js";
import { createSqliteSemesterStore } from "../store/sqlite-store.js";
import { cleanupTempDirs, makeTempDir } from "../test-support.js";

afterEach(cleanupTempDirs);
it("imports only current Moodle deadlines, proposes changes, and treats expired sessions as signed out", async () => {
  const id = "synthetic-moodle";
  const origin = "https://moodle.example.invalid";
  const { gpaMaximum, gradePoints, letterGrades } = getUniversity();
  registerUniversity({
    id,
    name: "Synthetic Moodle",
    shortName: "Synthetic",
    domain: "example.invalid",
    portalName: "School",
    portalUrl: origin,
    courseExample: "SYN 1001",
    gpaMaximum,
    gradePoints,
    letterGrades,
    lms: { driver: "moodle_lms", origin, basePath: "/learn", timeZone: "America/Toronto" },
  });
  const store = createSqliteSemesterStore({ dataDir: makeTempDir() });
  const item = {
    id: 81,
    course: { id: 7 },
    eventtype: "due",
    activityname: "First essay",
    instance: 14,
    modulename: "assign",
    timesort: 1801234567,
  };
  let expired = false;
  const bridge: BrightspaceBridge = {
    openSignInWindow: vi.fn(async () => {}),
    checkSession: async () => true,
    clearSession: async () => {},
    fetchJson: async (_, call) => {
      expect(isMoodleCall(call)).toBe(true);
      const data =
        call === moodleCoursesCall
          ? { courses: [{ id: 7, shortname: "SYN", fullname: "Sample" }] }
          : { events: [item, item, { ...item, course: { id: 8 }, instance: 22 }] };
      return {
        status: 200,
        isJson: true,
        redirectedToSso: false,
        data: [
          expired
            ? { error: true, exception: { errorcode: "invalidsesskey" } }
            : { error: false, data },
        ],
      };
    },
  };
  try {
    await store.updateSettings({ universityId: id });
    const svc = createBrightspaceService({ store, bridge });
    await svc.syncNow(id);
    const first = await store.getSemester();
    expect(first.assessments).toHaveLength(1);
    expect(first.assessments[0]?.url).toBe(origin + "/learn/mod/assign/view.php?id=14");
    expect(first.assessments[0]?.due?.instant).toBe(new Date(item.timesort * 1000).toISOString());
    item.timesort += 86400;
    expect((await svc.syncNow(id)).changesProposed).toBe(1);
    expect((await store.getSemester()).assessments[0]?.due).toEqual(first.assessments[0]?.due);
    expired = true;
    await expect(svc.syncNow(id)).rejects.toMatchObject({ code: "Unauthorized" });
    expect((await store.getConnection()).state).toBe("needs_reauth");
    expect(bridge.openSignInWindow).not.toHaveBeenCalled();
  } finally {
    await store.close();
  }
});
