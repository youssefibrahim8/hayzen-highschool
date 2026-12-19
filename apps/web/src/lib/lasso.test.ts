import type { CourseId, MaterialId } from "@hayzen/contracts";
import { CONTEXT_EXCERPT_MAX_CHARS } from "@hayzen/contracts/protocol";
import { describe, expect, it } from "vitest";
import {
  isLassoSelection,
  lassoBounds,
  MAX_SELECTION_CHARS,
  pointInPolygon,
  renderLassoImage,
  selectionContextItem,
  textInLasso,
  type LassoPoint,
} from "./lasso";
import { contextItemKey, courseContextItem } from "./studyContext";

const square: LassoPoint[] = [
  [0.1, 0.1],
  [0.5, 0.1],
  [0.5, 0.5],
  [0.1, 0.5],
];

describe("course and passage handoff to Ask", () => {
  const course = { id: "course_fall" as CourseId, code: "CSC201", name: "Digital systems" };
  const material = { id: "lecture4" as MaterialId, title: "Sequential circuits" };

  it("uses the course's identity, even if another section has the same code", () => {
    const item = courseContextItem(course);
    const other = courseContextItem({ ...course, id: "course_winter" as CourseId });
    expect(item).toMatchObject({
      kind: "course",
      id: course.id,
      courseId: course.id,
      courseCode: course.code,
    });
    expect(contextItemKey(item)).not.toBe(contextItemKey(other));
  });

  it("preserves a text-only passage separately from the page already attached", () => {
    const text = "Output depends on the current state and input.";
    const item = selectionContextItem({ material, course, pageNumber: 7, text, image: undefined });
    expect(item).toMatchObject({
      kind: "selection",
      materialId: material.id,
      courseId: course.id,
      pageNumber: 7,
      excerpt: text,
    });
    expect(item).not.toHaveProperty("image");
    expect(contextItemKey(item)).not.toBe(
      contextItemKey({ kind: "material_page", id: material.id, pageNumber: 7 }),
    );
    expect(MAX_SELECTION_CHARS).toBe(CONTEXT_EXCERPT_MAX_CHARS);
  });
});

describe("lasso selection", () => {
  it("finds points inside a freehand loop", () => {
    expect(pointInPolygon([0.3, 0.3], square)).toBe(true);
    expect(pointInPolygon([0.6, 0.3], square)).toBe(false);
    expect(pointInPolygon([0.3, 0.05], square)).toBe(false);
  });

  it("picks the printed words whose middle is inside, in reading order", () => {
    const runs = [
      { text: "Mealy", x: 0.12, y: 0.2, w: 0.1, h: 0.02 },
      { text: "machines", x: 0.24, y: 0.2, w: 0.15, h: 0.02 },
      { text: "outside", x: 0.6, y: 0.2, w: 0.1, h: 0.02 },
      { text: "  output\n depends ", x: 0.12, y: 0.4, w: 0.3, h: 0.02 },
    ];
    expect(textInLasso(runs, square)).toBe("Mealy machines output depends");
  });

  it("rejects invalid crop geometry before accessing a page", async () => {
    for (const point of [
      [-0.1, 0.2],
      [0.9, 1.01],
      [NaN, 0.4],
    ] as const) {
      expect(
        await renderLassoImage({
          page: null,
          annotations: [],
          polygon: [...square, point],
          aspect: 1,
        }),
      ).toBeUndefined();
    }
    expect(
      await renderLassoImage({ page: null, annotations: [], polygon: square, aspect: NaN }),
    ).toBeUndefined();
  });

  it("pads the box and ignores taps and flicks", () => {
    const box = lassoBounds(square);
    expect(box.x).toBeCloseTo(0.094);
    expect(box.w).toBeCloseTo(0.412);
    expect(isLassoSelection(square, 1.3)).toBe(true);
    expect(
      isLassoSelection(
        [
          [0.2, 0.2],
          [0.21, 0.2],
          [0.21, 0.21],
          [0.2, 0.21],
        ],
        1.3,
      ),
    ).toBe(false);
    expect(isLassoSelection(square.slice(0, 2), 1.3)).toBe(false);
  });
});
