import { Maximize2, Minimize2, Minus, X } from "lucide-react";
import {
  memo,
  useEffect,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { cx } from "~/lib/format";
import {
  clampSideViewWidth,
  useStudy,
  useUi,
  type FloatingWindow,
  type SideTab,
  type WindowRect,
} from "~/state/store";
import { TabContent, TabGlyph } from "./SideView";
import {
  beginWindowDrag,
  clampRect,
  deskRects,
  snapRect,
  useWindowDrag,
  type DragMode,
} from "./windowDrag";

const WindowContent = memo(TabContent);

/**
 * Re-renders when the work area or the Side View changes size (window resize, Side View dragged
 * wider, opened or closed), so windows stay inside it and snapped ones stay flush.
 */
function useLayoutTick(sideKey: string) {
  const [, setTick] = useState(0);
  useEffect(() => {
    const bump = () => setTick((n) => n + 1);
    const observer = new ResizeObserver(bump);
    for (const el of document.querySelectorAll("[data-desk], [data-side-view]"))
      observer.observe(el);
    window.addEventListener("resize", bump);
    bump();
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", bump);
    };
  }, [sideKey]);
}

/**
 * Side View tabs torn off into windows over the app: drag by the title bar, resize from the edges
 * or bottom corners, minimize to the tab strip, drag back over the Side View to put them back.
 */
