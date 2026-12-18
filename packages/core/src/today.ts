import type {
  Assessment,
  AssessmentState,
  Change,
  ClassMeeting,
  Course,
  DueAt,
  SemesterView,
  Task,
} from "@hayzen/contracts";
import {
  clockToMinutes,
  DEFAULT_TIMEZONE,
  diffCalendarDays,
  dueCalendarDate,
  dueSortKeyMs,
  getLocalParts,
} from "./time.js";

export type UrgencyLevel = "overdue" | "due_today" | "due_soon" | "upcoming" | "no_date";
export type AssessmentUrgencyStatus = UrgencyLevel | "missed";

/**
 * Default late-submission grace window (calendar days past due) when an LMS item has no explicit
 * `closesAt` / `submittable` metadata. Items older than this with no submission are classified as
 * `missed` rather than actionable `overdue`.
 */
export const DEFAULT_LATE_SUBMISSION_WINDOW_DAYS = 14;

export interface UrgencyClassification {
  readonly urgency: UrgencyLevel;
  /** Full assessment urgency status, including `"missed"` for past-due non-submittable work. */
  readonly status: AssessmentUrgencyStatus;
  /** True when the assessment is past due and no longer submittable (never surfaced as urgent). */
  readonly missed: boolean;
  readonly daysUntil: number | null;
}

export interface RankedAssessment {
  readonly assessment: Assessment;
  readonly course: Course | undefined;
  readonly urgency: UrgencyLevel;
  readonly status: AssessmentUrgencyStatus;
  readonly missed: boolean;
  readonly daysUntil: number | null;
}

export interface TodayMeeting {
  readonly meeting: ClassMeeting;
  readonly course: Course | undefined;
  readonly status: "upcoming" | "in_progress" | "done";
}

export interface TodaySnapshot {
  readonly localDate: string;
  readonly weekday: string;
  readonly nextClass: TodayMeeting | null;
  readonly todayMeetings: ReadonlyArray<TodayMeeting>;
  readonly urgentAssessments: ReadonlyArray<RankedAssessment>;
  readonly upcomingAssessments: ReadonlyArray<RankedAssessment>;
  /** Past-due assessments that can no longer be submitted (shown quietly, never urgent). */
  readonly missedAssessments: ReadonlyArray<RankedAssessment>;
  readonly pendingChanges: ReadonlyArray<Change>;
  readonly openTasks: ReadonlyArray<Task>;
}

type LocalDateLookup = (targetTz: string) => string;

function isDueAtInPastFast(
  due: DueAt,
  nowMs: number,
  tz: string,
  getLocalDate: LocalDateLookup,
): boolean {
  if (!due.dateOnly && due.instant) {
    const ms = Date.parse(due.instant);
    if (Number.isFinite(ms)) return ms < nowMs;
  }
  const localDate = getLocalDate(due.tz || tz);
  const targetDate = dueCalendarDate(due);
  return diffCalendarDays(localDate, targetDate) < 0;
}

/** True if `due` is strictly in the past relative to `now` in the assessment's timezone. */
export function isDueAtInPast(due: DueAt, now: Date, tz = DEFAULT_TIMEZONE): boolean {
  return isDueAtInPastFast(due, now.getTime(), tz, (t) => getLocalParts(now, t).date);
}

function isAssessmentMissedFast(
  assessment: Assessment,
  nowMs: number,
  tz: string,
  lateWindowDays: number,
  getLocalDate: LocalDateLookup,
  precomputedDays?: number,
): boolean {
  if (assessment.state === "missed") return true;
  if (
    assessment.state === "graded" ||
    assessment.state === "submitted" ||
    assessment.state === "excused" ||
    assessment.score !== null
  ) {
    return false;
  }

  if (!assessment.due) {
    if (assessment.submittable === false) return true;
    if (assessment.closesAt && isDueAtInPastFast(assessment.closesAt, nowMs, tz, getLocalDate))
      return true;
    return false;
  }

  if (!isDueAtInPastFast(assessment.due, nowMs, tz, getLocalDate)) return false;

  if (assessment.submittable === false) return true;
  if (assessment.closesAt) {
    return isDueAtInPastFast(assessment.closesAt, nowMs, tz, getLocalDate);
  }
  if (assessment.submittable === true) return false;

  const days =
    precomputedDays ??
    diffCalendarDays(getLocalDate(assessment.due.tz || tz), dueCalendarDate(assessment.due));
  return -days > lateWindowDays;
}

