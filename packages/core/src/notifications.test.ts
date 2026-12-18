import { describe, expect, it } from "vitest";
import {
  NotificationPrefsSchema,
  type Assessment,
  type AssessmentId,
  type ClassMeeting,
  type CourseId,
  type ExamEvent,
  type ExamId,
  type MeetingId,
  type NotificationPrefs,
  type SemesterView,
  type Task,
  type TaskId,
} from "@hayzen/contracts";
import { createDemoSemester } from "./demo.js";
import {
  EMPTY_NOTIFICATION_LEDGER,
  inQuietHours,
  parseNotificationLedger,
  planNotifications,
  type NotificationLedger,
} from "./notifications.js";

const TZ = "America/Toronto";
const C1 = "c1" as CourseId;
const C2 = "c2" as CourseId;
const DEFAULTS: NotificationPrefs = NotificationPrefsSchema.parse({});
const PREFS: NotificationPrefs = { ...DEFAULTS, quietHours: false, classes: false };

function assessment(over: Omit<Partial<Assessment>, "id"> & { id: string }): Assessment {
  return {
    courseId: C1,
    title: "Assignment 1",
    kind: "Assignment",
    weight: 10,
    score: null,
    state: "upcoming",
    sourceIds: [],
    ...over,
    id: over.id as AssessmentId,
  };
}

function semester(over: Partial<SemesterView> = {}): SemesterView {
  return {
    ...createDemoSemester(new Date("2026-10-01T12:00:00Z")),
    origin: "real",
    courses: [
      {
        id: C1,
        code: "COMP 1405",
        name: "Intro",
        color: "denim",
        term: "Fall 2026",
        universityId: "carleton",
      },
      {
        id: C2,
        code: "MATH 1104",
        name: "Linear algebra",
        color: "moss",
        term: "Fall 2026",
        universityId: "carleton",
      },
    ],
    assessments: [],
    meetings: [],
    exams: [],
    tasks: [],
    ...over,
  };
}

/** Runs the planner and returns titles + bodies, threading the ledger like the server does. */
function run(
  sem: SemesterView,
  at: string,
  ledger: NotificationLedger = EMPTY_NOTIFICATION_LEDGER,
  prefs: NotificationPrefs = PREFS,
) {
  return planNotifications({ semester: sem, prefs, now: new Date(at), tz: TZ, ledger });
}

// Wed Oct 14 2026, 23:59 in Toronto (EDT, UTC-4).
const DUE_INSTANT = "2026-10-15T03:59:00.000Z";
const timed = assessment({
  id: "a1",
  due: { instant: DUE_INSTANT, date: "2026-10-14", tz: TZ, dateOnly: false },
});

