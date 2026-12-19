import type {
  ChatContextItem,
  Course,
  CourseMaterial,
  MaterialAnnotation,
  NormalizedRect,
} from "@hayzen/contracts";
import { CONTEXT_EXCERPT_MAX_CHARS } from "@hayzen/contracts/protocol";
import type { PDFPageProxy } from "pdfjs-dist";
import { drawAnnotations } from "~/ipad/ink";
import type { PdfTextRun } from "~/pdf/pdfjs";

export type LassoPoint = readonly [number, number];

/** Small enough for a vision model and the socket, sharp enough to read handwriting. */
const IMAGE_MAX_SIDE = 1100;
/** A tiny lasso can't make PDF.js rasterize a page wider than this many times its PDF width. */
const MAX_PDF_SCALE = 8;
const RENDER_TIMEOUT_MS = 5000;
const LASSO_PAD = 0.006;
/** Don't silently shorten a student's selected text. */
export const MAX_SELECTION_CHARS = CONTEXT_EXCERPT_MAX_CHARS;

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
  x0 = Math.max(0, x0 - LASSO_PAD);
  y0 = Math.max(0, y0 - LASSO_PAD);
  return {
    x: x0,
    y: y0,
    w: Math.max(0, Math.min(1, x1 + LASSO_PAD) - x0),
    h: Math.max(0, Math.min(1, y1 + LASSO_PAD) - y0),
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
    .slice(0, MAX_SELECTION_CHARS);
}

/**
 * A JPEG of what the student circled: the page underneath (a PDF page rendered straight into the
 * crop, so it stays sharp at any zoom, or an image, else white paper) with their visible ink on
 * top. Pixels outside the lasso are painted white.
 */
export async function renderLassoImage({
  page,
  annotations,
  polygon,
  aspect,
}: {
  readonly page: PDFPageProxy | HTMLImageElement | null;
  readonly annotations: ReadonlyArray<MaterialAnnotation>;
  readonly polygon: ReadonlyArray<LassoPoint>;
  /** Page height / width. */
  readonly aspect: number;
}): Promise<string | undefined> {
  if (
    !Number.isFinite(aspect) ||
    aspect <= 0 ||
    polygon.some(([x, y]) => !(x >= 0 && x <= 1 && y >= 0 && y <= 1)) ||
    !isLassoSelection(polygon, aspect)
  )
    return undefined;
  const box = lassoBounds(polygon);
  const boxW = Math.max(box.w, 0.001);
  const boxH = Math.max(box.h * aspect, 0.001);
  const image = page instanceof HTMLImageElement ? page : null;
  const pdf = page instanceof HTMLImageElement ? null : page;
  const pdfWidth = pdf?.getViewport({ scale: 1 }).width ?? Infinity;
  // The whole page at this scale, shifted so the box lands at the origin.
  const pageW = Math.min(IMAGE_MAX_SIDE / Math.max(boxW, boxH), pdfWidth * MAX_PDF_SCALE);
  const pageH = pageW * aspect;
  const outW = Math.max(1, Math.round(boxW * pageW));
  const outH = Math.max(1, Math.round(boxH * pageW));
  const canvas = document.createElement("canvas");
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext("2d");
  if (!ctx) return undefined;
  const paper = () => {
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, outW, outH);
  };
  paper();
  if (image) {
    try {
      ctx.drawImage(image, -box.x * pageW, -box.y * pageH, pageW, pageH);
    } catch {
      // An image that isn't ready yet: the ink alone still says what was circled.
    }
  }
  if (pdf) {
    const task = pdf.render({
      canvas,
      viewport: pdf.getViewport({ scale: pageW / pdfWidth }),
      transform: [1, 0, 0, 1, -box.x * pageW, -box.y * pageH],
    });
    const timer = setTimeout(() => task.cancel(), RENDER_TIMEOUT_MS);
    try {
      await task.promise;
    } catch {
      // A slow or broken page: the ink alone still says what was circled.
      paper();
    } finally {
      clearTimeout(timer);
    }
  }
  ctx.save();
  ctx.translate(-box.x * pageW, -box.y * pageH);
  drawAnnotations(ctx, annotations, pageW, pageH);
  ctx.beginPath();
  for (const [x, y] of polygon) ctx.lineTo(x * pageW, y * pageH);
  ctx.fill("evenodd");
  ctx.restore();
  ctx.globalCompositeOperation = "destination-over";
  paper();
  try {
    return canvas.toDataURL("image/jpeg", 0.85);
  } catch {
    return undefined;
  }
}

/** Selected text or a lasso: where it is, the words in it, and its optional picture. */
export function selectionContextItem({
  material,
  course,
  pageNumber,
  text,
  image,
}: {
  readonly material: Pick<CourseMaterial, "id" | "title">;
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
