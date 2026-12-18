import { useSyncExternalStore } from "react";
import type { WindowRect } from "~/state/store";

/**
 * Moving and resizing the Side View's floating windows, and snapping them like desktop windows:
 * over the Side View or against the right edge puts a window back in it; the left edge fills the
 * space beside an open Side View (or the left half when closed); the top edge fills the whole work
 * area. While dragging, an outline shows where it will land. Windows never leave the work area,
 * so they can't slide under the sidebar or top bar.
 *
 * Drags live here, outside React state, so a moving window re-renders only the window layer.
 */

export type SnapTarget = "dock" | "left" | "fill";
/** A window snapped into place: its rect follows the layout instead of being stored. */
export type Snapped = "left" | "fill";
export type DragMode = "move" | "e" | "w" | "s" | "se" | "sw";

export const MIN_WINDOW_W = 320;
export const MIN_WINDOW_H = 220;
/** How close to an edge of the work area the pointer must get to snap (or past it, over the sidebar or top bar). */
const EDGE_LEFT = 40;
const EDGE_TOP = 24;
const EDGE_RIGHT = 16;

interface Point {
  readonly x: number;
  readonly y: number;
}

const inside = (p: Point, r: WindowRect) =>
  p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;

/** The Side View takes the whole work area when maximized; then there's nothing beside it. */
const besideSide = (side: WindowRect | null, desk: WindowRect) =>
  side && side.x - desk.x >= MIN_WINDOW_W ? side : null;

/** Where a window dropped with the pointer at `p` goes. `side` is the open Side View, if any. */
export function snapTargetAt(
  p: Point,
  desk: WindowRect,
  side: WindowRect | null,
): SnapTarget | null {
  if (side && inside(p, side)) return "dock";
  if (p.x >= desk.x + desk.w - EDGE_RIGHT) return "dock";
  if (p.x <= desk.x + EDGE_LEFT) return "left";
  if (p.y <= desk.y + EDGE_TOP) return "fill";
  return null;
}

/**
 * The outline for a snap target, flush with everything around it: the Side View (or where it will
 * open); the whole space left of an open Side View (or the left half when closed); or the full
 * work area when maximized / snapped to the top edge.
 */
export function snapRect(
  target: SnapTarget,
  desk: WindowRect,
  side: WindowRect | null,
  sideWidth: number,
): WindowRect {
  if (target === "dock") {
    if (side) return side;
    const w = Math.min(sideWidth, desk.w);
    return { x: desk.x + desk.w - w, y: desk.y, w, h: desk.h };
  }
  if (target === "fill") return desk;
  const beside = besideSide(side, desk);
  if (beside) return { x: desk.x, y: desk.y, w: beside.x - desk.x, h: desk.h };
  return { x: desk.x, y: desk.y, w: Math.round(desk.w / 2), h: desk.h };
}

/** Keeps a window big enough to use and wholly inside `bounds` (the work area). */
export function clampRect(r: WindowRect, bounds: WindowRect): WindowRect {
  const w = Math.min(bounds.w, Math.max(MIN_WINDOW_W, r.w));
  const h = Math.min(bounds.h, Math.max(MIN_WINDOW_H, r.h));
  return {
    w: Math.round(w),
    h: Math.round(h),
    x: Math.round(Math.min(bounds.x + bounds.w - w, Math.max(bounds.x, r.x))),
    y: Math.round(Math.min(bounds.y + bounds.h - h, Math.max(bounds.y, r.y))),
  };
}

/** The rect a drag in `mode` produces after the pointer moved by (dx, dy) from `start`. */
export function dragRect(mode: DragMode, start: WindowRect, dx: number, dy: number): WindowRect {
  if (mode === "move") return { ...start, x: start.x + dx, y: start.y + dy };
  let { x, w, h } = start;
  if (mode === "e" || mode === "se") w = Math.max(MIN_WINDOW_W, start.w + dx);
  if (mode === "w" || mode === "sw") {
    w = Math.max(MIN_WINDOW_W, start.w - dx);
    x = start.x + start.w - w;
  }
  if (mode === "s" || mode === "se" || mode === "sw") h = Math.max(MIN_WINDOW_H, start.h + dy);
  return { x, y: start.y, w, h };
}

