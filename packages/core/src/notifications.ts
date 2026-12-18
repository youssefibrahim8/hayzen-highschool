import type {
  Assessment,
  ClassMeeting,
  DesktopNotice,
  DueAt,
  ExamEvent,
  IsoDate,
  NotificationPrefs,
  SemesterView,
  Task,
} from "@hayzen/contracts";
import {
  addCalendarDays,
  clockToMinutes,
  dueCalendarDate,
  diffCalendarDays,
  formatClock,
  getLocalParts,
  localDateTimeToUtcMs,
} from "./time.js";

/**
 * Desktop notification planner. Pure and deterministic: given the semester, preferences, the time
 * and what was already shown, it returns what to show now and the next ledger to persist.
 * The server runs it on a cheap timer and after every sync; the desktop only displays the result.
 *
 * Text reaches the OS lock screen, so by default it carries a course code, a title and a time,
 * never a grade (`showGrades` opts in) and never feedback text.
 */

/** What has been shown, persisted between launches so nothing repeats after a restart. */
export interface NotificationLedger {
  /** Notice key → ISO time it was shown or silently marked as seen. */
  readonly sent: Readonly<Record<string, string>>;
  /**
   * Courses whose grades and feedback Hayzen has already seen. A course's first appearance (first
   * sync, a newly added course, notifications just switched on) marks its grades silently.
   */
  readonly knownCourses: ReadonlyArray<string>;
}

export const EMPTY_NOTIFICATION_LEDGER: NotificationLedger = { sent: {}, knownCourses: [] };

export interface PlanNotificationsInput {
  readonly semester: SemesterView;
  readonly prefs: NotificationPrefs;
  readonly now: Date;
  readonly tz: string;
  readonly ledger: NotificationLedger;
  readonly hour12?: boolean;
}

export interface PlanNotificationsResult {
  readonly notices: DesktopNotice[];
  readonly ledger: NotificationLedger;
}

/** Date-only deadlines and the exam-eve reminder wait for a sensible hour. */
export const DATE_ONLY_REMINDER_MINUTES = 9 * 60;
export const EXAM_EVE_MINUTES = 18 * 60;
export const EXAM_SOON_LEAD_MIN = 60;
/** A morning summary later than this after `summaryTime` is stale and skipped. */
export const SUMMARY_WINDOW_MIN = 3 * 60;
/** More notices of one kind than this at once collapse into a single line. */
export const COLLAPSE_AFTER = 3;
/** Time-window keys only matter for a week; keep them a while longer, then forget them. */
const TIMED_KEY_TTL_MS = 45 * 86_400_000;

const EXAM_LABEL: Readonly<Record<ExamEvent["examType"], string>> = {
  Final: "final exam",
  Midterm: "midterm",
  Deferred: "deferred exam",
  Other: "exam",
};
const CLASS_LABEL: Readonly<Record<ClassMeeting["kind"], string>> = {
  Lecture: "lecture",
  Lab: "lab",
  Tutorial: "tutorial",
  Seminar: "seminar",
  OfficeHours: "office hours",
};

/** True when `nowMin` falls inside [start, end), wrapping past midnight (22:00–08:00). */
export function inQuietHours(nowMin: number, start: string, end: string): boolean {
  const s = clockToMinutes(start as never);
  const e = clockToMinutes(end as never);
  if (s === e) return false;
  return s < e ? nowMin >= s && nowMin < e : nowMin >= s || nowMin < e;
}

function durationLabel(minutes: number): string {
  const m = Math.max(1, Math.round(minutes));
  if (m === 60) return "1 hour";
  if (m < 120) return `${m} min`;
  return `${Math.round(m / 60)} hours`;
}

/** FNV-1a, so changed feedback text gets a new key without storing the text. */
function shortHash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

function isGraded(a: Assessment): boolean {
  return a.score !== null || a.state === "graded";
}

/** Still something the student has to hand in: not submitted, graded, excused or closed. */
export function needsDeadlineReminder(a: Assessment): a is Assessment & { due: DueAt } {
  if (!a.due || a.score !== null || a.submittedAt || a.submittable === false) return false;
  return a.state === "upcoming" || a.state === "missing";
}

function meetingOccursOn(m: ClassMeeting, date: IsoDate, weekday: string): boolean {
  if (m.day !== weekday) return false;
  if (m.startDate && date < m.startDate) return false;
  if (m.endDate && date > m.endDate) return false;
  return true;
}

