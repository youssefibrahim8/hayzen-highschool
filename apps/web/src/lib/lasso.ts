import type {
  ChatContextItem,
  Course,
  CourseMaterial,
  MaterialAnnotation,
  NormalizedRect,
} from "@hayzen/contracts";
import { drawAnnotations } from "~/ipad/ink";
import type { PdfTextRun } from "~/pdf/pdfjs";

export type LassoPoint = readonly [number, number];

/** Small enough for a vision model and the socket, sharp enough to read handwriting. */
const IMAGE_MAX_SIDE = 1100;

/** The lasso's bounding box on the page, padded a hair so strokes on the edge stay in. */
export function lassoBounds(points: ReadonlyArray<LassoPoint>): NormalizedRect {
  let x0 = 1;
  let y0 = 1;
  let x1 = 0;
  let y1 = 0;
  for (const [x, y] of points) {
    x0 = Math.min(x0, x);
    y0 = Math.min(y0, y);
    x1 = Math.max(x1, x);
    y1 = Math.max(y1, y);
  }
  const pad = 0.006;
  x0 = Math.max(0, x0 - pad);
  y0 = Math.max(0, y0 - pad);
  return {
    x: x0,
    y: y0,
    w: Math.max(0, Math.min(1, x1 + pad) - x0),
    h: Math.max(0, Math.min(1, y1 + pad) - y0),
  };
}

/** A real selection, not a tap or a stray flick. */
export function isLassoSelection(points: ReadonlyArray<LassoPoint>, aspect: number): boolean {
  const box = lassoBounds(points);
  return points.length >= 4 && box.w > 0.03 && box.h * aspect > 0.03;
}

export function pointInPolygon([x, y]: LassoPoint, polygon: ReadonlyArray<LassoPoint>): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, yi] = polygon[i]!;
    const [xj, yj] = polygon[j]!;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi || Number.EPSILON) + xi)
      inside = !inside;
  }
  return inside;
}

/** The printed words whose middle falls inside the lasso, in reading order. */
export function textInLasso(
  runs: ReadonlyArray<PdfTextRun>,
  polygon: ReadonlyArray<LassoPoint>,
): string {
  return runs
    .filter((r) => pointInPolygon([r.x + r.w / 2, r.y + r.h / 2], polygon))
    .map((r) => r.text)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 1000);
}

/**
 * A JPEG of the lassoed box: the page underneath (a rendered PDF canvas or an image, else white
 * paper) with the ink drawn on top, so a vision model sees exactly what the student circled.
 */
export function renderLassoImage({
  source,
  annotations,
  box,
  aspect,
}: {
  readonly source: CanvasImageSource | null;
  readonly annotations: ReadonlyArray<MaterialAnnotation>;
  readonly box: NormalizedRect;
  /** Page height / width. */
  readonly aspect: number;
}): string | undefined {
  const boxW = Math.max(box.w, 0.001);
  const boxH = Math.max(box.h * aspect, 0.001);
  const scale = IMAGE_MAX_SIDE / Math.max(boxW, boxH);
  const outW = Math.max(1, Math.round(boxW * scale));
  const outH = Math.max(1, Math.round(boxH * scale));
  const canvas = document.createElement("canvas");
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext("2d");
  if (!ctx) return undefined;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, outW, outH);
  // The whole page at this scale, shifted so the box lands at the origin.
  const pageW = outW / boxW;
  const pageH = pageW * aspect;
  if (source) {
    try {
      ctx.drawImage(source, -box.x * pageW, -box.y * pageH, pageW, pageH);
    } catch {
      // An image that isn't ready yet: the ink alone still says what was circled.
    }
  }
  ctx.save();
  ctx.translate(-box.x * pageW, -box.y * pageH);
  drawAnnotations(ctx, annotations, pageW, pageH);
  ctx.restore();
  try {
    return canvas.toDataURL("image/jpeg", 0.85);
  } catch {
    return undefined;
  }
}

/** The lasso as something to ask Hayzen about: where it is, the words in it, and its picture. */
export function selectionContextItem({
  material,
  course,
  pageNumber,
  text,
  image,
}: {
  readonly material: CourseMaterial;
  readonly course?: Pick<Course, "id" | "code"> | undefined;
  readonly pageNumber: number;
  readonly text: string;
  readonly image: string | undefined;
}): ChatContextItem {
  return {
    kind: "selection",
    id: `sel_${material.id}_${pageNumber}_${Date.now().toString(36)}`,
    label: material.title.slice(0, 200),
    materialId: material.id,
    pageNumber,
    ...(course ? { courseId: course.id, courseCode: course.code } : {}),
    ...(text ? { excerpt: text } : {}),
    ...(image ? { image } : {}),
  };
}
