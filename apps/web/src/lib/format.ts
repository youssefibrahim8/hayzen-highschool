import type {
  Assessment,
  ClassMeeting,
  CourseColor,
  DueAt,
  IsoDate,
  Weekday,
} from "@hayzen/contracts";
import {
  DEFAULT_TIMEZONE,
  describeAvailabilityWindow,
  formatClock,
  formatDueLabel,
  getLocalParts,
  isSubmittedLate,
  type AssessmentUrgencyStatus,
  type AvailabilityWindowInfo,
} from "@hayzen/core";

// ── Clock preference (Settings → Appearance). The store sets it while rendering, so every
// time printed in the same render pass already follows the new setting. ─────────────────
let hour12 = true;
export function setClockFormat(clock: "12h" | "24h"): void {
  hour12 = clock === "12h";
}
/** A class/exam time in the student's chosen clock. */
export function clockLabel(clock: string): string {
  return formatClock(clock as never, hour12);
}
/** Intl's en-CA writes "p.m."; class and exam times (formatClock) write "PM". Deadlines match them. */
function sameMeridiem(text: string): string {
  return text.replace(/\b([ap])\.m\./g, (_, x: string) => `${x.toUpperCase()}M`);
}

/** "Tomorrow · 11:59 PM" in the student's chosen clock. */
export function dueLabel(due: DueAt | undefined, now: Date, tz?: string): string {
  return sameMeridiem(formatDueLabel(due, now, tz, { hour12 }));
}

/** Informative availability window note ("Opens Thu · 8:00 AM", "Late submissions open until …"), or null. */
export function availabilityLabel(
  a: Pick<Assessment, "due" | "availableFrom" | "closesAt" | "submittable" | "state" | "score">,
  now: Date,
  tz = DEFAULT_TIMEZONE,
): AvailabilityWindowInfo | null {
  const info = describeAvailabilityWindow(a, now, tz, { hour12 });
  return info ? { ...info, label: sameMeridiem(info.label) } : null;
}

const submittedFmtCache = new Map<string, Intl.DateTimeFormat>();
const dayFmtCache = new Map<string, Intl.DateTimeFormat>();

/** "Submitted Sep 21, 3:04 PM" from the LMS submission time, with "· late" after the due time. */
export function submittedLabel(
  a: Pick<Assessment, "submittedAt" | "due">,
  tz = DEFAULT_TIMEZONE,
): string | null {
  if (!a.submittedAt) return null;
  const at = Date.parse(a.submittedAt);
  if (!Number.isFinite(at)) return null;
  const key = `${tz}|${hour12 ? "12" : "24"}`;
  let fmt = submittedFmtCache.get(key);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-CA", {
      timeZone: tz,
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      hour12,
    });
    if (submittedFmtCache.size < 32) submittedFmtCache.set(key, fmt);
  }
  const when = fmt.format(at);
  return `Submitted ${sameMeridiem(when)}${isSubmittedLate(a) ? " · late" : ""}`;
}

// ── Course colours: static class strings so Tailwind can see them ─────────────
export const COURSE_COLOR: Readonly<
  Record<
    CourseColor,
    { readonly chip: string; readonly bar: string; readonly soft: string; readonly text: string }
  >
> = {
  moss: { chip: "bg-moss-soft text-moss", bar: "bg-moss", soft: "bg-moss-soft", text: "text-moss" },
  plum: { chip: "bg-plum-soft text-plum", bar: "bg-plum", soft: "bg-plum-soft", text: "text-plum" },
  denim: {
    chip: "bg-denim-soft text-denim",
    bar: "bg-denim",
    soft: "bg-denim-soft",
    text: "text-denim",
  },
  ochre: {
    chip: "bg-ochre-soft text-ochre",
    bar: "bg-ochre",
    soft: "bg-ochre-soft",
    text: "text-ochre",
  },
  rose: { chip: "bg-rose-soft text-rose", bar: "bg-rose", soft: "bg-rose-soft", text: "text-rose" },
};

// ── Urgency: always a word, plus brick/amber. Never a course colour. ─────────
export type UrgencyTone = "brick" | "amber" | "quiet";

export function urgencyLabel(
  urgency: AssessmentUrgencyStatus,
  daysUntil: number | null,
): { readonly word: string; readonly tone: UrgencyTone } {
  switch (urgency) {
    case "missed":
      return { word: "Missed", tone: "quiet" };
    case "overdue":
      return { word: "Overdue", tone: "brick" };
    case "due_today":
      return { word: "Due today", tone: "brick" };
    case "due_soon":
      return { word: daysUntil === 1 ? "Tomorrow" : `In ${daysUntil ?? "?"} days`, tone: "amber" };
    case "upcoming":
      return {
        word: daysUntil !== null && daysUntil < 14 ? `In ${daysUntil} days` : "Later",
        tone: "quiet",
      };
    case "no_date":
      return { word: "No date yet", tone: "quiet" };
  }
}

