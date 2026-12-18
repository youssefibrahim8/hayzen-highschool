import { describe, expect, it } from "vitest";
import { overlapColumns } from "./CalendarGrids";

describe("overlapColumns", () => {
  it("gives overlapping blocks their own columns and leaves lone blocks full width", () => {
    const slots = overlapColumns([
      { key: "lec", start: 13 * 60 + 5, end: 14 * 60 + 25 },
      { key: "exam", start: 14 * 60, end: 17 * 60 },
      { key: "lab", start: 18 * 60, end: 20 * 60 },
    ]);
    expect(slots.get("lec")).toEqual({ col: 0, cols: 2 });
    expect(slots.get("exam")).toEqual({ col: 1, cols: 2 });
    expect(slots.get("lab")).toEqual({ col: 0, cols: 1 });
  });

  it("reuses a freed column inside one cluster", () => {
    const slots = overlapColumns([
      { key: "a", start: 600, end: 720 },
      { key: "b", start: 630, end: 660 },
      { key: "c", start: 670, end: 700 },
    ]);
    expect(slots.get("a")).toEqual({ col: 0, cols: 2 });
    expect(slots.get("b")).toEqual({ col: 1, cols: 2 });
    expect(slots.get("c")).toEqual({ col: 1, cols: 2 });
  });

  it("separates blocks that start at the same time", () => {
    const slots = overlapColumns([
      { key: "x", start: 540, end: 600 },
      { key: "y", start: 540, end: 600 },
    ]);
    expect(new Set([slots.get("x")!.col, slots.get("y")!.col])).toEqual(new Set([0, 1]));
  });
});
