import { describe, expect, it } from "vitest";
import {
  isLassoSelection,
  lassoBounds,
  pointInPolygon,
  textInLasso,
  type LassoPoint,
} from "./lasso";

const square: LassoPoint[] = [
  [0.1, 0.1],
  [0.5, 0.1],
  [0.5, 0.5],
  [0.1, 0.5],
];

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