/** Rects of the app's work area and the open Side View, read from the page when needed. */
export function deskRects(): { readonly desk: WindowRect; readonly side: WindowRect | null } {
  const box = (el: Element | null): WindowRect | null => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 ? { x: r.left, y: r.top, w: r.width, h: r.height } : null;
  };
  const desk = box(document.querySelector("[data-desk]")) ?? {
    x: 0,
    y: 0,
    w: window.innerWidth,
    h: window.innerHeight,
  };
  return { desk, side: box(document.querySelector("[data-side-view]")) };
}

export interface WindowDragActions {
  readonly dockTab: (id: string) => void;
  readonly setWindowRect: (
    id: string,
    rect: WindowRect,
    restore?: WindowRect,
    snapped?: Snapped,
  ) => void;
}

export interface WindowDrag {
  readonly id: string;
  readonly mode: DragMode;
  readonly rect: WindowRect;
  readonly snap: SnapTarget | null;
  readonly outline: WindowRect | null;
}

let current: WindowDrag | null = null;
const listeners = new Set<() => void>();
const emit = () => {
  for (const l of listeners) l();
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

/** The drag in progress, if any, for the window layer to draw. */
export function useWindowDrag(): WindowDrag | null {
  return useSyncExternalStore(subscribe, () => current);
}

/**
 * Starts moving or resizing window `id` from the pointer at `from`. A window snapped to half or all
 * of the app goes back to its `restore` size as soon as it moves, keeping the pointer on its title.
 */
export function beginWindowDrag(input: {
  readonly id: string;
  readonly mode: DragMode;
  readonly from: Point;
  readonly start: WindowRect;
  readonly restore?: WindowRect | undefined;
  /** The window is snapped: a click on its title (no real move) leaves it snapped. */
  readonly snapped?: Snapped | undefined;
  readonly sideWidth: number;
  readonly actions: WindowDragActions;
}): void {
  if (current) return;
  const { id, mode, from, sideWidth, actions } = input;
  let start = input.start;
  let restored = !input.restore || mode !== "move";
  let frame = 0;
  let last = from;
  current = { id, mode, rect: start, snap: null, outline: null };
  emit();

  const update = () => {
    frame = 0;
    if (!current) return;
    if (!restored && Math.hypot(last.x - from.x, last.y - from.y) > 4 && input.restore) {
      restored = true;
      const along = (from.x - start.x) / Math.max(1, start.w);
      start = {
        ...input.restore,
        x: from.x - along * input.restore.w,
        y: from.y - Math.min(16, from.y - start.y),
      };
    }
    const { desk, side } = deskRects();
    const rect = clampRect(dragRect(mode, start, last.x - from.x, last.y - from.y), desk);
    let snap: SnapTarget | null = null;
    let outline: WindowRect | null = null;
    if (mode === "move") {
      snap = snapTargetAt(last, desk, side);
      outline = snap ? snapRect(snap, desk, side, sideWidth) : null;
    }
    current = { id, mode, rect, snap, outline };
    emit();
  };
  const onMove = (e: PointerEvent) => {
    last = { x: e.clientX, y: e.clientY };
    if (!frame) frame = requestAnimationFrame(update);
  };
  const finish = (commit: boolean) => {
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    window.removeEventListener("pointercancel", onCancel);
    window.removeEventListener("keydown", onKey);
    if (frame) cancelAnimationFrame(frame);
    document.documentElement.style.removeProperty("cursor");
    document.body.style.removeProperty("user-select");
    if (commit) update();
    const done = current;
    current = null;
    emit();
    if (!commit || !done) return;
    if (done.snap === "dock") actions.dockTab(id);
    else if (done.snap && done.outline)
      actions.setWindowRect(id, done.outline, input.restore ?? input.start, done.snap);
    else if (!restored && input.snapped) return;
    else actions.setWindowRect(id, done.rect);
  };
  const onUp = (e: PointerEvent) => {
    last = { x: e.clientX, y: e.clientY };
    finish(true);
  };
  const onCancel = () => finish(false);
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") finish(false);
  };
  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onUp);
  window.addEventListener("pointercancel", onCancel);
  window.addEventListener("keydown", onKey);
  document.documentElement.style.cursor =
    mode === "move"
      ? "grabbing"
      : mode === "s"
        ? "ns-resize"
        : mode === "se"
          ? "nwse-resize"
          : mode === "sw"
            ? "nesw-resize"
            : "ew-resize";
  document.body.style.userSelect = "none";
}
