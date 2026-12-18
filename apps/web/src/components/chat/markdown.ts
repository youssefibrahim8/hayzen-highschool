// A small, safe markdown reader for assistant answers: blocks and inline tokens, no HTML.
// Kept dependency-free on purpose (no react-markdown) so the renderer bundle stays small.

export type Inline =
  | { readonly type: "math"; readonly text: string; readonly display: boolean }
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "code"; readonly text: string }
  | { readonly type: "strong" | "em" | "del"; readonly children: ReadonlyArray<Inline> }
  | { readonly type: "link"; readonly href: string; readonly children: ReadonlyArray<Inline> }
  | { readonly type: "cite"; readonly id: string }
  | { readonly type: "material"; readonly materialId: string; readonly page: number };

export interface ListItem {
  readonly text: string;
  readonly children: ReadonlyArray<Block>;
}

export type TableAlign = "left" | "center" | "right" | null;

export type Block =
  | { readonly type: "paragraph"; readonly text: string }
  | { readonly type: "heading"; readonly level: number; readonly text: string }
  | {
      readonly type: "code";
      readonly lang: string;
      readonly code: string;
      readonly closed: boolean;
    }
  | {
      readonly type: "list";
      readonly ordered: boolean;
      readonly start: number;
      readonly items: ReadonlyArray<ListItem>;
    }
  | {
      readonly type: "table";
      readonly header: ReadonlyArray<string>;
      readonly align: ReadonlyArray<TableAlign>;
      readonly rows: ReadonlyArray<ReadonlyArray<string>>;
    }
  | { readonly type: "quote"; readonly blocks: ReadonlyArray<Block> }
  | { readonly type: "hr" };

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([^\s`]*)/;
const HEADING = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const HR = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
const LIST_ITEM = /^(\s*)([-*+•]|\d{1,9}[.)])\s+(.*)$/;
const QUOTE = /^ {0,3}>\s?(.*)$/;
const TABLE_SEPARATOR = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

function indentWidth(raw: string): number {
  let n = 0;
  for (const ch of raw) n += ch === "\t" ? 4 : 1;
  return n;
}

function splitRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
  // Pipes inside inline code or escaped with a backslash don't split cells.
  const cells: string[] = [];
  let cell = "";
  let inCode = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (ch === "\\" && s[i + 1] === "|") {
      cell += "|";
      i++;
    } else if (ch === "`") {
      inCode = !inCode;
      cell += ch;
    } else if (ch === "|" && !inCode) {
      cells.push(cell.trim());
      cell = "";
    } else cell += ch;
  }
  cells.push(cell.trim());
  return cells;
}

function isTableStart(lines: ReadonlyArray<string>, i: number): boolean {
  const head = lines[i];
  const sep = lines[i + 1];
  if (head === undefined || sep === undefined || !head.includes("|") || !TABLE_SEPARATOR.test(sep))
    return false;
  return splitRow(sep).length === splitRow(head).length;
}

function startsBlock(lines: ReadonlyArray<string>, i: number): boolean {
  const line = lines[i] ?? "";
  return (
    FENCE.test(line) ||
    HEADING.test(line) ||
    HR.test(line) ||
    LIST_ITEM.test(line) ||
    QUOTE.test(line) ||
    isTableStart(lines, i)
  );
}

interface FlatItem {
  readonly indent: number;
  readonly ordered: boolean;
  readonly num: number;
  lines: string[];
}

/** Turns flat items into nested lists by indentation. */
function buildList(items: ReadonlyArray<FlatItem>): Block {
  const base = items[0]!;
  const out: { text: string; nested: FlatItem[] }[] = [];
  for (const item of items) {
    const last = out.at(-1);
    if (item.indent > base.indent && last) last.nested.push(item);
    else out.push({ text: item.lines.join("\n"), nested: [] });
  }
  return {
    type: "list",
    ordered: base.ordered,
    start: base.num,
    items: out.map((o) => ({
      text: o.text,
      children: o.nested.length > 0 ? [buildList(o.nested)] : [],
    })),
  };
}

