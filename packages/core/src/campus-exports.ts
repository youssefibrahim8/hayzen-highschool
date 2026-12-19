import { getLocalParts, localDateTimeToUtcMs } from "./time.js";

export const BANNER_EXPORT_MAX_BYTES = 512 * 1024;
export const DEGREE_WORKS_EXCERPT_MAX_LENGTH = 4000;
const MAX_CALENDAR_ENTRIES = 512;

type ScheduleDate =
  | { readonly date: string; readonly time?: undefined; readonly instant?: undefined }
  | {
      readonly date: string;
      readonly time: string;
      readonly timeZone: string;
      readonly instant: string;
    };
const sortKey = (date: ScheduleDate) => date.instant ?? date.date;

export interface BannerScheduleEntry {
  readonly title: string;
  readonly start: ScheduleDate;
  readonly end?: ScheduleDate;
  readonly location?: string;
  /** An entry is a series root, a recurrence exception, or one published event; never expanded. */
  readonly kind: "single" | "series" | "exception";
}

type BannerSchedulePreview =
  | {
      readonly status: "ok";
      readonly entries: readonly BannerScheduleEntry[];
      readonly skipped: number;
    }
  | { readonly status: "invalid_calendar" | "too_large" };

interface CalendarProperty {
  readonly value: string;
  readonly parameters: string;
}

const PREVIEW_FIELDS = new Set([
  "UID",
  "SUMMARY",
  "LOCATION",
  "DTSTART",
  "DTEND",
  "STATUS",
  "RRULE",
  "RDATE",
  "RECURRENCE-ID",
]);

function eventText(property: CalendarProperty | undefined, max: number): string | undefined {
  if (!property) return undefined;
  const clean = property.value
    .replace(/\\([nN,;\\])/g, (_, escaped: string) =>
      escaped.toLowerCase() === "n" ? " " : escaped,
    )
    .replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  return clean ? clean.slice(0, max) : undefined;
}