function courseRoute(courseId: string | undefined): string {
  return courseId ? `/courses/${encodeURIComponent(courseId)}` : "/today";
}

const UTC_SHORT_DAY = new Intl.DateTimeFormat("en-CA", {
  timeZone: "UTC",
  weekday: "short",
  month: "short",
  day: "numeric",
});

/** "today", "tomorrow" or "Fri, Oct 16". */
function dayWord(today: IsoDate, date: IsoDate): string {
  const days = diffCalendarDays(today, date);
  if (days === 0) return "today";
  if (days === 1) return "tomorrow";
  const [y, m, d] = date.split("-").map(Number);
  return UTC_SHORT_DAY.format(new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1, 12)));
}

interface DueStage {
  readonly key: string;
  readonly body: string;
}

/**
 * The single most specific reminder stage a due date is in right now, or null. Timed deadlines use
 * minute leads; date-only ones use whole days at 9:00 (any lead under a day means "on the day").
 */
function dueStage(
  due: DueAt,
  leads: ReadonlyArray<number>,
  ctx: {
    readonly now: Date;
    readonly today: IsoDate;
    readonly nowMin: number;
    readonly tz: string;
    readonly hour12: boolean;
  },
): DueStage | null {
  if (leads.length === 0) return null;
  const timedMs = !due.dateOnly && due.instant ? Date.parse(due.instant) : Number.NaN;
  if (Number.isFinite(timedMs)) {
    const until = (timedMs - ctx.now.getTime()) / 60_000;
    if (until <= 0) return null;
    const lead = [...leads].sort((a, b) => a - b).find((l) => until <= l);
    if (lead === undefined) return null;
    const localDue = getLocalParts(new Date(timedMs), due.tz || ctx.tz);
    const clock = formatClock(localDue.time, ctx.hour12);
    const body =
      until < 180
        ? `Due in ${durationLabel(until)} (${clock})`
        : `Due ${dayWord(ctx.today, localDue.date)} at ${clock}`;
    return { key: `${due.instant}:${lead}`, body };
  }
  const date = dueCalendarDate(due);
  if (date === "9999-12-31" || ctx.nowMin < DATE_ONLY_REMINDER_MINUTES) return null;
  const daysUntil = diffCalendarDays(ctx.today, date);
  if (daysUntil < 0) return null;
  const dayLeads = [...new Set(leads.map((l) => Math.floor(l / 1440)))].sort((a, b) => a - b);
  const days = dayLeads.find((d) => daysUntil <= d);
  if (days === undefined) return null;
  const body = `Due ${dayWord(ctx.today, date)}`;
  return { key: `${date}:d${days}`, body };
}

function collapse(
  list: DesktopNotice[],
  make: (n: number, labels: string[]) => Omit<DesktopNotice, "key" | "kind">,
  kind: DesktopNotice["kind"],
  labelOf: (n: DesktopNotice) => string,
): DesktopNotice[] {
  if (list.length <= COLLAPSE_AFTER) return list;
  const labels = [...new Set(list.map(labelOf).filter(Boolean))];
  const merged = make(list.length, labels);
  return [{ key: `${kind}-batch:${list.map((n) => n.key).join("|")}`, kind, ...merged }];
}

