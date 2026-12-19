/**
 * Pure text/document chunking and page segmentation helpers (browser- and Node-safe).
 * Splits Markdown, plain text, or extracted PDF pages into clean searchable page entries.
 */

export const PDF_TEXT_VERSION = 1;

export function isPdfDocument(mime: string, fileName: string): boolean {
  return mime.toLowerCase().includes("pdf") || fileName.toLowerCase().endsWith(".pdf");
}

export interface ExtractedPageDraft {
  readonly pageNumber: number;
  readonly heading?: string | undefined;
  readonly textContent: string;
}

import { htmlToPlainText } from "./clean.js";

/** Replaces each `<!-- ... -->` with a space in one linear pass. An unterminated opener stays as text. */
function stripHtmlComments(html: string): string {
  const parts: string[] = [];
  let index = 0;
  for (;;) {
    const open = html.indexOf("<!--", index);
    const close = open === -1 ? -1 : html.indexOf("-->", open + 4);
    if (close === -1) {
      parts.push(html.slice(index));
      return parts.join("");
    }
    parts.push(html.slice(index, open), " ");
    index = close + 3;
  }
}

export function segmentHtmlDocument(html: string): ExtractedPageDraft[] {
  const text = htmlToPlainText(
    stripHtmlComments(html)
      .replace(/<(head|script|style|template|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ")
      .replace(/\s+/g, " ")
      .replace(/<h([1-6])\b[^>]*>/gi, (_, n) => "\n" + "#".repeat(Math.min(4, Number(n))) + " ")
      .replace(/<li\b[^>]*>/gi, "\n- ")
      .replace(/<\/t[hd]\s*>\s*<t[hd]\b[^>]*>/gi, " | "),
  )
    .replace(/&#(x[0-9a-f]+|[0-9]+);/gi, (_, digits: string) => {
      const code = Number(digits.replace(/^x/i, "0x"));
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : " ";
    })
    .replace(/^ +/gm, "");
  return segmentTextDocument(text);
}

const MAX_TEXT_PAGE_CHARS = 3500;

function firstHeadingOf(text: string): string | undefined {
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const md = /^#{1,4}\s+(.+)$/.exec(line);
    if (md?.[1]) return md[1].trim().slice(0, 120);
    if (line.length >= 3 && line.length <= 90) return line;
    break;
  }
  return undefined;
}

/** Splits Markdown or plain-text notes into stable logical pages by headings or form-feed/size boundaries. */
export function segmentTextDocument(rawText: string): ExtractedPageDraft[] {
  const normalized = rawText.replace(/\r\n/g, "\n").trim();
  if (!normalized) {
    return [{ pageNumber: 1, textContent: "" }];
  }

  // Respect explicit form-feed page breaks if present
  if (normalized.includes("\f")) {
    const rawPages = normalized
      .split("\f")
      .map((p) => p.trim())
      .filter(Boolean);
    return rawPages.map((textContent, i) => ({
      pageNumber: i + 1,
      heading: firstHeadingOf(textContent),
      textContent,
    }));
  }

  // Otherwise split cleanly on Markdown headings or size boundaries
  const lines = normalized.split("\n");
  const pages: ExtractedPageDraft[] = [];
  let buf: string[] = [];
  let bufLen = 0;

  const flush = () => {
    const textContent = buf.join("\n").trim();
    if (!textContent) return;
    pages.push({
      pageNumber: pages.length + 1,
      heading: firstHeadingOf(textContent),
      textContent,
    });
    buf = [];
    bufLen = 0;
  };

  for (const line of lines) {
    const isMajorHeading = /^#{1,2}\s+\S/.test(line);
    if (
      buf.length > 0 &&
      ((isMajorHeading && bufLen > 600) || bufLen + line.length > MAX_TEXT_PAGE_CHARS)
    ) {
      flush();
    }
    buf.push(line);
    bufLen += line.length + 1;
  }
  flush();

  return pages.length > 0 ? pages : [{ pageNumber: 1, textContent: normalized }];
}

