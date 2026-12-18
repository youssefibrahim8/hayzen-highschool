import type {
  Assessment,
  ClassMeeting,
  Course,
  DueAt,
  ExamEvent,
  IsoDate,
  SemesterView,
  Weekday,
} from "@hayzen/contracts";
import {
  addCalendarDays,
  DEFAULT_TIMEZONE,
  dueCalendarDate,
  localDateTimeToUtcMs,
} from "./time.js";

/**
 * iCalendar (RFC 5545) export of the semester: weekly classes, official exams and open deadlines,
 * for Google Calendar, Apple Calendar and Outlook. Pure and deterministic: same semester, same
 * `now`, same file. UIDs are stable so re-importing updates events instead of duplicating them.
 */
export interface IcsOptions {
  readonly now: Date;
  readonly tz?: string;
  /** Classes without an end date repeat this many weeks (a term is ~13). */
  readonly defaultWeeks?: number;
  readonly include?: {
    readonly classes?: boolean;
    readonly exams?: boolean;
    readonly deadlines?: boolean;
  };
}

const WEEKDAY_INDEX: Readonly<Record<Weekday, number>> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};
const RRULE_DAY: Readonly<Record<Weekday, string>> = {
  Mon: "MO",
  Tue: "TU",
  Wed: "WE",
  Thu: "TH",
  Fri: "FR",
  Sat: "SA",
  Sun: "SU",
};
const KIND_LABEL: Readonly<Record<ClassMeeting["kind"], string>> = {
  Lecture: "Lecture",
  Lab: "Lab",
  Tutorial: "Tutorial",
  Seminar: "Seminar",
  OfficeHours: "Office hours",
};

/** Escapes TEXT values (RFC 5545 §3.3.11); control characters other than tab are not allowed in TEXT. */
export function icsEscape(text: string): string {
  return (
    text
      .replace(/\\/g, "\\\\")
      .replace(/;/g, "\\;")
      .replace(/,/g, "\\,")
      .replace(/\r\n|\r|\n/g, "\\n")
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "")
  );
}

/** For values that are never escaped (UID, URL): drop CR/LF and other control characters so one can't start a new line. */
function icsRaw(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\u0000-\u001f\u007f]/g, "");
}

function utf8CharBytes(cp: number): number {
  if (cp <= 0x7f) return 1;
  if (cp <= 0x7ff) return 2;
  if (cp <= 0xffff) return 3;
  return 4;
}

/** Folds a content line at 75 octets (RFC 5545 §3.1), never splitting a UTF-8 sequence. */
export function icsFold(line: string): string {
  // Fast path: calculate UTF-8 byte length with zero allocations.
  let totalBytes = 0;
  for (let i = 0; i < line.length; i++) {
    const cp = line.codePointAt(i)!;
    totalBytes += utf8CharBytes(cp);
    if (cp > 0xffff) i++;
  }
  if (totalBytes <= 75) return line;
  const out: string[] = [];
  let start = 0;
  let bytes = 0;
  let limit = 75;
  for (let i = 0; i < line.length; i++) {
    const cp = line.codePointAt(i)!;
    const size = utf8CharBytes(cp);
    if (bytes + size > limit) {
      out.push(line.slice(start, i));
      start = i;
      bytes = 0;
      limit = 74; // continuation lines start with a space
    }
    bytes += size;
    if (cp > 0xffff) i++;
  }
  out.push(line.slice(start));
  return out.join("\r\n ");
}

function utcStamp(ms: number): string {
  return new Date(ms)
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");
}

/** UTC offset of `tz` at `ms`, in whole minutes (east of UTC positive). */
function offsetMinutes(fmt: Intl.DateTimeFormat, ms: number): number {
  const minuteMs = Math.floor(ms / 60_000) * 60_000;
  const parts = fmt.formatToParts(new Date(minuteMs));
  let year = 0;
  let month = 1;
  let day = 1;
  let hour = 0;
  let minute = 0;
  for (const p of parts) {
    if (p.type === "year") year = Number(p.value);
    else if (p.type === "month") month = Number(p.value);
    else if (p.type === "day") day = Number(p.value);
    else if (p.type === "hour") hour = Number(p.value);
    else if (p.type === "minute") minute = Number(p.value);
  }
  if (hour === 24) hour = 0;
  return Math.round((Date.UTC(year, month - 1, day, hour, minute) - minuteMs) / 60_000);
}

