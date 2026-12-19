import { expect, it } from "vitest";
import { eligibleAnnotationQuote, exactQuoteCandidate } from "./quote-candidates";
import { pageStrokeWidth, projectPageRect } from "./page-annotation-geometry";

const quote = "Always isolate the track before changing the signal";
const pages = (texts: readonly string[]) =>
  texts.map((textContent, i) => ({ pageNumber: i + 1, textContent }));

it("finds a reviewed destination only after a unique full phrase in the fully indexed PDF", () => {
  expect(
    exactQuoteCandidate(
      quote,
      pages(["New introduction", "Always isolate the track\nbefore changing the signal."]),
      2,
    ),
  ).toEqual({ kind: "unique", pageNumber: 2 });
  expect(exactQuoteCandidate(quote, pages([quote, quote]), 2)).toEqual({ kind: "ambiguous" });
  expect(exactQuoteCandidate(quote, pages([`${quote}. ${quote}.`]), 1)).toEqual({
    kind: "ambiguous",
  });
  expect(exactQuoteCandidate(quote, pages([`${quote}s`]), 1)).toEqual({ kind: "not-found" });
});

it("declines incomplete, short or broad scans rather than inferring a match", () => {
  expect(eligibleAnnotationQuote("Week 4 results")).toBe(false);
  expect(exactQuoteCandidate(quote, pages([quote]), 2)).toEqual({ kind: "unavailable" });
  expect(
    exactQuoteCandidate(
      quote,
      [
        { pageNumber: 2, textContent: quote },
        { pageNumber: 1, textContent: "A" },
      ],
      2,
    ),
  ).toEqual({ kind: "unavailable" });
  expect(exactQuoteCandidate(quote, pages([`${"x".repeat(360000)} ${quote}`]), 1)).toEqual({
    kind: "unavailable",
  });
  expect(exactQuoteCandidate(quote, pages(Array.from({ length: 41 }, () => quote)), 41)).toEqual({
    kind: "unavailable",
  });
});

it("uses the same clipped normalized rectangle on desktop and pixel canvas", () => {
  const source = { x: 0.75, y: 0.5, w: 0.5, h: 0.25 };
  expect(projectPageRect(source, 1, 1)).toEqual({ x: 0.75, y: 0.5, w: 0.25, h: 0.25 });
  expect(projectPageRect(source, 800, 1000)).toEqual({ x: 600, y: 500, w: 200, h: 250 });
  expect(projectPageRect({ x: 1, y: 0, w: 0.25, h: 0.25 }, 800, 1000)).toBeNull();
  expect(pageStrokeWidth(0.004, 500)).toBe(2);
  expect(pageStrokeWidth(0.001, 500)).toBe(1);
});