/**
 * True when an unsubmitted/ungraded assessment is permanently missed rather than actionable overdue:
 * - Already marked `state === "missed"`, OR
 * - Past its due date AND:
 *   - Explicitly marked non-submittable (`submittable === false`), OR
 *   - Past its hard close time (`closesAt`), OR
 *   - Far past due (> `lateWindowDays`, default 14d) with no open `closesAt` window and `submittable !== true`.
 */
export function isAssessmentMissed(
  assessment: Assessment,
  now: Date,
  tz = DEFAULT_TIMEZONE,
  lateWindowDays = DEFAULT_LATE_SUBMISSION_WINDOW_DAYS,
): boolean {
  return isAssessmentMissedFast(
    assessment,
    now.getTime(),
    tz,
    lateWindowDays,
    (t) => getLocalParts(now, t).date,
  );
}

/** Resolve the effective state of an assessment at `now` (promoting expired past-due items to `"missed"`). */
export function resolveEffectiveAssessmentState(
  assessment: Assessment,
  now: Date,
  tz = DEFAULT_TIMEZONE,
  lateWindowDays = DEFAULT_LATE_SUBMISSION_WINDOW_DAYS,
): AssessmentState {
  if (isAssessmentMissed(assessment, now, tz, lateWindowDays)) return "missed";
  return assessment.state;
}

function classifyUrgencyFast(
  assessment: Assessment,
  nowMs: number,
  tz: string,
  lateWindowDays: number,
  getLocalDate: LocalDateLookup,
): UrgencyClassification {
  if (!assessment.due) {
    const missed = isAssessmentMissedFast(assessment, nowMs, tz, lateWindowDays, getLocalDate);
    return {
      urgency: "no_date",
      status: missed ? "missed" : "no_date",
      missed,
      daysUntil: null,
    };
  }

  const localDate = getLocalDate(assessment.due.tz || tz);
  const dueDate = dueCalendarDate(assessment.due);
  const days = diffCalendarDays(localDate, dueDate);

  if (isAssessmentMissedFast(assessment, nowMs, tz, lateWindowDays, getLocalDate, days)) {
    return { urgency: "no_date", status: "missed", missed: true, daysUntil: days };
  }

  if (days < 0) return { urgency: "overdue", status: "overdue", missed: false, daysUntil: days };
  if (days === 0) {
    if (!assessment.due.dateOnly && assessment.due.instant) {
      const dueMs = Date.parse(assessment.due.instant);
      if (Number.isFinite(dueMs) && dueMs < nowMs) {
        return { urgency: "overdue", status: "overdue", missed: false, daysUntil: 0 };
      }
    }
    return { urgency: "due_today", status: "due_today", missed: false, daysUntil: 0 };
  }
  if (days <= 3) return { urgency: "due_soon", status: "due_soon", missed: false, daysUntil: days };
  return { urgency: "upcoming", status: "upcoming", missed: false, daysUntil: days };
}

export function classifyUrgency(
  assessment: Assessment,
  now: Date,
  tz = DEFAULT_TIMEZONE,
  lateWindowDays = DEFAULT_LATE_SUBMISSION_WINDOW_DAYS,
): UrgencyClassification {
  const localDateCache = new Map<string, string>();
  const getLocalDate: LocalDateLookup = (targetTz) => {
    let d = localDateCache.get(targetTz);
    if (d === undefined) {
      d = getLocalParts(now, targetTz).date;
      localDateCache.set(targetTz, d);
    }
    return d;
  };
  return classifyUrgencyFast(assessment, now.getTime(), tz, lateWindowDays, getLocalDate);
}

