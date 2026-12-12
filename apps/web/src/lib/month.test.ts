import { describe, expect, it } from "vitest";
import { monthStart, monthWeeks } from "./month";

describe("monthStart", () => {
  it("steps across year boundaries", () => {
    expect(monthStart("2026-12-10")).toBe("2026-12-01");
    expect(monthStart("2026-12-10", 1)).toBe("2027-01-01");
    expect(monthStart("2026-01-31", -1)).toBe("2025-12-01");
  });
});

describe("monthWeeks", () => {
  it("covers the month in Monday-first weeks", () => {
    const weeks = monthWeeks("2026-12-01");
    expect(weeks[0]![0]).toBe("2026-11-30");
    expect(weeks.at(-1)!.at(-1)).toBe("2027-01-03");
    expect(weeks).toHaveLength(5);
    expect(weeks.every((w) => w.length === 7)).toBe(true);
  });

  it("starts on the 1st when the month begins on a Monday", () => {
    expect(monthWeeks("2026-06-01")[0]![0]).toBe("2026-06-01");
  });
});