function formatOffset(minutes: number): string {
  const sign = minutes < 0 ? "-" : "+";
  const abs = Math.abs(minutes);
  return `${sign}${String(Math.floor(abs / 60)).padStart(2, "0")}${String(abs % 60).padStart(2, "0")}`;
}

/** Local wall-clock stamp (no Z) for a UTC instant shown at a fixed offset. */
function wallStamp(ms: number, offset: number): string {
  return utcStamp(ms + offset * 60_000).replace(/Z$/, "");
}

const icsTimezoneCache = new Map<string, readonly string[]>();

/**
 * VTIMEZONE for `tz` covering whole years `fromYear`..`toYear` (RFC 5545 §3.6.5: every TZID used
 * needs one). Built from the zone's real transitions as Intl reports them, one observance per
 * transition, so it is correct for any IANA zone without shipping tz rules.
 */
export function icsTimezone(tz: string, fromYear: number, toYear: number): string[] {
  const cacheKey = `${tz}:${fromYear}:${toYear}`;
  const cached = icsTimezoneCache.get(cacheKey);
  if (cached) return [...cached];

  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const start = Date.UTC(fromYear, 0, 1);
  const end = Date.UTC(toYear + 1, 0, 1);
  // Real IANA DST intervals are always months apart; stepping by 14 days cuts formatToParts calls by ~14x.
  const STEP = 14 * 86_400_000;
  const transitions: { at: number; from: number; to: number }[] = [];
  let prevMs = start;
  let prevOffset = offsetMinutes(fmt, start);
  const initial = prevOffset;
  for (let ms = Math.min(end, start + STEP); prevMs < end; ms = Math.min(end, ms + STEP)) {
    const offset = offsetMinutes(fmt, ms);
    if (offset !== prevOffset) {
      // Binary search to the first minute on the new offset.
      let lo = prevMs;
      let hi = ms;
      while (hi - lo > 60_000) {
        const mid = lo + Math.floor((hi - lo) / 120_000) * 60_000;
        if (offsetMinutes(fmt, mid) === prevOffset) lo = mid;
        else hi = mid;
      }
      transitions.push({ at: hi, from: prevOffset, to: offset });
      prevOffset = offset;
    }
    prevMs = ms;
  }
  const standard = Math.min(initial, ...transitions.map((t) => t.to));
  const observance = (at: number, from: number, to: number) => {
    const type = to > standard ? "DAYLIGHT" : "STANDARD";
    return [
      `BEGIN:${type}`,
      `DTSTART:${wallStamp(at, from)}`,
      `TZOFFSETFROM:${formatOffset(from)}`,
      `TZOFFSETTO:${formatOffset(to)}`,
      `END:${type}`,
    ];
  };
  const result = [
    "BEGIN:VTIMEZONE",
    `TZID:${tz}`,
    ...observance(start, initial, initial),
    ...transitions.flatMap((t) => observance(t.at, t.from, t.to)),
    "END:VTIMEZONE",
  ];
  if (icsTimezoneCache.size >= 32) icsTimezoneCache.clear();
  icsTimezoneCache.set(cacheKey, result);
  return [...result];
}

function localStamp(date: IsoDate, time: string): string {
  return `${date.replace(/-/g, "")}T${time.replace(":", "")}00`;
}

function weekdayOfDate(date: IsoDate): number {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1, 12)).getUTCDay();
}

/** First date on or after `from` that falls on `day`. */
function firstOnOrAfter(from: IsoDate, day: Weekday): IsoDate {
  const delta = (WEEKDAY_INDEX[day] - weekdayOfDate(from) + 7) % 7;
  return addCalendarDays(from, delta);
}

function event(lines: ReadonlyArray<string | null>): string[] {
  return ["BEGIN:VEVENT", ...lines.filter((l): l is string => l !== null), "END:VEVENT"];
}

function alarm(trigger: string, description: string): string[] {
  return [
    "BEGIN:VALARM",
    "ACTION:DISPLAY",
    `DESCRIPTION:${icsEscape(description)}`,
    `TRIGGER:${trigger}`,
    "END:VALARM",
  ];
}

