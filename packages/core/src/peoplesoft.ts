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
  TranscriptCourse,
  Weekday,
} from "@hayzen/contracts";
import { parseBannerClockTime } from "./banner.js";
import { escapeRegExp } from "./clean.js";
import { stripHtml, validateIsoDate } from "./html-text.js";

/**
 * Pure, dependency-free parsers for Oracle PeopleSoft Campus Solutions student self-service
 * (verified live against uOttawa uoCampus, `/psc/csprpr9www/EMPLOYEE/SA/c/SA_LEARNER_SERVICES.*`).
 *
 * PeopleSoft renders every field as an element with a stable id such as `MTG_SCHED$3`
 * (field name + `$` + grid row). The parsers read those ids instead of table layout, so the
 * many nested layout tables PeopleSoft emits never matter. Values that drive decisions
 * (enrolment status, exam type, term names) accept both English and French wording; French
 * sessions are not verified live.
 */

// ── Element index ─────────────────────────────────────────────────────────────

interface IdHit {
  readonly tag: string;
  readonly openEnd: number;
}

const VOID_TAGS = new Set(["input", "img", "br", "hr", "meta", "link"]);
const PROTOTYPE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/** One pass over the opening tags; first occurrence of an id wins. Map order is document order. */
function indexIds(html: string): Map<string, IdHit> {
  const out = new Map<string, IdHit>();
  // One linear pass over opening tags: portal HTML is untrusted, and a backtracking tag regex
  // takes minutes on a page of unclosed tags.
  const nameRe = /[a-zA-Z][a-zA-Z0-9]*/y;
  let index = 0;
  for (;;) {
    const open = html.indexOf("<", index);
    if (open === -1) return out;
    nameRe.lastIndex = open + 1;
    const name = nameRe.exec(html);
    if (name === null || html[nameRe.lastIndex] === "_") {
      index = open + 1;
      continue;
    }
    const close = html.indexOf(">", nameRe.lastIndex);
    if (close === -1) return out;
    index = close + 1;
    const idM = /(?:^|\s)id\s*=\s*(?:'([^']*)'|"([^"]*)")/i.exec(
      html.slice(nameRe.lastIndex, close),
    );
    if (!idM) continue;
    const id = idM[1] ?? idM[2] ?? "";
    if (id && !out.has(id)) out.set(id, { tag: name[0].toLowerCase(), openEnd: close + 1 });
  }
}

/** Legend icons for a course that counts: "Taken", "Suivi", transfer credit, "Completed" (not "Not Taken", "Incomplete"). */
function isTakenStatus(alt: string): boolean {
  if (/\b(?:not|non|pas)\b|\bin-?compl/i.test(alt)) return false;
  return /\b(?:taken|suivi|transf\w*|compl[eé]t\w*)\b/i.test(alt);
}

/** Unit counts; French pages may write decimals with a comma ("1,5"). */
function parseUnits(text: string): number {
  return Number.parseFloat(text.trim().replace(/^(\d+),(\d+)$/, "$1.$2"));
}

const tagBalanceReCache = new Map<string, RegExp>();

/** Inner HTML of an element, balancing nested tags of the same name. */
function innerHtmlAt(html: string, hit: IdHit): string {
  if (VOID_TAGS.has(hit.tag)) return "";
  let re = tagBalanceReCache.get(hit.tag);
  if (!re) {
    re = new RegExp(`<(/?)${hit.tag}\\b[^>]*>`, "gi");
    tagBalanceReCache.set(hit.tag, re);
  }
  re.lastIndex = hit.openEnd;
  let depth = 1;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    depth += m[1] ? -1 : 1;
    if (depth === 0) return html.slice(hit.openEnd, m.index);
  }
  return html.slice(hit.openEnd);
}

interface PsPage {
  readonly html: string;
  readonly ids: Map<string, IdHit>;
  /** Plain text of the element with this id ("" when absent). `<br>` becomes ", ". */
  text(id: string): string;
  inner(id: string): string;
  /** Ids in document order whose name matches `re`. */
  idsMatching(re: RegExp): string[];
}

function psPage(html: string): PsPage {
  const ids = indexIds(html);
  const inner = (id: string): string => {
    const hit = ids.get(id);
    return hit ? innerHtmlAt(html, hit) : "";
  };
  return {
    html,
    ids,
    inner,
    text: (id) =>
      stripHtml(inner(id).replace(/<br\s*\/?>/gi, ", ")).replace(/^[,\s]+|[,\s]+$/g, ""),
    idsMatching: (re) => [...ids.keys()].filter((k) => re.test(k)),
  };
}

/** `alt` of the first image inside an element (PeopleSoft shows statuses as icons). */
function imageAlt(innerHtml: string): string {
  const m = /<img\b[^>]*\balt\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(innerHtml);
  return stripHtml(m?.[1] ?? m?.[2] ?? "");
}

