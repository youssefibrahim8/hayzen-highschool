import type { MaterialSearchHit, MaterialsSearchInput } from "@hayzen/contracts";

export const MAX_SECTION_LENGTH = 720;
export const SEMANTIC_PASSAGE_LIMIT = 48;
export const MAX_PAGE_LENGTH = 12_000;
const TOKENS = /[\p{L}\p{N}_][\p{L}\p{N}\p{M}_]*/gu;
const normalize = (text: string) => text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
const words = (text: string) => (text.match(TOKENS) ?? []).map(normalize);
/** FTS5 terms keep their marks; its tokenizer folds Latin diacritics itself. */
export const queryTerms = (query: string) =>
  [
    ...new Set(
      (query.slice(0, 300).normalize("NFC").toLowerCase().match(TOKENS) ?? []).filter(
        (x) => x.length >= 2,
      ),
    ),
  ].slice(0, 8);
export const materialSearchLimit = ({ limit }: Pick<MaterialsSearchInput, "limit">) =>
  Math.max(1, Math.min(30, Math.floor(limit ?? 10) || 10));

export type SearchPage = Omit<MaterialSearchHit, "score" | "snippet"> & { text: string };
export type Passage = SearchPage & { position: number };
const pageKey = (x: Pick<MaterialSearchHit, "materialId" | "pageNumber">) =>
  `${x.materialId}\0${x.pageNumber}`;
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const byLocation = (a: Passage, b: Passage) =>
  compare(a.materialId, b.materialId) || a.pageNumber - b.pageNumber || a.position - b.position;

/** Use headings, then paragraph boundaries, then word breaks; never span a citation page. */
export function breakIntoPassages(page: SearchPage): Passage[] {
  let heading = page.heading;
  let paragraph: string[] = [];
  const out: Passage[] = [];
  const { text, ...meta } = page;
  function flush() {
    let rest = paragraph.join(" ").replace(/\s+/g, " ").trim();
    paragraph = [];
    while (rest) {
      const space = rest.lastIndexOf(" ", MAX_SECTION_LENGTH);
      let end =
        rest.length <= MAX_SECTION_LENGTH
          ? rest.length
          : space > MAX_SECTION_LENGTH / 2
            ? space
            : MAX_SECTION_LENGTH;
      // Never cut inside a surrogate pair when a page holds a long unbroken string.
      if (/[\uD800-\uDBFF]/.test(rest.charAt(end - 1))) end--;
      out.push({
        ...meta,
        ...(heading ? { heading } : {}),
        text: rest.slice(0, end),
        position: out.length,
      });
      rest = rest.slice(end).trimStart();
    }
  }
  for (const line of text.slice(0, MAX_PAGE_LENGTH).split(/\r?\n/)) {
    const trimmed = line.trim();
    const section =
      /^#{1,6}\s+(.{1,100})$/.exec(trimmed)?.[1] ??
      (/^\p{Lu}[\p{Lu}\d /&-]{4,80}$/u.test(trimmed) ? trimmed : undefined);
    if (section) {
      flush();
      heading = section;
    } else if (!trimmed) flush();
    else paragraph.push(trimmed);
  }
  flush();
  return out;
}

/** Round-robin across pages so one long page cannot exhaust the embedding budget. */
export function samplePassages(pages: readonly SearchPage[]): Passage[] {
  const byPage = pages.map(breakIntoPassages);
  const sample: Passage[] = [];
  for (let i = 0; sample.length < SEMANTIC_PASSAGE_LIMIT && byPage.some((p) => p[i]); i++) {
    for (const passages of byPage) if (passages[i]) sample.push(passages[i]!);
  }
  return sample.slice(0, SEMANTIC_PASSAGE_LIMIT);
}