/** Extracts text tokens from a decoded PDF content stream (`Tj`, `TJ`, `'`, `"`). */
export function extractTextFromPdfStream(streamText: string): string {
  const out: string[] = [];

  const unescapePdfString = (s: string): string =>
    s.replace(/\\([nrtbf()\\]|[0-7]{1,3}|\r?\n)/g, (_whole, seq: string) => {
      switch (seq) {
        case "n":
          return "\n";
        case "r":
          return "\r";
        case "t":
          return "\t";
        case "b":
          return "\b";
        case "f":
          return "\f";
        case "(":
        case ")":
        case "\\":
          return seq;
        case "\n":
        case "\r\n":
          return "";
        default: {
          const code = parseInt(seq, 8);
          return Number.isInteger(code) && code > 0 ? String.fromCharCode(code & 0xff) : "";
        }
      }
    });

  // Linear O(n) scanner for PDF literal strings (...) and TJ arrays [...] — immune to ReDoS
  // and handles nested parentheses, escaped quotes/parens, and literal brackets inside strings.
  const len = streamText.length;
  let i = 0;

  const skipWs = () => {
    while (i < len) {
      const ch = streamText.charCodeAt(i);
      if (ch === 32 || ch === 9 || ch === 10 || ch === 13 || ch === 12 || ch === 0) i += 1;
      else break;
    }
  };

  const readPdfString = (): string => {
    // Assumes streamText[i] === "("
    i += 1;
    let depth = 1;
    const start = i;
    while (i < len && depth > 0) {
      const ch = streamText[i];
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === "(") depth += 1;
      else if (ch === ")") {
        depth -= 1;
        if (depth === 0) {
          const raw = streamText.slice(start, i);
          i += 1;
          return unescapePdfString(raw);
        }
      }
      i += 1;
    }
    return "";
  };

  const isDelimOrWs = (idx: number): boolean => {
    if (idx >= len) return true;
    const ch = streamText[idx]!;
    return /[\s()<>[\]{}/%]/.test(ch);
  };

  while (i < len) {
    const ch = streamText[i];
    if (ch === "(") {
      const str = readPdfString();
      const afterStr = i;
      skipWs();
      if (
        (streamText[i] === "T" && streamText[i + 1] === "j" && isDelimOrWs(i + 2)) ||
        ((streamText[i] === "'" || streamText[i] === '"') && isDelimOrWs(i + 1))
      ) {
        if (str.trim()) out.push(str);
        i += streamText[i] === "T" ? 2 : 1;
      } else {
        i = afterStr;
      }
    } else if (ch === "[") {
      i += 1;
      let chunk = "";
      let closed = false;
      while (i < len) {
        skipWs();
        if (i >= len) break;
        const c = streamText[i]!;
        if (c === "]") {
          i += 1;
          closed = true;
          break;
        }
        if (c === "(") {
          chunk += readPdfString();
        } else if (c === "-" || c === "+" || c === "." || (c >= "0" && c <= "9")) {
          const numStart = i;
          i += 1;
          while (i < len && /[0-9.]/.test(streamText[i]!)) i += 1;
          const num = Number(streamText.slice(numStart, i));
          if (Number.isFinite(num) && num < -120) chunk += " ";
        } else {
          i += 1;
        }
      }
      if (closed) {
        skipWs();
        if (streamText[i] === "T" && streamText[i + 1] === "J" && isDelimOrWs(i + 2)) {
          if (chunk.trim()) out.push(chunk);
          i += 2;
        }
      }
    } else {
      i += 1;
    }
  }

  return out
    .join(" ")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\s+\n/g, "\n")
    .trim();
}

// ── Deterministic course material organization ──────────────────────────────

export type MaterialCategory = "syllabus" | "lectures" | "labs" | "assignments" | "exams" | "other";

export const MATERIAL_CATEGORY_ORDER: readonly MaterialCategory[] = [
  "syllabus",
  "lectures",
  "labs",
  "assignments",
  "exams",
  "other",
];

export const MATERIAL_CATEGORY_LABEL: Readonly<Record<MaterialCategory, string>> = {
  syllabus: "Syllabus & Info",
  lectures: "Lectures & Slides",
  labs: "Labs & Tutorials",
  assignments: "Assignments & Projects",
  exams: "Exams & Review",
  other: "Other Files",
};

