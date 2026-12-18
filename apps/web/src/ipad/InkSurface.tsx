import type { MaterialAnnotation } from "@hayzen/contracts";
import { simplifyInkPoints } from "@hayzen/core";
import { useEffect, useRef, type PointerEvent as ReactPointerEvent } from "react";
import {
  drawAnnotations,
  drawStroke,
  HIGHLIGHTER_WIDTH,
  HIGHLIGHTERS,
  PEN_COLORS,
  PEN_WIDTHS,
  type Point,
} from "./ink";
import { isPalmContact, pen } from "./palm";

export type Tool =
  | { readonly kind: "pen"; readonly color: string; readonly width: number }
  | { readonly kind: "highlighter"; readonly index: number }
  | { readonly kind: "eraser" }
  | { readonly kind: "lasso" };

export const DEFAULT_TOOL: Tool = { kind: "pen", color: PEN_COLORS[0], width: PEN_WIDTHS[1] };

export interface FinishedStroke {
  readonly tool: Tool;
  readonly points: Array<[number, number]>;
}

/** Ink canvases stay under iOS's per-canvas limit even on a zoomed 12.9" page. */
const MAX_INK_PIXELS = 8_000_000;

function sizeCanvas(canvas: HTMLCanvasElement, width: number, height: number): number {
  const dpr = Math.min(
    window.devicePixelRatio || 1,
    Math.sqrt(MAX_INK_PIXELS / Math.max(1, width * height)),
  );
  const w = Math.max(1, Math.round(width * dpr));
  const h = Math.max(1, Math.round(height * dpr));
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  return dpr;
}

function strokeStyle(tool: Tool): { color: string; width: number; highlighter: boolean } {
  if (tool.kind === "highlighter")
    return {
      color: HIGHLIGHTERS[tool.index]?.ink ?? HIGHLIGHTERS[0]!.ink,
      width: HIGHLIGHTER_WIDTH,
      highlighter: true,
    };
  if (tool.kind === "pen") return { color: tool.color, width: tool.width, highlighter: false };
  return { color: "#64748b", width: 0.0016, highlighter: false };
}

/**
 * The writing layer over one page: committed ink below, the stroke in progress on top.
 * Apple Pencil (and a mouse) always writes; a finger scrolls unless `fingerDraws` is on, and even then
 * never while the Pencil is in use (see palm.ts).
 */
