import type { ClassMeeting, Course, ExamEvent, IsoDate, SemesterView } from "@hayzen/contracts";
import {
  addCalendarDays,
  clockToMinutes,
  computeCgpaSummary,
  getUniversity,
  getLocalParts,
  selectToday,
} from "@hayzen/core";
import { daysBetween, meetingOccursOn } from "./format";

export interface NextClassInfo {
  readonly meeting: ClassMeeting;
  readonly course: Course | undefined;
  readonly date: IsoDate;
  readonly status: "in_progress" | "upcoming" | "later";
  /** Minutes until start (upcoming today) — null otherwise. */
  readonly minutesUntil: number | null;
}

/** Deterministic "what's my next class": in progress → later today → first meeting in the next 7 days. */
export function findNextClass(semester: SemesterView, now: Date, tz: string): NextClassInfo | null {
  const local = getLocalParts(now, tz);
  const today = selectToday(semester, now, tz);
  if (today.nextClass) {
    const { meeting, course, status } = today.nextClass;
    return {
      meeting,
      course,
      date: local.date,
      status: status === "in_progress" ? "in_progress" : "upcoming",
      minutesUntil:
        status === "in_progress" ? null : clockToMinutes(meeting.startTime) - local.minutesOfDay,
    };
  }
  const courses = new Map(semester.courses.map((c) => [c.id, c]));
  for (let i = 1; i <= 7; i++) {
    const date = addCalendarDays(local.date, i);
    const first = semester.meetings
      .filter((m) => meetingOccursOn(m, date))
      .sort((a, b) => clockToMinutes(a.startTime) - clockToMinutes(b.startTime))[0];
    if (first)
      return {
        meeting: first,
        course: courses.get(first.courseId),
        date,
        status: "later",
        minutesUntil: null,
      };
  }
  return null;
}

export function minutesLabel(minutes: number): string {
  if (minutes <= 0) return "now";
  if (minutes < 60) return `in ${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m === 0 ? `in ${h} h` : `in ${h} h ${m} min`;
}

export interface UpcomingExam {
  readonly exam: ExamEvent;
  readonly days: number;
  readonly course: Course | undefined;
}

/** Official exams from today onwards, soonest first. */
export function upcomingExams(semester: SemesterView, today: IsoDate): UpcomingExam[] {
  const courses = new Map(semester.courses.map((c) => [c.id, c]));
  const byCode = new Map(
    semester.courses.map((c) => [c.code.replace(/\s+/g, "").toUpperCase(), c]),
  );
  return (semester.exams ?? [])
    .filter((e) => e.date >= today)
    .map((exam) => ({
      exam,
      days: daysBetween(today, exam.date),
      course:
        (exam.courseId ? courses.get(exam.courseId) : undefined) ??
        byCode.get(exam.courseCode.replace(/\s+/g, "").toUpperCase()),
    }))
    .sort(
      (a, b) =>
        a.exam.date.localeCompare(b.exam.date) || a.exam.startTime.localeCompare(b.exam.startTime),
    );
}

export function examCourse(semester: SemesterView, exam: ExamEvent): Course | undefined {
  if (exam.courseId) {
    const c = semester.courses.find((x) => x.id === exam.courseId);
    if (c) return c;
  }
  const code = exam.courseCode.replace(/\s+/g, "").toUpperCase();
  return semester.courses.find((c) => c.code.replace(/\s+/g, "").toUpperCase() === code);
}

/** CGPA from the official profile, else computed deterministically from the transcript. */
export function cgpaOf(semester: SemesterView): {
  readonly value: number | null;
  readonly scale: number;
} {
  const uni = getUniversity(semester.universityId);
  if (semester.profile?.cumulativeGpa !== undefined) {
    return {
      value: semester.profile.cumulativeGpa,
      scale: semester.profile.gpaScale ?? uni.gpaMaximum,
    };
  }
  if ((semester.transcript ?? []).length === 0) return { value: null, scale: uni.gpaMaximum };
  const s = computeCgpaSummary(semester.transcript, semester.universityId);
  return { value: s.cumulativeGpa, scale: s.gpaScale };
}
