import { useRef, useState, type PointerEvent } from "react";
import type { LassoPoint } from "~/lib/lasso";

const clamp = (v: number) => Math.min(1, Math.max(0, v));

/** Draw around part of the page to ask about it. Points are page-normalized, like ink. */
export function LassoLayer({
  onDone,
}: {
  readonly onDone: (points: ReadonlyArray<LassoPoint>) => void;
}) {
  const [points, setPoints] = useState<ReadonlyArray<LassoPoint>>([]);
  const drawing = useRef(false);
  // The source of truth: a pointerup can arrive before React renders the last moves into `points`.
  const path = useRef<LassoPoint[]>([]);
  const at = (e: PointerEvent<HTMLDivElement>): LassoPoint => {
    const box = e.currentTarget.getBoundingClientRect();
    return [clamp((e.clientX - box.left) / box.width), clamp((e.clientY - box.top) / box.height)];
  };
  const end = () => {
    if (!drawing.current) return;
    drawing.current = false;
    onDone(path.current);
    path.current = [];
    setPoints([]);
  };
  return (
    <div
      aria-label="Draw around what you want to ask about"
      className="absolute inset-0 z-30 cursor-crosshair touch-none"
      onPointerDown={(e) => {
        if (e.button > 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        drawing.current = true;
        path.current = [at(e)];
        setPoints(path.current);
      }}
      onPointerMove={(e) => {
        if (!drawing.current || path.current.length >= 2000) return;
        path.current = [...path.current, at(e)];
        setPoints(path.current);
      }}
      onPointerUp={end}
      onPointerCancel={() => {
        drawing.current = false;
        path.current = [];
        setPoints([]);
      }}
    >
      {points.length > 1 && (
        <svg
          aria-hidden
          className="pointer-events-none absolute inset-0 size-full text-primary"
          viewBox="0 0 1 1"
          preserveAspectRatio="none"
        >
          <polygon
            points={points.map(([x, y]) => `${x},${y}`).join(" ")}
            fill="currentColor"
            fillOpacity={0.07}
            stroke="currentColor"
            strokeWidth={1.5}
            strokeDasharray="5 4"
            vectorEffect="non-scaling-stroke"
          />
        </svg>
      )}
    </div>
  );
}
