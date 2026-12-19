import type { MaterialPage } from "@hayzen/contracts";

export const MAX_QUOTE_REVIEW_PAGES = 40;
const MAX_REVIEW_TEXT = 360_000;
const phrase = (value: string) => value.normalize("NFC").replace(/\s+/gu, " ").trim();
const WORD_EDGE = /[\p{L}\p{N}\p{M}_]/u;

export function eligibleAnnotationQuote(quote: string | undefined): quote is string {
  if (!quote || quote.length > 1000) return false;
  const text = phrase(quote);
  return text.length >= 24 && (text.match(/[\p{L}\p{N}]+/gu) ?? []).length >= 4;
}

type QuoteCandidate =
  | { readonly kind: "unique"; readonly pageNumber: number }
  | { readonly kind: "unavailable" | "ambiguous" | "not-found" };

/** Suggest only a unique whole phrase in a fully covered deck. No mutation or geometry inference. */
export function exactQuoteCandidate(
  quote: string,
  pages: readonly Pick<MaterialPage, "pageNumber" | "textContent">[],
  expectedPages: number,
): QuoteCandidate {
  if (
    !eligibleAnnotationQuote(quote) ||
    !Number.isInteger(expectedPages) ||
    expectedPages < 1 ||
    expectedPages > MAX_QUOTE_REVIEW_PAGES ||
    pages.length !== expectedPages ||
    pages.some((p, i) => p.pageNumber !== i + 1) ||
    pages.reduce((n, p) => n + p.textContent.length, 0) > MAX_REVIEW_TEXT
  )
    return { kind: "unavailable" };
  const needle = phrase(quote);
  let pageNumber: number | undefined;
  for (const page of pages) {
    const text = phrase(page.textContent);
    for (let start = text.indexOf(needle); start >= 0; start = text.indexOf(needle, start + 1)) {
      const end = start + needle.length;
      if (
        (WORD_EDGE.test(needle.charAt(0)) && WORD_EDGE.test(text.charAt(start - 1))) ||
        (WORD_EDGE.test(needle.charAt(needle.length - 1)) && WORD_EDGE.test(text.charAt(end)))
      )
        continue;
      if (pageNumber !== undefined) return { kind: "ambiguous" };
      pageNumber = page.pageNumber;
    }
  }
  return pageNumber === undefined ? { kind: "not-found" } : { kind: "unique", pageNumber };
}
