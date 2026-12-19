import type { NormalizedRect } from "@hayzen/contracts";

/** Project a page-relative highlight onto either an SVG unit viewport or a canvas in pixels. */
export function projectPageRect(
  rect: NormalizedRect,
  width: number,
  height: number,
): NormalizedRect | null {
  if (
    ![rect.x, rect.y, rect.w, rect.h, width, height].every(Number.isFinite) ||
    width <= 0 ||
    height <= 0
  )
    return null;
  const x = Math.max(0, rect.x);
  const y = Math.max(0, rect.y);
  const right = Math.min(1, rect.x + rect.w);
  const bottom = Math.min(1, rect.y + rect.h);
  if (right <= x || bottom <= y) return null;
  return { x: x * width, y: y * height, w: (right - x) * width, h: (bottom - y) * height };
}

/** Stroke width is measured against displayed page width, never zoomed SVG user units. */
export function pageStrokeWidth(fraction: number, pageWidth: number): number {
  return Math.max(1, fraction * Math.max(pageWidth, 1));
}