export function InkSurface({
  annotations,
  width,
  height,
  tool,
  fingerDraws,
  onStroke,
  onErase,
  onPenDown,
}: {
  readonly annotations: ReadonlyArray<MaterialAnnotation>;
  readonly width: number;
  readonly height: number;
  readonly tool: Tool;
  readonly fingerDraws: boolean;
  readonly onStroke: (stroke: FinishedStroke) => void;
  readonly onErase: (at: Point) => void;
  readonly onPenDown?: ((down: boolean) => void) | undefined;
}) {
  const baseRef = useRef<HTMLCanvasElement>(null);
  const liveRef = useRef<HTMLCanvasElement>(null);
  const gesture = useRef<{
    pointerId: number;
    touch: boolean;
    points: Array<[number, number]>;
    frame: number;
    box: { left: number; top: number; width: number; height: number };
  } | null>(null);
  const clearFrame = useRef(0);
  const penDownRef = useRef(onPenDown);
  penDownRef.current = onPenDown;

  // Unmounting mid-stroke (page scrolled away, document closed) must not leave the pen "down",
  // and iOS Safari keeps canvas GPU memory alive until width/height are explicitly zeroed.
  useEffect(() => {
    const base = baseRef.current;
    const live = liveRef.current;
    return () => {
      const g = gesture.current;
      if (g) {
        if (g.frame) cancelAnimationFrame(g.frame);
        gesture.current = null;
        penDownRef.current?.(false);
      }
      if (clearFrame.current) cancelAnimationFrame(clearFrame.current);
      if (base) {
        base.width = 0;
        base.height = 0;
      }
      if (live) {
        live.width = 0;
        live.height = 0;
      }
    };
  }, []);

  useEffect(() => {
    const canvas = baseRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx || width <= 0) return;
    const dpr = sizeCanvas(canvas, width, height);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    drawAnnotations(ctx, annotations, width, height);
  }, [annotations, width, height]);

  useEffect(() => {
    const canvas = liveRef.current;
    if (canvas && width > 0) sizeCanvas(canvas, width, height);
  }, [width, height]);

  const toPoint = (
    e: { clientX: number; clientY: number },
    cachedBox?: { left: number; top: number; width: number; height: number },
  ): [number, number] => {
    const box = cachedBox ?? gesture.current?.box ?? liveRef.current!.getBoundingClientRect();
    return [
      Math.min(1, Math.max(0, (e.clientX - box.left) / box.width)),
      Math.min(1, Math.max(0, (e.clientY - box.top) / box.height)),
    ];
  };

  const paintLive = () => {
    const g = gesture.current;
    const canvas = liveRef.current;
    const ctx = canvas?.getContext("2d");
    if (!g || !canvas || !ctx) return;
    g.frame = 0;
    const dpr = canvas.width / Math.max(1, width);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    if (tool.kind === "eraser") return;
    const style = strokeStyle(tool);
    if (tool.kind === "lasso") ctx.setLineDash([6, 5]);
    drawStroke(
      ctx,
      { color: style.color, width: style.width, points: g.points },
      style.highlighter,
      width,
      height,
    );
    ctx.setLineDash([]);
  };

  const clearLive = () => {
    clearFrame.current = 0;
    const canvas = liveRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
  };

  // A finger writes only when it's alone on the glass, fingertip-sized, and the Pencil isn't in use.
  const accepts = (e: ReactPointerEvent) =>
    e.pointerType !== "touch" ||
    (fingerDraws && !pen.active() && pen.touchCount <= 1 && !isPalmContact(e.nativeEvent));

  /** Throw away a finger stroke that turned out to be the hand: nothing reaches the page. */
  const dropTouchStroke = () => {
    const g = gesture.current;
    if (!g?.touch) return;
    if (g.frame) cancelAnimationFrame(g.frame);
    gesture.current = null;
    penDownRef.current?.(false);
    clearLive();
  };
  const dropRef = useRef(dropTouchStroke);
  dropRef.current = dropTouchStroke;
  // The Pencil landing, or a second contact, means the "finger" writing was a resting hand.
  useEffect(() => pen.subscribe(() => (pen.isDown || pen.touchCount > 1) && dropRef.current()), []);

  return (
    <>
      <canvas
        ref={baseRef}
        aria-hidden
        className="pointer-events-none absolute inset-0 z-10 size-full"
      />
      <canvas
        ref={liveRef}
        aria-label="Writing surface"
        className="absolute inset-0 z-20 size-full"
        style={{ touchAction: fingerDraws ? "none" : "pan-x pan-y" }}
        onPointerDown={(e) => {
          if (!accepts(e) || gesture.current || e.button > 0) return;
          e.preventDefault();
          if (clearFrame.current) {
            cancelAnimationFrame(clearFrame.current);
            clearLive();
          }
          e.currentTarget.setPointerCapture(e.pointerId);
          const rect = e.currentTarget.getBoundingClientRect();
          const box = {
            left: rect.left,
            top: rect.top,
            width: Math.max(1, rect.width),
            height: Math.max(1, rect.height),
          };
          const p = toPoint(e, box);
          gesture.current = {
            pointerId: e.pointerId,
            touch: e.pointerType === "touch",
            box,
            points: [p],
            frame: 0,
          };
          onPenDown?.(true);
          if (tool.kind === "eraser") onErase(p);
          else gesture.current.frame = requestAnimationFrame(paintLive);
        }}
        onPointerMove={(e) => {
          const g = gesture.current;
          if (!g || g.pointerId !== e.pointerId) return;
          if (g.touch && isPalmContact(e.nativeEvent)) {
            dropTouchStroke();
            return;
          }
          const events = e.nativeEvent.getCoalescedEvents?.() ?? [];
          for (const ev of events.length > 0 ? events : [e.nativeEvent]) {
            const p = toPoint(ev);
            if (tool.kind === "eraser") onErase(p);
            else if (g.points.length < 5000) g.points.push(p);
          }
          if (tool.kind !== "eraser" && !g.frame) g.frame = requestAnimationFrame(paintLive);
        }}
        onPointerUp={(e) => {
          const g = gesture.current;
          if (!g || g.pointerId !== e.pointerId) return;
          gesture.current = null;
          if (g.frame) cancelAnimationFrame(g.frame);
          onPenDown?.(false);
          if (tool.kind !== "eraser" && g.points.length > 0) {
            const points = tool.kind === "lasso" ? g.points : simplifyInkPoints(g.points);
            onStroke({ tool, points: points.length === 1 ? [points[0]!, points[0]!] : points });
          }
          // Keep the live stroke up a frame so it hands over to the committed layer without a flicker.
          clearFrame.current = requestAnimationFrame(clearLive);
        }}
        onPointerCancel={(e) => {
          if (gesture.current?.pointerId !== e.pointerId) return;
          if (gesture.current.frame) cancelAnimationFrame(gesture.current.frame);
          gesture.current = null;
          onPenDown?.(false);
          clearLive();
        }}
      />
    </>
  );
}
