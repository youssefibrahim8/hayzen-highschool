import type {
  AnnotationColor,
  AnnotationTag,
  InkStroke,
  MaterialAnnotation,
} from "@hayzen/contracts";

import { pageStrokeWidth, projectPageRect } from "../lib/page-annotation-geometry";

/** Pen inks: dark enough to read on white paper in any lighting. */
export const PEN_COLORS = ["#1f2328", "#1d4ed8", "#c2410c", "#15803d", "#7e22ce"] as const;

/** Stroke widths as a fraction of page width (a Letter page at ~820px: about 1.3, 2.1 and 3.3px). */
export const PEN_WIDTHS = [0.0016, 0.0026, 0.004] as const;
export const HIGHLIGHTER_WIDTH = 0.016;

/**
 * Highlighter colours keep Hayzen's meaning, so a yellow swipe on the iPad shows up as a "Key" note
 * on the desktop and in what the AI reads.
 */
export const HIGHLIGHTERS: ReadonlyArray<{
  readonly color: AnnotationColor;
  readonly tag: AnnotationTag;
  readonly ink: string;
  readonly label: string;
}> = [
  { color: "yellow", tag: "key", ink: "#facc1580", label: "Key" },
  { color: "green", tag: "formula", ink: "#4ade8070", label: "Formula" },
  { color: "blue", tag: "exam", ink: "#60a5fa70", label: "Exam" },
  { color: "red", tag: "confused", ink: "#f472b670", label: "Confused" },
];

export type Point = readonly [number, number];

function tracePath(
  ctx: CanvasRenderingContext2D,
  points: ReadonlyArray<Point>,
  w: number,
  h: number,
): void {
  const first = points[0];
  if (!first) return;
  ctx.beginPath();
  ctx.moveTo(first[0] * w, first[1] * h);
  if (points.length === 1) {
    ctx.lineTo(first[0] * w + 0.01, first[1] * h);
    return;
  }
  // Quadratic curves through segment midpoints: smooth handwriting from a sparse point list.
  for (let i = 1; i < points.length - 1; i++) {
    const [x1, y1] = points[i]!;
    const [x2, y2] = points[i + 1]!;
    ctx.quadraticCurveTo(x1 * w, y1 * h, ((x1 + x2) / 2) * w, ((y1 + y2) / 2) * h);
  }
  const last = points[points.length - 1]!;
  ctx.lineTo(last[0] * w, last[1] * h);
}

export function drawStroke(
  ctx: CanvasRenderingContext2D,
  stroke: Pick<InkStroke, "color" | "width" | "points">,
  highlighter: boolean,
  w: number,
  h: number,
): void {
  ctx.save();
  ctx.lineCap = highlighter ? "butt" : "round";
  ctx.lineJoin = "round";
  ctx.strokeStyle = stroke.color;
  ctx.lineWidth = pageStrokeWidth(stroke.width, w);
  // Multiply keeps the printed text under a highlighter crisp instead of washed out.
  if (highlighter) ctx.globalCompositeOperation = "multiply";
  tracePath(ctx, stroke.points, w, h);
  ctx.stroke();
  ctx.restore();
}

export function drawAnnotations(
  ctx: CanvasRenderingContext2D,
  annotations: ReadonlyArray<MaterialAnnotation>,
  w: number,
  h: number,
): void {
  // Highlighters go under pen ink, the way they would on paper.
  for (const pass of [true, false]) {
    for (const a of annotations) {
      if ((a.kind === "highlight") !== pass) continue;
      for (const s of a.strokes) drawStroke(ctx, s, pass, w, h);
      if (pass && a.strokes.length === 0) {
        for (const rect of a.rects) {
          const r = projectPageRect(rect, w, h);
          if (!r) continue;
          ctx.save();
          ctx.globalCompositeOperation = "multiply";
          ctx.fillStyle = HIGHLIGHTERS.find((x) => x.color === a.color)?.ink ?? "#facc1580";
          ctx.fillRect(r.x, r.y, r.w, r.h);
          ctx.restore();
        }
      }
    }
  }
}

function segmentDistance(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const len = dx * dx + dy * dy;
  const t = len === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/** True when the eraser at `p` (page-normalized, `aspect` = height / width) touches the annotation. */
export function eraserHits(
  a: MaterialAnnotation,
  p: Point,
  radius: number,
  aspect: number,
): boolean {
  // Measure in width units so the eraser is round on a tall page.
  const py = p[1] * aspect;
  for (const s of a.strokes) {
    const reach = radius + s.width / 2;
    const pts = s.points;
    for (let i = 0; i < pts.length; i++) {
      const a0 = pts[i]!;
      const b0 = pts[Math.min(i + 1, pts.length - 1)]!;
      if (segmentDistance(p[0], py, a0[0], a0[1] * aspect, b0[0], b0[1] * aspect) <= reach)
        return true;
    }
  }
  for (const r of a.rects) {
    if (p[0] >= r.x && p[0] <= r.x + r.w && p[1] >= r.y && p[1] <= r.y + r.h) return true;
  }
  return false;
}
