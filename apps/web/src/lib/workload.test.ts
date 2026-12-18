import type { WorkloadWeekBucket } from "@hayzen/core";
import { describe, expect, it } from "vitest";
import { workloadNote } from "./workload";

const range = (a: string, b: string) => `${a}–${b}`;
function week(
  level: WorkloadWeekBucket["level"],
  due: number,
  exams: number,
  weight: number,
  start = "2026-12-17",
): WorkloadWeekBucket {
  const items = [
    ...Array.from({ length: due }, () => ({
      kind: "assessment" as const,
      courseCode: "X",
      title: "t",
      date: start,
      weight: null,
    })),
    ...Array.from({ length: exams }, () => ({
      kind: "exam" as const,
      courseCode: "X",
      title: "t",
      date: start,
      weight: null,
    })),
  ];
  return {
    weekStart: start,
    weekEnd: "2026-12-23",
    deliverableCount: due,
    examCount: exams,
    totalWeight: weight,
    level,
    items,
  };
}

describe("workloadNote", () => {
  it("stays quiet when no week is heavy", () => {
    expect(workloadNote([week("light", 1, 0, 5), week("moderate", 2, 0, 10)], range)).toBeNull();
  });

  it("says what the next seven days hold", () => {
    expect(workloadNote([week("crunch", 5, 0, 80)], range)).toEqual({
      level: "crunch",
      now: "Next 7 days: 5 deadlines, worth 80% of your grades.",
      later: null,
    });
  });

  it("names the heaviest later week", () => {
    const note = workloadNote(
      [
        week("light", 0, 0, 0),
        week("heavy", 1, 1, 20, "2026-12-17"),
        week("crunch", 1, 2, 15, "2026-12-24"),
      ],
      range,
    );
    expect(note).toEqual({
      level: "light",
      now: "Next 7 days: nothing due.",
      later: "Crunch 2026-12-24–2026-12-23: 1 deadline and 2 exams, worth 15% of your grades.",
    });
  });
});