export interface MaterialOrganizable {
  readonly id: string;
  readonly title: string;
  readonly fileName: string;
  readonly modulePath?: string | undefined;
  readonly mimeType?: string | undefined;
}

export interface OrganizedMaterialGroup<T extends MaterialOrganizable = MaterialOrganizable> {
  readonly id: string;
  readonly label: string;
  readonly category: MaterialCategory;
  readonly items: ReadonlyArray<T>;
}

const NATURAL_TOKEN_RE = /(\d+|\D+)/g;

/** Numeric-aware case-insensitive comparator so "Lecture 2" sorts before "Lecture 10" and "Lab 1..6" stay in order. */
export function naturalCompare(a: string, b: string): number {
  const ta = a.toLowerCase().match(NATURAL_TOKEN_RE) ?? [];
  const tb = b.toLowerCase().match(NATURAL_TOKEN_RE) ?? [];
  const len = Math.min(ta.length, tb.length);
  for (let i = 0; i < len; i++) {
    const pa = ta[i]!;
    const pb = tb[i]!;
    if (pa === pb) continue;
    const na = /^\d+$/.test(pa) ? Number(pa) : NaN;
    const nb = /^\d+$/.test(pb) ? Number(pb) : NaN;
    if (!Number.isNaN(na) && !Number.isNaN(nb)) {
      if (na !== nb) return na - nb;
    } else {
      const cmp = pa.localeCompare(pb);
      if (cmp !== 0) return cmp;
    }
  }
  return ta.length - tb.length;
}

/** Deterministically classifies a course file into a student-friendly category bucket. */
export function classifyMaterialCategory(
  m: Pick<MaterialOrganizable, "title" | "fileName" | "modulePath" | "mimeType">,
): MaterialCategory {
  const hay = `${m.modulePath ?? ""} ${m.title} ${m.fileName}`.toLowerCase();
  if (
    /\b(?:syllabus|course\s*outline|outline|course\s*info|course\s*overview|formula\s*sheet|cheat\s*sheet|reference\s*sheet|schedule|calendar|welcome|start\s*here)\b/.test(
      hay,
    )
  ) {
    return "syllabus";
  }
  if (
    /\b(?:midterm|mid-term|final\s*exam|exam|quiz|quizzes|test\s*\d*|past\s*paper|practice\s*exam|exam\s*review|sample\s*exam)\b/.test(
      hay,
    )
  ) {
    return "exams";
  }
  if (
    /\b(?:lab(?:oratory|s)?|tutorial|tut\s*\d+|pas\s*\d*|workshop|seminar|recitation|pre[- ]?lab)\b/.test(
      hay,
    )
  ) {
    return "labs";
  }
  if (
    /\b(?:assignment|assn|homework|hw\s*\d+|problem\s*set|pset|project|report|rubric|deliverable|milestone|solution|marking\s*scheme)\b/.test(
      hay,
    )
  ) {
    return "assignments";
  }
  if (
    /\b(?:lecture|lec\s*\d+|slide|slides|week\s*\d+|chapter\s*\d+|ch\s*\d+|unit\s*\d+|module\s*\d+|topic\s*\d+|class\s*notes|lecture\s*notes|handout)\b/.test(
      hay,
    ) ||
    /presentation|\.pptx?$/i.test(`${m.mimeType ?? ""} ${m.fileName}`)
  ) {
    return "lectures";
  }
  return "other";
}

/** Cleans a Brightspace `modulePath` into a concise, human folder label (stripping redundant course-code prefixes). */
export function cleanModuleFolderLabel(
  modulePath: string | undefined,
  courseCode?: string,
): string {
  const raw = (modulePath ?? "").trim();
  if (!raw) return "General";
  const parts = raw
    .split("/")
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return "General";
  // Strip redundant leading course code segment like "SYSC 2310" or "SYSC2310L4E"
  let top = parts[0]!;
  if (courseCode) {
    const compact = courseCode.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
    const topCompact = top.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
    if (compact && parts.length > 1 && topCompact.startsWith(compact)) {
      top = parts[1]!;
    }
  }
  return top;
}