export const TONE_CLASS: Readonly<Record<UrgencyTone, string>> = {
  brick: "bg-bad-soft text-bad",
  amber: "bg-warn-soft text-warn",
  quiet: "bg-surface-2 text-fg-muted",
};

// ── Numbers ──────────────────────────────────────────────────────────────────
export function pct(value: number | null | undefined, digits = 1): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  const fixed = value.toFixed(digits);
  return `${fixed.endsWith(".0") ? fixed.slice(0, -2) : fixed}%`;
}

export function parseScoreInput(raw: string): number | null | "invalid" {
  const trimmed = raw.trim().replace(/%$/, "");
  if (trimmed === "") return null;
  const n = Number(trimmed);
  if (!Number.isFinite(n) || n < 0 || n > 150) return "invalid";
  return Math.round(n * 100) / 100;
}

// ── Time ─────────────────────────────────────────────────────────────────────
export function relativeTime(iso: string | undefined, now: Date): string {
  if (!iso) return "never";
  const ms = now.getTime() - Date.parse(iso);
  if (!Number.isFinite(ms)) return "unknown";
  const min = Math.round(ms / 60_000);
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  return d === 1 ? "yesterday" : `${d} days ago`;
}

export const WEEK_ORDER: readonly Weekday[] = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const SUN_FIRST: readonly Weekday[] = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function noonUtc(date: IsoDate): Date {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1, 12));
}

export function weekdayOf(date: IsoDate): Weekday {
  return SUN_FIRST[noonUtc(date).getUTCDay()] ?? "Mon";
}

const DEFAULT_DAY_OPTS: Intl.DateTimeFormatOptions = {
  weekday: "short",
  month: "short",
  day: "numeric",
};

export function formatDay(
  date: IsoDate,
  opts: Intl.DateTimeFormatOptions = DEFAULT_DAY_OPTS,
): string {
  const key = `${opts.weekday ?? ""}|${opts.month ?? ""}|${opts.day ?? ""}|${opts.year ?? ""}`;
  let fmt = dayFmtCache.get(key);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-CA", { timeZone: "UTC", ...opts });
    if (dayFmtCache.size < 32) dayFmtCache.set(key, fmt);
  }
  return fmt.format(noonUtc(date));
}

export function meetingOccursOn(meeting: ClassMeeting, date: IsoDate): boolean {
  if (meeting.day !== weekdayOf(date)) return false;
  if (meeting.startDate && date < meeting.startDate) return false;
  if (meeting.endDate && date > meeting.endDate) return false;
  return true;
}

/** Convert a wall-clock date + time in `tz` to a UTC ISO instant (DST-safe, two-pass). */
export function zonedInstant(date: IsoDate, time: string, tz = DEFAULT_TIMEZONE): string {
  const [y, m, d] = date.split("-").map(Number);
  const [hh, mm] = time.split(":").map(Number);
  const wanted = Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1, hh ?? 0, mm ?? 0);
  let guess = wanted;
  for (let i = 0; i < 2; i++) {
    const local = getLocalParts(new Date(guess), tz);
    const [ly, lm, ld] = local.date.split("-").map(Number);
    const seen = Date.UTC(
      ly ?? 1970,
      (lm ?? 1) - 1,
      ld ?? 1,
      Math.floor(local.minutesOfDay / 60),
      local.minutesOfDay % 60,
    );
    guess += wanted - seen;
  }
  return new Date(guess).toISOString();
}

export function makeDueAt(date: IsoDate, time: string | null, tz = DEFAULT_TIMEZONE): DueAt {
  if (!time) return { date, tz, dateOnly: true };
  return { date, instant: zonedInstant(date, time, tz), tz, dateOnly: false };
}

export function cx(...parts: ReadonlyArray<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}

// ── Calendar helpers ─────────────────────────────────────────────────────────
export const MEETING_KIND_SHORT: Readonly<Record<ClassMeeting["kind"], string>> = {
  Lecture: "LEC",
  Lab: "LAB",
  Tutorial: "TUT",
  Seminar: "SEM",
  OfficeHours: "OH",
};

/** Whole calendar days from `from` to `to` (both YYYY-MM-DD). */
export function daysBetween(from: IsoDate, to: IsoDate): number {
  return Math.round((noonUtc(to).getTime() - noonUtc(from).getTime()) / 86_400_000);
}

export function countdownLabel(days: number): string {
  if (days < 0) return days === -1 ? "Yesterday" : `${-days} days ago`;
  if (days === 0) return "Today";
  if (days === 1) return "Tomorrow";
  if (days < 14) return `In ${days} days`;
  const weeks = Math.round(days / 7);
  return `In ${weeks} weeks`;
}

export function durationLabel(minutes: number | undefined): string | null {
  if (!minutes || minutes <= 0) return null;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m} min`;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}

export function initials(text: string): string {
  return text
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() ?? "")
    .join("");
}
