import type {
  ClassMeeting,
  ClockTime,
  CourseId,
  DegreeAuditRequirement,
  DegreeAuditSummary,
  ExamEvent,
  ExamId,
  IsoDate,
  MeetingId,
  SourceId,
  StudentHold,
  StudentProfile,
  TranscriptCourse,
  Weekday,
} from "@hayzen/contracts";
import { stripHtml, validateIsoDate } from "./html-text.js";

/**
 * Pure, dependency-free parsers for Ellucian Banner Self-Service (SSB), Carleton exam schedules,
 * and CollegeSource uAchieve degree audits. Works identically in Node, Electron, and unit tests.
 */

/**
 * Text content of the first element whose opening tag carries `marker` in its class attribute,
 * stopping at that element's own closing tag. Scans tags in one pass, so class names merely
 * mentioned inside `<style>`/`<script>` text never stand in for the real element.
 */
function extractElementTextAfterMarker(html: string, marker: string): string {
  const needle = marker.toLowerCase();
  let index = 0;
  while (index < html.length) {
    const open = html.indexOf("<", index);
    if (open === -1) return "";
    const tagEnd = html.indexOf(">", open + 1);
    if (tagEnd === -1) return "";
    const tag = html.slice(open + 1, tagEnd);
    const name = /^([a-z][a-z0-9:-]*)/i.exec(tag)?.[1];
    if (name) {
      const cls = /\bclass\s*=\s*(?:["']([^"']*)["']|([^\s>]+))/i.exec(tag);
      const value = cls ? (cls[1] ?? cls[2] ?? "") : "";
      if (value.toLowerCase().includes(needle)) {
        const close = new RegExp(`</${name}\\s*>`, "i").exec(html.slice(tagEnd + 1));
        if (!close) return "";
        return stripHtml(html.slice(tagEnd + 1, tagEnd + 1 + close.index));
      }
    }
    index = tagEnd + 1;
  }
  return "";
}

/** Rejects non-HTTP(S) schemes, protocol-relative (`//`), backslash-relative (`/\`), and logout targets. */
function sanitizePortalRelativeOrHttpsUrl(raw: string | undefined): string | null {
  if (!raw) return null;
  const decoded = raw.replace(/&amp;/g, "&").trim();
  if (!decoded) return null;
  if (/\p{Cc}/u.test(decoded)) return null;
  if (/^(?:\/\/|\/\\|\\)/.test(decoded)) return null;
  if (/p_idm_logout|twbkwbis\.p_logout|wsignout/i.test(decoded)) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(decoded)) {
    try {
      const parsed = new URL(decoded);
      if (parsed.protocol !== "https:") return null;
      return parsed.href;
    } catch {
      return null;
    }
  }
  return decoded;
}

const MONTHS: Record<string, string> = {
  jan: "01",
  feb: "02",
  mar: "03",
  apr: "04",
  may: "05",
  jun: "06",
  jul: "07",
  aug: "08",
  sep: "09",
  oct: "10",
  nov: "11",
  dec: "12",
};

/** Parses "Sep 09, 2026" or "DEC-12-2026" into YYYY-MM-DD. */
export function parseBannerDate(raw: string): IsoDate | undefined {
  const s = raw.trim();
  const dash = s.match(/^([A-Za-z]{3})-(\d{1,2})-(\d{4})$/);
  if (dash) {
    const m = MONTHS[dash[1]!.toLowerCase()];
    if (m) return validateIsoDate(dash[3]!, m, dash[2]!);
  }
  const comma = s.match(/^([A-Za-z]{3})\s+(\d{1,2}),\s*(\d{4})$/);
  if (comma) {
    const m = MONTHS[comma[1]!.toLowerCase()];
    if (m) return validateIsoDate(comma[3]!, m, comma[2]!);
  }
  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (iso) return validateIsoDate(iso[1]!, iso[2]!, iso[3]!);
  const dmy = s.match(/^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/);
  if (dmy) {
    const m = MONTHS[dmy[2]!.toLowerCase()];
    if (m) return validateIsoDate(dmy[3]!, m, dmy[1]!);
  }
  const fullMonth = s.match(/^([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s*(\d{4})$/);
  if (fullMonth) {
    const m = MONTHS[fullMonth[1]!.toLowerCase()];
    if (m) return validateIsoDate(fullMonth[3]!, m, fullMonth[2]!);
  }
  return undefined;
}

/** Parses "4:35 pm", "4:35 p.m.", "11:35 am", or "14:00" into 24-hour HH:MM. */
export function parseBannerClockTime(raw: string): ClockTime | undefined {
  const s = raw.trim().toLowerCase();
  const m12 = s.match(/^(\d{1,2}):(\d{2})\s*(a\.?m\.?|p\.?m\.?)$/);
  if (m12) {
    let h = Number(m12[1]);
    const min = Number(m12[2]);
    if (h < 1 || h > 12 || min < 0 || min > 59) return undefined;
    const isPm = m12[3]!.startsWith("p");
    if (isPm && h < 12) h += 12;
    if (!isPm && h === 12) h = 0;
    return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
  }
  const m24 = s.match(/^(\d{1,2}):(\d{2})$/);
  if (m24) {
    const h = Number(m24[1]);
    const min = Number(m24[2]);
    if (h < 0 || h > 23 || min < 0 || min > 59) return undefined;
    return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
  }
  return undefined;
}

const DAY_CHAR_MAP: Record<string, Weekday> = {
  M: "Mon",
  T: "Tue",
  W: "Wed",
  R: "Thu",
  F: "Fri",
  S: "Sat",
  U: "Sun",
};

export function expandBannerDays(daysStr: string): Weekday[] {
  const out: Weekday[] = [];
  for (const ch of daysStr.toUpperCase()) {
    const d = DAY_CHAR_MAP[ch];
    if (d && !out.includes(d)) out.push(d);
  }
  return out;
}

function mapScheduleKind(raw: string): ClassMeeting["kind"] {
  const s = raw.toLowerCase();
  if (s.includes("lab")) return "Lab";
  if (s.includes("tut") || s.includes("pas") || s.includes("disc")) return "Tutorial";
  if (s.includes("sem")) return "Seminar";
  if (s.includes("office")) return "OfficeHours";
  return "Lecture";
}

/**
 * Stack-based balanced `<table>...</table>` extractor in document order.
 * Unlike a naive non-greedy regex, handles Ellucian Banner SSB's nested layout tables
 * (`<table class="plaintable">` wrapping `<table class="datadisplaytable">`) without
 * truncating inner data tables or duplicating rows from outer layout wrappers.
 */
function extractTables(html: string): string[] {
  const found: Array<{ start: number; html: string; hasNestedTable: boolean }> = [];
  const tagRe = /<\/?table\b[^>]*>/gi;
  const stack: Array<{ start: number; hasNestedTable: boolean }> = [];
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(html)) !== null) {
    const token = m[0];
    if (token[1] === "/") {
      const frame = stack.pop();
      if (frame !== undefined) {
        found.push({
          start: frame.start,
          html: html.slice(frame.start, m.index + token.length),
          hasNestedTable: frame.hasNestedTable,
        });
      }
    } else if (!/\/>\s*$/.test(token)) {
      if (stack.length > 0) {
        stack[stack.length - 1]!.hasNestedTable = true;
      }
      stack.push({ start: m.index, hasNestedTable: false });
    }
  }
  while (stack.length > 0) {
    const frame = stack.pop()!;
    found.push({
      start: frame.start,
      html: html.slice(frame.start),
      hasNestedTable: frame.hasNestedTable,
    });
  }
  found.sort((a, b) => a.start - b.start);
  // Keep leaf tables plus any outer table that explicitly carries class="datadisplaytable" on its own tag.
  return found.filter((t) => !t.hasNestedTable || isDataDisplayTable(t.html)).map((t) => t.html);
}