describe("deadline reminders", () => {
  it("reminds a day before and 2 h before, once each, and never twice across a restart", () => {
    const sem = semester({ assessments: [timed] });
    const r1 = run(sem, "2026-10-14T04:30:00Z"); // 00:30 local, 23.5 h before
    expect(r1.notices).toHaveLength(1);
    expect(r1.notices[0]).toMatchObject({
      kind: "deadline",
      title: "COMP 1405 · Assignment 1",
      body: "Due today at 11:59 PM",
      route: "/courses/c1",
    });

    const again = run(sem, "2026-10-14T16:00:00Z", r1.ledger);
    expect(again.notices).toEqual([]);

    // Restart: the ledger round-trips through JSON on disk.
    const restored = parseNotificationLedger(JSON.parse(JSON.stringify(again.ledger)));
    const r2 = run(sem, "2026-10-15T02:30:00Z", restored); // 22:30 local, 89 min before
    expect(r2.notices.map((n) => n.body)).toEqual(["Due in 89 min (11:59 PM)"]);
    expect(run(sem, "2026-10-15T03:00:00Z", r2.ledger).notices).toEqual([]);
  });

  it("starting late shows only the most specific reminder", () => {
    const r = run(semester({ assessments: [timed] }), "2026-10-15T03:00:00Z");
    expect(r.notices).toHaveLength(1);
    expect(r.notices[0]?.key).toContain(":120");
    expect(r.notices[0]?.body).toMatch(/^Due in 59 min/);
  });

  it("stays quiet for submitted, excused, graded, closed and past work", () => {
    const due = timed.due!;
    const sem = semester({
      assessments: [
        assessment({ id: "s", due, state: "submitted" }),
        assessment({ id: "t", due, submissionTracked: true, submittedAt: "2026-10-13T12:00:00Z" }),
        assessment({ id: "e", due, state: "excused" }),
        assessment({ id: "g", due, state: "graded", score: 80 }),
        assessment({ id: "c", due, submittable: false }),
        assessment({
          id: "p",
          due: { instant: "2026-10-14T03:00:00.000Z", date: "2026-10-13", tz: TZ, dateOnly: false },
        }),
      ],
    });
    const r = run(sem, "2026-10-15T02:30:00Z");
    expect(r.notices.filter((n) => n.kind === "deadline")).toEqual([]);
  });

  it("date-only work is reminded at 9:00 on whole days, not at midnight", () => {
    const a = assessment({ id: "d", due: { date: "2026-10-16", tz: TZ, dateOnly: true } });
    const sem = semester({ assessments: [a] });
    expect(run(sem, "2026-10-15T12:00:00Z").notices).toEqual([]); // 08:00 local the day before
    const eve = run(sem, "2026-10-15T13:05:00Z"); // 09:05 local
    expect(eve.notices.map((n) => n.body)).toEqual(["Due tomorrow"]);
    const day = run(sem, "2026-10-16T13:05:00Z", eve.ledger);
    expect(day.notices.map((n) => n.body)).toEqual(["Due today"]);
  });

  it("a moved deadline is a new reminder", () => {
    const sem = semester({ assessments: [timed] });
    const r1 = run(sem, "2026-10-14T16:00:00Z");
    const moved = semester({
      assessments: [
        {
          ...timed,
          due: { instant: "2026-10-16T03:59:00.000Z", date: "2026-10-15", tz: TZ, dateOnly: false },
        },
      ],
    });
    expect(run(moved, "2026-10-15T16:00:00Z", r1.ledger).notices).toHaveLength(1);
  });

  it("covers the student's own dated tasks, not finished ones", () => {
    const task = (id: string, done: boolean): Task => ({
      id: id as TaskId,
      title: `Read chapter ${id}`,
      done,
      due: { instant: DUE_INSTANT, date: "2026-10-14", tz: TZ, dateOnly: false },
      createdAt: "2026-10-01T12:00:00Z",
    });
    const r = run(semester({ tasks: [task("4", false), task("5", true)] }), "2026-10-15T02:30:00Z");
    expect(r.notices.map((n) => n.title)).toEqual(["Read chapter 4"]);
    expect(r.notices[0]?.route).toBe("/today");
  });

  it("collapses a burst into one line", () => {
    const many = ["a", "b", "c", "d"].map((id, i) =>
      assessment({ id, courseId: i % 2 ? C2 : C1, due: timed.due }),
    );
    const r = run(semester({ assessments: many }), "2026-10-14T16:00:00Z");
    expect(r.notices).toHaveLength(1);
    expect(r.notices[0]).toMatchObject({
      title: "4 deadlines coming up",
      body: "COMP 1405, MATH 1104",
      route: "/today",
    });
    expect(run(semester({ assessments: many }), "2026-10-14T16:30:00Z", r.ledger).notices).toEqual(
      [],
    );
  });
});

describe("quiet hours", () => {
  it("wraps past midnight", () => {
    expect(inQuietHours(23 * 60, "22:00", "08:00")).toBe(true);
    expect(inQuietHours(7 * 60 + 59, "22:00", "08:00")).toBe(true);
    expect(inQuietHours(8 * 60, "22:00", "08:00")).toBe(false);
    expect(inQuietHours(13 * 60, "12:00", "14:00")).toBe(true);
    expect(inQuietHours(13 * 60, "12:00", "12:00")).toBe(false);
  });

  it("holds reminders until quiet hours end, then shows what still matters", () => {
    const early = assessment({
      id: "q",
      due: { instant: "2026-10-15T13:00:00.000Z", date: "2026-10-15", tz: TZ, dateOnly: false },
    }); // 09:00 local
    const sem = semester({ assessments: [early] });
    const prefs = { ...PREFS, quietHours: true };
    expect(run(sem, "2026-10-15T03:30:00Z", EMPTY_NOTIFICATION_LEDGER, prefs).notices).toEqual([]); // 23:30 local
    const morning = run(sem, "2026-10-15T12:00:00Z", EMPTY_NOTIFICATION_LEDGER, prefs); // 08:00 local
    expect(morning.notices.map((n) => n.body)).toEqual(["Due in 1 hour (9:00 AM)"]);
  });
});

