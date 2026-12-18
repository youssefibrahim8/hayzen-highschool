import type { InkStroke, NormalizedRect } from "@hayzen/contracts";

export type InkPoint = readonly [number, number];

function clamp01(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(1, n));
}

function round4(n: number): number {
  return Math.round(n * 10_000) / 10_000;
}

/**
 * Ramer-Douglas-Peucker polyline simplification in normalized [0..1] page coordinates.
 * Cuts 120Hz Apple Pencil point counts by ~60-80% with zero visible loss so live WS sync
 * and SQLite annotation_ops stay tiny and fast.
 */
export function simplifyInkPoints(
  points: ReadonlyArray<InkPoint>,
  epsilon = 0.0012,
): Array<[number, number]> {
  const finitePoints = points.filter(([x, y]) => Number.isFinite(x) && Number.isFinite(y));
  if (finitePoints.length <= 2) {
    return finitePoints.map(([x, y]) => [round4(clamp01(x)), round4(clamp01(y))]);
  }

  // Iterative Ramer-Douglas-Peucker to avoid call-stack overflow on long monotonic strokes.
  // Coordinates are normalized [0..1], so comparing squared distances is overflow-free and avoids Math.hypot in the hot loop.
  const epsilonSq = epsilon * epsilon;
  const keepFlags = new Uint8Array(finitePoints.length);
  keepFlags[0] = 1;
  keepFlags[finitePoints.length - 1] = 1;
  const stack: Array<[number, number]> = [[0, finitePoints.length - 1]];

  while (stack.length > 0) {
    const [start, end] = stack.pop()!;
    let maxDistSq = -1;
    let index = -1;
    const a = finitePoints[start]!;
    const b = finitePoints[end]!;
    const ax = a[0];
    const ay = a[1];
    const dx = b[0] - ax;
    const dy = b[1] - ay;
    const lenSq = dx * dx + dy * dy;
    const invLenSq = lenSq > 0 ? 1 / lenSq : 0;
    for (let i = start + 1; i < end; i++) {
      const pt = finitePoints[i]!;
      const px = pt[0] - ax;
      const py = pt[1] - ay;
      let distSq: number;
      if (lenSq === 0) {
        distSq = px * px + py * py;
      } else {
        const rawT = (px * dx + py * dy) * invLenSq;
        const t = rawT < 0 ? 0 : rawT > 1 ? 1 : rawT;
        const rx = px - t * dx;
        const ry = py - t * dy;
        distSq = rx * rx + ry * ry;
      }
      if (distSq > maxDistSq) {
        maxDistSq = distSq;
        index = i;
      }
    }
    if (maxDistSq > epsilonSq && index !== -1) {
      keepFlags[index] = 1;
      if (index - start > 1) stack.push([start, index]);
      if (end - index > 1) stack.push([index, end]);
    }
  }

  const out: Array<[number, number]> = [];
  for (let i = 0; i < finitePoints.length; i++) {
    if (keepFlags[i]) {
      const [x, y] = finitePoints[i]!;
      out.push([round4(clamp01(x)), round4(clamp01(y))]);
    }
  }
  return out;
}

/** Converts normalized [0..1] stroke points into a smooth quadratic-midpoint SVG path in viewBox (0..1000). */
export function inkStrokeToSvgPath(stroke: Pick<InkStroke, "points">, scale = 1000): string {
  const pts = stroke.points;
  if (pts.length === 0) return "";
  const sx = (x: number) => Math.round(x * scale * 10) / 10;
  const sy = (y: number) => Math.round(y * scale * 10) / 10;
  if (pts.length === 1) {
    const [x, y] = pts[0]!;
    return `M ${sx(x)} ${sy(y)} L ${sx(x)} ${sy(y)}`;
  }
  if (pts.length === 2) {
    const [x0, y0] = pts[0]!;
    const [x1, y1] = pts[1]!;
    return `M ${sx(x0)} ${sy(y0)} L ${sx(x1)} ${sy(y1)}`;
  }

  const parts: string[] = [`M ${sx(pts[0]![0])} ${sy(pts[0]![1])}`];
  for (let i = 1; i < pts.length - 1; i++) {
    const [x1, y1] = pts[i]!;
    const [x2, y2] = pts[i + 1]!;
    const midX = (x1 + x2) / 2;
    const midY = (y1 + y2) / 2;
    parts.push(`Q ${sx(x1)} ${sy(y1)} ${sx(midX)} ${sy(midY)}`);
  }
  const last = pts[pts.length - 1]!;
  parts.push(`L ${sx(last[0])} ${sy(last[1])}`);
  return parts.join(" ");
}

/** Computes the normalized [0..1] bounding rectangle of one or more strokes (with optional padding). */
export function inkStrokesBounds(
  strokes: ReadonlyArray<Pick<InkStroke, "points">>,
  padding = 0.008,
): NormalizedRect | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let count = 0;
  for (const s of strokes) {
    for (const [x, y] of s.points) {
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      count += 1;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
  }
  if (count === 0) return null;
  const pad = Number.isFinite(padding) && padding >= 0 ? padding : 0;
  const rawX = clamp01(minX - pad);
  const rawY = clamp01(minY - pad);
  const right = clamp01(maxX + pad);
  const bottom = clamp01(maxY + pad);
  const w = Math.min(1, Math.max(0.005, right - rawX));
  const h = Math.min(1, Math.max(0.005, bottom - rawY));
  const x = Math.min(rawX, 1 - w);
  const y = Math.min(rawY, 1 - h);
  return {
    x: round4(x),
    y: round4(y),
    w: round4(w),
    h: round4(h),
  };
}

/** Returns true if two normalized rectangles overlap (used for Apple Pencil lasso selection & eraser hit-testing). */
export function rectsOverlap(a: NormalizedRect, b: NormalizedRect): boolean {
  return a.x <= b.x + b.w && a.x + a.w >= b.x && a.y <= b.y + b.h && a.y + a.h >= b.y;
}