function folderSortRank(label: string, category: MaterialCategory): number {
  const lower = label.toLowerCase();
  if (
    category === "syllabus" ||
    /\b(?:start\s*here|course\s*info|outline|syllabus|general)\b/.test(lower)
  )
    return 0;
  if (/\b(?:lecture|week|module|unit|chapter|slide|notes)\b/.test(lower) || category === "lectures")
    return 1;
  if (category === "labs") return 2;
  if (category === "assignments") return 3;
  if (category === "exams") return 4;
  if (/^imported$/i.test(lower)) return 6;
  return 5;
}

/**
 * Organizes a course's files into naturally sorted collapsible groups — either by Brightspace folder (`"folder"`)
 * or by smart academic category (`"category"`). Pure & deterministic across Desktop, Side View, and iPad.
 */
export function organizeCourseMaterials<T extends MaterialOrganizable>(
  items: ReadonlyArray<T>,
  opts?: {
    readonly mode?: "folder" | "category" | undefined;
    readonly courseCode?: string | undefined;
  },
): OrganizedMaterialGroup<T>[] {
  const mode = opts?.mode ?? "folder";
  if (items.length === 0) return [];

  if (mode === "category") {
    const buckets = new Map<MaterialCategory, T[]>();
    for (const item of items) {
      const cat = classifyMaterialCategory(item);
      const list = buckets.get(cat) ?? [];
      list.push(item);
      buckets.set(cat, list);
    }
    const out: OrganizedMaterialGroup<T>[] = [];
    for (const cat of MATERIAL_CATEGORY_ORDER) {
      const list = buckets.get(cat);
      if (!list || list.length === 0) continue;
      list.sort((a, b) => naturalCompare(a.title || a.fileName, b.title || b.fileName));
      out.push({
        id: `cat:${cat}`,
        label: MATERIAL_CATEGORY_LABEL[cat],
        category: cat,
        items: list,
      });
    }
    return out;
  }

  // "folder" mode: group by top-level cleaned modulePath; if every item has no meaningful folder, fall back cleanly to category buckets.
  const byFolder = new Map<string, { label: string; items: T[] }>();
  for (const item of items) {
    const label = cleanModuleFolderLabel(item.modulePath, opts?.courseCode);
    const key = label.toLowerCase();
    const existing = byFolder.get(key);
    if (existing) existing.items.push(item);
    else byFolder.set(key, { label, items: [item] });
  }

  // If everything landed in a single generic bucket ("General" or "Imported") and there are multiple items,
  // auto-organize by smart category so the student still gets clean folders instead of one giant pile.
  if (byFolder.size === 1 && items.length >= 4) {
    const onlyKey = [...byFolder.keys()][0]!;
    if (onlyKey === "general" || onlyKey === "imported") {
      const byCat = organizeCourseMaterials(items, { ...opts, mode: "category" });
      if (byCat.length > 1) return byCat;
    }
  }

  const groups: OrganizedMaterialGroup<T>[] = [];
  for (const [key, entry] of byFolder) {
    entry.items.sort((a, b) => naturalCompare(a.title || a.fileName, b.title || b.fileName));
    // Infer dominant category of the folder for sorting & visual cues
    const catCounts = new Map<MaterialCategory, number>();
    for (const item of entry.items) {
      const c = classifyMaterialCategory(item);
      catCounts.set(c, (catCounts.get(c) ?? 0) + 1);
    }
    let dominant: MaterialCategory = classifyMaterialCategory({
      title: entry.label,
      fileName: "",
      modulePath: entry.label,
    });
    if (dominant === "other") {
      let bestCount = 0;
      for (const [c, n] of catCounts) {
        if (n > bestCount) {
          bestCount = n;
          dominant = c;
        }
      }
    }
    groups.push({
      id: `folder:${key}`,
      label: entry.label,
      category: dominant,
      items: entry.items,
    });
  }

  groups.sort((a, b) => {
    const rankDiff = folderSortRank(a.label, a.category) - folderSortRank(b.label, b.category);
    if (rankDiff !== 0) return rankDiff;
    return naturalCompare(a.label, b.label);
  });

  return groups;
}