describe("exams", () => {
  const exam = (date: string, startTime: string): ExamEvent => ({
    id: `exam_${date}` as ExamId,
    courseId: C1,
    courseCode: "COMP 1405",
    title: "Final",
    examType: "Final",
    date,
    startTime,
    endTime: "12:00",
    location: "Fieldhouse",
    delivery: "in_person",
    alternate: false,
    sourceIds: [],
  });

  it("reminds the evening before and an hour before", () => {
    const sem = semester({ exams: [exam("2026-12-10", "09:00")] });
    expect(run(sem, "2026-12-09T21:00:00Z").notices).toEqual([]); // 16:00 local
    const eve = run(sem, "2026-12-09T23:30:00Z"); // 18:30 local
    expect(eve.notices[0]).toMatchObject({
      kind: "exam",
      title: "COMP 1405 final exam tomorrow",
      body: "9:00 AM · Fieldhouse",
      route: "/calendar",
    });
    const soon = run(sem, "2026-12-10T13:20:00Z", eve.ledger); // 08:20 local
    expect(soon.notices.map((n) => n.title)).toEqual(["COMP 1405 final exam in 40 min"]);
    expect(run(sem, "2026-12-10T14:30:00Z", soon.ledger).notices).toEqual([]);
  });

  it("uses the right UTC offset the day after clocks fall back", () => {
    // Nov 1 2026 Toronto leaves EDT: 09:00 on Nov 2 is 14:00Z, not 13:00Z.
    const sem = semester({ exams: [exam("2026-11-02", "09:00")] });
    expect(run(sem, "2026-11-02T12:30:00Z").notices).toEqual([]); // 07:30 EST, 90 min before
    expect(run(sem, "2026-11-02T13:30:00Z").notices.map((n) => n.title)).toEqual([
      "COMP 1405 final exam in 30 min",
    ]);
  });
});

describe("classes", () => {
  const lecture: ClassMeeting = {
    id: "m1" as MeetingId,
    courseId: C1,
    kind: "Lecture",
    day: "Wed",
    startTime: "10:05",
    endTime: "11:25",
    location: "SA 302",
    startDate: "2026-09-09",
    endDate: "2026-12-09",
  };

  it("reminds shortly before a class on a day it meets, once", () => {
    const sem = semester({ meetings: [lecture] });
    const prefs = { ...PREFS, classes: true };
    const r = run(sem, "2026-10-14T13:57:00Z", EMPTY_NOTIFICATION_LEDGER, prefs); // Wed 09:57
    expect(r.notices[0]).toMatchObject({
      title: "COMP 1405 lecture in 8 min",
      body: "10:05 AM · SA 302",
    });
    expect(run(sem, "2026-10-14T13:59:00Z", r.ledger, prefs).notices).toEqual([]);
    expect(run(sem, "2026-10-15T13:57:00Z", EMPTY_NOTIFICATION_LEDGER, prefs).notices).toEqual([]); // Thursday
    expect(run(sem, "2026-12-16T14:57:00Z", EMPTY_NOTIFICATION_LEDGER, prefs).notices).toEqual([]); // after the term
  });
});