function snippet(text: string, terms: readonly string[]): string {
  const body = text.replace(/[[\]]/g, "");
  const matches = (token: string) => terms.some((term) => normalize(token).startsWith(term));
  const index = Array.from(body.matchAll(TOKENS)).find((m) => matches(m[0]))?.index ?? 0;
  const left = Math.max(0, index - 55);
  const right = Math.min(body.length, index + 160);
  return (
    (left ? "…" : "") +
    body.slice(left, right).replace(TOKENS, (token) => (matches(token) ? `[${token}]` : token)) +
    (right < body.length ? "…" : "")
  );
}

function passageHit(passage: Passage, score: number, terms: readonly string[] = []) {
  const { text, position: _, ...source } = passage;
  return { ...source, score: Math.round(score * 100) / 100, snippet: snippet(text, terms) };
}

/** FTS5 picks candidate pages; BM25 over their passages picks the best section, one hit per page. */
export function rankLexicalPassages(
  query: readonly string[],
  pages: readonly SearchPage[],
  ftsHits: readonly MaterialSearchHit[],
  limit: number,
): MaterialSearchHit[] {
  const terms = query.map(normalize);
  const stats = pages.flatMap(breakIntoPassages).map((p) => {
    const tokens = words(p.text);
    const heading = words(p.heading ?? "");
    const tf = (term: string) => tokens.filter((t) => t.startsWith(term)).length;
    return {
      p,
      length: tokens.length,
      frequencies: terms.map(
        (term) => tf(term) + heading.filter((t) => t.startsWith(term)).length * 2,
      ),
    };
  });
  const meanLength = Math.max(
    1,
    stats.reduce((n, s) => n + s.length, 0) / Math.max(1, stats.length),
  );
  const idfs = terms.map((_, i) => {
    const df = stats.filter((s) => s.frequencies[i]! > 0).length;
    return Math.log1p((stats.length - df + 0.5) / (df + 0.5));
  });
  const ranked = stats
    .map((s) => ({
      p: s.p,
      score: s.frequencies.reduce(
        (n, tf, i) =>
          n + (idfs[i]! * tf * 2.2) / (tf + 1.2 * (0.25 + (0.75 * s.length) / meanLength)),
        0,
      ),
    }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || byLocation(a.p, b.p))
    .map(({ p, score }) => passageHit(p, score, terms));
  // FTS5 hits whose match sits past the passage budget still surface, after every ranked passage.
  const hits = new Map<string, MaterialSearchHit>();
  for (const hit of [...ranked, ...ftsHits]) {
    if (hits.size >= limit) break;
    if (!hits.has(pageKey(hit))) hits.set(pageKey(hit), hit);
  }
  return [...hits.values()];
}

/** Cosine-rank passages against vectors[0] (the query); vectors are unit-length. */
export function rankByMeaning(passages: readonly Passage[], vectors: readonly Float32Array[]) {
  const query = vectors[0]!;
  return passages
    .map((p, i) => ({ p, score: vectors[i + 1]!.reduce((dot, x, d) => dot + x * query[d]!, 0) }))
    .filter((x) => x.score >= 0.5)
    .sort((a, b) => b.score - a.score || byLocation(a.p, b.p))
    .map(({ p, score }) => passageHit(p, score));
}

export function reciprocalRankFusion(
  rankings: readonly (readonly MaterialSearchHit[])[],
  limit: number,
): MaterialSearchHit[] {
  const entries = new Map<string, { hit: MaterialSearchHit; score: number }>();
  for (const ranking of rankings) {
    const seen = new Set<string>();
    for (const hit of ranking) {
      const key = pageKey(hit);
      if (seen.has(key)) continue;
      seen.add(key);
      const entry = entries.get(key) ?? entries.set(key, { hit, score: 0 }).get(key)!;
      entry.score += 1 / (60 + seen.size);
    }
  }
  return [...entries.values()]
    .sort(
      (a, b) =>
        b.score - a.score ||
        compare(a.hit.materialId, b.hit.materialId) ||
        a.hit.pageNumber - b.hit.pageNumber,
    )
    .slice(0, limit)
    .map(({ hit, score }) => ({ ...hit, score }));
}