/** Checks only the opening `<table>` tag (quoted or unquoted class) so outer `<table class="plaintable">` wrappers never falsely match. */
function isDataDisplayTable(tableHtml: string): boolean {
  return /^<table\b[^>]*\bclass\s*=\s*(?:["'][^"']*\bdatadisplaytable\b|datadisplaytable\b)/i.test(
    tableHtml,
  );
}

function extractTableCaption(tableHtml: string): string | null {
  const m = tableHtml.match(/<caption\b[^>]*>([\s\S]*?)<\/caption>/i);
  if (!m) return null;
  const text = stripHtml(m[1]!);
  return text || null;
}

function cleanBannerInstructor(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw
    .replace(/\s*\(\s*P\s*\)\s*/gi, " ")
    .replace(/\s*,\s*$/, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned || /^(?:tba|to be announced|staff)$/i.test(cleaned)) return undefined;
  return cleaned;
}

function normMetaKey(raw: string | undefined): string {
  return (raw ?? "")
    .replace(/\s*:\s*$/, "")
    .trim()
    .toLowerCase();
}

/**
 * Linear, browser-tolerant HTML table row/cell extractor for real Banner 8 / PL/SQL markup:
 * - Preserves bare `<th>`/`<td>` cells placed directly inside `<table>` without a `<tr>` wrapper
 *   (e.g. Carleton Central `bwskfshd.P_CrseSchdDetl`'s `<th class="ddtitle">...</th>`).
 * - Accepts mismatched `<td>...</th>` and `<th>...</td>` closing tags as well as unclosed cells/rows
 *   (e.g. Carleton Central `pkg_exam_class_list.p_exam_list`'s `<td align="left">...</th>`).
 * - Tracks nested `<table>` depth so inner tables never split outer rows.
 */
function extractRows(
  tableHtml: string,
): Array<Array<{ tag: "th" | "td"; cls: string; text: string }>> {
  const rows: Array<Array<{ tag: "th" | "td"; cls: string; text: string }>> = [];
  const outerOpen = /^<table\b[^>]*>/i.exec(tableHtml);
  const startOffset = outerOpen ? outerOpen[0].length : 0;
  const endOffset = /<\/table\s*>\s*$/i.test(tableHtml)
    ? tableHtml.replace(/<\/table\s*>\s*$/i, "").length
    : tableHtml.length;
  const inner = tableHtml.slice(startOffset, endOffset);

  const tagRe = /<(\/?)(table|tr|th|td)\b([^>]*)>/gi;
  let tableDepth = 0;
  let currentRow: Array<{ tag: "th" | "td"; cls: string; text: string }> = [];
  let openCell: { tag: "th" | "td"; cls: string; contentStart: number } | null = null;

  const flushCell = (endIdx: number) => {
    if (!openCell) return;
    currentRow.push({
      tag: openCell.tag,
      cls: openCell.cls,
      text: stripHtml(inner.slice(openCell.contentStart, endIdx)),
    });
    openCell = null;
  };

  const flushRow = (endIdx: number) => {
    flushCell(endIdx);
    if (currentRow.length > 0) {
      rows.push(currentRow);
      currentRow = [];
    }
  };

  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(inner)) !== null) {
    const isClose = m[1] === "/";
    const name = m[2]!.toLowerCase();
    const attrs = m[3] ?? "";
    const isSelfClosing = !isClose && /\/\s*$/.test(attrs);

    if (name === "table") {
      if (!isClose && !isSelfClosing) tableDepth += 1;
      else if (isClose && tableDepth > 0) tableDepth -= 1;
      continue;
    }
    if (tableDepth > 0) continue;

    if (name === "tr") {
      flushRow(m.index);
      continue;
    }

    if (name === "th" || name === "td") {
      if (isClose) {
        // Real Banner PL/SQL pages frequently close `<td>` with `</th>` (or vice versa).
        flushCell(m.index);
      } else {
        flushCell(m.index);
        const clsMatch = attrs.match(/\bclass\s*=\s*(?:["']([^"']*)["']|([^\s>]+))/i);
        const cls = clsMatch ? (clsMatch[1] ?? clsMatch[2] ?? "") : "";
        if (isSelfClosing) {
          currentRow.push({ tag: name, cls, text: "" });
        } else {
          openCell = { tag: name, cls, contentStart: m.index + m[0].length };
        }
      }
    }
  }

  flushRow(inner.length);
  return rows;
}

