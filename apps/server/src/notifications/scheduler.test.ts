import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  AppSettingsSchema,
  type AppSettings,
  type AssessmentId,
  type CourseId,
  type DesktopNotice,
  type SemesterOrigin,
  type SemesterView,
} from "@hayzen/contracts";
import { createDemoSemester } from "@hayzen/core";
import type { SemesterStore } from "../interfaces.js";
import { cleanupTempDirs, connectRpc, makeTempDir, startTestServer } from "../test-support.js";
import { createNotificationScheduler, NOTIFICATION_LEDGER_FILE } from "./scheduler.js";

afterEach(cleanupTempDirs);

const NOW = new Date("2026-10-14T16:00:00Z"); // noon in Toronto

function fakeStore(
  over: {
    settings?: Partial<AppSettings>;
    origin?: SemesterOrigin;
    semester?: Partial<SemesterView>;
  } = {},
) {
  const state = {
    settings: AppSettingsSchema.parse({ reminders: true, ...over.settings }),
    origin: over.origin ?? ("real" as SemesterOrigin),
    semester: {
      ...createDemoSemester(NOW),
      origin: "real",
      courses: [
        {
          id: "c1" as CourseId,
          code: "COMP 1405",
          name: "Intro",
          color: "denim",
          term: "Fall 2026",
          universityId: "carleton",
        },
      ],
      assessments: [
        {
          id: "a1" as AssessmentId,
          courseId: "c1" as CourseId,
          title: "Assignment 1",
          kind: "Assignment",
          due: {
            instant: "2026-10-15T03:59:00.000Z",
            date: "2026-10-14",
            tz: "America/Toronto",
            dateOnly: false,
          },
          weight: 10,
          score: null,
          state: "upcoming",
          sourceIds: [],
        },
      ],
      meetings: [],
      exams: [],
      tasks: [],
      ...over.semester,
    } as SemesterView,
  };
  const store = {
    getSettings: async () => state.settings,
    getOrigin: async () => state.origin,
    getSemester: async () => state.semester,
    subscribe: () => () => undefined,
  } as unknown as SemesterStore;
  return { store, state };
}

function recorder() {
  const shown: DesktopNotice[] = [];
  return { shown, notifier: { show: (n: DesktopNotice) => (shown.push(n), true) } };
}

describe("notification scheduler", () => {
  it("does nothing while reminders are off", async () => {
    const { store } = fakeStore({ settings: { reminders: false } });
    const { shown, notifier } = recorder();
    const s = createNotificationScheduler({ store, notifier, now: () => NOW, autoStart: false });
    expect(await s.check()).toBe(0);
    expect(shown).toEqual([]);
  });

  it("shows a due reminder once, and not again after a restart", async () => {
    const dir = makeTempDir("hayzen-notify-");
    const { store } = fakeStore();
    const first = recorder();
    const s1 = createNotificationScheduler({
      store,
      notifier: first.notifier,
      dataDir: dir,
      now: () => NOW,
      autoStart: false,
    });
    expect(await s1.check()).toBe(1);
    expect(first.shown[0]).toMatchObject({
      title: "COMP 1405 · Assignment 1",
      route: "/courses/c1",
    });
    expect(await s1.check()).toBe(0);
    s1.close();

    const ledgerPath = join(dir, NOTIFICATION_LEDGER_FILE);
    expect(existsSync(ledgerPath)).toBe(true);
    // The ledger holds keys and ids only, never titles or grades.
    expect(readFileSync(ledgerPath, "utf8")).not.toContain("Assignment 1");

    const second = recorder();
    const s2 = createNotificationScheduler({
      store,
      notifier: second.notifier,
      dataDir: dir,
      now: () => NOW,
      autoStart: false,
    });
    expect(await s2.check()).toBe(0);

    s2.reset();
    expect(existsSync(ledgerPath)).toBe(false);
  });

  it("never notifies about demo data", async () => {
    const { store } = fakeStore({ origin: "demo" });
    const { shown, notifier } = recorder();
    const s = createNotificationScheduler({ store, notifier, now: () => NOW, autoStart: false });
    expect(await s.check()).toBe(0);
    expect(shown).toEqual([]);
  });

  it("re-seeds grades when reminders are switched back on, so old grades stay quiet", async () => {
    const { store, state } = fakeStore({ semester: { assessments: [] } });
    const { shown, notifier } = recorder();
    const s = createNotificationScheduler({ store, notifier, now: () => NOW, autoStart: false });
    await s.check(); // course c1 now known
    state.settings = { ...state.settings, reminders: false };
    await s.check();
    state.semester = {
      ...state.semester,
      assessments: [
        {
          id: "g1" as AssessmentId,
          courseId: "c1" as CourseId,
          title: "Quiz 1",
          kind: "Quiz",
          weight: 5,
          score: 90,
          state: "graded",
          sourceIds: [],
        },
      ],
    };
    state.settings = { ...state.settings, reminders: true };
    expect(await s.check()).toBe(0);
    expect(shown).toEqual([]);
  });

  it("sends a test notification through the notifier", () => {
    const { store } = fakeStore();
    const { shown, notifier } = recorder();
    const s = createNotificationScheduler({ store, notifier, now: () => NOW, autoStart: false });
    expect(s.test()).toBe(true);
    expect(shown[0]).toMatchObject({ kind: "test", route: "/settings" });
  });
});

describe("calendar & notification RPCs", () => {
  it("exports the semester as an .ics file and reports no notifier in a bare server", async () => {
    const server = await startTestServer();
    const client = await connectRpc(server.rpc.wsUrl, server.rpc.token, "app://hayzen");
    try {
      await client.call("demo.load");
      const res = await client.call("calendar.exportIcs");
      expect(res.ok).toBe(true);
      const out = (res as { result: { filename: string; ics: string; eventCount: number } }).result;
      expect(out.filename).toMatch(/^hayzen-[a-z0-9-]+\.ics$/);
      expect(out.ics.startsWith("BEGIN:VCALENDAR\r\n")).toBe(true);
      expect(out.eventCount).toBeGreaterThan(0);

      const test = await client.call("notifications.test");
      expect(test).toMatchObject({ ok: true, result: { shown: false } });
    } finally {
      client.close();
      await server.close();
    }
  });
});