function calendarDate(
  property: CalendarProperty | undefined,
  floatingTimeZone: string,
): ScheduleDate | undefined {
  if (!property) return undefined;
  const match = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/.exec(property.value);
  if (!match) return undefined;
  const [, year, month, day, hour, minute, second, utc] = match;
  const date = `${year}-${month}-${day}`;
  const dateCheck = new Date(`${date}T00:00:00Z`);
  if (!Number.isFinite(dateCheck.valueOf()) || dateCheck.toISOString().slice(0, 10) !== date)
    return undefined;
  const tzid = /(?:^|;)TZID=([^;]*)/i.exec(property.parameters)?.[1];
  const zone = tzid === undefined ? undefined : /^("?)([\w+/-]{1,80})\1$/.exec(tzid)?.[2];
  const valueType = /(?:^|;)VALUE=([^;]*)/i.exec(property.parameters)?.[1]?.toUpperCase();
  if (tzid !== undefined && (!zone || utc)) return undefined;
  if (valueType !== undefined && valueType !== "DATE" && valueType !== "DATE-TIME")
    return undefined;
  if (!hour) return tzid !== undefined || valueType === "DATE-TIME" ? undefined : { date };
  if (valueType === "DATE" || Number(hour) > 23 || Number(minute) > 59 || Number(second) > 59)
    return undefined;
  const time = `${hour}:${minute}`;
  const timeZone = utc ? "UTC" : (zone ?? floatingTimeZone);
  try {
    const canonicalZone = new Intl.DateTimeFormat("en-US", { timeZone }).resolvedOptions().timeZone;
    const value = utc
      ? Date.parse(`${date}T${time}:${second}Z`)
      : localDateTimeToUtcMs(date, Number(hour), Number(minute), Number(second), canonicalZone);
    if (!Number.isFinite(value)) return undefined;
    // Reject a nonexistent wall time rather than relabeling it around a DST jump.
    const rendered = getLocalParts(new Date(value), canonicalZone);
    if (rendered.date !== date || rendered.time !== time) return undefined;
    return { date, time, timeZone, instant: new Date(value).toISOString() };
  } catch {
    return undefined;
  }
}

/** Read a user-supplied RFC 5545 calendar; never opens attachments, resolves links, or writes data. */
export function previewBannerScheduleExport(
  ics: string,
  floatingTimeZone: string,
): BannerSchedulePreview {
  if (
    ics.length > BANNER_EXPORT_MAX_BYTES ||
    new TextEncoder().encode(ics).byteLength > BANNER_EXPORT_MAX_BYTES
  ) {
    return { status: "too_large" };
  }
  const lines = ics
    .replace(/^\uFEFF/, "")
    .replace(/(?:\r\n|\n|\r)[ \t]/g, "")
    .split(/\r\n|\n|\r/);
  const stack: string[] = [];
  const seen = new Set<string>();
  const entries: BannerScheduleEntry[] = [];
  let event: Map<string, CalendarProperty> | undefined;
  let duplicateEventField = false;
  let root = false;
  let cancelled = false;
  let version = false;
  let eventCount = 0;
  let skipped = 0;
  for (const line of lines) {
    if (!line.trim()) continue;
    const boundary = /^(BEGIN|END):([A-Z0-9-]+)$/i.exec(line);
    if (boundary) {
      const [, action, sectionRaw] = boundary;
      const section = sectionRaw?.toUpperCase() ?? "";
      if (action?.toUpperCase() === "BEGIN") {
        if (stack.length === 0) {
          if (root || section !== "VCALENDAR") return { status: "invalid_calendar" };
          root = true;
        } else if (section === "VCALENDAR" || stack.length >= 12) {
          return { status: "invalid_calendar" };
        }
        stack.push(section);
        if (stack.length === 2 && section === "VEVENT") {
          eventCount += 1;
          if (eventCount > MAX_CALENDAR_ENTRIES) return { status: "too_large" };
          event = new Map();
          duplicateEventField = false;
        }
        continue;
      }
      if (stack.pop() !== section) return { status: "invalid_calendar" };
      if (stack.length !== 1 || section !== "VEVENT" || !event) continue;
      const fields = event;
      event = undefined;
      if (fields.get("STATUS")?.value.toUpperCase() === "CANCELLED") {
        skipped += 1;
        continue;
      }
      const start = calendarDate(fields.get("DTSTART"), floatingTimeZone);
      const end = calendarDate(fields.get("DTEND"), floatingTimeZone);
      const title = eventText(fields.get("SUMMARY"), 240);
      const uid = fields.get("UID")?.value;
      const exception = fields.get("RECURRENCE-ID");
      const kind = exception
        ? "exception"
        : fields.has("RRULE") || fields.has("RDATE")
          ? "series"
          : "single";
      if (
        duplicateEventField ||
        !start ||
        !title ||
        !uid ||
        uid.length > 1024 ||
        (fields.has("DTEND") &&
          (!end || !end.instant !== !start.instant || sortKey(end) <= sortKey(start)))
      ) {
        skipped += 1;
        continue;
      }
      const key = JSON.stringify([uid, sortKey(start), exception?.value]);
      if (seen.has(key)) {
        skipped += 1;
        continue;
      }
      seen.add(key);
      const location = eventText(fields.get("LOCATION"), 160);
      entries.push({
        title,
        start,
        ...(end ? { end } : {}),
        ...(location ? { location } : {}),
        kind,
      });
      continue;
    }
    if (stack.length === 0) return { status: "invalid_calendar" };
    if (stack.length === 1) {
      if (/^VERSION:2\.0$/i.test(line)) version = true;
      if (/^METHOD:CANCEL$/i.test(line)) cancelled = true;
    }
    if (!event || stack.length !== 2) continue;
    // Parameters may quote ':' (e.g. ALTREP URLs); the value starts at the first unquoted ':'.
    const match = /^([A-Z0-9-]{1,32})(?=[;:])((?:[^:"]|"[^"]*")*):(.*)$/is.exec(line);
    const name = match?.[1]?.toUpperCase();
    if (!match || !name || !PREVIEW_FIELDS.has(name)) continue;
    if (event.has(name)) {
      if (name !== "RDATE" && name !== "LOCATION") duplicateEventField = true;
      continue;
    }
    event.set(name, { parameters: match[2] ?? "", value: match[3] ?? "" });
  }
  if (!root || !version || stack.length || cancelled) return { status: "invalid_calendar" };
  entries.sort((a, b) => {
    const [x, y] = [sortKey(a.start), sortKey(b.start)];
    return x < y ? -1 : x > y ? 1 : 0;
  });
  return { status: "ok", entries, skipped };
}

type DegreeWorksCreditPreview =
  | {
      readonly status: "ok";
      readonly creditsRequired: number;
      readonly creditsApplied: number;
      readonly catalogYear?: string;
    }
  | { readonly status: "too_large" | "choose_one_block" | "missing_credit_fields" };

/**
 * Read explicitly labeled figures from a selected Degree Works Student View block.
 * Applied credits can include in-progress registration. These numbers never prove graduation eligibility.
 * Do not interpret “Still needed”, prerequisites, names, IDs, or the worksheet's other contents.
 */
export function previewDegreeWorksCredits(excerpt: string): DegreeWorksCreditPreview {
  if (excerpt.length > DEGREE_WORKS_EXCERPT_MAX_LENGTH) return { status: "too_large" };
  const prepared = excerpt.replace(/^\uFEFF/, "");
  const labels = [
    ...prepared.matchAll(
      /\b(credits[ \t]+required|credits[ \t]+applied|catalog[ \t]+year)[ \t]*:/gi,
    ),
  ];
  const figures = new Map<string, string>();
  for (const [index, match] of labels.entries()) {
    const field = match[1]?.toLowerCase().replace(/[ \t]+/g, " ") ?? "";
    if (figures.has(field)) return { status: "choose_one_block" };
    const end = labels[index + 1]?.index ?? prepared.length;
    const afterLabel = prepared.slice(match.index + match[0].length, end);
    const value = /^[ \t]*(?:\r?\n[ \t]*)?(\S+)/.exec(afterLabel)?.[1] ?? "";
    figures.set(field, value);
  }
  const toCredits = (value: string | undefined) =>
    value && /^\d{1,4}(?:\.\d{1,3})?$/.test(value) ? Number(value) : undefined;
  const creditsRequired = toCredits(figures.get("credits required"));
  const creditsApplied = toCredits(figures.get("credits applied"));
  if (creditsRequired === undefined || creditsApplied === undefined || creditsRequired <= 0) {
    return { status: "missing_credit_fields" };
  }
  const catalog = figures.get("catalog year") ?? "";
  const catalogYear = /^(?:19|20|21)\d{2}(?:[-–](?:(?:19|20|21)\d{2}|\d{2}))?$/.test(catalog)
    ? catalog
    : undefined;
  return { status: "ok", creditsRequired, creditsApplied, ...(catalogYear ? { catalogYear } : {}) };
}
