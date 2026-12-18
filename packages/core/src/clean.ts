import type { AssessmentKind } from "@hayzen/contracts";
import { removeElementBlocks } from "./html-text.js";

export function escapeRegExp(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Small words that all-caps-first catalogue titles ("Introduction To Computing I") capitalize mid-title.
// Only after a word, so a subtitle after ":" or " - " keeps its capital ("Systems: The Relational Model").
const MINOR_TITLE_WORDS =
  /(?<=[\p{L}\p{N})'"\]] )(And|Or|Of|To|In|For|The|On|With|At|By|From|Into)(?= \S)/gu;
// Roman numerals typed in title case ("Organic Chemistry Ii").
const TITLE_CASE_ROMAN = /\b(Ii|Iii|Iv|Vi|Vii|Viii|Ix)\b/g;

/** Brightspace/Banner course names carry section, delivery and term noise: keep the human course name. */
export function cleanCourseTitle(raw: string, code = ""): string {
  let t = raw.replace(/\s+/g, " ").trim();
  // Trailing term tags written as a PeopleSoft code ("20269") or season letter + year ("- F2026",
  // or a full-year "- F2026/W2027" / "F2026-27").
  t = t
    .replace(/(?:^|\s)20[23]\d[159]$/, "")
    .replace(
      /[\s,\-–]{0,6}\b(?:FA?20[23]\d\s{0,2}[-/]\s{0,2}(?:(?:WI?)?20[23]\d|[23]\d)|(?:FA|WI|SP|SU|F|W|S)20[23]\d)$/,
      "",
    )
    .trim();
  // Strip a trailing "[...]" annotation with a linear scan instead of an ambiguous regex.
  // Only the bracket pair that ends the title counts; an earlier "]" leaves the text intact.
  const end = t.trimEnd();
  if (end.endsWith("]")) {
    const previousClose = end.lastIndexOf("]", end.length - 2);
    const open = end.indexOf("[", previousClose + 1);
    if (open !== -1) t = end.slice(0, open).trimEnd();
  }
  t = t.replace(/^(merged?|combined)\s+/i, "");
  t = t
    .replace(
      /\((?:LEC|LAB|TUT|SEM|DIS|PA|ONL|BLD|HYB|STU|WRK|IND|THE|REM|LECTURE|LABORATORY|TUTORIAL)\)/gi,
      " ",
    )
    .replace(/\s+/g, " ")
    .trim();
  t = t.replace(
    /\s*\(?\b(?:Fall|Winter|Summer|Spring|Automne|Hiver|Été|Printemps)\s+(?:Term\s+)?\d{4}\b\)?(?:\s*[-–,:([].*)?$/i,
    "",
  );
  // Drop a trailing "(2026 ...)" annotation without a whitespace-heavy suffix regex.
  const withoutYear = t.trimEnd();
  if (withoutYear.endsWith(")")) {
    const open = withoutYear.lastIndexOf("(", withoutYear.length - 2);
    if (open !== -1 && /^\d{4}[^()]*$/.test(withoutYear.slice(open + 1, -1))) {
      t = withoutYear.slice(0, open).trimEnd();
    }
  }
  const compact = code.replace(/\s+/g, "");
  const codePattern = compact
    ? (() => {
        const split = /^([A-Za-z]+)(\d+)([^\d].*)?$/.exec(compact);
        const body = split
          ? `${escapeRegExp(split[1]!)}\\s?${escapeRegExp(split[2]!)}${escapeRegExp(split[3] ?? "")}`
          : escapeRegExp(compact);
        return new RegExp(`^${body}(?:[LT]\\d+[A-Z]?|[A-Z]?\\d?)\\b`, "i");
      })()
    : /^[A-Z]{3,4}\s?\d{4}(?:[LT]\d+[A-Z]?|[A-Z]?\d?)\b/i;
  t = t.replace(codePattern, "").trim();
  t = t.replace(/^(?:Fall|Winter|Summer|Spring|Automne|Hiver|Été|Printemps)\s+\d{4}\s+(?=\S)/i, "");
  t = t.replace(/^(?:[A-Z]\d?(?::[A-Z]\d?)+|[A-Z]\d{0,2}|[A-Z]\d{2})\s+(?=\S)/, "");
  t = trimTitleEdges(t, COURSE_EDGE_PUNCTUATION);
  if (t.length < 3) return raw.trim();
  return t
    .replace(TITLE_CASE_ROMAN, (n) => n.toUpperCase())
    .replace(MINOR_TITLE_WORDS, (w) => w.toLowerCase());
}

const BOILERPLATE =
  /\b(?:upload|place|submit|submission|drop ?box|hand[- ]?in|solution|deposit|dépôt|remise)\b/i;
const NUMBERED =
  /\b(assignment|assn|lab(?:oratory)?|quiz|project|report|homework|hw|problem set|pset|test|midterm|deliverable|milestone|tutorial|devoir|laboratoire|examen)\s*(?:#\s*)?(\d+[a-z]?)\b/i;
// Every quantifier is bounded or disjoint so untrusted LMS titles cannot trigger backtracking blowups.
const TERM_TAG =
  /(?:[ _]{0,8}[([]?\b(?:[FWS][23]\d\b|(?:Fall|Winter|Summer|Spring|Automne|Hiver|Été)[ _]{0,2}(?:20)?[23]\d\b)[)\]]?|[ _]{0,8}[(_][ _]{0,2}20[23]\d\)?)[ ._\-–]{0,4}$/i;

const EDGE_PUNCTUATION = new Set(["-", "–", ":", "·"]);
const COURSE_EDGE_PUNCTUATION = new Set([...EDGE_PUNCTUATION, ",", ";"]);

/** Drops leading/trailing punctuation and whitespace in one linear pass. */
function trimTitleEdges(raw: string, edges: ReadonlySet<string> = EDGE_PUNCTUATION): string {
  const isEdge = (ch: string): boolean => edges.has(ch) || /\s/.test(ch);
  let start = 0;
  let end = raw.length;
  while (start < end && isEdge(raw[start]!)) start++;
  while (end > start && isEdge(raw[end - 1]!)) end--;
  return raw.slice(start, end);
}

export function tidyTitle(raw: string): string {
  let t = raw.replace(/\s+/g, " ").trim();
  const dropTerm = () => {
    for (let i = 0; i < 3 && TERM_TAG.test(t); i++) {
      const next = t.replace(TERM_TAG, "");
      if (next.length < 3) break;
      t = next;
    }
  };
  dropTerm();
  t = t.replace(
    /\b(Lab|Assignment|Quiz|Test|Lecture|Tutorial|Exercise|Week|Unit|Chapter|Module)(\d)/gi,
    "$1 $2",
  );
  t = t
    .replace(/^([A-Za-z][\w-]*(?: [A-Za-z][\w-]*)?\s*#?\s*\d+[a-z]?)\s*_+\s*(?=\S)/, "$1: ")
    .replace(/\s*_+\s*/g, " ");
  dropTerm();
  t = t.replace(/^(.{0,40}?\d+[a-z]?)\s*:\s*(?=[A-Za-z])/, "$1: ");
  return trimTitleEdges(t) || raw.trim();
}

/** "Assignment 1_Place to Upload Your Complete Solution" -> "Assignment 1". */
export function cleanAssessmentTitle(raw: string): string {
  const stripped =
    raw
      .replace(/\s+/g, " ")
      .trim()
      .replace(/^[A-Z]{3,4}\s?\d{4}[A-Z]?\s*[-–:]\s*(?=\S)/, "") || raw.trim();
  const t = tidyTitle(stripped);
  if (!BOILERPLATE.test(t)) return t;
  const match = t.match(NUMBERED);
  if (match && match[1] && match[2]) {
    const lower = match[1].toLowerCase();
    const word =
      lower === "hw"
        ? "Homework"
        : lower === "assn"
          ? "Assignment"
          : match[1].charAt(0).toUpperCase() + match[1].slice(1).toLowerCase();
    return `${word} ${match[2].toUpperCase()}`;
  }
  const head = (t.split(/[_:|–—]|\s-/)[0] ?? "").trim();
  return head.length >= 3 && !BOILERPLATE.test(head) ? head : t;
}

export function inferAssessmentKind(title: string): AssessmentKind {
  if (/\b(?:exam|midterm|mid-term|test|final|examen)\b/i.test(title)) return "Exam";
  if (/\b(?:quiz|wooclap|tophat|top hat)\b/i.test(title)) return "Quiz";
  if (/\blab(?:oratory)?\b|laboratoire/i.test(title)) return "Lab";
  if (/\b(?:project|report|deliverable|milestone|presentation|proposal)\b/i.test(title))
    return "Project";
  return "Assignment";
}

/** Replaces `<...>` tags with a space in one linear pass (no backtracking on malformed HTML). */
function stripHtmlTags(html: string): string {
  const parts: string[] = [];
  let index = 0;
  for (;;) {
    const open = html.indexOf("<", index);
    if (open === -1) {
      parts.push(html.slice(index));
      return parts.join("");
    }
    parts.push(html.slice(index, open));
    const close = html.indexOf(">", open + 2);
    if (close === -1) {
      parts.push(html.slice(open));
      return parts.join("");
    }
    parts.push(" ");
    index = close + 1;
  }
}

/** Strip HTML tags and decode basic entities to readable plain text (used for Brightspace bodies). */
export function htmlToPlainText(html: string): string {
  const withoutBlocks = removeElementBlocks(removeElementBlocks(html, "style"), "script")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(?:p|div|li|tr|h[1-6])\s*>/gi, "\n");
  return stripHtmlTags(withoutBlocks)
    .replace(/&nbsp;/gi, " ")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&amp;/gi, "&")
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}