const rowOf = (id: string): string => id.slice(id.lastIndexOf("$") + 1);

// ── Session, form and terms ───────────────────────────────────────────────────

/**
 * True when PeopleSoft answered with its own sign-in page or a session-timeout notice instead of
 * the requested component. (An expired session behind SAML usually redirects to the IdP instead,
 * which the desktop bridge reports as `redirectedToSso`.)
 */
export function isPeopleSoftSessionExpired(html: string): boolean {
  const head = html.slice(0, 40_000);
  return (
    /<input\b[^>]*\bname\s*=\s*["']?(?:userid|pwd)["'\s>]/i.test(head) ||
    /<title>\s*Oracle\s*\|\s*PeopleSoft\s*Sign-?in/i.test(head) ||
    /Your session has (?:timed out|expired)|You have been signed out|Votre session a expiré/i.test(
      head,
    )
  );
}

/** True for PeopleSoft's "You are not authorized for this page." stub. */
export function isPeopleSoftNotAuthorized(html: string): boolean {
  return /You are not authorized for this page|Vous n'êtes pas autorisé/i.test(
    html.slice(0, 60_000),
  );
}

export interface PeopleSoftForm {
  readonly action?: string;
  readonly hiddenFields: Record<string, string>;
}

/** The `win0` form every PeopleSoft component posts back to, with its hidden state fields (ICSID, ICStateNum…). */
export function parsePeopleSoftForm(html: string): PeopleSoftForm | null {
  const formRe = /<form\b([^>]*)>/gi;
  let fm: RegExpExecArray | null;
  while ((fm = formRe.exec(html)) !== null) {
    const attrs = fm[1]!;
    if (!/\bname\s*=\s*["']?win0["'\s>]/i.test(`${attrs}>`)) continue;
    const actionM = /\baction\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs);
    const action = (actionM?.[1] ?? actionM?.[2] ?? "").replace(/&amp;/g, "&").trim();
    const endRe = /<\/form\b/gi;
    endRe.lastIndex = fm.index;
    const end = endRe.exec(html)?.index;
    const body = html.slice(fm.index, end);
    const hiddenFields = Object.create(null) as Record<string, string>;
    const inputRe = /<input\b([^>]*)>/gi;
    let im: RegExpExecArray | null;
    while ((im = inputRe.exec(body)) !== null) {
      const ia = im[1]!;
      if (!/\btype\s*=\s*["']?hidden["'\s>/]/i.test(`${ia}>`)) continue;
      const nameM = /\bname\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(ia);
      const valM = /\bvalue\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(ia);
      const name = (nameM?.[1] ?? nameM?.[2] ?? "").trim();
      if (!name || PROTOTYPE_KEYS.has(name)) continue;
      hiddenFields[name] = (valM?.[1] ?? valM?.[2] ?? "").replace(/&amp;/g, "&");
    }
    return { ...(action ? { action } : {}), hiddenFields };
  }
  return null;
}

/** URL-encoded postback for a PeopleSoft button/link: the form's hidden state plus `ICAction` and any field values. */
export function buildPeopleSoftPostback(
  form: PeopleSoftForm,
  icAction: string,
  fields: Readonly<Record<string, string>> = {},
): string {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(form.hiddenFields)) params.set(k, v);
  params.set("ICAction", icAction);
  for (const [k, v] of Object.entries(fields)) params.set(k, v);
  return params.toString();
}

/**
 * Id of the push button whose id ends with `suffix` (PeopleSoft posts it as `ICAction`), e.g.
 * `SSR_PB_GO` for a term grid's Continue button or `_EXPAND_ALL` on My Academic Requirements.
 */
export function findPeopleSoftAction(html: string, suffix: string): string | null {
  const re = /<input\b[^>]*\btype\s*=\s*["']?button["']?[^>]*>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    const id = /\bid\s*=\s*(?:'([^']*)'|"([^"]*)")/i.exec(m[0]);
    const value = id?.[1] ?? id?.[2] ?? "";
    if (value.endsWith(suffix) && /^[A-Za-z0-9_$#]+$/.test(value)) return value;
  }
  return null;
}

export type PeopleSoftSeason = "winter" | "spring_summer" | "fall";

export interface PeopleSoftTerm {
  readonly season: PeopleSoftSeason;
  readonly year: number;
  /** Sortable `${year}${1|5|9}` code, e.g. `20269` for Fall 2026 (matches the suffix uOttawa puts on Brightspace shells). */
  readonly code: string;
  /** "Fall 2026", "Winter 2027", "Spring/Summer 2026". */
  readonly label: string;
}

const SEASON_WORDS: ReadonlyArray<readonly [RegExp, PeopleSoftSeason]> = [
  [
    /spring\s*\/\s*summer|printemps\s*\/\s*été|printemps-été|spring|summer|printemps|été|ete/i,
    "spring_summer",
  ],
  [/fall|autumn|automne/i, "fall"],
  [/winter|hiver/i, "winter"],
];
const SEASON_DIGIT: Record<PeopleSoftSeason, string> = {
  winter: "1",
  spring_summer: "5",
  fall: "9",
};
const SEASON_LABEL: Record<PeopleSoftSeason, string> = {
  winter: "Winter",
  spring_summer: "Spring/Summer",
  fall: "Fall",
};

/** Parses "2026 Fall Term", "Fall 2026", "Session d'automne 2026" or "2026 Spring/Summer Term". */
export function parsePeopleSoftTerm(raw: string): PeopleSoftTerm | null {
  const yearM = /\b(20\d{2})\b/.exec(raw);
  if (!yearM) return null;
  const season = SEASON_WORDS.find(([re]) => re.test(raw))?.[1];
  if (!season) return null;
  const year = Number(yearM[1]);
  return {
    season,
    year,
    code: `${year}${SEASON_DIGIT[season]}`,
    label: `${SEASON_LABEL[season]} ${year}`,
  };
}

export interface PeopleSoftTermOption {
  /** Radio button name to post (e.g. `SSR_DUMMY_RECV1$sels$0`). */
  readonly radioName: string;
  /** Radio value: the grid row of this term. */
  readonly value: string;
  /** Term text as PeopleSoft shows it ("2026 Fall Term"). */
  readonly label: string;
  readonly term: PeopleSoftTerm | null;
}

/** Term-selection grid shown before My Class Schedule, Exam Schedule and View My Grades. */
export function parsePeopleSoftTermOptions(html: string): PeopleSoftTermOption[] {
  const page = psPage(html);
  const out: PeopleSoftTermOption[] = [];
  const inputRe = /<input\b([^>]*)>/gi;
  let m: RegExpExecArray | null;
  while ((m = inputRe.exec(html)) !== null) {
    const attrs = m[1]!;
    if (!/\btype\s*=\s*["']?radio/i.test(attrs)) continue;
    const name = /\bname\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs);
    const radioName = name?.[1] ?? name?.[2] ?? "";
    if (!/\$sels\$\d+$/.test(radioName)) continue;
    const valueM = /\bvalue\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs);
    const value = valueM?.[1] ?? valueM?.[2] ?? "";
    if (!/^\d+$/.test(value)) continue;
    const label =
      page.text(`TERM_CAR$${value}`) ||
      page.text(`TERM_VAL$${value}`) ||
      page.text(`TERM_DESCR$${value}`);
    if (!label) continue;
    out.push({ radioName, value, label, term: parsePeopleSoftTerm(label) });
  }
  return out;
}

const TERM_MONTHS: Record<PeopleSoftSeason, readonly [number, number]> = {
  winter: [0, 3],
  spring_summer: [4, 7],
  fall: [8, 11],
};

/**
 * Orders terms for "what is the student taking now": the term whose months contain `now` first,
 * then upcoming terms (nearest first), then past terms (most recent first). Unparseable labels go last.
 */
export function rankPeopleSoftTerms<T extends { readonly term: PeopleSoftTerm | null }>(
  options: ReadonlyArray<T>,
  now = new Date(),
): T[] {
  const nowIdx = now.getFullYear() * 12 + now.getMonth();
  const score = (o: T): number => {
    if (!o.term) return Number.MAX_SAFE_INTEGER;
    const [from, to] = TERM_MONTHS[o.term.season];
    const start = o.term.year * 12 + from;
    const end = o.term.year * 12 + to;
    if (nowIdx >= start && nowIdx <= end) return 0;
    if (start > nowIdx) return 1_000 + (start - nowIdx);
    return 100_000 + (nowIdx - end);
  };
  return [...options].sort((a, b) => score(a) - score(b));
}

/** Term shown in a component's header, e.g. "2026 Fall Term | Undergraduate | University of Ottawa". */
function headerTerm(page: PsPage): PeopleSoftTerm | null {
  const id = page.idsMatching(/^DERIVED_REGFRM1_SSR_STDNTKEY_DESCR/)[0];
  return id ? parsePeopleSoftTerm(page.text(id).split("|")[0] ?? "") : null;
}

// ── Dates, times, days ────────────────────────────────────────────────────────

/** "09/09/2026" (MM/DD/YYYY, PeopleSoft's en-CA default), "2026/09/09" or "2026-09-09". */
export function parsePeopleSoftDate(raw: string): IsoDate | undefined {
  const s = raw.trim();
  const ymd = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(s);
  if (ymd) return validateIsoDate(ymd[1]!, ymd[2]!, ymd[3]!);
  const mdy = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
  if (mdy) {
    const a = Number(mdy[1]);
    // Day-first only when the first part cannot be a month.
    return a > 12
      ? validateIsoDate(mdy[3]!, mdy[2]!, mdy[1]!)
      : validateIsoDate(mdy[3]!, mdy[1]!, mdy[2]!);
  }
  return undefined;
}

function parseTimeRange(raw: string): { start: ClockTime; end: ClockTime } | null {
  const parts = raw.split(/\s*[-–—]\s*/);
  if (parts.length !== 2) return null;
  const norm = (t: string) => t.replace(/\s+/g, "").replace(/h/i, ":");
  const start = parseBannerClockTime(norm(parts[0]!));
  const end = parseBannerClockTime(norm(parts[1]!));
  return start && end ? { start, end } : null;
}

const DAY_TOKENS: Record<string, Weekday> = {
  mo: "Mon",
  tu: "Tue",
  we: "Wed",
  th: "Thu",
  fr: "Fri",
  sa: "Sat",
  su: "Sun",
  lu: "Mon",
  ma: "Tue",
  me: "Wed",
  je: "Thu",
  ve: "Fri",
  di: "Sun",
};

/** "MoWe" → Mon, Wed. Returns [] when any token is unknown, so garbage never becomes a meeting. */
function parseDays(raw: string): Weekday[] {
  const s = raw.trim().toLowerCase();
  if (!s || s.length % 2 !== 0 || !/^[a-z]+$/.test(s)) return [];
  const out: Weekday[] = [];
  for (let i = 0; i < s.length; i += 2) {
    const d = DAY_TOKENS[s.slice(i, i + 2)];
    if (!d) return [];
    if (!out.includes(d)) out.push(d);
  }
  return out;
}

const isPlaceholder = (s: string): boolean =>
  /^(?:tba|tbd|n\/?a|staff|to be announced|à déterminer|-)?$/i.test(s.trim());

const COURSE_CODE_RE = /^([A-Z]{2,5})\s*(\d{4}[A-Z]?)\b/;

function normalizeCourseCode(raw: string): string | null {
  const m = COURSE_CODE_RE.exec(raw.trim().toUpperCase());
  return m ? `${m[1]} ${m[2]}` : null;
}

function meetingKind(component: string): ClassMeeting["kind"] {
  const s = component.toLowerCase();
  if (/lab/.test(s)) return "Lab";
  if (/tut|disc|dgd/.test(s)) return "Tutorial";
  if (/s[ée]m/.test(s)) return "Seminar";
  return "Lecture";
}

// ── My Class Schedule (SSR_SSENRL_LIST, list view) ────────────────────────────

export interface PeopleSoftScheduledCourse {
  readonly courseCode: string;
  readonly title: string;
  readonly status: string;
  readonly meetings: ClassMeeting[];
}

/**
 * Finds each `<td class="PAGROUPDIVIDER">...</td>` (one per enrolled class) in one linear pass:
 * portal HTML is untrusted, and a backtracking regex over it can take minutes on a crafted page.
 */
function groupDividerCells(html: string): Array<{ index: number; text: string }> {
  const cells: Array<{ index: number; text: string }> = [];
  const closeRe = /<\/td>/gi;
  let index = 0;
  for (;;) {
    const open = html.indexOf("<", index);
    if (open === -1) return cells;
    if (!/^<td\b/i.test(html.slice(open, open + 4))) {
      index = open + 1;
      continue;
    }
    const tagEnd = html.indexOf(">", open + 3);
    if (tagEnd === -1) return cells;
    if (!/class\s*=\s*['"]PAGROUPDIVIDER['"]/i.test(html.slice(open, tagEnd))) {
      index = tagEnd + 1;
      continue;
    }
    closeRe.lastIndex = tagEnd + 1;
    const close = closeRe.exec(html);
    if (close === null) return cells;
    cells.push({ index: open, text: stripHtml(html.slice(tagEnd + 1, close.index)) });
    index = close.index + close[0].length;
  }
}

/**
 * Parses the list view of My Class Schedule after a term was chosen. Dropped and waitlisted
 * classes are left out. Rows with a blank class number continue the previous class
 * (e.g. a lecture that meets twice a week).
 */
export function parsePeopleSoftClassSchedule(
  html: string,
  resolveCourseId: (courseCode: string) => CourseId,
): { readonly term: PeopleSoftTerm | null; readonly courses: PeopleSoftScheduledCourse[] } {
  const page = psPage(html);
  const term = headerTerm(page);
  const headers = groupDividerCells(html);

  const courses: PeopleSoftScheduledCourse[] = [];
  const usedIds = new Set<string>();
  for (let i = 0; i < headers.length; i++) {
    const header = headers[i]!;
    const courseCode = normalizeCourseCode(header.text);
    if (!courseCode) continue;
    const title =
      header.text.replace(/^[A-Z]{2,5}\s*\d{4}[A-Z]?\s*[-–—]\s*/i, "").trim() || courseCode;
    const slice = html.slice(header.index, headers[i + 1]?.index ?? html.length);
    const rowsIn = (field: string): string[] => {
      const re = new RegExp(`\\bid\\s*=\\s*['"]${escapeRegExp(field)}\\$(\\d+)['"]`, "g");
      return [...slice.matchAll(re)].map((x) => x[1]!);
    };
    const status = rowsIn("STATUS").map((r) => page.text(`STATUS$${r}`))[0] ?? "";
    if (/drop|abandon|wait|attente|liste/i.test(status)) continue;

    const courseId = resolveCourseId(courseCode);
    const meetings: ClassMeeting[] = [];
    let classNbr = "";
    let section = "";
    let component = "";
    for (const r of rowsIn("MTG_SCHED")) {
      classNbr = page.text(`DERIVED_CLS_DTL_CLASS_NBR$${r}`) || classNbr;
      section = page.text(`MTG_SECTION$${r}`) || section;
      component = page.text(`MTG_COMP$${r}`) || component;
      const sched = page.text(`MTG_SCHED$${r}`);
      const sm = /^([A-Za-z]+)\s+(.+)$/.exec(sched);
      if (!sm) continue;
      const days = parseDays(sm[1]!);
      const times = parseTimeRange(sm[2]!);
      if (days.length === 0 || !times) continue;
      const loc = page.text(`MTG_LOC$${r}`);
      const instr = page.text(`DERIVED_CLS_DTL_SSR_INSTR_LONG$${r}`);
      const [rawFrom, rawTo] = page.text(`MTG_DATES$${r}`).split(/\s+-\s+/);
      const startDate = rawFrom ? parsePeopleSoftDate(rawFrom) : undefined;
      const endDate = rawTo ? parsePeopleSoftDate(rawTo) : undefined;
      for (const day of days) {
        const base = `mtg_${classNbr || courseCode.replace(/\s+/g, "")}_${day}_${times.start.replace(":", "")}`;
        let id = base;
        for (let n = 2; usedIds.has(id); n++) id = `${base}_${n}`;
        usedIds.add(id);
        meetings.push({
          id: id as MeetingId,
          courseId,
          courseCode,
          ...(section ? { section } : {}),
          ...(classNbr ? { crn: classNbr.slice(0, 24) } : {}),
          ...(instr && !isPlaceholder(instr) ? { instructor: instr.slice(0, 120) } : {}),
          kind: meetingKind(component),
          day,
          startTime: times.start,
          endTime: times.end,
          ...(loc && !isPlaceholder(loc) ? { location: loc.slice(0, 180) } : {}),
          ...(startDate ? { startDate } : {}),
          ...(endDate ? { endDate } : {}),
        });
      }
    }
    courses.push({ courseCode, title: title.slice(0, 240), status, meetings });
  }
  return { term, courses };
}

// ── My Exam Schedule (SSR_SSENRL_EXAM_L) ──────────────────────────────────────

/**
 * Parses My Exam Schedule after a term was chosen. Rows for the same exam in several rooms
 * (split by surname) merge into one exam whose location lists every room.
 */
export function parsePeopleSoftExamSchedule(
  html: string,
  opts?: {
    readonly sourceId?: SourceId;
    readonly courseIdLookup?: (courseCode: string) => CourseId | undefined;
  },
): ExamEvent[] {
  const page = psPage(html);
  const term = headerTerm(page);
  const dateIds = new Map(page.idsMatching(/EXAM_DT\$\d+$/).map((id) => [rowOf(id), id] as const));
  const exams: ExamEvent[] = [];
  const byKey = new Map<string, { exam: ExamEvent; rooms: string[] }>();

  for (const id of page.idsMatching(/^CLASS_NAME\$\d+$/)) {
    const r = rowOf(id);
    const className = page.text(id); // "ABC 1234-E00, (1234)": section, then class number
    const courseCode = normalizeCourseCode(className);
    const dateId = dateIds.get(r);
    const date = dateId ? parsePeopleSoftDate(page.text(dateId)) : undefined;
    const times = parseTimeRange(
      page.text(`DERIVED_REGFRM1_SSR_MTG_SCHED_LONG$${r}`).replace(/^[A-Za-z]+\s+(?=\d)/, ""),
    );
    if (!courseCode || !date || !times) continue;
    const section = /^\s*[A-Z]{2,5}\s*\d{4}[A-Z]?\s*-\s*([A-Z0-9]+)/i
      .exec(className)?.[1]
      ?.slice(0, 24);
    const classNbr = /\((\d{3,6})\)/.exec(className)?.[1];
    const rawTitle = page
      .text(`DERIVED_REGFRM1_DESCR45$${r}`)
      .replace(/\s*\([^)]*\)\s*$/, "")
      .trim();
    const rawType = page.text(`EXAM_TYPE1$${r}`).toLowerCase();
    const examType: ExamEvent["examType"] = /defer|différ/.test(rawType)
      ? "Deferred"
      : /mid|mi-|intra/.test(rawType)
        ? "Midterm"
        : /final/.test(rawType)
          ? "Final"
          : "Other";
    const room = page.text(`DERIVED_REGFRM1_SSR_MTG_LOC_LONG$${r}`);
    const key = `${courseCode}|${section ?? ""}|${examType}|${date}|${times.start}|${times.end}`;
    const existing = byKey.get(key);
    if (existing) {
      if (room && !isPlaceholder(room) && !existing.rooms.includes(room)) existing.rooms.push(room);
      continue;
    }
    const courseId = opts?.courseIdLookup?.(courseCode);
    const exam: ExamEvent = {
      id: `exam_${term?.code ?? "cur"}_${courseCode.replace(/\s+/g, "")}${section ?? ""}_${date}_${times.start.replace(":", "")}` as ExamId,
      ...(courseId ? { courseId } : {}),
      courseCode,
      ...(section ? { section: section.slice(0, 24) } : {}),
      title: (rawTitle || `${courseCode} ${examType === "Other" ? "Exam" : examType}`).slice(
        0,
        240,
      ),
      ...(classNbr ? { crn: classNbr } : {}),
      ...(term ? { termCode: term.code } : {}),
      examType,
      date,
      startTime: times.start,
      endTime: times.end,
      delivery: "tba",
      alternate: false,
      sourceIds: opts?.sourceId ? [opts.sourceId] : [],
    };
    byKey.set(key, { exam, rooms: room && !isPlaceholder(room) ? [room] : [] });
    exams.push(exam);
  }

  return exams.map((exam) => {
    const rooms = byKey.get(
      `${exam.courseCode}|${exam.section ?? ""}|${exam.examType}|${exam.date}|${exam.startTime}|${exam.endTime}`,
    )!.rooms;
    if (rooms.length === 0) return exam;
    const location = rooms.join(", ").slice(0, 180);
    return {
      ...exam,
      location,
      delivery: /on\s*line|en ligne|virtual|virtuel/i.test(location) ? "online" : "in_person",
    };
  });
}

// ── My Course History (SSS_MY_CRSEHIST) ───────────────────────────────────────

export interface PeopleSoftGradingRules {
  /** Letter grade → grade points (the university profile's `gradePoints`). */
  readonly gradePoints: Readonly<Record<string, number>>;
  /** Grades that earn no credit. Grades outside `gradePoints` and `zeroPointGrades` that are not here earn credit only if they look like a pass (S, P, CR). */
  readonly failingGrades: ReadonlyArray<string>;
  /** Non-letter failures that still count in the GPA at 0 points (uOttawa: EIN, ABS). */
  readonly zeroPointGrades: ReadonlyArray<string>;
}

const PASS_NO_GPA = /^(?:S|P|CR|SAT|PASS)$/i;

/**
 * Builds the official transcript from My Course History in one request (no per-term postbacks).
 * Repeat rows marked as a prior attempt are kept for the record but count for neither GPA nor
 * credit, which reproduces the official cumulative GPA. Courses still in progress (no grade) are skipped.
 */
export function parsePeopleSoftCourseHistory(
  html: string,
  rules: PeopleSoftGradingRules,
): TranscriptCourse[] {
  const page = psPage(html);
  const failing = new Set(rules.failingGrades.map((g) => g.toUpperCase()));
  const zero = new Set(rules.zeroPointGrades.map((g) => g.toUpperCase()));
  const out: TranscriptCourse[] = [];

  for (const id of page.idsMatching(/^CRSE_NAME\$\d+$/)) {
    const r = rowOf(id);
    const courseCode = normalizeCourseCode(page.text(id));
    const termText = page.text(`CRSE_TERM$${r}`);
    const grade = (
      page.text(`CRSE_GRADE$${r}`) || page.text(`win0divDERIVED_SSS_HST_SSR_GRADE_LONG$${r}`)
    ).toUpperCase();
    if (!courseCode || !termText || !grade) continue;
    const statusHtml = page.inner(`win0divCRSE_STATUS$${r}`);
    const status = imageAlt(statusHtml) || stripHtml(statusHtml);
    if (/progress|en cours/i.test(status)) continue;
    const units = parseUnits(page.text(`CRSE_UNITS$${r}`));
    const credits = Number.isFinite(units) && units > 0 ? units : 0;
    const repeat = page.text(`DERIVED_SSS_HST_DESCR45$${r}`) || page.text(`CRSE_REPEAT$${r}`);
    const priorAttempt = /^R\b|prior attempt|tentative ant[ée]rieure/i.test(repeat.trim());
    const term = parsePeopleSoftTerm(termText);

    let gpaHours = 0;
    let qualityPoints = 0;
    let earnedCredits = 0;
    if (!priorAttempt) {
      const pts = Object.hasOwn(rules.gradePoints, grade) ? rules.gradePoints[grade] : undefined;
      if (typeof pts === "number") {
        gpaHours = credits;
        qualityPoints = pts * credits;
        earnedCredits = failing.has(grade) ? 0 : credits;
      } else if (zero.has(grade)) {
        gpaHours = credits;
      } else if (
        /transfer|transf/i.test(status) ||
        (PASS_NO_GPA.test(grade) && !failing.has(grade))
      ) {
        earnedCredits = credits;
      }
    }
    out.push({
      termCode: term?.code ?? termText.slice(0, 24),
      termLabel: (term?.label ?? termText).slice(0, 80),
      courseCode,
      title: (page.text(`CRSE_LINK$${r}`) || courseCode).slice(0, 240),
      finalGrade: grade.slice(0, 24),
      attemptedCredits: credits,
      earnedCredits,
      gpaHours,
      qualityPoints,
    });
  }
  return out;
}

// ── Student Center holds box ──────────────────────────────────────────────────

/**
 * Reads the Holds box of the Student Center. `[]` when it says there are no holds; `null` when
 * the box is missing, so a failed read never wipes holds Hayzen already knows about.
 * (Only the "No Holds." state is verified live; listed holds are read as the box's text items.)
 */
export function parsePeopleSoftStudentCenterHolds(html: string): StudentHold[] | null {
  const page = psPage(html);
  // The Holds box is its own grid table; older layouts only let us cut from the Holds link to the To Do link.
  let region = page.inner("ACE_DERIVED_SSS_SCL_LS_PORT_HOLDS_LINK");
  if (!region) {
    const start = page.ids.get("DERIVED_SSS_SCL_LS_PORT_HOLDS_LINK");
    const end =
      page.ids.get("win0divDERIVED_SSS_SCL_LS_PORT_TODO_LINK") ??
      page.ids.get("DERIVED_SSS_SCL_LS_PORT_TODO_LINK");
    if (!start || !end || end.openEnd <= start.openEnd) return null;
    region = html.slice(start.openEnd, end.openEnd);
  }
  const text = stripHtml(region);
  if (!text) return null;
  if (/\bNo Holds\b|Aucune retenue/i.test(text)) return [];

  const items: string[] = [];
  const leafRe = /<(span|a)\b[^>]*>([^<]{2,200})<\/\1>/gi;
  let m: RegExpExecArray | null;
  while ((m = leafRe.exec(region)) !== null) {
    const t = stripHtml(m[2]!);
    if (!t || /^(?:holds?|retenues?|description|details|détails|go to|aller à)$/i.test(t)) continue;
    if (!items.includes(t)) items.push(t);
  }
  // Text but no recognizable hold rows: keep what Hayzen already has rather than clearing it.
  if (items.length === 0) return null;
  return items.slice(0, 20).map((t, i) => ({
    id: `ps_hold_${i}_${t
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .slice(0, 60)}`,
    holdType: t.slice(0, 180),
    reason: "",
    blocksRegistration: true,
  }));
}

// ── My Academic Requirements (SAA_SS_DPR_ADB, after "Expand All") ─────────────

interface AdvisementEvent {
  readonly at: number;
  readonly kind: "group" | "sub" | "status" | "units" | "course";
  readonly text: string;
  readonly row?: string;
}

/**
 * Turns PeopleSoft's Academic Advisement report into the same summary the uAchieve parser gives:
 * one requirement per leaf section (prefixed with its parent group), with units required/taken
 * and, for unmet ones, the listed courses the student has not taken yet. Needs the page after
 * "Expand All": satisfied groups are otherwise collapsed and carry no status.
 */
export function parsePeopleSoftAcademicRequirements(
  html: string,
  sourceId?: SourceId,
): DegreeAuditSummary {
  const page = psPage(html);
  const events: AdvisementEvent[] = [];
  const push = (re: RegExp, f: (m: RegExpExecArray) => AdvisementEvent | null) => {
    for (const m of html.matchAll(new RegExp(re.source, `${re.flags.replace("g", "")}g`))) {
      const ev = f(m as RegExpExecArray);
      if (ev) events.push(ev);
    }
  };
  push(
    /title\s*=\s*'(?:Expand|Collapse|Développer|Réduire)[^']*?section\s+([^']*)'\s+name\s*=\s*'DERIVED_SAA_DPR_GROUPBOX(\d)\$\d+'/i,
    (m) => ({
      at: m.index,
      kind: m[2] === "1" ? "group" : "sub",
      text: stripHtml(m[1]!),
    }),
  );
  push(
    /<strong>\s*((?:Not\s+)?Satisfied|Non\s+satisfait|Satisfait)\s*:[\s\S]{0,40}?<\/strong>([^<]{0,300})/i,
    (m) => ({
      at: m.index,
      kind: "status",
      text: `${/not|non/i.test(m[1]!) ? "no" : "yes"}|${stripHtml(m[2]!)}`,
    }),
  );
  push(/<li>\s*(?:Units|Unités)\s*:([^<]{0,160})/i, (m) => ({
    at: m.index,
    kind: "units",
    text: stripHtml(m[1]!),
  }));
  push(/\bid\s*=\s*'CRSE_NAME\$span\$(\d+)'/, (m) => ({
    at: m.index,
    kind: "course",
    text: "",
    row: m[1]!,
  }));
  events.sort((a, b) => a.at - b.at);

  interface Section {
    kind: "group" | "sub";
    group: string;
    title: string;
    satisfied?: boolean;
    summary?: string;
    units?: { required: number; taken: number; needed: number };
    courses: Array<{ code: string; units: number; state: "taken" | "in_progress" | "open" }>;
  }
  const sections: Section[] = [];
  let group = "";
  let current: Section | null = null;
  const stripId = (t: string) => t.replace(/\s*\(#\s*\d+\)\s*$/, "").trim();
  for (const ev of events) {
    if (ev.kind === "group" || ev.kind === "sub") {
      if (ev.kind === "group") group = stripId(ev.text);
      current = { kind: ev.kind, group, title: stripId(ev.text), courses: [] };
      sections.push(current);
    } else if (!current) {
      continue;
    } else if (ev.kind === "status" && current.satisfied === undefined) {
      const [flag, summary] = ev.text.split(/\|(.*)/s);
      current.satisfied = flag === "yes";
      if (summary) current.summary = summary;
    } else if (ev.kind === "units" && !current.units) {
      const nums = [...ev.text.matchAll(/(\d+(?:[.,]\d+)?)/g)].map((x) => parseUnits(x[1]!));
      if (nums.length >= 3)
        current.units = { required: nums[0]!, taken: nums[1]!, needed: nums[2]! };
    } else if (ev.kind === "course" && ev.row) {
      const code = normalizeCourseCode(page.text(`CRSE_NAME$span$${ev.row}`));
      if (!code) continue;
      const alt = imageAlt(page.inner(`win0divCRSE_STAT$${ev.row}`));
      const units = parseUnits(page.text(`CRSE_UNITS$${ev.row}`));
      current.courses.push({
        code,
        units: Number.isFinite(units) ? units : 0,
        // "Planned" (Planifié) and any other legend icon still count as not taken.
        state: /progress|en cours/i.test(alt)
          ? "in_progress"
          : isTakenStatus(alt)
            ? "taken"
            : "open",
      });
    }
  }

  const leafSections = sections.filter((s, i) => {
    if (s.satisfied === undefined) return false;
    // A group heading whose own status merely restates its sub-requirements is skipped.
    const next = sections[i + 1];
    return !(s.kind === "group" && next?.kind === "sub");
  });

  const requirements: DegreeAuditRequirement[] = leafSections.slice(0, 60).map((s) => {
    const inProgressUnits = s.courses
      .filter((c) => c.state === "in_progress")
      .reduce((n, c) => n + c.units, 0);
    const status: DegreeAuditRequirement["status"] = s.satisfied
      ? "complete"
      : inProgressUnits > 0 && s.units && inProgressUnits >= s.units.needed
        ? "in_progress"
        : "incomplete";
    const childTitle = s.title
      .replace(/\s*\(([^)]*)\)\s*$/, (whole, inner: string) =>
        s.group.includes(inner) ? "" : whole,
      )
      .trim();
    const title =
      s.kind === "group" || childTitle === s.group
        ? s.group
        : `${s.group} · ${childTitle || s.title}`;
    return {
      title: title.slice(0, 240),
      status,
      ...(s.units ? { requiredCredits: s.units.required, earnedCredits: s.units.taken } : {}),
      ...(s.summary ? { summary: s.summary.slice(0, 500) } : {}),
      remainingCourses:
        status === "complete"
          ? []
          : [...new Set(s.courses.filter((c) => c.state === "open").map((c) => c.code))].slice(
              0,
              12,
            ),
    };
  });

  const total = leafSections.find((s) => /total units|total des unités/i.test(s.title))?.units;
  const stampId = page.idsMatching(/RPT_DTTM_STAMP$/)[0];
  const runDate = stampId
    ? parsePeopleSoftDate(page.text(stampId).split(/\s+/)[0] ?? "")
    : undefined;
  return {
    runDate: runDate ?? new Date().toISOString().slice(0, 10),
    ...(total ? { earnedCredits: total.taken, requiredCredits: total.required } : {}),
    requirements,
    ...(sourceId ? { sourceId } : {}),
  };
}
