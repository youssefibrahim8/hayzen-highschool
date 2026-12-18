import { describe, expect, it } from "vitest";
import type {
  Assessment,
  AssessmentId,
  ClassMeeting,
  CourseId,
  MeetingId,
  SemesterView,
} from "@hayzen/contracts";
import { createDemoSemester } from "./demo.js";
import { buildDayTimeline, weekdayOfDate } from "./day.js";

const TZ = "America/Toronto";
// Wednesday, November 18, 2026, 9:40 local.
const NOW = new Date("2026-11-18T14:40:00.000Z");

function meeting(
  id: string,
  start: string,
  end: string,
  extra: Partial<ClassMeeting> = {},
): ClassMeeting {
  return {
    id: id as MeetingId,
    courseId: "c1" as CourseId,
    kind: "Lecture",
    day: "Wed",
    startTime: start,
    endTime: end,
    ...extra,
  } as ClassMeeting;
}

function assessment(
  id: string,
  due: Assessment["due"],
  extra: Partial<Assessment> = {},
): Assessment {
  const base = createDemoSemester(NOW).assessments[0]!;
  return {
    ...base,
    id: id as AssessmentId,
    courseId: "c1" as CourseId,
    due,
    score: null,
    state: "upcoming",
    ...extra,
  };
}

function semester(meetings: ClassMeeting[], assessments: Assessment[] = []): SemesterView {
  const demo = createDemoSemester(NOW);
  return {
    ...demo,
    courses: [{ ...demo.courses[0]!, id: "c1" as CourseId }],
    meetings,
    assessments,
  };
}

describe("weekdayOfDate", () => {
  it("names the weekday of a calendar date", () => {
    expect(weekdayOfDate("2026-11-18")).toBe("Wed");
    expect(weekdayOfDate("2026-11-22")).toBe("Sun");
  });
});

describe("buildDayTimeline", () => {
  it("orders classes and marks the ones already over", () => {
    const s = semester([meeting("m2", "13:05", "14:25"), meeting("m1", "08:35", "09:25")]);
    const day = buildDayTimeline(s, "2026-11-18", NOW, TZ, { minFreeMinutes: 600 });
    expect(day.map((e) => (e.kind === "class" ? [e.meeting.id, e.status] : e.kind))).toEqual([
      ["m1", "done"],
      ["m2", "upcoming"],
    ]);
  });

  it("offers free gaps between classes, starting no earlier than now", () => {
    const s = semester([meeting("m1", "08:35", "09:25"), meeting("m2", "11:30", "12:00")]);
    const free = buildDayTimeline(s, "2026-11-18", NOW, TZ).filter((e) => e.kind === "free");
    expect(free).toEqual([{ kind: "free", startMin: 9 * 60 + 40, endMin: 11 * 60 + 30 }]);
  });

  it("drops gaps shorter than the minimum", () => {
    const s = semester([meeting("m1", "10:05", "11:25"), meeting("m2", "11:35", "12:55")]);
    expect(buildDayTimeline(s, "2026-11-18", NOW, TZ).some((e) => e.kind === "free")).toBe(false);
  });

  it("puts work due that day at its time, and date-only work last", () => {
    const s = semester(
      [meeting("m1", "13:05", "14:25")],
      [
        assessment("a-date", { date: "2026-11-18", tz: TZ, dateOnly: true }),
        assessment("a-noon", { instant: "2026-11-18T17:00:00.000Z", tz: TZ, dateOnly: false }),
        assessment("a-other-day", { date: "2026-11-19", tz: TZ, dateOnly: true }),
        assessment(
          "a-done",
          { date: "2026-11-18", tz: TZ, dateOnly: true },
          { state: "submitted" },
        ),
      ],
    );
    const day = buildDayTimeline(s, "2026-11-18", NOW, TZ);
    expect(day.map((e) => (e.kind === "due" ? e.assessment.id : e.kind))).toEqual([
      "a-noon",
      "class",
      "a-date",
    ]);
    expect(day[0]).toMatchObject({ kind: "due", atMin: 12 * 60 });
  });

  it("skips meetings outside their term dates or on other weekdays", () => {
    const s = semester([
      meeting("old", "10:00", "11:00", { endDate: "2026-11-01" }),
      meeting("thu", "10:00", "11:00", { day: "Thu" }),
    ]);
    expect(buildDayTimeline(s, "2026-11-18", NOW, TZ)).toEqual([]);
  });

  it("treats a future day's classes as all upcoming with every gap open", () => {
    const s = semester([
      meeting("m1", "08:00", "09:00", { day: "Thu" }),
      meeting("m2", "12:00", "13:00", { day: "Thu" }),
    ]);
    const day = buildDayTimeline(s, "2026-11-19", NOW, TZ);
    expect(
      day
        .filter((e) => e.kind === "class")
        .every((e) => e.kind === "class" && e.status === "upcoming"),
    ).toBe(true);
    expect(day.find((e) => e.kind === "free")).toEqual({
      kind: "free",
      startMin: 9 * 60,
      endMin: 12 * 60,
    });
  });
});