describe("grades and feedback after a sync", () => {
  const graded = (id: string, extra: Partial<Assessment> = {}) =>
    assessment({ id, state: "graded", score: 86.5, displayedGrade: "17.3 / 20", ...extra });

  it("never notifies for grades a course already had when Hayzen first saw it", () => {
    const first = run(
      semester({ assessments: [graded("g1"), graded("g2", { feedback: "Nice work" })] }),
      "2026-10-14T16:00:00Z",
    );
    expect(first.notices).toEqual([]);
    expect(first.ledger.knownCourses).toContain("c1");
  });

  it("announces a new grade without the score by default (lock screen)", () => {
    const base = run(semester({ assessments: [graded("g1")] }), "2026-10-14T16:00:00Z");
    const after = semester({ assessments: [graded("g1"), graded("g3", { title: "Quiz 2" })] });
    const r = run(after, "2026-10-14T17:00:00Z", base.ledger);
    expect(r.notices).toEqual([
      {
        key: "grade:g3",
        kind: "grade",
        title: "COMP 1405 · Quiz 2",
        body: "New grade posted",
        route: "/courses/c1",
      },
    ]);
    expect(JSON.stringify(r.notices)).not.toMatch(/86|17\.3/);
    expect(run(after, "2026-10-14T18:00:00Z", r.ledger).notices).toEqual([]);
  });

  it("shows the score only when the student opts in", () => {
    const base = run(semester(), "2026-10-14T16:00:00Z");
    const r = run(semester({ assessments: [graded("g4")] }), "2026-10-14T17:00:00Z", base.ledger, {
      ...PREFS,
      showGrades: true,
    });
    expect(r.notices[0]?.body).toBe("Graded: 17.3 / 20");
  });

  it("announces new or changed feedback, never its text", () => {
    const base = run(semester({ assessments: [graded("g1")] }), "2026-10-14T16:00:00Z");
    const withFeedback = semester({
      assessments: [graded("g1", { feedback: "See comments on Q3" })],
    });
    const r1 = run(withFeedback, "2026-10-14T17:00:00Z", base.ledger);
    expect(r1.notices).toMatchObject([
      { kind: "feedback", body: "New feedback from your instructor" },
    ]);
    expect(JSON.stringify(r1.notices)).not.toContain("Q3");
    expect(run(withFeedback, "2026-10-14T18:00:00Z", r1.ledger).notices).toEqual([]);
    const edited = semester({
      assessments: [graded("g1", { feedback: "See comments on Q3 and Q4" })],
    });
    expect(run(edited, "2026-10-14T19:00:00Z", r1.ledger).notices).toHaveLength(1);
  });

  it("a grade that arrives with feedback is one notification", () => {
    const base = run(semester(), "2026-10-14T16:00:00Z");
    const r = run(
      semester({ assessments: [graded("g5", { feedback: "Good" })] }),
      "2026-10-14T17:00:00Z",
      base.ledger,
    );
    expect(r.notices.map((n) => n.body)).toEqual(["New grade and feedback posted"]);
  });

  it("grades seen while the kind is off stay quiet when it is switched back on", () => {
    const base = run(semester(), "2026-10-14T16:00:00Z");
    const sem = semester({ assessments: [graded("g6")] });
    const off = run(sem, "2026-10-14T17:00:00Z", base.ledger, { ...PREFS, grades: false });
    expect(off.notices).toEqual([]);
    expect(run(sem, "2026-10-14T18:00:00Z", off.ledger).notices).toEqual([]);
  });

  it("collapses many new grades and keeps their keys while the work exists", () => {
    const base = run(semester(), "2026-10-14T16:00:00Z");
    const sem = semester({ assessments: ["h1", "h2", "h3", "h4", "h5"].map((id) => graded(id)) });
    const r = run(sem, "2026-10-14T17:00:00Z", base.ledger);
    expect(r.notices).toMatchObject([
      { title: "5 new grades posted", body: "COMP 1405", route: "/courses" },
    ]);
    // 200 days later the grade keys are still there, so nothing repeats.
    expect(run(sem, "2027-05-02T17:00:00Z", r.ledger).notices).toEqual([]);
  });
});

describe("morning summary", () => {
  it("sums up today once, only near the chosen time", () => {
    const sem = semester({
      assessments: [timed],
      meetings: [
        {
          id: "m1" as MeetingId,
          courseId: C1,
          kind: "Lecture",
          day: "Wed",
          startTime: "10:05",
          endTime: "11:25",
        },
      ],
    });
    const prefs = { ...PREFS, deadlines: false, summary: true };
    const r = run(sem, "2026-10-14T12:10:00Z", EMPTY_NOTIFICATION_LEDGER, prefs); // 08:10
    expect(r.notices).toEqual([
      {
        key: "summary:2026-10-14",
        kind: "summary",
        title: "Today",
        body: "1 due · 1 class",
        route: "/today",
      },
    ]);
    expect(run(sem, "2026-10-14T12:20:00Z", r.ledger, prefs).notices).toEqual([]);
    expect(run(sem, "2026-10-14T16:00:00Z", EMPTY_NOTIFICATION_LEDGER, prefs).notices).toEqual([]); // noon: stale
  });
});

describe("parseNotificationLedger", () => {
  it("drops malformed entries from disk", () => {
    expect(parseNotificationLedger(null)).toEqual(EMPTY_NOTIFICATION_LEDGER);
    expect(
      parseNotificationLedger({
        sent: { ok: "2026-10-14T16:00:00.000Z", bad: 3, worse: "nope" },
        knownCourses: ["c1", 4],
      }),
    ).toEqual({
      sent: { ok: "2026-10-14T16:00:00.000Z" },
      knownCourses: ["c1"],
    });
  });
});
