import type { ClockTime, DueAt, IsoDate, Weekday } from "@hayzen/contracts";

export const DEFAULT_TIMEZONE = "America/Toronto";

const WEEKDAY_BY_LOWER: Readonly<Record<string, Weekday>> = {
  sun: "Sun",
  mon: "Mon",
  tue: "Tue",
  wed: "Wed",
  thu: "Thu",
  fri: "Fri",
  sat: "Sat",
};
const MAX_CACHED_FORMATTERS = 64;
const safeTzCache = new Map<string, string>();
const localPartsFormatters = new Map<string, Intl.DateTimeFormat>();
const dueTimeFormatters = new Map<string, Intl.DateTimeFormat>();
const UTC_DAY_FORMATTER = new Intl.DateTimeFormat("en-CA", {
  timeZone: "UTC",
  weekday: "short",
  month: "short",
  day: "numeric",
});

export interface LocalDateTimeParts {
  readonly date: IsoDate;
  readonly time: ClockTime;
  readonly weekday: Weekday;
  readonly minutesOfDay: number;
}

export function isSupportedTimezone(tz: string): boolean {
  if (!tz || tz.length > 100) return false;
  const cached = safeTzCache.get(tz);
  if (cached !== undefined) return cached === tz;
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone: tz });
    if (safeTzCache.size < MAX_CACHED_FORMATTERS) safeTzCache.set(tz, tz);
    return true;
  } catch {
    if (safeTzCache.size < MAX_CACHED_FORMATTERS) safeTzCache.set(tz, DEFAULT_TIMEZONE);
    return false;
  }
}

function safeTimezone(tz: string | undefined): string {
  return tz && isSupportedTimezone(tz) ? tz : DEFAULT_TIMEZONE;
}

function localPartsFormatter(safeTz: string): Intl.DateTimeFormat {
  let fmt = localPartsFormatters.get(safeTz);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-CA", {
      timeZone: safeTz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      weekday: "short",
      hourCycle: "h23",
    });
    if (localPartsFormatters.size < MAX_CACHED_FORMATTERS) localPartsFormatters.set(safeTz, fmt);
  }
  return fmt;
}

function dueTimeFormatter(safeTz: string, hour12: boolean): Intl.DateTimeFormat {
  const key = `${safeTz}|${hour12 ? "12" : "24"}`;
  let fmt = dueTimeFormatters.get(key);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-CA", {
      timeZone: safeTz,
      hour: hour12 ? "numeric" : "2-digit",
      minute: "2-digit",
      hour12,
      ...(hour12 ? {} : { hourCycle: "h23" as const }),
    });
    if (dueTimeFormatters.size < MAX_CACHED_FORMATTERS) dueTimeFormatters.set(key, fmt);
  }
  return fmt;
}

function isValidCalendarDate(date: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

/** Extract YYYY-MM-DD, HH:MM, weekday and minutes-of-day in a specific IANA timezone (DST-safe). */
export function getLocalParts(instant: Date, tz = DEFAULT_TIMEZONE): LocalDateTimeParts {
  const safeTz = safeTimezone(tz);
  const safeDate = Number.isFinite(instant.getTime()) ? instant : new Date();
  const parts = localPartsFormatter(safeTz).formatToParts(safeDate);
  let year = "";
  let month = "";
  let day = "";
  let rawHour = "";
  let minute = "";
  let weekdayRaw = "";
  for (const p of parts) {
    switch (p.type) {
      case "year":
        year = p.value;
        break;
      case "month":
        month = p.value;
        break;
      case "day":
        day = p.value;
        break;
      case "hour":
        rawHour = p.value;
        break;
      case "minute":
        minute = p.value;
        break;
      case "weekday":
        weekdayRaw = p.value;
        break;
    }
  }
  const hour = rawHour === "24" ? "00" : rawHour;
  const weekday = WEEKDAY_BY_LOWER[weekdayRaw.slice(0, 3).toLowerCase()] ?? "Mon";

  return {
    date: `${year}-${month}-${day}`,
    time: `${hour}:${minute}`,
    weekday,
    minutesOfDay: Number(hour) * 60 + Number(minute),
  };
}

/** Resolve a local wall-clock date/time in an IANA timezone to UTC epoch ms (DST-aware). */
export function localDateTimeToUtcMs(
  date: IsoDate,
  hour: number,
  minute: number,
  second = 0,
  tz = DEFAULT_TIMEZONE,
): number {
  const safeTz = safeTimezone(tz);
  const [y, m, d] = date.split("-").map(Number);
  const targetUtc = Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1, hour, minute, second);
  let guess = targetUtc;
  for (let pass = 0; pass < 2; pass++) {
    const local = getLocalParts(new Date(guess), safeTz);
    const [ly, lm, ld] = local.date.split("-").map(Number);
    const [lh, lmin] = local.time.split(":").map(Number);
    const renderedUtc = Date.UTC(ly ?? 1970, (lm ?? 1) - 1, ld ?? 1, lh ?? 0, lmin ?? 0, second);
    const diff = renderedUtc - targetUtc;
    if (diff === 0) break;
    guess -= diff;
  }
  return guess;
}