/**
 * Detects whether a Banner HTML response is a session-expired logout bounce (never follow it!).
 * Carefully avoids matching an ordinary `<a href="...p_idm_logout">Exit</a>` navbar link on authenticated pages.
 */
function hasLogoutMetaRefresh(html: string): boolean {
  const tagRe = /<meta\b[^>]*>/gi;
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(html)) !== null) {
    if (/http-equiv\s*=\s*["']?refresh/i.test(m[0]) && /twbkwbis\.p_idm_logout/i.test(m[0]))
      return true;
  }
  return false;
}

function hasLogoutScriptRedirect(html: string): boolean {
  const re = /location(?:\.href|\.replace)?\s*[=(]/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    // Banner statements are short; cap the window so every match stays O(1).
    const statement = html.slice(m.index, m.index + 1024);
    const stop = statement.search(/[;\n]/);
    const target = stop === -1 ? statement : statement.slice(0, stop);
    if (/twbkwbis\.p_idm_logout/i.test(target)) return true;
    if (re.lastIndex <= m.index) re.lastIndex = m.index + 1;
  }
  return false;
}

export function isBannerSessionExpired(html: string): boolean {
  if (/wsignout1\.0|Session timeout occurred/i.test(html)) return true;
  if (/<title\b[^>]*>\s*User Login\s*<\/title>/i.test(html)) return true;
  if (hasLogoutMetaRefresh(html)) return true;
  if (hasLogoutScriptRedirect(html)) return true;
  if (
    html.length < 2500 &&
    /twbkwbis\.p_idm_logout/i.test(html) &&
    !/<table\b[^>]*datadisplaytable/i.test(html)
  ) {
    return true;
  }
  return false;
}

/** Zero-PII structural diagnostics for Banner schedule pages when 0 meetings are parsed. */
export function inspectBannerPageStructure(html: string): {
  readonly title: string;
  readonly tableCount: number;
  readonly dataTableCount: number;
  readonly hasTermSelect: boolean;
  readonly hasMeetingTimesText: boolean;
  readonly expired: boolean;
} {
  const titleMatch = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  const tables = extractTables(html);
  return {
    title: titleMatch ? stripHtml(titleMatch[1]!).slice(0, 60) : "",
    tableCount: tables.length,
    dataTableCount: tables.filter(isDataDisplayTable).length,
    hasTermSelect: /<select\b[^>]*name\s*=\s*["']?term_in["']?/i.test(html),
    hasMeetingTimesText: /Scheduled Meeting Times/i.test(html),
    expired: isBannerSessionExpired(html),
  };
}

/** Extracts term `<option value="202630">Fall 2026 ...</option>` lists from Banner term selectors. */
export function parseBannerTermOptions(html: string): Array<{ code: string; label: string }> {
  const out: Array<{ code: string; label: string }> = [];
  let scope = html;
  const selectRe = /<select\b[^>]*>/gi;
  let sm: RegExpExecArray | null;
  while ((sm = selectRe.exec(html)) !== null) {
    if (/name\s*=\s*["']?term_in\b/i.test(sm[0])) {
      const close = html.toLowerCase().indexOf("</select", selectRe.lastIndex);
      scope = close === -1 ? html.slice(selectRe.lastIndex) : html.slice(selectRe.lastIndex, close);
      break;
    }
  }
  // Find each closing tag separately: a lazy `<option>[\s\S]*?</option>` regex is quadratic when closings are missing.
  const optRe = /<option\b([^<>]*)>/gi;
  const closeRe = /<\/option>/gi;
  let m: RegExpExecArray | null;
  while ((m = optRe.exec(scope)) !== null) {
    closeRe.lastIndex = optRe.lastIndex;
    const close = closeRe.exec(scope);
    if (!close) break;
    const body = scope.slice(optRe.lastIndex, close.index);
    optRe.lastIndex = closeRe.lastIndex;
    const code = /\bvalue\s*=\s*["']?(\d{6})["']?/i.exec(m[1]!)?.[1];
    if (!code) continue;
    const label = stripHtml(body);
    if (!out.some((x) => x.code === code)) out.push({ code, label });
  }
  return out;
}

export interface ParsedBannerTermForm {
  readonly action?: string;
  readonly hiddenFields: Readonly<Record<string, string>>;
}

const PROTOTYPE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/**
 * Extracts the `<form>` containing `<select name="term_in">` from a Banner SSB term-selector page,
 * including its `action` attribute (e.g. `/prod/bwskfshd.P_CrseSchdDetl` or `/prod/bwcklibs.P_StoreTerm`)
 * and any hidden `<input type="hidden">` fields required by Banner's PL/SQL handler.
 */
export function parseBannerTermForm(html: string): ParsedBannerTermForm | null {
  const formRe = /<form\b([^>]*)>([\s\S]*?)<\/form>/gi;
  let m: RegExpExecArray | null;
  while ((m = formRe.exec(html)) !== null) {
    const attrs = m[1]!;
    const body = m[2]!;
    if (!/<select\b[^>]*name\s*=\s*["']?term_in["']?/i.test(body)) continue;
    const actionMatch = attrs.match(/\baction\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    const rawAction = (actionMatch?.[1] ?? actionMatch?.[2] ?? actionMatch?.[3])?.trim();
    const safeAction = sanitizePortalRelativeOrHttpsUrl(rawAction);
    const hiddenFields: Record<string, string> = Object.create(null) as Record<string, string>;
    const inputRe = /<input\b([^>]*)>/gi;
    let inp: RegExpExecArray | null;
    while ((inp = inputRe.exec(body)) !== null) {
      const ia = inp[1]!;
      if (!/\btype\s*=\s*["']?hidden["']?/i.test(ia)) continue;
      const nameM = ia.match(/\bname\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
      const valM = ia.match(/\bvalue\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
      const name = (nameM?.[1] ?? nameM?.[2] ?? nameM?.[3])?.trim();
      if (name && name !== "term_in" && !PROTOTYPE_KEYS.has(name)) {
        hiddenFields[name] = (valM?.[1] ?? valM?.[2] ?? valM?.[3] ?? "").replace(/&amp;/g, "&");
      }
    }
    return {
      ...(safeAction ? { action: safeAction } : {}),
      hiddenFields,
    };
  }
  return null;
}

/** Extracts a non-logout `<meta http-equiv="refresh" content="0;url=...">` redirect path from Banner HTML. */
export function parseBannerMetaRefresh(html: string): string | null {
  if (isBannerSessionExpired(html)) return null;
  const metaRe = /<meta\b([^>]{0,2000})>/gi;
  let tag: RegExpExecArray | null;
  while ((tag = metaRe.exec(html)) !== null) {
    const attrs = tag[1]!;
    if (!/\bhttp-equiv\s*=\s*(?:"refresh"|'refresh'|refresh\b)/i.test(attrs)) continue;
    const contentMatch = attrs.match(/\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    const content = contentMatch?.[1] ?? contentMatch?.[2] ?? contentMatch?.[3] ?? "";
    const urlMatch = content.match(/\burl\s*=\s*([^"';\s]+)/i);
    const safe = sanitizePortalRelativeOrHttpsUrl(urlMatch?.[1]);
    if (safe) return safe;
  }
  return null;
}

/**
 * Ranks Banner term options so the active calendar term (e.g. `202630` Fall 2026 in Sep–Dec,
 * `202610` Winter 2026 in Jan–Apr, `202620` Summer 2026 in May–Aug) is always tried first,
 * followed by other active current-year terms before View-only or future terms.
 */
export function rankBannerTermOptions(
  options: ReadonlyArray<{ readonly code: string; readonly label: string }>,
  now = new Date(),
): Array<{ code: string; label: string }> {
  const year = now.getFullYear();
  const month = now.getMonth() + 1;
  const expectedSuffix = month <= 4 ? "10" : month <= 8 ? "20" : "30";
  const expectedCode = `${year}${expectedSuffix}`;
  const expectedSeasonRe = month <= 4 ? /\bwinter\b/i : month <= 8 ? /\bsummer\b/i : /\bfall\b/i;

  const score = (t: { readonly code: string; readonly label: string }): number => {
    let s = 0;
    const isViewOnly = /view only/i.test(t.label);
    if (!isViewOnly) s += 100;
    if (t.code === expectedCode) s += 500;
    if (expectedSeasonRe.test(t.label) && t.label.includes(String(year))) s += 400;
    if (t.code.startsWith(String(year)) || t.label.includes(String(year))) s += 150;
    // Slightly prefer nearer terms over far-past terms
    const termNum = Number(t.code) || 0;
    const targetNum = Number(expectedCode) || 0;
    s -= Math.min(200, Math.abs(termNum - targetNum) / 5);
    return s;
  };

  return [...options].sort((a, b) => score(b) - score(a));
}

export interface ParsedBannerCourseDetail {
  readonly courseCode: string;
  readonly section: string;
  readonly title: string;
  readonly crn: string;
  readonly termLabel: string;
  readonly instructor?: string;
  readonly credits: number;
  readonly status: string;
  readonly meetings: ReadonlyArray<ClassMeeting>;
}

const COURSE_HEADER_RE =
  /^(.+?)\s+[-–—]\s+([A-Z]{2,5}\s*\d{3,4}[A-Z]?)\s+[-–—]\s+([A-Z0-9]+)(?:\s|$)/i;
const COURSE_HEADER_CODE_FIRST_RE =
  /^([A-Z]{2,5}\s*\d{3,4}[A-Z]?)\s+[-–—]\s+([A-Z0-9]+)\s+[-–—]\s+(.+)$/i;

function extractCourseHeaderFromTable(
  tbl: string,
  rows: ReturnType<typeof extractRows>,
): { headerText: string; metaStartRow: number } | null {
  const caption = extractTableCaption(tbl);
  if (caption && !/^Scheduled Meeting Times$/i.test(caption)) {
    const hasCourseMeta = rows.some((r) => {
      const k = normMetaKey(r[0]?.text);
      return k === "crn" || k === "associated term" || k === "assigned instructor";
    });
    if (
      COURSE_HEADER_RE.test(caption) ||
      COURSE_HEADER_CODE_FIRST_RE.test(caption) ||
      hasCourseMeta
    ) {
      return { headerText: caption, metaStartRow: 0 };
    }
  }
  const titleRowIdx = rows.findIndex((r) => r[0] && /ddtitle/i.test(r[0].cls));
  if (titleRowIdx >= 0) {
    return { headerText: rows[titleRowIdx]![0]!.text, metaStartRow: titleRowIdx + 1 };
  }
  return null;
}

function isMeetingTimesTable(tbl: string): boolean {
  if (/Scheduled Meeting Times/i.test(tbl)) return true;
  if (!isDataDisplayTable(tbl)) return false;
  const rows = extractRows(tbl);
  return rows.some((r) => {
    const hs = r.map((c) => c.text.toLowerCase());
    return (
      hs.some((h) => h.includes("time")) &&
      hs.some((h) => h.includes("day")) &&
      hs.some((h) => h.includes("where"))
    );
  });
}

/**
 * Parses Ellucian Banner `bwskfshd.P_CrseSchdDetl` (Student Detail Schedule).
 * Supports both real Banner 8 `<caption class="captiontext">` course headers and `<th class="ddtitle">` headers,
 * pairing each course metadata table with its following "Scheduled Meeting Times" table.
 */
export function parseBannerDetailSchedule(
  html: string,
  courseIdLookup?: (courseCode: string) => CourseId,
): ParsedBannerCourseDetail[] {
  const tables = extractTables(html);
  const results: ParsedBannerCourseDetail[] = [];

  for (let i = 0; i < tables.length; i++) {
    const tbl = tables[i]!;
    if (!isDataDisplayTable(tbl)) continue;
    const rows = extractRows(tbl);
    const headerInfo = extractCourseHeaderFromTable(tbl, rows);
    if (!headerInfo) continue;

    // Format: "Programming and Data Management - ECOR 1031 - A" or "ECOR 1031 - A - Programming and Data Management"
    const headerMatch = headerInfo.headerText.match(COURSE_HEADER_RE);
    const codeFirstMatch = headerMatch
      ? null
      : headerInfo.headerText.match(COURSE_HEADER_CODE_FIRST_RE);
    const title = headerMatch
      ? headerMatch[1]!.trim()
      : codeFirstMatch
        ? codeFirstMatch[3]!.trim()
        : headerInfo.headerText;
    const rawCodeStr = headerMatch?.[2] ?? codeFirstMatch?.[1];
    const courseCode = rawCodeStr
      ? rawCodeStr
          .replace(/^([A-Z]{2,5})\s*(\d)/i, "$1 $2")
          .replace(/\s+/g, " ")
          .toUpperCase()
      : headerInfo.headerText.slice(0, 20);
    const section = (headerMatch?.[3] ?? codeFirstMatch?.[2] ?? "").toUpperCase();

    const meta = new Map<string, string>();
    for (const r of rows.slice(headerInfo.metaStartRow)) {
      if (r.length >= 2) {
        meta.set(normMetaKey(r[0]!.text), r[1]!.text);
      }
    }

    const crn = meta.get("crn") ?? "";
    const termLabel = meta.get("associated term") ?? "";
    const instructor = cleanBannerInstructor(meta.get("assigned instructor"));
    const credits = Number.parseFloat(meta.get("credits") ?? "0") || 0;
    const status = meta.get("status") ?? "";
    const courseId =
      courseIdLookup?.(courseCode) ??
      (`course_banner_${courseCode.toLowerCase().replace(/[^a-z0-9]+/g, "")}` as CourseId);

    const meetings: ClassMeeting[] = [];
    // Scan ahead past any intervening layout/spacer tables for this course's Scheduled Meeting Times table.
    let nextTbl: string | undefined;
    let nextTblIdx = -1;
    for (let j = i + 1; j < Math.min(tables.length, i + 4); j++) {
      const candidate = tables[j]!;
      if (isMeetingTimesTable(candidate)) {
        nextTbl = candidate;
        nextTblIdx = j;
        break;
      }
      // Stop if we hit the next course's header table first
      if (
        isDataDisplayTable(candidate) &&
        extractCourseHeaderFromTable(candidate, extractRows(candidate))
      ) {
        break;
      }
    }
    if (nextTbl) {
      const mRows = extractRows(nextTbl);
      const headerRowIdx = Math.max(
        0,
        mRows.findIndex((r) => {
          const hs = r.map((c) => c.text.toLowerCase());
          return hs.some((h) => h.includes("time")) && hs.some((h) => h.includes("day"));
        }),
      );
      const headerRow = mRows[headerRowIdx]?.map((c) => c.text.toLowerCase()) ?? [];
      const col = (name: string) => headerRow.findIndex((h) => h.includes(name));
      const timeIdx = col("time");
      const daysIdx = col("day");
      const whereIdx = col("where");
      const rangeIdx = col("date range");
      const schedIdx = col("schedule type");
      const instrIdx = col("instructor");

      for (const r of mRows.slice(headerRowIdx + 1)) {
        if (r.length < 4) continue;
        const timeText = timeIdx >= 0 ? (r[timeIdx]?.text ?? "") : "";
        const daysText = daysIdx >= 0 ? (r[daysIdx]?.text ?? "") : "";
        const whereText = whereIdx >= 0 ? (r[whereIdx]?.text ?? "") : "";
        const rangeText = rangeIdx >= 0 ? (r[rangeIdx]?.text ?? "") : "";
        const schedText = schedIdx >= 0 ? (r[schedIdx]?.text ?? "Lecture") : "Lecture";
        const rowInstr = cleanBannerInstructor(instrIdx >= 0 ? r[instrIdx]?.text : undefined);

        const [rawStart, rawEnd] = timeText.split(/\s*[-–—]\s*/);
        const startTime = rawStart ? parseBannerClockTime(rawStart) : undefined;
        const endTime = rawEnd ? parseBannerClockTime(rawEnd) : undefined;
        const days = expandBannerDays(daysText);
        if (!startTime || !endTime || days.length === 0) continue;

        const [rawFrom, rawTo] = rangeText.split(/\s+-\s+|\s*[–—]\s*/);
        const startDate = rawFrom ? parseBannerDate(rawFrom) : undefined;
        const endDate = rawTo ? parseBannerDate(rawTo) : undefined;
        const kind = mapScheduleKind(schedText);
        const location = whereText && !/^tba$/i.test(whereText) ? whereText : undefined;
        const meetingInstr = rowInstr || instructor;

        for (const day of days) {
          const baseId = `mtg_${crn || courseCode.replace(/\s+/g, "")}_${day}_${startTime.replace(":", "")}`;
          const dupCount = meetings.filter(
            (x) => x.id === baseId || x.id.startsWith(`${baseId}_`),
          ).length;
          const id = (dupCount === 0 ? baseId : `${baseId}_${dupCount + 1}`) as MeetingId;
          meetings.push({
            id,
            courseId,
            courseCode,
            ...(section ? { section } : {}),
            ...(crn ? { crn } : {}),
            ...(meetingInstr ? { instructor: meetingInstr } : {}),
            kind,
            day,
            startTime,
            endTime,
            ...(location ? { location } : {}),
            ...(startDate ? { startDate } : {}),
            ...(endDate ? { endDate } : {}),
          });
        }
      }
      if (nextTblIdx > i) i = nextTblIdx;
    }

    results.push({
      courseCode,
      section,
      title,
      crn,
      termLabel,
      ...(instructor ? { instructor } : {}),
      credits,
      status,
      meetings,
    });
  }

  return results;
}

/**
 * Parses Carleton's `pkg_exam_class_list.p_exam_list` HTML table.
 * Columns: #, Reg Term, CRN #, Course, Section, Title, Exam Type, Exam Start Date,
 * Exam Start Time, Exam End Date, Exam End Time, Exam Duration (mins), Exam Availability,
 * Bldg/Rm, Row(s), Alternate Schedule/Type.
 */
export function parseCarletonExamSchedule(
  html: string,
  opts?: {
    readonly sourceId?: SourceId;
    readonly courseIdLookup?: (courseCode: string) => CourseId | undefined;
  },
): ExamEvent[] {
  const tables = extractTables(html);
  const exams: ExamEvent[] = [];

  for (const tbl of tables) {
    const rows = extractRows(tbl);
    const headerRowIdx = rows.findIndex((r) =>
      r.some((c) => /exam\s+start\s+date|exam\s+date/i.test(c.text)),
    );
    if (headerRowIdx < 0) continue;
    const headers = rows[headerRowIdx]!.map((c) => c.text.toLowerCase());

    const col = (needle: string) => headers.findIndex((h) => h.includes(needle));
    const iTerm = col("reg term");
    const iCrn = col("crn");
    const iCourse = headers.findIndex((h) => h === "course");
    const iSec = col("section");
    const iTitle = col("title");
    const iType = col("exam type");
    const iDate = col("exam start date") >= 0 ? col("exam start date") : col("exam date");
    const iStart = col("exam start time") >= 0 ? col("exam start time") : col("start time");
    const iEnd = col("exam end time") >= 0 ? col("exam end time") : col("end time");
    const iDur = col("duration");
    const iAvail = col("availability");
    const iLoc = col("bldg");
    const iRows = col("row");
    const iAlt = col("alternate");

    for (const r of rows.slice(headerRowIdx + 1)) {
      const get = (idx: number) => (idx >= 0 ? (r[idx]?.text ?? "").trim() : "");
      const rawCourse = get(iCourse);
      const rawDate = get(iDate);
      const date = parseBannerDate(rawDate);
      const startTime = parseBannerClockTime(get(iStart));
      const endTime = parseBannerClockTime(get(iEnd));
      if (!rawCourse || !date || !startTime || !endTime) continue;

      // Normalize "ECOR1031" -> "ECOR 1031"
      const courseCode = rawCourse.replace(/^([A-Z]{2,5})(\d{3,4}[A-Z]?)$/i, "$1 $2").toUpperCase();
      const crn = get(iCrn) || undefined;
      const termCode = get(iTerm) || undefined;
      const section = get(iSec) || undefined;
      const title = get(iTitle) || `${courseCode} Final Exam`;
      const rawType = get(iType).toLowerCase();
      const examType: ExamEvent["examType"] = rawType.includes("midterm")
        ? "Midterm"
        : rawType.includes("defer")
          ? "Deferred"
          : rawType.includes("final")
            ? "Final"
            : "Other";
      const dur = Number.parseInt(get(iDur), 10);
      const availability = get(iAvail) || undefined;
      const loc = get(iLoc) || undefined;
      const seatRows = get(iRows) || undefined;
      const delivery: ExamEvent["delivery"] =
        loc && /on\s*line/i.test(loc) ? "online" : !loc || /^tba$/i.test(loc) ? "tba" : "in_person";
      const alternate = /^yes$/i.test(get(iAlt));
      const courseId = opts?.courseIdLookup?.(courseCode);

      const baseExamId = `exam_${termCode ?? "cur"}_${crn ?? courseCode.replace(/\s+/g, "")}_${date}`;
      const examDup = exams.filter(
        (x) => x.id === baseExamId || x.id.startsWith(`${baseExamId}_`),
      ).length;
      const examId = (examDup === 0 ? baseExamId : `${baseExamId}_${examDup + 1}`) as ExamId;
      exams.push({
        id: examId,
        ...(courseId ? { courseId } : {}),
        courseCode,
        ...(section ? { section } : {}),
        title,
        ...(crn ? { crn } : {}),
        ...(termCode ? { termCode } : {}),
        examType,
        date,
        startTime,
        endTime,
        ...(Number.isFinite(dur) && dur > 0 ? { durationMinutes: dur } : {}),
        ...(availability ? { availability } : {}),
        ...(loc ? { location: loc } : {}),
        ...(seatRows ? { rows: seatRows } : {}),
        delivery,
        alternate,
        sourceIds: opts?.sourceId ? [opts.sourceId] : [],
      });
    }
  }

  return exams;
}

/** Parses Ellucian Banner `bwskogrd.P_ViewGrde` (Final Grades + Student Curriculum Information). */
export function parseBannerFinalGrades(
  html: string,
  termCode: string,
  termLabel: string,
): { readonly profile: Partial<StudentProfile>; readonly courses: TranscriptCourse[] } {
  const tables = extractTables(html);
  const profile: Record<string, string> = Object.create(null) as Record<string, string>;
  const courses: TranscriptCourse[] = [];

  for (const tbl of tables) {
    if (!isDataDisplayTable(tbl)) continue;
    const rows = extractRows(tbl);
    if (/Student Information|curriculum information/i.test(tbl)) {
      for (const r of rows) {
        if (r.length >= 2) {
          const key = normMetaKey(r[0]!.text);
          const val = r[1]!.text.trim();
          if (val) profile[key] = val;
        }
      }
      continue;
    }

    const headerRow = rows[0];
    if (!headerRow) continue;
    const headers = headerRow.map((c) => c.text.toLowerCase());
    if (!headers.includes("final grade") || !headers.includes("subject")) continue;

    const col = (needle: string) => headers.findIndex((h) => h.includes(needle));
    const iCrn = col("crn");
    const iSubj = col("subject");
    const iNum = headers.findIndex((h) => h === "course");
    const iSec = col("section");
    const iTitle = col("course title");
    const iGrade = col("final grade");
    const iAtt = col("attempted");
    const iEarn = col("earned");
    const iGpaH = col("gpa hours");
    const iQp = col("quality points");

    for (const r of rows.slice(1)) {
      const get = (idx: number) => (idx >= 0 ? (r[idx]?.text ?? "").trim() : "");
      const subj = get(iSubj);
      const num = get(iNum);
      const finalGrade = get(iGrade);
      if (!subj || !num || !finalGrade) continue;

      const courseCode = `${subj} ${num}`.replace(/\s+/g, " ").toUpperCase();
      const crn = get(iCrn) || undefined;
      const section = get(iSec) || undefined;
      const title = get(iTitle) || courseCode;

      courses.push({
        termCode,
        termLabel,
        ...(crn ? { crn } : {}),
        courseCode,
        ...(section ? { section } : {}),
        title,
        finalGrade,
        attemptedCredits: Math.max(0, Number.parseFloat(get(iAtt)) || 0),
        earnedCredits: Math.max(0, Number.parseFloat(get(iEarn)) || 0),
        gpaHours: Math.max(0, Number.parseFloat(get(iGpaH)) || 0),
        qualityPoints: Math.max(0, Number.parseFloat(get(iQp)) || 0),
      });
    }
  }

  return {
    profile: {
      ...(profile["program"] ? { program: profile["program"] } : {}),
      ...(profile["level"] ? { level: profile["level"] } : {}),
      ...(profile["major"] ? { major: profile["major"] } : {}),
      ...(profile["concentration"] ? { concentration: profile["concentration"] } : {}),
      ...(profile["college"] ? { college: profile["college"] } : {}),
      ...(profile["campus"] ? { campus: profile["campus"] } : {}),
      ...(profile["admit term"] ? { admitTerm: profile["admit term"] } : {}),
      ...(profile["catalog term"] ? { catalogTerm: profile["catalog term"] } : {}),
      ...(profile["academic standing"] ? { academicStanding: profile["academic standing"] } : {}),
    },
    courses,
  };
}

/** Parses Ellucian Banner `bwskrsta.P_RegsStatusDisp` (Time-Ticket + Curriculum). */
export function parseBannerRegStatus(html: string): Partial<StudentProfile> {
  const tables = extractTables(html);
  const kv: Record<string, string> = Object.create(null) as Record<string, string>;
  const windows: Array<{ from: string; beginTime: string }> = [];

  for (const tbl of tables) {
    if (!isDataDisplayTable(tbl)) continue;
    const rows = extractRows(tbl);
    const headers = rows[0]?.map((c) => c.text.toLowerCase()) ?? [];
    if (headers.includes("from") && headers.some((h) => h.includes("begin time"))) {
      for (const r of rows.slice(1)) {
        if (r.length >= 2 && r[0]!.text && r[1]!.text) {
          windows.push({ from: r[0]!.text, beginTime: r[1]!.text });
        }
      }
      continue;
    }
    if (/Curriculum Information/i.test(tbl)) {
      for (const r of rows) {
        if (r.length >= 2) {
          const key = normMetaKey(r[0]!.text);
          const val = r[1]!.text.trim();
          if (val) kv[key] = val;
        }
      }
    }
  }

  return {
    ...(kv["program"] ? { program: kv["program"] } : {}),
    ...(kv["level"] ? { level: kv["level"] } : {}),
    ...(kv["major"] ? { major: kv["major"] } : {}),
    ...(kv["concentration"] ? { concentration: kv["concentration"] } : {}),
    ...(kv["college"] ? { college: kv["college"] } : {}),
    ...(kv["campus"] ? { campus: kv["campus"] } : {}),
    ...(kv["admit term"] ? { admitTerm: kv["admit term"] } : {}),
    ...(kv["catalog term"] ? { catalogTerm: kv["catalog term"] } : {}),
    ...(windows.length > 0 ? { registrationWindows: windows } : {}),
  };
}

/** Parses Ellucian Banner `bwskoacc.P_ViewHold` (Administrative Holds). */
export function parseBannerHolds(html: string): StudentHold[] {
  if (/no administrative holds|no holds exist/i.test(html)) return [];
  const tables = extractTables(html);
  const holds: StudentHold[] = [];
  for (const tbl of tables) {
    if (!isDataDisplayTable(tbl)) continue;
    const rows = extractRows(tbl);
    const headers = rows[0]?.map((c) => c.text.toLowerCase()) ?? [];
    if (!headers.some((h) => h.includes("hold type"))) continue;
    const col = (needle: string) => headers.findIndex((h) => h.includes(needle));
    const iType = col("hold type");
    const iFrom = col("from");
    const iTo = col("to");
    const iReason = col("reason");
    const iOrig = col("originator");
    const iProc = col("processes");

    rows.slice(1).forEach((r, idx) => {
      const get = (i: number) => (i >= 0 ? (r[i]?.text ?? "").trim() : "");
      const holdType = get(iType).slice(0, 180);
      if (!holdType) return;
      const reason = get(iReason).slice(0, 500);
      const fromDate = get(iFrom).slice(0, 40) || undefined;
      const toDate = get(iTo).slice(0, 40) || undefined;
      const originator = get(iOrig).slice(0, 160) || undefined;
      const proc = get(iProc).toLowerCase();
      holds.push({
        id: `hold_${idx}_${holdType.toLowerCase().replace(/[^a-z0-9]+/g, "_")}`.slice(0, 120),
        holdType,
        reason,
        ...(fromDate ? { fromDate } : {}),
        ...(toDate ? { toDate } : {}),
        ...(originator ? { originator } : {}),
        blocksRegistration: proc ? proc.includes("registration") : true,
      });
    });
  }
  return holds;
}

/** Finds the most recent completed audit link on uAchieve `/selfservice/audit/list.html`. */
export function parseUAchieveLatestAuditLink(html: string): string | null {
  const re = /href\s*=\s*["']([^"']+)["']/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    if (!m[1]!.toLowerCase().includes("read.html")) continue;
    const safe = sanitizePortalRelativeOrHttpsUrl(m[1]);
    if (safe) return safe;
  }
  return null;
}

/** Parses CollegeSource uAchieve HTML audit (`read.html`) into structured degree requirements. */
export function parseUAchieveAuditHtml(html: string, sourceId?: SourceId): DegreeAuditSummary {
  const text = stripHtml(html);
  const program = extractElementTextAfterMarker(html, "auditProgramName").slice(0, 240);
  const catMatch = text.match(/Catalog\s+Year[:\s]+([0-9A-Za-z -]{4,20})/i);
  const overallGpaMatch =
    text.match(/Overall\s+CGPA[:\s]+(\d+\.\d{1,3})/i) ?? text.match(/GPA[:\s]+(\d+\.\d{1,3})/i);
  const majorGpaMatch = text.match(/Major\s+CGPA[:\s]+(\d+\.\d{1,3})/i);
  const earnedMatch = text.match(/(\d+(?:\.\d+)?)\s*(?:credits?\s+)?earned/i);
  const reqCreditsMatch = text.match(/(\d+(?:\.\d+)?)\s*credits?\s+required/i);
  const parseBoundedGpa = (raw: string | undefined): number | undefined => {
    if (!raw) return undefined;
    const n = Number.parseFloat(raw);
    return Number.isFinite(n) && n >= 0 && n <= 12 ? n : undefined;
  };
  const parseNonNegative = (raw: string | undefined): number | undefined => {
    if (!raw) return undefined;
    const n = Number.parseFloat(raw);
    return Number.isFinite(n) && n >= 0 ? n : undefined;
  };
  const overallGpa = parseBoundedGpa(overallGpaMatch?.[1]);
  const majorGpa = parseBoundedGpa(majorGpaMatch?.[1]);
  const earnedCredits = parseNonNegative(earnedMatch?.[1]);
  const requiredCredits = parseNonNegative(reqCreditsMatch?.[1]);

  const requirements: DegreeAuditRequirement[] = [];
  const requirementDivs: Array<{ index: number; contentStart: number; cls: string }> = [];
  const divRe = /<div\b[^>]*>/gi;
  let m: RegExpExecArray | null;
  while ((m = divRe.exec(html)) !== null) {
    const clsMatch = /\bclass\s*=\s*(?:["']([^"']*)["']|([^\s>]+))/i.exec(m[0]);
    const cls = clsMatch ? (clsMatch[1] ?? clsMatch[2] ?? "") : "";
    if (/(?:^|[^a-z0-9_-])requirement(?:[^a-z0-9_-]|$)/i.test(cls)) {
      requirementDivs.push({ index: m.index, contentStart: m.index + m[0].length, cls });
    }
  }
  const bodyEnd = html.toLowerCase().indexOf("</body");
  for (let i = 0; i < requirementDivs.length && requirements.length < 40; i++) {
    const div = requirementDivs[i]!;
    const next = requirementDivs[i + 1];
    let chunkEnd = next ? next.index : html.length;
    if (bodyEnd > div.contentStart && bodyEnd < chunkEnd) chunkEnd = bodyEnd;
    const chunk = html.slice(div.contentStart, chunkEnd);
    const cls = div.cls.toLowerCase();
    const title = extractElementTextAfterMarker(chunk, "reqTitle").slice(0, 180);
    if (!title) continue;

    const notDone = cls.includes("incomplete") || cls.includes("notcomplete");
    const status: DegreeAuditRequirement["status"] =
      cls.includes("statusok") || (cls.includes("complete") && !notDone)
        ? "complete"
        : cls.includes("statusip") || cls.includes("inprogress")
          ? "in_progress"
          : "incomplete";

    const needsM = chunk.match(/NEEDS[:\s]+([^<\n]{2,120})/i);
    const summary = needsM ? stripHtml(needsM[0]).slice(0, 200) : undefined;
    const courseMatches = chunk.match(/\b[A-Z]{3,4}\s?\d{4}[A-Z]?\b/g) ?? [];
    const remainingCourses = status === "complete" ? [] : [...new Set(courseMatches)].slice(0, 12);

    requirements.push({
      title,
      status,
      ...(summary ? { summary } : {}),
      remainingCourses,
    });
  }

  return {
    ...(program ? { program } : {}),
    ...(catMatch ? { catalogYear: catMatch[1]!.trim() } : {}),
    runDate: new Date().toISOString().slice(0, 10),
    ...(overallGpa !== undefined ? { overallGpa } : {}),
    ...(majorGpa !== undefined ? { majorGpa } : {}),
    ...(earnedCredits !== undefined ? { earnedCredits } : {}),
    ...(requiredCredits !== undefined ? { requiredCredits } : {}),
    requirements,
    ...(sourceId ? { sourceId } : {}),
  };
}
