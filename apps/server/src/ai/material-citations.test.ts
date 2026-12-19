import { describe, expect, it } from "vitest";
import { validateMaterialCitations } from "./material-citations.js";

describe("material page citations", () => {
  it("preserves exact pages in this turn and never links an unseen page", () => {
    const result = validateMaterialCitations(
      "Read [M:week-2:p2]. Compare [M:week-2:p99]. [S:source_1]",
      new Set(["week-2:2"]),
    );
    expect(result).toEqual({
      content: "Read [M:week-2:p2]. Compare (page reference not verified). [S:source_1]",
      hasUnverified: true,
    });
  });

  it("keeps only annotations returned this turn", () => {
    expect(
      validateMaterialCitations(
        "[A:ann_1] [A:ann_2] [M:w:p1]",
        new Set(["w:1"]),
        new Set(["ann_1"]),
      ),
    ).toEqual({
      content: "[A:ann_1] (annotation reference not verified) [M:w:p1]",
      hasUnverified: true,
    });
  });

  it("leaves normal prose and grounded page references unchanged", () => {
    const content = "From the handout [M:week-2:p1].";
    expect(validateMaterialCitations(content, new Set(["week-2:1"]))).toEqual({
      content,
      hasUnverified: false,
    });
  });
});
