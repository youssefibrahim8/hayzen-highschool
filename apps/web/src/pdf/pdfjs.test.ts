import type { PDFPageProxy } from "pdfjs-dist";
import { describe, expect, it } from "vitest";
import { pageTextRuns } from "./pdfjs";

/** A US Letter page with one 100×12pt run at (72, 700), viewed upright or turned 90°. */
function letterPage(rotation: 0 | 90): PDFPageProxy {
  const W = 612;
  const H = 792;
  const viewport =
    rotation === 0
      ? { width: W, height: H, convertToViewportPoint: (x: number, y: number) => [x, H - y] }
      : { width: H, height: W, convertToViewportPoint: (x: number, y: number) => [y, x] };
  return {
    getViewport: () => viewport,
    getTextContent: async () => ({ items: [{ str: "Mealy", transform: [12, 0, 0, 12, 72, 700], width: 100, height: 12 }] }),
  } as unknown as PDFPageProxy;
}

describe("pageTextRuns", () => {
  it("boxes a run where it's drawn on an upright page", async () => {
    const [run] = await pageTextRuns(letterPage(0));
    expect(run!.x).toBeCloseTo(72 / 612);
    expect(run!.y).toBeCloseTo((792 - 712) / 792);
    expect(run!.w).toBeCloseTo(100 / 612);
    expect(run!.h).toBeCloseTo(12 / 792);
  });

  it("turns the box with a rotated page instead of laying it sideways", async () => {
    const [run] = await pageTextRuns(letterPage(90));
    // The run now runs down the page: narrow and tall.
    expect(run!.x).toBeCloseTo(700 / 792);
    expect(run!.y).toBeCloseTo(72 / 612);
    expect(run!.w).toBeCloseTo(12 / 792);
    expect(run!.h).toBeCloseTo(100 / 612);
  });
});