function courseLabel(
  courses: ReadonlyMap<string, Course>,
  courseId: string | undefined,
  fallback?: string,
): string {
  const course = courseId ? courses.get(courseId) : undefined;
  return course?.code ?? fallback ?? "Course";
}

function meetingEvents(
  m: ClassMeeting,
  courses: ReadonlyMap<string, Course>,
  tz: string,
  today: IsoDate,
  weeks: number,
  meta: ReadonlyArray<string>,
  dates: IsoDate[],
): string[] {
  const start = firstOnOrAfter(m.startDate ?? today, m.day);
  const lastDay = m.endDate ?? addCalendarDays(start, weeks * 7 - 1);
  if (lastDay < start) return [];
  dates.push(start, lastDay);
  const until = utcStamp(localDateTimeToUtcMs(lastDay, 23, 59, 59, tz));
  const code = courseLabel(courses, m.courseId, m.courseCode);
  const course = courses.get(m.courseId);
  const description = [course?.name, m.section ? `Section ${m.section}` : null, m.instructor]
    .filter(Boolean)
    .join("\n");
  return event([
    `UID:${icsRaw(m.id)}@hayzen`,
    ...meta,
    `SUMMARY:${icsEscape(`${code} ${KIND_LABEL[m.kind]}`)}`,
    `DTSTART;TZID=${tz}:${localStamp(start, m.startTime)}`,
    `DTEND;TZID=${tz}:${localStamp(start, m.endTime)}`,
    `RRULE:FREQ=WEEKLY;BYDAY=${RRULE_DAY[m.day]};UNTIL=${until}`,
    m.location ? `LOCATION:${icsEscape(m.location)}` : null,
    description ? `DESCRIPTION:${icsEscape(description)}` : null,
    "CATEGORIES:Class",
  ]);
}

function examEvents(
  e: ExamEvent,
  uid: string,
  courses: ReadonlyMap<string, Course>,
  tz: string,
  meta: ReadonlyArray<string>,
): string[] {
  const code = courseLabel(courses, e.courseId, e.courseCode);
  const where = e.delivery === "online" ? "Online" : e.location;
  const description = [
    e.title,
    e.rows ? `Rows ${e.rows}` : null,
    e.delivery === "tba" ? "Location to be announced" : null,
  ]
    .filter(Boolean)
    .join("\n");
  return [
    ...event([
      `UID:${icsRaw(uid)}@hayzen`,
      ...meta,
      `SUMMARY:${icsEscape(`${code} ${e.examType} exam${e.deferral?.timeTba ? " (time TBA)" : ""}`)}`,
      e.deferral?.status === "submitted" ? "STATUS:TENTATIVE" : null,
      e.deferral?.timeTba
        ? `DTSTART;VALUE=DATE:${e.date.replace(/-/g, "")}`
        : `DTSTART;TZID=${tz}:${localStamp(e.date, e.startTime)}`,
      e.deferral?.timeTba ? null : `DTEND;TZID=${tz}:${localStamp(e.date, e.endTime)}`,
      where ? `LOCATION:${icsEscape(where)}` : null,
      description ? `DESCRIPTION:${icsEscape(description)}` : null,
      "CATEGORIES:Exam",
    ]).slice(0, -1),
    ...alarm("-P1D", `${code} exam tomorrow`),
    "END:VEVENT",
  ];
}

function deadlineEvents(
  a: Assessment,
  due: DueAt,
  courses: ReadonlyMap<string, Course>,
  meta: ReadonlyArray<string>,
): string[] {
  const code = courseLabel(courses, a.courseId);
  const summary = `${code}: ${a.title}${a.weight !== null ? ` (${a.weight}%)` : ""}`;
  const timed = !due.dateOnly && due.instant && Number.isFinite(Date.parse(due.instant));
  const date = dueCalendarDate(due);
  const when = timed
    ? [`DTSTART:${utcStamp(Date.parse(due.instant!))}`] // a moment: DTEND must be later than DTSTART (§3.8.2.2)
    : [
        `DTSTART;VALUE=DATE:${date.replace(/-/g, "")}`,
        `DTEND;VALUE=DATE:${addCalendarDays(date, 1).replace(/-/g, "")}`,
      ];
  return [
    ...event([
      `UID:${icsRaw(a.id)}@hayzen`,
      ...meta,
      `SUMMARY:${icsEscape(summary)}`,
      ...when,
      "TRANSP:TRANSPARENT",
      a.notes ? `DESCRIPTION:${icsEscape(a.notes)}` : null,
      a.url && /^https?:\/\//i.test(a.url) ? `URL:${icsRaw(a.url)}` : null,
      "CATEGORIES:Deadline",
    ]).slice(0, -1),
    ...alarm("-P1D", `${summary} is due tomorrow`),
    "END:VEVENT",
  ];
}