export function parseBlocks(source: string): Block[] {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const blocks: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      i++;
      continue;
    }

    const fence = FENCE.exec(line);
    if (fence) {
      const marker = fence[1]!;
      const body: string[] = [];
      i++;
      let closed = false;
      while (i < lines.length) {
        const l = lines[i]!;
        if (
          l.trim().startsWith(marker[0]!.repeat(marker.length)) &&
          l.trim().replace(/[`~]/g, "") === ""
        ) {
          closed = true;
          i++;
          break;
        }
        body.push(l);
        i++;
      }
      blocks.push({
        type: "code",
        lang: (fence[2] ?? "").toLowerCase(),
        code: body.join("\n"),
        closed,
      });
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      blocks.push({ type: "heading", level: heading[1]!.length, text: heading[2] ?? "" });
      i++;
      continue;
    }

    if (HR.test(line)) {
      blocks.push({ type: "hr" });
      i++;
      continue;
    }

    if (isTableStart(lines, i)) {
      const header = splitRow(line);
      const align = splitRow(lines[i + 1]!).map((c): TableAlign => {
        const left = c.startsWith(":");
        const right = c.endsWith(":");
        return left && right ? "center" : right ? "right" : left ? "left" : null;
      });
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i]!.includes("|") && lines[i]!.trim()) {
        const cells = splitRow(lines[i]!);
        rows.push(header.map((_, c) => cells[c] ?? ""));
        i++;
      }
      blocks.push({ type: "table", header, align, rows });
      continue;
    }

    if (QUOTE.test(line)) {
      const inner: string[] = [];
      while (i < lines.length && lines[i]!.trim()) {
        const q = QUOTE.exec(lines[i]!);
        inner.push(q ? (q[1] ?? "") : lines[i]!);
        i++;
      }
      blocks.push({ type: "quote", blocks: parseBlocks(inner.join("\n")) });
      continue;
    }

    const first = LIST_ITEM.exec(line);
    if (first) {
      const ordered = /\d/.test(first[2]!);
      const items: FlatItem[] = [];
      while (i < lines.length) {
        const l = lines[i]!;
        const m = LIST_ITEM.exec(l);
        if (m) {
          const isOrdered = /\d/.test(m[2]!);
          const indent = indentWidth(m[1]!);
          // A different marker type at the list's own level starts a new list.
          if (indent <= indentWidth(first[1]!) && isOrdered !== ordered) break;
          items.push({
            indent,
            ordered: isOrdered,
            num: isOrdered ? Number.parseInt(m[2]!, 10) : 1,
            lines: [m[3] ?? ""],
          });
          i++;
          continue;
        }
        if (!l.trim()) {
          // A blank line continues the list only if another item follows.
          let j = i + 1;
          while (j < lines.length && !lines[j]!.trim()) j++;
          if (j < lines.length && LIST_ITEM.test(lines[j]!)) {
            i = j;
            continue;
          }
          break;
        }
        // Indented lines continue the current item; anything else ends the list.
        if (/^\s{2,}\S/.test(l) && items.length > 0 && !startsBlock(lines, i)) {
          items.at(-1)!.lines.push(l.trim());
          i++;
          continue;
        }
        break;
      }
      blocks.push(buildList(items));
      continue;
    }

    const para: string[] = [line];
    i++;
    while (i < lines.length && lines[i]!.trim() && !startsBlock(lines, i)) {
      para.push(lines[i]!);
      i++;
    }
    blocks.push({ type: "paragraph", text: para.join("\n") });
  }
  return blocks;
}

// ─── Inline ──────────────────────────────────────────────────────────────────
const INLINE = new RegExp(
  [
    String.raw`(?<code>\x60[^\x60\n]+\x60)`,
    String.raw`(?<math>\\\[[\s\S]+?\\\]|\\\([^\n]+?\\\)|\$\$[\s\S]+?\$\$|(?<![\\$])\$(?![\s$])[^$\n]+?(?<!\s)\$(?![\d$]))`,
    String.raw`(?<cite>\[S:[A-Za-z0-9_.:-]+\])`,
    String.raw`(?<material>\[M:[A-Za-z0-9_.-]+:p\d+\])`,
    String.raw`(?<link>\[[^\]\n]+\]\(\s*https?:\/\/[^\s)]+\s*\))`,
    String.raw`(?<url>https?:\/\/[^\s<>()\[\]]+[^\s<>()\[\].,;:!?'"])`,
    String.raw`(?<strong>\*\*[^\n]+?\*\*|__[^_\n]+__)`,
    String.raw`(?<del>~~[^~\n]+~~)`,
    String.raw`(?<em>\*[^*\s](?:[^*\n]*[^*\s])?\*|(?<![\w])_[^_\s](?:[^_\n]*[^_\s])?_(?![\w]))`,
  ].join("|"),
  "g",
);

export function parseInline(text: string): Inline[] {
  const out: Inline[] = [];
  let last = 0;
  for (const m of text.matchAll(INLINE)) {
    const start = m.index ?? 0;
    if (start > last) out.push({ type: "text", text: text.slice(last, start) });
    last = start + m[0].length;
    const g = m.groups ?? {};
    const tok = m[0];
    if (g.code) out.push({ type: "code", text: tok.slice(1, -1) });
    else if (g.math) {
      const display = tok.startsWith("$$") || tok.startsWith("\\[");
      const width = !display && tok.startsWith("$") ? 1 : 2;
      out.push({ type: "math", text: tok.slice(width, -width).trim(), display });
    } else if (g.cite) out.push({ type: "cite", id: tok.slice(3, -1) });
    else if (g.material) {
      const mm = /^\[M:([A-Za-z0-9_.-]+):p(\d+)\]$/.exec(tok);
      out.push({
        type: "material",
        materialId: mm?.[1] ?? "",
        page: Math.max(1, Number(mm?.[2] ?? 1)),
      });
    } else if (g.link) {
      const lm = /^\[([^\]]+)\]\(\s*(\S+?)\s*\)$/.exec(tok);
      out.push({ type: "link", href: lm?.[2] ?? "", children: parseInline(lm?.[1] ?? "") });
    } else if (g.url)
      out.push({ type: "link", href: tok, children: [{ type: "text", text: tok }] });
    else if (g.strong) out.push({ type: "strong", children: parseInline(tok.slice(2, -2)) });
    else if (g.del) out.push({ type: "del", children: parseInline(tok.slice(2, -2)) });
    else if (g.em) out.push({ type: "em", children: parseInline(tok.slice(1, -1)) });
  }
  if (last < text.length) out.push({ type: "text", text: text.slice(last) });
  return out;
}

/** `[S:id]` citations in reading order, deduplicated: badge numbers follow this order. */
export function citationOrder(content: string): string[] {
  const ids: string[] = [];
  for (const m of content.matchAll(/\[S:([A-Za-z0-9_.:-]+)\]/g))
    if (m[1] && !ids.includes(m[1])) ids.push(m[1]);
  return ids;
}
