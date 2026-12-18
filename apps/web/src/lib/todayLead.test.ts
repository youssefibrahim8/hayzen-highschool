import type { Assessment, ClassMeeting, Course } from "@hayzen/contracts";
import type { DayEntry } from "@hayzen/core";
import { describe, expect, it } from "vitest";
import type { NextClassInfo } from "./schedule";
import { todayLead } from "./todayLead";

const clock = (m: number) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`;
const dayName = () => "Friday";
const course = { code: "SYSC 2310" } as Course;
const meeting = {
  kind: "Lecture",
  startTime: "10:05",
  endTime: "11:25",
  location: "Mackenzie 3380",
} as ClassMeeting;
const a3 = { title: "Assignment 3" } as Assessment;

function next(status: NextClassInfo["status"], minutesUntil: number | null = null): NextClassInfo {
  return { meeting, course, date: "2026-11-18", status, minutesUntil };
}

describe("todayLead", () => {
  it("leads with the next class and where it is", () => {
    const lead = todayLead({ next: next("upcoming", 25), today: [], nowMin: 580, clock, dayName });
    expect(lead).toEqual({
      headline: "SYSC 2310 lecture in 25 min",
      place: "Mackenzie 3380",
      follow: null,
    });
  });

  it("says until when during class", () => {
    expect(
      todayLead({ next: next("in_progress"), today: [], nowMin: 620, clock, dayName }).headline,
    ).toBe("SYSC 2310 lecture until 11:25");
  });

  it("follows with tonight's deadline and the next free stretch", () => {
    const today: DayEntry[] = [
      { kind: "free", startMin: 690, endMin: 785 },
      { kind: "due", atMin: 23 * 60 + 59, assessment: a3, course: undefined },
    ];
    const lead = todayLead({ next: next("upcoming", 25), today, nowMin: 580, clock, dayName });
    expect(lead.follow).toBe(
      "After that, Assignment 3 is due tonight at 23:59. You're free 11:30 to 13:05.",
    );
  });

  it("leads with a deadline when classes are over", () => {
    const today: DayEntry[] = [
      { kind: "due", atMin: 17 * 60 + 30, assessment: a3, course: undefined },
    ];
    const lead = todayLead({ next: next("later"), today, nowMin: 900, clock, dayName });
    expect(lead).toEqual({
      headline: "Assignment 3 is due tonight at 17:30",
      place: null,
      follow: "Next class: SYSC 2310 lecture, Friday at 10:05.",
    });
  });

  it("ignores deadlines that already passed today", () => {
    const today: DayEntry[] = [{ kind: "due", atMin: 9 * 60, assessment: a3, course: undefined }];
    expect(todayLead({ next: null, today, nowMin: 900, clock, dayName })).toEqual({
      headline: "Nothing scheduled this week",
      place: null,
      follow: null,
    });
  });
});