/** Assessments still worth a calendar entry: dated and not yet handed in, graded or excused. */
function isOpenDeadline(a: Assessment): a is Assessment & { due: DueAt } {
  return (
    a.due !== undefined &&
    a.score === null &&
    !a.submittedAt &&
    (a.state === "upcoming" || a.state === "missing")
  );
}

/**
 * Exam UID that survives a rescheduled date (Banner exam ids include the date): term, CRN or course
 * code, and exam type, so importing again moves the event instead of adding a second one.
 */
function examUid(e: ExamEvent, used: Set<string>): string {
  const slug = (v: string) => v.toLowerCase().replace(/[^a-z0-9]+/g, "");
  const base = `exam-${slug(e.termCode ?? "")}-${slug(e.crn ?? e.courseCode)}-${slug(e.examType)}${e.alternate ? "-alt" : ""}`;
  let uid = base;
  for (let n = 2; used.has(uid); n++) uid = `${base}-${n}`;
  used.add(uid);
  return uid;
}

/** The downloadable file: `hayzen-fall-2026.ics`, its text and how many events it holds. */
export function semesterCalendarFile(
  semester: SemesterView,
  opts: IcsOptions,
): { filename: string; ics: string; eventCount: number } {
  const ics = buildSemesterIcs(semester, opts);
  const slug = (semester.termLabel || "semester")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60);
  return { filename: `hayzen-${slug || "semester"}.ics`, ics, eventCount: icsEventCount(ics) };
}

/** Number of events in an ICS string (for "N events saved"). */
export function icsEventCount(ics: string): number {
  return ics.split("\r\nBEGIN:VEVENT\r\n").length - 1;
}

export function buildSemesterIcs(semester: SemesterView, opts: IcsOptions): string {
  const tz = opts.tz ?? DEFAULT_TIMEZONE;
  const include = { classes: true, exams: true, deadlines: true, ...opts.include };
  const weeks = opts.defaultWeeks ?? 14;
  const stamp = utcStamp(opts.now.getTime());
  // Clients that honour SEQUENCE (Apple Calendar, Outlook) treat a later export as the newer revision.
  const meta = [`DTSTAMP:${stamp}`, `SEQUENCE:${Math.floor(opts.now.getTime() / 60_000)}`];
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(opts.now) as IsoDate;
  const courses = new Map<string, Course>(semester.courses.map((c) => [c.id, c]));

  const events: string[] = [];
  const tzDates: IsoDate[] = [];
  if (include.classes)
    for (const m of semester.meetings)
      events.push(...meetingEvents(m, courses, tz, today, weeks, meta, tzDates));
  if (include.exams) {
    const used = new Set<string>();
    for (const e of [...(semester.exams ?? [])].sort((x, y) => x.id.localeCompare(y.id))) {
      const uid = examUid(e, used);
      if (e.date < today) continue;
      tzDates.push(e.date);
      events.push(...examEvents(e, uid, courses, tz, meta));
    }
  }
  if (include.deadlines)
    for (const a of semester.assessments)
      if (isOpenDeadline(a)) events.push(...deadlineEvents(a, a.due, courses, meta));

  const years = tzDates.map((d) => Number(d.slice(0, 4))).filter(Number.isFinite);
  const lines: string[] = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Hayzen//Semester export//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:${icsEscape(semester.termLabel ? `Hayzen · ${semester.termLabel}` : "Hayzen")}`,
    `X-WR-TIMEZONE:${tz}`,
    ...(years.length > 0 ? icsTimezone(tz, Math.min(...years), Math.max(...years)) : []),
    ...events,
    "END:VCALENDAR",
  ];
  return lines.map(icsFold).join("\r\n") + "\r\n";
}
