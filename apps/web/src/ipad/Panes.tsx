import type { Course, CourseMaterial } from "@hayzen/contracts";
import { NotebookPen, PanelLeft, Plus, X } from "lucide-react";
import {
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { COURSE_COLOR, cx } from "~/lib/format";

export type Side = "left" | "right";

export interface PaneSelection {
  readonly left: string | null;
  readonly right: string | null;
  readonly split: boolean;
  readonly focus: Side;
}

/**
 * Closing one side exits split view, keeps the remaining document in `left`, and clears `right` so
 * opening split view again starts with a picker instead of reopening what was just closed.
 */
export function closePane(state: PaneSelection, side: Side): PaneSelection {
  return {
    left: side === "left" ? state.right : state.left,
    right: null,
    split: false,
    focus: "left",
  };
}

/** Toggling split view on focuses `right` (clearing it if it matches `left`); off keeps `left`. */
export function toggleSplit(state: PaneSelection, on: boolean): PaneSelection {
  return {
    left: state.left,
    right: on && state.right === state.left ? null : state.right,
    split: on,
    focus: on ? "right" : "left",
  };
}

export const MIN_RATIO = 0.28;
export const MAX_RATIO = 0.72;
export const clampRatio = (r: number) => Math.min(MAX_RATIO, Math.max(MIN_RATIO, r));

/**
 * A folder tab over each side. The side your next tap opens into wears an outlined tab joined to
 * its pages; the other side's tab is quiet text.
 */
export function PaneBar({
  material,
  course,
  page,
  focused,
  onClose,
}: {
  readonly material: CourseMaterial | null;
  readonly course: Course | undefined;
  readonly page: number;
  readonly focused: boolean;
  readonly onClose: () => void;
}) {
  const color = course ? COURSE_COLOR[course.color] : null;
  const count = material?.notebook?.pages.length ?? material?.pageCount ?? 0;
  return (
    <div className="flex h-8 flex-none items-end border-b-[1.5px] border-input bg-background px-3">
      <div
        className={cx(
          "-mb-[1.5px] flex h-[27px] min-w-0 max-w-full items-center gap-2 rounded-t-[9px] border-[1.5px] border-b-0 pr-1.5 pl-3 text-[0.8rem]",
          focused
            ? "hz-desk border-input text-foreground"
            : "border-transparent text-muted-foreground",
        )}
      >
        {course && (
          <span className={cx("flex-none font-mono text-xs font-bold", color?.text)}>
            {course.code}
          </span>
        )}
        <span className="min-w-0 truncate font-display text-sm font-bold">
          {material?.title ?? "Empty"}
        </span>
        {material && count > 0 && (
          <span
            className={cx(
              "flex-none tabular-nums",
              focused ? "text-muted-foreground" : "text-muted-foreground/70",
            )}
          >
            {page} / {count}
          </span>
        )}
        <button
          type="button"
          aria-label="Close this side"
          onClick={onClose}
          className="grid size-6 flex-none cursor-pointer place-items-center rounded-md text-muted-foreground/70 hover:bg-accent hover:text-foreground"
        >
          <X className="size-3.5" />
        </button>
      </div>
    </div>
  );
}

/** An empty side: this class's notebooks one tap away, a fresh notebook, or the library. */
export function EmptyPane({
  course,
  heading,
  notebooks,
  onOpen,
  onNew,
  onLibrary,
}: {
  readonly course: Course | undefined;
  readonly heading?: string | undefined;
  readonly notebooks: ReadonlyArray<CourseMaterial>;
  readonly onOpen: (m: CourseMaterial) => void;
  readonly onNew: () => void;
  readonly onLibrary: () => void;
}) {
  return (
    <div className="hz-desk flex flex-1 items-center justify-center p-6">
      <div className="w-full max-w-xs">
        <p className="font-display text-xl font-bold">
          {heading ?? (course ? `Notes for ${course.code}` : "Your notes")}
        </p>
        {notebooks.length > 0 && (
          <ul className="mt-4 overflow-hidden rounded-xl border-[1.5px] border-border bg-card">
            {notebooks.slice(0, 5).map((m) => (
              <li key={m.id} className="border-b-[1.5px] border-border last:border-b-0">
                <button
                  type="button"
                  onClick={() => onOpen(m)}
                  className="flex min-h-12 w-full cursor-pointer items-center gap-3 px-3.5 text-left text-sm font-medium hover:bg-accent"
                >
                  <NotebookPen className="size-4 flex-none text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate">{m.title}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="mt-4 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={onNew}
            className="flex h-10 cursor-pointer items-center gap-2 rounded-[10px] border-[1.5px] border-(--button-edge) bg-(--button) px-4 text-sm font-semibold text-(--button-foreground)"
          >
            <Plus className="size-4" /> New notebook
          </button>
          <button
            type="button"
            onClick={onLibrary}
            className="flex h-10 cursor-pointer items-center gap-2 rounded-[10px] px-3 text-sm font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <PanelLeft className="size-4" /> Library
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * The bar between the two sides. Dragging shows a guide line and resizes on release, so the PDF
 * pages re-render once, not on every finger move.
 */
export function SplitDivider({
  container,
  ratio,
  onRatio,
}: {
  readonly container: RefObject<HTMLDivElement | null>;
  readonly ratio: number;
  readonly onRatio: (r: number) => void;
}) {
  const [drag, setDrag] = useState<number | null>(null);
  const dragging = useRef(false);
  const ratioAt = (e: PointerEvent<HTMLDivElement>) => {
    const box = container.current?.getBoundingClientRect();
    return box ? clampRatio((e.clientX - box.left) / Math.max(1, box.width)) : ratio;
  };
  const end = (e: PointerEvent<HTMLDivElement>) => {
    if (!dragging.current) return;
    dragging.current = false;
    onRatio(ratioAt(e));
    setDrag(null);
  };
  return (
    <>
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize sides"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          dragging.current = true;
          setDrag(ratioAt(e));
        }}
        onPointerMove={(e) => dragging.current && setDrag(ratioAt(e))}
        onPointerUp={end}
        onPointerCancel={end}
        className="relative z-20 flex w-3 flex-none cursor-col-resize touch-none items-center justify-center bg-border/60"
      >
        <span aria-hidden className="h-10 w-1 rounded-full bg-muted-foreground/50" />
      </div>
      {drag !== null && (
        <span
          aria-hidden
          className="pointer-events-none absolute inset-y-0 z-30 w-0.5 bg-primary"
          style={{ left: `${drag * 100}%` }}
        />
      )}
    </>
  );
}

export function PaneFrame({
  side,
  children,
  onFocus,
  style,
  className,
}: {
  readonly side: Side;
  readonly children: ReactNode;
  readonly onFocus: () => void;
  readonly style?: CSSProperties;
  readonly className?: string;
}) {
  return (
    <section
      data-pane={side}
      onPointerDownCapture={onFocus}
      style={style}
      className={cx("flex min-h-0 min-w-0 flex-col", className)}
    >
      {children}
    </section>
  );
}
