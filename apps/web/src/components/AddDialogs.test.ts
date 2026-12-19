import type { CategoryId, GradeCategory } from "@hayzen/contracts";
import { describe, expect, it } from "vitest";
import { describeCategoryShare } from "./AddDialogs";

describe("describeCategoryShare", () => {
  it("matches equal-split drop-lowest effective weight", () => {
    const cat: GradeCategory = {
      id: "cat_assign" as CategoryId,
      name: "Assignments",
      weight: 30,
      dropLowest: 1,
      itemWeighting: "equal",
    };
    expect(describeCategoryShare(cat, 5)).toBe(
      "Counts 7.5% (30% split equally across 4 counted items, lowest dropped).",
    );
    expect(describeCategoryShare(cat, 4)).toBe(
      "Counts 10% (30% split equally across 3 counted items, lowest dropped).",
    );
  });

  it("handles single-item and multi-drop equal categories", () => {
    const finalCat: GradeCategory = {
      id: "cat_final" as CategoryId,
      name: "Final Exam",
      weight: 30,
      dropLowest: 0,
      itemWeighting: "equal",
    };
    expect(describeCategoryShare(finalCat, 1)).toBe("Counts 30% (Final Exam is 30% of course).");

    const quizCat: GradeCategory = {
      id: "cat_quiz" as CategoryId,
      name: "Quizzes",
      weight: 10,
      dropLowest: 2,
      itemWeighting: "equal",
    };
    expect(describeCategoryShare(quizCat, 6)).toBe(
      "Counts 2.5% (10% split equally across 4 counted items, lowest 2 dropped).",
    );
    expect(describeCategoryShare(quizCat, 1)).toBe("Counts 10% (Quizzes is 10% of course).");
    expect(describeCategoryShare(quizCat, 2)).toBe(
      "Counts 10% (10% split equally across 1 counted item, lowest dropped).",
    );
  });

  it("explains weighted-item categories without inventing a flat weight", () => {
    const labCat: GradeCategory = {
      id: "cat_labs" as CategoryId,
      name: "Labs",
      weight: 15,
      dropLowest: 0,
      itemWeighting: "weighted",
    };
    expect(describeCategoryShare(labCat, 4)).toBe("Weighted inside Labs (15% of course).");
  });
});