/** Parse a Brightspace ISO timestamp or YYYY-MM-DD string into a normalized DueAt. */
export function parseDueAt(raw: unknown, tz = DEFAULT_TIMEZONE): DueAt | undefined {
  if (typeof raw !== "string" || !raw.trim()) return undefined;
  const trimmed = raw.trim();
  const safeTz = safeTimezone(tz);
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    if (!isValidCalendarDate(trimmed)) return undefined;
    return { date: trimmed, tz: safeTz, dateOnly: true };
  }
  if (!/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:?\d{2})$/.test(trimmed)) return undefined;
  // Date.parse rolls "2026-02-30T…" into March; an impossible date is no deadline at all.
  if (!isValidCalendarDate(trimmed.slice(0, 10))) return undefined;
  const ms = Date.parse(trimmed);
  if (!Number.isFinite(ms)) return undefined;
  const instant = new Date(ms);
  const local = getLocalParts(instant, safeTz);
  return {
    instant: instant.toISOString(),
    date: local.date,
    tz: safeTz,
    dateOnly: false,
  };
}

/** Resolve the calendar date YYYY-MM-DD for a DueAt in its timezone. */
export function dueCalendarDate(due: DueAt): IsoDate {
  if (due.date) return due.date;
  if (due.instant) {
    const ms = Date.parse(due.instant);
    if (Number.isFinite(ms)) return getLocalParts(new Date(ms), due.tz).date;
  }
  return "9999-12-31";
}

/** Parse HH:MM into minutes since midnight. */
export function clockToMinutes(time: ClockTime): number {
  const [h, m] = time.split(":").map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
}

/** Whole calendar days between two YYYY-MM-DD strings (dst-free UTC noon arithmetic). */
export function diffCalendarDays(fromDate: IsoDate, toDate: IsoDate): number {
  const [fy, fm, fd] = fromDate.split("-").map(Number);
  const [ty, tm, td] = toDate.split("-").map(Number);
  const a = Date.UTC(fy ?? 1970, (fm ?? 1) - 1, fd ?? 1, 12);
  const b = Date.UTC(ty ?? 1970, (tm ?? 1) - 1, td ?? 1, 12);
  return Math.round((b - a) / 86_400_000);
}

/** Add `days` calendar days to a YYYY-MM-DD string safely across DST transitions. */
export function addCalendarDays(date: IsoDate, days: number): IsoDate {
  const [y, m, d] = date.split("-").map(Number);
  const next = new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, (d ?? 1) + days, 12));
  const yy = String(next.getUTCFullYear()).padStart(4, "0");
  const mm = String(next.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(next.getUTCDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

/** Sort key in epoch ms (date-only items sort at 23:59:59 local end-of-day in `due.tz`). */
export function dueSortKeyMs(due: DueAt | undefined): number {
  if (!due) return Number.MAX_SAFE_INTEGER;
  if (!due.dateOnly && due.instant) {
    const ms = Date.parse(due.instant);
    if (Number.isFinite(ms)) return ms;
  }
  const date = dueCalendarDate(due);
  if (date === "9999-12-31") return Number.MAX_SAFE_INTEGER;
  return localDateTimeToUtcMs(date, 23, 59, 59, due.tz);
}

/** Human-readable due label (e.g., "Today · 11:59 PM", "Fri Oct 17 · 11:59 PM", "Oct 17"). */
export function formatDueLabel(
  due: DueAt | undefined,
  now: Date,
  tz = DEFAULT_TIMEZONE,
  opts: { readonly hour12?: boolean } = {},
): string {
  if (!due) return "No due date";
  const effectiveTz = safeTimezone(due.tz || tz);
  const nowLocal = getLocalParts(now, effectiveTz);
  const targetDate = dueCalendarDate(due);
  const deltaDays = diffCalendarDays(nowLocal.date, targetDate);

  let dayPart: string;
  if (deltaDays === 0) {
    dayPart = "Today";
  } else if (deltaDays === 1) {
    dayPart = "Tomorrow";
  } else if (deltaDays === -1) {
    dayPart = "Yesterday";
  } else {
    const [y, m, d] = targetDate.split("-").map(Number);
    const noonUtc = new Date(Date.UTC(y ?? 2026, (m ?? 1) - 1, d ?? 1, 12));
    dayPart = UTC_DAY_FORMATTER.format(noonUtc);
  }

  if (due.dateOnly || !due.instant) return dayPart;
  const instantMs = Date.parse(due.instant);
  if (!Number.isFinite(instantMs)) return dayPart;
  const timeStr = dueTimeFormatter(effectiveTz, opts.hour12 !== false).format(new Date(instantMs));
  return `${dayPart} · ${timeStr}`;
}

export function formatClock12h(clock: ClockTime): string {
  const mins = clockToMinutes(clock);
  const h24 = Math.floor(mins / 60);
  const m = mins % 60;
  const suffix = h24 >= 12 ? "PM" : "AM";
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${String(m).padStart(2, "0")} ${suffix}`;
}

/** "14:05" on a 24-hour clock, "2:05 PM" on a 12-hour one. */
export function formatClock(clock: ClockTime, hour12 = true): string {
  if (hour12) return formatClock12h(clock);
  const mins = clockToMinutes(clock);
  return `${String(Math.floor(mins / 60)).padStart(2, "0")}:${String(mins % 60).padStart(2, "0")}`;
}

/** True if two time intervals [startA, endA) and [startB, endB) overlap. */
export function meetingsOverlap(
  a: { readonly day: Weekday; readonly startTime: ClockTime; readonly endTime: ClockTime },
  b: { readonly day: Weekday; readonly startTime: ClockTime; readonly endTime: ClockTime },
): boolean {
  if (a.day !== b.day) return false;
  return (
    clockToMinutes(a.startTime) < clockToMinutes(b.endTime) &&
    clockToMinutes(b.startTime) < clockToMinutes(a.endTime)
  );
}