export function FloatingWindows() {
  const { sideView, dockTab, setWindowRect, setWindowMinimized, raiseWindow, closeTab } =
    useStudy();
  const { sidebarOpen } = useUi();
  const drag = useWindowDrag();
  useLayoutTick(`${sideView.open}:${sideView.maximized}:${sidebarOpen}`);
  const effectiveSideWidth = clampSideViewWidth(sideView.width, { sidebarOpen });
  const { desk, side } = deskRects();
  /** Where a window is drawn: its snapped spot as the layout is now, else its rect kept inside the work area. */
  const placed = (win: FloatingWindow): WindowRect =>
    win.snapped ? snapRect(win.snapped, desk, side, effectiveSideWidth) : clampRect(win.rect, desk);
  const floating = sideView.tabs.flatMap((tab) => {
    const win = sideView.windows[tab.id];
    return win ? [{ tab, win }] : [];
  });
  if (floating.length === 0 && !drag) return null;
  const frontId = floating
    .filter((f) => !f.win.minimized)
    .reduce<{ id: string | null; z: number }>(
      (top, f) => (f.win.z > top.z ? { id: f.tab.id, z: f.win.z } : top),
      { id: null, z: -1 },
    ).id;

  const start = (tab: SideTab, win: FloatingWindow, mode: DragMode, e: ReactPointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    raiseWindow(tab.id);
    beginWindowDrag({
      id: tab.id,
      mode,
      from: { x: e.clientX, y: e.clientY },
      start: placed(win),
      restore: win.restore,
      snapped: win.snapped,
      sideWidth: effectiveSideWidth,
      actions: { dockTab, setWindowRect },
    });
  };
  const toggleFill = (tab: SideTab, win: FloatingWindow) => {
    if (win.snapped === "fill") {
      if (win.restoreSnapped === "left") {
        setWindowRect(
          tab.id,
          snapRect("left", desk, side, effectiveSideWidth),
          win.restore,
          "left",
        );
      } else if (win.restore) {
        setWindowRect(tab.id, win.restore);
      }
      return;
    }
    setWindowRect(
      tab.id,
      snapRect("fill", desk, side, effectiveSideWidth),
      win.restore ?? win.rect,
      "fill",
      win.snapped === "left" ? "left" : undefined,
    );
  };

  return (
    <div className="pointer-events-none fixed inset-0 z-30 max-lg:hidden">
      {floating.map(({ tab, win }) => {
        const rect: WindowRect = drag?.id === tab.id ? drag.rect : placed(win);
        const snapped = Boolean(win.snapped) && drag?.id !== tab.id;
        const filled = win.snapped === "fill" && drag?.id !== tab.id;
        const front = tab.id === frontId;
        const resizeModes: ReadonlyArray<"w" | "e" | "s" | "sw" | "se"> = filled
          ? []
          : snapped
            ? side
              ? []
              : ["e"]
            : ["w", "e", "s", "sw", "se"];
        return (
          <section
            key={tab.id}
            role="dialog"
            aria-label={tab.title}
            onPointerDownCapture={() => raiseWindow(tab.id)}
            style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h, zIndex: win.z }}
            className={cx(
              "pointer-events-auto absolute flex-col overflow-hidden bg-background",
              // Snapped windows sit flush like a pane; free ones float like a window.
              snapped
                ? win.snapped === "left" && !side
                  ? "rounded-none border-r border-border shadow-none"
                  : "rounded-none border-0 shadow-none"
                : "rounded-lg border",
              win.minimized ? "hidden" : "flex",
              !snapped && (front ? "border-border shadow-2xl" : "border-border/70 shadow-lg"),
              drag?.id === tab.id && drag.snap && "opacity-80",
            )}
          >
            <header
              onPointerDown={(e) => {
                if (!(e.target as Element).closest("button")) start(tab, win, "move", e);
              }}
              onDoubleClick={(e) => {
                if (!(e.target as Element).closest("button")) toggleFill(tab, win);
              }}
              // The Side View's tab strip height, so a snapped window's toolbar lines up with the Side View's.
              className={cx(
                "flex h-10 flex-none cursor-grab select-none items-center gap-1.5 border-b border-border/70 pl-3 pr-1.5 text-xs",
                snapped ? "bg-background" : front ? "bg-muted/60" : "bg-muted/30",
                front ? "text-foreground" : "text-muted-foreground",
              )}
            >
              <TabGlyph tab={tab} />
              <span className="min-w-0 flex-1 truncate font-medium">{tab.title}</span>
              <WindowButton label="Minimize" onClick={() => setWindowMinimized(tab.id, true)}>
                <Minus />
              </WindowButton>
              <WindowButton
                label={filled ? "Restore" : "Maximize"}
                onClick={() => toggleFill(tab, win)}
              >
                {filled ? <Minimize2 /> : <Maximize2 />}
              </WindowButton>
              <WindowButton label={`Close ${tab.title}`} onClick={() => closeTab(tab.id)}>
                <X />
              </WindowButton>
            </header>
            <div className="flex min-h-0 flex-1 flex-col">
              <WindowContent tab={tab} active={front} />
            </div>
            {resizeModes.map((mode) => (
              <div
                key={mode}
                aria-hidden
                onPointerDown={(e) => start(tab, win, mode, e)}
                className={cx("absolute touch-none", RESIZE_HANDLE[mode])}
              />
            ))}
          </section>
        );
      })}
      {drag?.outline && (
        <div
          aria-hidden
          className="pointer-events-none fixed rounded-lg border-2 border-primary bg-primary/10 transition-[left,top,width,height] duration-150 ease-out"
          style={{
            left: drag.outline.x + 4,
            top: drag.outline.y + 4,
            width: drag.outline.w - 8,
            height: drag.outline.h - 8,
            zIndex: 100_000,
          }}
        />
      )}
      {/* Over PDFs and iframes the pointer would get lost mid-drag; this catches it everywhere. */}
      {drag && (
        <div
          aria-hidden
          className="pointer-events-auto fixed inset-0"
          style={{ zIndex: 100_001 }}
        />
      )}
    </div>
  );
}

const RESIZE_HANDLE: Record<"w" | "e" | "s" | "sw" | "se", string> = {
  w: "inset-y-10 left-0 w-1.5 cursor-ew-resize",
  e: "inset-y-10 right-0 w-1.5 cursor-ew-resize",
  s: "inset-x-3 bottom-0 h-1.5 cursor-ns-resize",
  sw: "bottom-0 left-0 size-3 cursor-nesw-resize",
  se: "bottom-0 right-0 size-3 cursor-nwse-resize",
};

function WindowButton({
  label,
  onClick,
  children,
}: {
  readonly label: string;
  readonly onClick: () => void;
  readonly children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className="grid size-6 cursor-pointer place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground [&_svg]:size-3.5"
    >
      {children}
    </button>
  );
}