export function planNotifications(input: PlanNotificationsInput): PlanNotificationsResult {
  const { semester, prefs, now, tz } = input;
  const hour12 = input.hour12 ?? true;
  const nowIso = now.toISOString();
  const nowMs = now.getTime();
  const local = getLocalParts(now, tz);
  const today = local.date as IsoDate;
  const nowMin = local.minutesOfDay;
  const ctx = { now, today, nowMin, tz, hour12 };

  const sent: Record<string, string> = { ...input.ledger.sent };
  const isSent = (key: string) => key in sent;
  const mark = (key: string) => {
    sent[key] ??= nowIso;
  };
  const codes = new Map(semester.courses.map((c) => [c.id as string, c.code]));
  const codeOf = (courseId: string | undefined, fallback = "") =>
    (courseId ? codes.get(courseId) : undefined) ?? fallback;
  const label = (code: string, title: string) => (code ? `${code} · ${title}` : title);

  // ── Grades & feedback: baseline first, so a course's first sync never floods ──
  const known = new Set(input.ledger.knownCourses);
  const presentCourses = new Set(semester.courses.map((c) => c.id as string));
  const gradeKey = (a: Assessment) => `grade:${a.id}`;
  const feedbackKey = (a: Assessment) => `feedback:${a.id}:${shortHash(a.feedback ?? "")}`;
  for (const a of semester.assessments) {
    const fresh = !known.has(a.courseId);
    if (isGraded(a) && (fresh || !prefs.grades)) mark(gradeKey(a));
    if (a.feedback?.trim() && (fresh || !prefs.feedback)) mark(feedbackKey(a));
  }
  const nextKnown = [...presentCourses].sort();

  const notices: DesktopNotice[] = [];
  const quiet = prefs.quietHours && inQuietHours(nowMin, prefs.quietStart, prefs.quietEnd);

  if (!quiet) {
    // ── Exams: the evening before, then an hour before ──
    const exams: DesktopNotice[] = [];
    if (prefs.exams) {
      for (const e of semester.exams ?? []) {
        if (e.deferral?.timeTba) continue;
        const startMs = localDateTimeToUtcMs(
          e.date,
          Math.floor(clockToMinutes(e.startTime) / 60),
          clockToMinutes(e.startTime) % 60,
          0,
          tz,
        );
        if (startMs <= nowMs) continue;
        const code = codeOf(e.courseId, e.courseCode);
        const where = e.delivery === "online" ? "Online" : e.delivery === "tba" ? null : e.location;
        const body = [formatClock(e.startTime, hour12), where].filter(Boolean).join(" · ");
        const occurrence = `${e.id}:${e.date}T${e.startTime}`;
        const until = (startMs - nowMs) / 60_000;
        if (until <= EXAM_SOON_LEAD_MIN) {
          exams.push({
            key: `exam-soon:${occurrence}`,
            kind: "exam",
            title: `${code} ${EXAM_LABEL[e.examType]} in ${durationLabel(until)}`,
            body,
            route: "/calendar",
          });
        } else if (today === addCalendarDays(e.date, -1) && nowMin >= EXAM_EVE_MINUTES) {
          exams.push({
            key: `exam-eve:${occurrence}`,
            kind: "exam",
            title: `${code} ${EXAM_LABEL[e.examType]} tomorrow`,
            body,
            route: "/calendar",
          });
        }
      }
    }
    notices.push(...exams.filter((n) => !isSent(n.key)));

    // ── Deadlines: assessments still to hand in, and the student's own dated tasks ──
    const deadlines: DesktopNotice[] = [];
    if (prefs.deadlines) {
      for (const a of semester.assessments) {
        if (!needsDeadlineReminder(a)) continue;
        const stage = dueStage(a.due, prefs.deadlineLeads, ctx);
        if (!stage) continue;
        const key = `due:${a.id}:${stage.key}`;
        if (!isSent(key))
          deadlines.push({
            key,
            kind: "deadline",
            title: label(codeOf(a.courseId), a.title),
            body: stage.body,
            route: courseRoute(a.courseId),
          });
      }
      for (const t of semester.tasks as ReadonlyArray<Task>) {
        if (t.done || !t.due) continue;
        const stage = dueStage(t.due, prefs.deadlineLeads, ctx);
        if (!stage) continue;
        const key = `task:${t.id}:${stage.key}`;
        if (!isSent(key))
          deadlines.push({
            key,
            kind: "deadline",
            title: label(codeOf(t.courseId), t.title),
            body: stage.body,
            route: "/today",
          });
      }
    }
    for (const n of deadlines) mark(n.key);
    notices.push(
      ...collapse(
        deadlines,
        (n, codesList) => ({
          title: `${n} deadlines coming up`,
          body: codesList.slice(0, 4).join(", "),
          route: "/today",
        }),
        "deadline",
        (n) => n.title.split(" · ")[0] ?? "",
      ),
    );

    // ── Classes ──
    if (prefs.classes) {
      for (const m of semester.meetings) {
        if (!meetingOccursOn(m, today, local.weekday)) continue;
        const until = clockToMinutes(m.startTime) - nowMin;
        if (until <= 0 || until > prefs.classLeadMin) continue;
        const key = `class:${m.id}:${today}`;
        if (isSent(key)) continue;
        const code = codeOf(m.courseId, m.courseCode ?? "Class");
        notices.push({
          key,
          kind: "class",
          title: `${code} ${CLASS_LABEL[m.kind]} in ${durationLabel(until)}`,
          body: [formatClock(m.startTime, hour12), m.location].filter(Boolean).join(" · "),
          route: "/today",
        });
      }
    }

    // ── Grades & feedback after a sync ──
    const graded: DesktopNotice[] = [];
    const feedbackOnly: DesktopNotice[] = [];
    for (const a of semester.assessments) {
      const code = codeOf(a.courseId);
      const withFeedback = Boolean(a.feedback?.trim()) && prefs.feedback && !isSent(feedbackKey(a));
      if (prefs.grades && isGraded(a) && !isSent(gradeKey(a))) {
        const score = prefs.showGrades
          ? (a.displayedGrade ?? (a.score !== null ? `${Math.round(a.score * 10) / 10}%` : null))
          : null;
        const body = score
          ? `Graded: ${score}${withFeedback ? ", with feedback" : ""}`
          : withFeedback
            ? "New grade and feedback posted"
            : "New grade posted";
        graded.push({
          key: gradeKey(a),
          kind: "grade",
          title: label(code, a.title),
          body,
          route: courseRoute(a.courseId),
        });
        if (withFeedback) mark(feedbackKey(a));
      } else if (withFeedback) {
        feedbackOnly.push({
          key: feedbackKey(a),
          kind: "feedback",
          title: label(code, a.title),
          body: "New feedback from your instructor",
          route: courseRoute(a.courseId),
        });
      }
    }
    for (const n of [...graded, ...feedbackOnly]) mark(n.key);
    const courseOf = (n: DesktopNotice) => n.title.split(" · ")[0] ?? "";
    notices.push(
      ...collapse(
        graded,
        (n, c) => ({
          title: `${n} new grades posted`,
          body: c.slice(0, 4).join(", "),
          route: "/courses",
        }),
        "grade",
        courseOf,
      ),
      ...collapse(
        feedbackOnly,
        (n, c) => ({
          title: `New feedback on ${n} items`,
          body: c.slice(0, 4).join(", "),
          route: "/courses",
        }),
        "feedback",
        courseOf,
      ),
    );

    // ── Morning summary ──
    if (prefs.summary) {
      const start = clockToMinutes(prefs.summaryTime);
      const key = `summary:${today}`;
      if (nowMin >= start && nowMin < start + SUMMARY_WINDOW_MIN && !isSent(key)) {
        const due =
          semester.assessments.filter(
            (a) => needsDeadlineReminder(a) && dueCalendarDate(a.due) === today,
          ).length +
          semester.tasks.filter((t) => !t.done && t.due && dueCalendarDate(t.due) === today).length;
        const exams = (semester.exams ?? []).filter((e) => e.date === today).length;
        const classes = semester.meetings.filter((m) =>
          meetingOccursOn(m, today, local.weekday),
        ).length;
        const parts = [
          due ? `${due} due` : null,
          exams ? `${exams} ${exams === 1 ? "exam" : "exams"}` : null,
          classes ? `${classes} ${classes === 1 ? "class" : "classes"}` : null,
        ].filter((p): p is string => p !== null);
        if (parts.length > 0)
          notices.push({
            key,
            kind: "summary",
            title: "Today",
            body: parts.join(" · "),
            route: "/today",
          });
      }
    }
  }

  for (const n of notices) mark(n.key);

  // ── Prune: grade/feedback keys live as long as their assessment; time keys expire ──
  const presentAssessments = new Set(semester.assessments.map((a) => a.id as string));
  const pruned: Record<string, string> = {};
  for (const [key, at] of Object.entries(sent)) {
    if (key.startsWith("grade:") || key.startsWith("feedback:")) {
      if (presentAssessments.has(key.split(":")[1] ?? "")) pruned[key] = at;
    } else if (nowMs - Date.parse(at) < TIMED_KEY_TTL_MS) {
      pruned[key] = at;
    }
  }

  return { notices, ledger: { sent: pruned, knownCourses: nextKnown } };
}

/** Narrow an unknown JSON value (a ledger file from disk) to a ledger, dropping anything malformed. */
export function parseNotificationLedger(raw: unknown): NotificationLedger {
  if (!raw || typeof raw !== "object") return EMPTY_NOTIFICATION_LEDGER;
  const r = raw as { sent?: unknown; knownCourses?: unknown };
  const sent: Record<string, string> = {};
  if (r.sent && typeof r.sent === "object") {
    for (const [k, v] of Object.entries(r.sent as Record<string, unknown>).slice(0, 5000)) {
      if (typeof v === "string" && k.length <= 400 && Number.isFinite(Date.parse(v))) sent[k] = v;
    }
  }
  const knownCourses = Array.isArray(r.knownCourses)
    ? r.knownCourses.filter((c): c is string => typeof c === "string").slice(0, 500)
    : [];
  return { sent, knownCourses };
}
