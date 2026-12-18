import type {
  Assessment,
  ClassMeeting,
  Course,
  IsoDate,
  SemesterView,
  Weekday,
} from "@hayzen/contracts";
import { clockToMinutes, dueCalendarDate, getLocalParts } from "./time.js";

const WEEKDAYS: readonly Weekday[] = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** The weekday of a calendar date (UTC noon, so no timezone can shift it). */
export function weekdayOfDate(date: IsoDate): Weekday {
  const [y, m, d] = date.split("-").map(Number);
  return WEEKDAYS[new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1, 12)).getUTCDay()]!;
}

export type DayEntry =
  | {
      readonly kind: "class";
      readonly startMin: number;
      readonly endMin: number;
      readonly meeting: ClassMeeting;
      readonly course: Course | undefined;
      readonly status: "done" | "in_progress" | "upcoming";
    }
  | {
      readonly kind: "due";
      /** Minutes of the local day it is due at; null when only the date is known. */
      readonly atMin: number | null;
      readonly assessment: Assessment;
      readonly course: Course | undefined;
    }
  | { readonly kind: "free"; readonly startMin: number; readonly endMin: number };

export interface DayTimelineOptions {
  /** Gaps between classes shorter than this aren't worth offering. Default 60. */
  readonly minFreeMinutes?: number;
}

/**
 * One local day in time order: its classes, the unfinished work due that day, and the free gaps
 * between classes that are still ahead of `now`. Work due on a date with no clock time sorts last.
 */
export function buildDayTimeline(
  semester: SemesterView,
  date: IsoDate,
  now: Date,
  tz: string,
  options: DayTimelineOptions = {},
): ReadonlyArray<DayEntry> {
  const minFree = options.minFreeMinutes ?? 60;
  const local = getLocalParts(now, tz);
  const isToday = local.date === date;
  const isPast = date < local.date;
  const nowMin = isToday ? local.minutesOfDay : isPast ? 24 * 60 : -1;
  const courses = new Map(semester.courses.map((c) => [c.id, c]));
  const weekday = weekdayOfDate(date);

  const classes = semester.meetings
    .filter(
      (m) =>
        m.day === weekday &&
        (!m.startDate || date >= m.startDate) &&
        (!m.endDate || date <= m.endDate),
    )
    .map((meeting): DayEntry & { kind: "class" } => {
      const startMin = clockToMinutes(meeting.startTime);
      const endMin = clockToMinutes(meeting.endTime);
      const status = nowMin >= endMin ? "done" : nowMin >= startMin ? "in_progress" : "upcoming";
      return {
        kind: "class",
        startMin,
        endMin,
        meeting,
        course: courses.get(meeting.courseId),
        status,
      };
    })
    .sort((a, b) => a.startMin - b.startMin);

  const due = semester.assessments
    .filter(
      (a) =>
        a.due &&
        a.score === null &&
        (a.state === "upcoming" || a.state === "missing") &&
        dueCalendarDate(a.due) === date,
    )
    .map((assessment): DayEntry & { kind: "due" } => {
      const instant = assessment.due?.instant;
      const atMin =
        !assessment.due?.dateOnly && instant
          ? getLocalParts(new Date(instant), tz).minutesOfDay
          : null;
      return { kind: "due", atMin, assessment, course: courses.get(assessment.courseId) };
    });

  const free: Array<DayEntry & { kind: "free" }> = [];
  for (let i = 0; i + 1 < classes.length; i++) {
    const start = Math.max(classes[i]!.endMin, nowMin);
    const end = classes[i + 1]!.startMin;
    if (end - start >= minFree) free.push({ kind: "free", startMin: start, endMin: end });
  }

  const at = (e: DayEntry) => (e.kind === "due" ? (e.atMin ?? 24 * 60) : e.startMin);
  return [...classes, ...due, ...free].sort((a, b) => at(a) - at(b));
}