/**
 * Deterministic selector for the Today screen (J1: "readable in two minutes").
 * Shared by Web UI, AI context tools, and MCP so every surface agrees.
 */
export function selectToday(
  semester: SemesterView,
  now: Date = new Date(),
  tz = DEFAULT_TIMEZONE,
): TodaySnapshot {
  const local = getLocalParts(now, tz);
  const nowMs = now.getTime();
  const localDateByTz = new Map<string, string>([[tz, local.date]]);
  const getLocalDate: LocalDateLookup = (targetTz) => {
    let d = localDateByTz.get(targetTz);
    if (d === undefined) {
      d = getLocalParts(now, targetTz).date;
      localDateByTz.set(targetTz, d);
    }
    return d;
  };
  const coursesById = new Map(semester.courses.map((c) => [c.id, c]));

  const todayMeetings: TodayMeeting[] = semester.meetings
    .filter(
      (m) =>
        m.day === local.weekday &&
        (!m.startDate || local.date >= m.startDate) &&
        (!m.endDate || local.date <= m.endDate),
    )
    .sort((a, b) => clockToMinutes(a.startTime) - clockToMinutes(b.startTime))
    .map((meeting) => {
      const start = clockToMinutes(meeting.startTime);
      const end = clockToMinutes(meeting.endTime);
      const status =
        local.minutesOfDay >= end
          ? "done"
          : local.minutesOfDay >= start
            ? "in_progress"
            : "upcoming";
      return { meeting, course: coursesById.get(meeting.courseId), status };
    });

  const nextClass =
    todayMeetings.find((m) => m.status === "in_progress") ??
    todayMeetings.find((m) => m.status === "upcoming") ??
    null;

  const unfinishedKeyed: Array<{ item: RankedAssessment; sortKey: number }> = [];
  for (const assessment of semester.assessments) {
    if (
      assessment.score !== null ||
      (assessment.state !== "upcoming" &&
        assessment.state !== "missing" &&
        assessment.state !== "missed")
    ) {
      continue;
    }
    const { urgency, status, missed, daysUntil } = classifyUrgencyFast(
      assessment,
      nowMs,
      tz,
      DEFAULT_LATE_SUBMISSION_WINDOW_DAYS,
      getLocalDate,
    );
    unfinishedKeyed.push({
      item: {
        assessment,
        course: coursesById.get(assessment.courseId),
        urgency,
        status,
        missed,
        daysUntil,
      },
      sortKey: dueSortKeyMs(assessment.due),
    });
  }
  unfinishedKeyed.sort((a, b) => a.sortKey - b.sortKey);

  const missedKeyed = unfinishedKeyed.filter((entry) => entry.item.missed);
  missedKeyed.sort((a, b) => {
    const aHasDue = Boolean(a.item.assessment.due);
    const bHasDue = Boolean(b.item.assessment.due);
    if (aHasDue !== bHasDue) return aHasDue ? -1 : 1;
    return b.sortKey - a.sortKey;
  });
  const missedAssessments = missedKeyed.map((e) => e.item);

  const urgentAssessments: RankedAssessment[] = [];
  const upcomingAssessments: RankedAssessment[] = [];
  for (const { item } of unfinishedKeyed) {
    if (item.missed) continue;
    if (item.urgency === "overdue" || item.urgency === "due_today" || item.urgency === "due_soon") {
      urgentAssessments.push(item);
    } else if (item.urgency === "upcoming" || item.urgency === "no_date") {
      upcomingAssessments.push(item);
    }
  }

  const pendingChanges = semester.changes
    .filter((c) => c.status === "pending")
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));

  const openTaskKeyed = semester.tasks
    .filter((t) => !t.done)
    .map((task) => ({ task, sortKey: dueSortKeyMs(task.due) }));
  openTaskKeyed.sort((a, b) => a.sortKey - b.sortKey);
  const openTasks = openTaskKeyed.map((e) => e.task);

  return {
    localDate: local.date,
    weekday: local.weekday,
    nextClass,
    todayMeetings,
    urgentAssessments,
    upcomingAssessments,
    missedAssessments,
    pendingChanges,
    openTasks,
  };
}
