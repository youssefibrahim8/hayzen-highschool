import type { Assessment, ClassMeeting, ExamEvent, IsoDate } from "@hayzen/contracts";
import { describe, expect, it } from "vitest";
import { agendaEntries, overlapColumns, type DayPlan } from "./CalendarGrids";

describe("overlapColumns", () => {
  it("gives overlapping blocks their own columns and leaves lone blocks full width", () => {
    const slots = overlapColumns([
      { key: "lec", start: 13 * 60 + 5, end: 14 * 60 + 25 },
      { key: "exam", start: 14 * 60, end: 17 * 60 },
      { key: "lab", start: 18 * 60, end: 20 * 60 },
    ]);
    expect(slots.get("lec")).toEqual({ col: 0, cols: 2 });
    expect(slots.get("exam")).toEqual({ col: 1, cols: 2 });
    expect(slots.get("lab")).toEqual({ col: 0, cols: 1 });
  });

  it("reuses a freed column inside one cluster", () => {
    const slots = overlapColumns([
      { key: "a", start: 600, end: 720 },
      { key: "b", start: 630, end: 660 },
      { key: "c", start: 670, end: 700 },
    ]);
    expect(slots.get("a")).toEqual({ col: 0, cols: 2 });
    expect(slots.get("b")).toEqual({ col: 1, cols: 2 });
    expect(slots.get("c")).toEqual({ col: 1, cols: 2 });
  });

  it("separates blocks that start at the same time", () => {
    const slots = overlapColumns([
      { key: "x", start: 540, end: 600 },
      { key: "y", start: 540, end: 600 },
    ]);
    expect(new Set([slots.get("x")!.col, slots.get("y")!.col])).toEqual(new Set([0, 1]));
  });
});

describe("agendaEntries", () => {
  it("merges exams, deadlines, and class meetings in chronological order", () => {
    const day: DayPlan = {
      date: "2026-12-23" as IsoDate,
      exams: [
        {
          id: "exam_mid" as ExamEvent["id"],
          courseCode: "SYSC 2310",
          title: "Midterm 1",
          examType: "Midterm",
          date: "2026-12-23" as IsoDate,
          startTime: "11:30" as ExamEvent["startTime"],
          endTime: "12:50" as ExamEvent["endTime"],
          delivery: "in_person",
          alternate: false,
          sourceIds: [],
        },
        {
          id: "exam_tba" as ExamEvent["id"],
          courseCode: "PHIL 2001",
          title: "Deferred Exam",
          examType: "Deferred",
          date: "2026-12-23" as IsoDate,
          startTime: "09:00" as ExamEvent["startTime"],
          endTime: "11:00" as ExamEvent["endTime"],
          delivery: "tba",
          alternate: false,
          deferral: {
            originalDate: "2026-12-20" as IsoDate,
            status: "submitted",
            timeTba: true,
          },
          sourceIds: [],
        },
      ],
      due: [
        {
          id: "asmt_eve" as Assessment["id"],
          courseId: "course_1" as Assessment["courseId"],
          title: "Lab 4",
          kind: "Lab",
          due: {
            instant: "2026-12-23T22:30:00.000Z", // 17:30 EST
            date: "2026-12-23" as IsoDate,
            tz: "America/Toronto",
            dateOnly: false,
          },
          weight: 5,
          score: null,
          state: "upcoming",
          sourceIds: [],
        },
        {
          id: "asmt_date_only" as Assessment["id"],
          courseId: "course_1" as Assessment["courseId"],
          title: "Reading reflection",
          kind: "Assignment",
          due: {
            date: "2026-12-23" as IsoDate,
            tz: "America/Toronto",
            dateOnly: true,
          },
          weight: 2,
          score: null,
          state: "upcoming",
          sourceIds: [],
        },
      ],
      meetings: [
        {
          id: "meet_am" as ClassMeeting["id"],
          courseId: "course_1" as ClassMeeting["courseId"],
          kind: "Lecture",
          day: "Wed",
          startTime: "10:05" as ClassMeeting["startTime"],
          endTime: "11:25" as ClassMeeting["endTime"],
        },
        {
          id: "meet_pm" as ClassMeeting["id"],
          courseId: "course_2" as ClassMeeting["courseId"],
          kind: "Lecture",
          day: "Wed",
          startTime: "13:05" as ClassMeeting["startTime"],
          endTime: "14:25" as ClassMeeting["endTime"],
        },
      ],
    };

    const entries = agendaEntries(day, "America/Toronto");
    const ids = entries.map((e) =>
      e.kind === "exam" ? e.exam.id : e.kind === "due" ? e.assessment.id : e.meeting.id,
    );
    expect(ids).toEqual([
      "exam_tba",
      "meet_am",
      "exam_mid",
      "meet_pm",
      "asmt_eve",
      "asmt_date_only",
    ]);
  });
});
