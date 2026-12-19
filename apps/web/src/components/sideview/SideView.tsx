import type { CourseMaterial, DeskPane, DeskView, MaterialId, SourceId } from "@hayzen/contracts";
import { isFlashcardDue, naturalCompare, organizeCourseMaterials } from "@hayzen/core";
import { BrowserTab } from "./BrowserTab";
import {
  AppWindow,
  ChevronRight,
  FileSearch,
  Globe,
  Layers,
  Maximize2,
  Minimize2,
  PanelRightClose,
  Plus,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import { onFlashcardsChanged } from "~/lib/flashcardEvents";
import { EvidencePanel } from "~/components/EvidenceMargin";
import { Button } from "~/components/ui/button";
import { Collapsible, CollapsiblePanel } from "~/components/ui/collapsible";
import { SurfaceLauncher } from "./SurfaceLauncher";
import { PanelTabCloseButton } from "~/components/ui/panel-tab-close-button";
import { COURSE_COLOR, cx } from "~/lib/format";
import {
  clampSideViewWidth,
  SIDE_VIEW_DEFAULT_WIDTH,
  SIDE_VIEW_MAX_WIDTH,
  SIDE_VIEW_MIN_WIDTH,
  useHayzen,
  useStudy,
  useUi,
  type SideTab,
  type WindowRect,
} from "~/state/store";
import { beginWindowDrag, deskRects } from "./windowDrag";
import { FlashcardsTab } from "./FlashcardsTab";
import { MaterialViewer } from "./MaterialViewer";
import {
  defaultGroupOpen,
  ImportButton,
  MaterialFolder,
  MaterialIcon,
  materialMatches,
  MaterialRow,
  MaterialsToolbar,
  useGroupOpenState,
  useMaterialGroupMode,
} from "./MaterialRow";

interface CourseGroup {
  readonly key: string;
  readonly label: string;
  readonly color: string | null;
  readonly items: ReadonlyArray<CourseMaterial>;
}

const byTitle = (a: CourseMaterial, b: CourseMaterial) =>
  naturalCompare(a.title || a.fileName, b.title || b.fileName);

/** The library per course (plus loose imports), each naturally sorted so "Lecture 2" sits before "Lecture 10". */
function useMaterialGroups(): ReadonlyArray<CourseGroup> {
  const { materials } = useStudy();
  const { semester } = useHayzen();
  return useMemo(() => {
    const courses = semester?.courses ?? [];
    const groups: CourseGroup[] = courses
      .map((c) => ({
        key: c.id,
        label: c.code,
        color: COURSE_COLOR[c.color].bar,
        items: materials.filter((m) => m.courseId === c.id).sort(byTitle),
      }))
      .filter((g) => g.items.length > 0);
    const unfiled = materials
      .filter((m) => !m.courseId || !courses.some((c) => c.id === m.courseId))
      .sort(byTitle);
    if (unfiled.length > 0)
      groups.push({ key: "unfiled", label: "Imported", color: null, items: unfiled });
    return groups;
  }, [materials, semester?.courses]);
}

export function TabGlyph({ tab }: { readonly tab: SideTab }) {
  const { materials } = useStudy();
  if (tab.kind === "browser") return <Globe className="size-3 shrink-0" />;
  if (tab.kind === "flashcards") return <Layers className="size-3 shrink-0" />;
  if (tab.kind === "evidence") return <FileSearch className="size-3 shrink-0" />;
  const mat = materials.find((m) => m.id === tab.materialId);
  return <MaterialIcon material={mat ?? { mimeType: "text/plain" }} className="size-3" />;
}

/** Windows tear off only where there's room for them: wide screens, not the phone-width overlay. */
const canFloat = () => window.matchMedia("(min-width: 1024px)").matches;

/** A new window's size and spot: about the Side View's width, most of the app's height. */
export function newWindowRect(
  sideWidth: number,
  at?: { readonly x: number; readonly y: number },
  cascade = 0,
): WindowRect {
  const { desk } = deskRects();
  const w = Math.round(Math.min(Math.max(sideWidth, 420), 760, desk.w - 32));
  const h = Math.round(Math.min(desk.h - 48, 820));
  if (at) return { w, h, x: at.x - Math.min(w / 2, 140), y: at.y - 14 };
  return {
    w,
    h,
    x: Math.round(desk.x + (desk.w - w) / 2 + cascade * 28),
    y: Math.round(desk.y + 24 + cascade * 28),
  };
}

/**
 * Tab strip styling adapted from t3code RightPanelTabs (MIT). Dragging a tab far enough out of the
 * strip tears it off into a window; a floating tab's click works like a taskbar button (restore,
 * bring forward, or minimize when it's already in front).
 */
function SideViewTab({ tab, active }: { readonly tab: SideTab; readonly active: boolean }) {
  const {
    sideView,
    activateTab,
    closeTab,
    floatTab,
    dockTab,
    setWindowRect,
    setWindowMinimized,
    raiseWindow,
  } = useStudy();
  const { sidebarOpen } = useUi();
  const win = sideView.windows[tab.id];
  const front =
    win &&
    !win.minimized &&
    Object.values(sideView.windows).every((w) => w === win || w.minimized || w.z < win.z);
  const tearOff = (e: PointerEvent<HTMLDivElement>) => {
    if (win || e.button !== 0 || !canFloat() || (e.target as Element).closest("[data-tab-close]"))
      return;
    const strip = e.currentTarget.closest('[role="tablist"]')?.getBoundingClientRect();
    const side = document.querySelector("[data-side-view]")?.getBoundingClientRect();
    if (!strip || !side) return;
    const onMove = (ev: globalThis.PointerEvent) => {
      const far =
        ev.clientY > strip.bottom + 40 ||
        ev.clientY < strip.top - 24 ||
        ev.clientX < side.left - 24;
      if (!far) return;
      stop();
      const at = { x: ev.clientX, y: ev.clientY };
      const effectiveWidth = clampSideViewWidth(sideView.width, { sidebarOpen });
      const rect = newWindowRect(effectiveWidth, at);
      floatTab(tab.id, rect);
      beginWindowDrag({
        id: tab.id,
        mode: "move",
        from: at,
        start: rect,
        sideWidth: effectiveWidth,
        actions: { dockTab, setWindowRect },
      });
    };
    const stop = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
  };
  const onClick = () => {
    if (!win) activateTab(tab.id);
    // Floating windows are hidden in a narrow window: bring the document back into the Side View.
    else if (!canFloat()) dockTab(tab.id);
    else if (front) setWindowMinimized(tab.id, true);
    else raiseWindow(tab.id);
  };
  return (
    <div
      role="tab"
      aria-selected={active}
      data-active-tab={active}
      onPointerDown={tearOff}
      onAuxClick={(e) => {
        if (e.button === 1) {
          e.preventDefault();
          closeTab(tab.id);
        }
      }}
      onMouseDown={(e) => {
        if (e.button === 1) e.preventDefault();
      }}
      className={cx(
        "group/tab relative isolate flex h-6 max-w-40 shrink-0 cursor-pointer select-none items-center gap-1 rounded-md pl-1 pr-2 text-xs",
        active
          ? "bg-accent text-foreground"
          : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
        win && "ring-1 ring-inset ring-border",
        front && "text-foreground",
      )}
    >
      <span data-tab-close className="contents">
        <PanelTabCloseButton label={`Close ${tab.title}`} onClick={() => closeTab(tab.id)}>
          <TabGlyph tab={tab} />
        </PanelTabCloseButton>
      </span>
      <button
        type="button"
        onClick={onClick}
        title={
          win
            ? win.minimized
              ? `${tab.title}: minimized, click to show`
              : front
                ? `${tab.title}: click to minimize`
                : `${tab.title}: click to bring forward`
            : `${tab.title}: drag out to open in its own window`
        }
        className="flex min-w-0 cursor-pointer items-center gap-1 before:absolute before:inset-0 before:-z-10 before:rounded-md"
      >
        <span className={cx("truncate", win?.minimized && "italic")}>{tab.title}</span>
        {win && <AppWindow aria-label="In its own window" className="size-3 shrink-0 opacity-70" />}
      </button>
    </div>
  );
}

/** The library: every course file, grouped by course. Flashcards show only once the student has made some. */
export function StudyLibrary() {
  const groups = useMaterialGroups();
  const { openFlashcardsTab, materialsLoaded } = useStudy();
  const { transport, status, mode } = useHayzen();
  const [cards, setCards] = useState<{ readonly total: number; readonly due: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [groupMode, setGroupMode] = useMaterialGroupMode();
  const connected = mode === "offline" || status.kind === "open";
  useEffect(() => {
    if (!connected) return;
    let alive = true;
    const load = () =>
      transport.call("flashcards.list", {}).then(
        (list) =>
          alive &&
          setCards({ total: list.length, due: list.filter((c) => isFlashcardDue(c)).length }),
        () => alive && setCards(null),
      );
    void load();
    const off = onFlashcardsChanged(() => void load());
    return () => {
      alive = false;
      off();
    };
  }, [transport, connected]);

  const total = groups.reduce((n, g) => n + g.items.length, 0);
  const searchable = total >= 5;
  const filtering = searchable && query.trim() !== "";
  const courses = useMemo(
    () =>
      groups
        .map((g) => {
          const items = filtering ? g.items.filter((m) => materialMatches(m, query)) : g.items;
          const folders =
            items.length >= 4
              ? organizeCourseMaterials(items, {
                  mode: groupMode,
                  courseCode: g.key === "unfiled" ? undefined : g.label,
                })
              : [];
          return { ...g, items, folders };
        })
        .filter((g) => g.items.length > 0),
    [groups, filtering, query, groupMode],
  );
  const folderCounts = new Map(courses.map((c) => [c.key, c.folders.length]));
  const courseOpen = useGroupOpenState((_id, index) => groups.length <= 2 || index < 2, filtering);
  const folderOpen = useGroupOpenState(
    (id, index) =>
      defaultGroupOpen(folderCounts.get(id.slice(0, id.indexOf("::"))) ?? 0)(id, index),
    filtering,
  );
  const folderId = (courseKey: string, groupId: string) => `${courseKey}::${groupId}`;
  const allOpen = courses.every(
    (c, ci) =>
      courseOpen.isOpen(c.key, ci) &&
      c.folders.every((f, fi) => folderOpen.isOpen(folderId(c.key, f.id), fi)),
  );
  const toggleAll = () => {
    courseOpen.setAll(
      courses.map((c) => c.key),
      !allOpen,
    );
    folderOpen.setAll(
      courses.flatMap((c) => c.folders.map((f) => folderId(c.key, f.id))),
      !allOpen,
    );
  };

  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-6 pt-3">
      <div className="mb-2.5 flex flex-wrap items-center gap-1.5">
        <ImportButton label="Import files" size="xs" variant="outline" onError={setError} />
        {cards !== null && cards.total > 0 && (
          <button
            type="button"
            onClick={() => openFlashcardsTab()}
            className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-2 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <Layers className="size-3.5 shrink-0" />
            <span>Flashcards</span>
            {cards.due > 0 && (
              <span className="whitespace-nowrap rounded bg-accent px-1.5 py-0.5 text-[0.68rem] tabular-nums text-foreground">
                {cards.due} due
              </span>
            )}
          </button>
        )}
      </div>
      {error && (
        <p className="mb-3 rounded-md bg-error-surface px-2.5 py-1.5 text-xs text-destructive-foreground">
          {error}
        </p>
      )}
      {groups.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border px-3 py-3 text-xs text-muted-foreground">
          {materialsLoaded
            ? "Course files appear here after a Brightspace sync, or import your own notes and slides."
            : "Loading your materials…"}
        </p>
      ) : (
        <>
          {searchable && (
            <MaterialsToolbar
              className="mb-3"
              query={query}
              onQuery={setQuery}
              mode={groupMode}
              onMode={setGroupMode}
              placeholder="Filter library…"
              allOpen={allOpen}
              onToggleAll={toggleAll}
            />
          )}
          {courses.length === 0 ? (
            <p className="px-2 py-1 text-xs text-muted-foreground">
              No files match “{query.trim()}”.{" "}
              <button
                type="button"
                className="cursor-pointer font-medium text-foreground underline-offset-2 hover:underline"
                onClick={() => setQuery("")}
              >
                Clear
              </button>
            </p>
          ) : (
            <div className="space-y-2">
              {courses.map((c, ci) => {
                const open = courseOpen.isOpen(c.key, ci);
                return (
                  <Collapsible key={c.key} open={open} render={<section />}>
                    <button
                      type="button"
                      aria-expanded={open}
                      onClick={() => courseOpen.toggle(c.key, ci)}
                      className="flex h-7 w-full cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-left font-mono text-xs font-medium text-muted-foreground outline-none transition-colors hover:bg-accent/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    >
                      <ChevronRight
                        aria-hidden
                        className={cx(
                          "size-3 shrink-0 transition-transform duration-150 motion-reduce:transition-none",
                          open && "rotate-90",
                        )}
                      />
                      {c.color && (
                        <span
                          aria-hidden
                          className={cx("size-1.5 shrink-0 rounded-full", c.color)}
                        />
                      )}
                      <span className="min-w-0 truncate">{c.label}</span>
                      <span className="ml-auto font-sans tabular-nums text-muted-foreground/70">
                        {c.items.length}
                      </span>
                    </button>
                    <CollapsiblePanel>
                      <div className="space-y-px pb-1 pl-2.5 pt-0.5">
                        {c.folders.length === 0
                          ? c.items.map((m) => <MaterialRow key={m.id} material={m} />)
                          : c.folders.map((f, fi) => {
                              const id = folderId(c.key, f.id);
                              return (
                                <MaterialFolder
                                  key={f.id}
                                  group={f}
                                  mode={groupMode}
                                  dense
                                  open={folderOpen.isOpen(id, fi)}
                                  onToggle={() => folderOpen.toggle(id, fi)}
                                />
                              );
                            })}
                      </div>
                    </CollapsiblePanel>
                  </Collapsible>
                );
              })}
            </div>
          )}
          <p className="mt-4 px-2 text-[0.68rem] text-muted-foreground/70">
            Drag a file into an Ask chat to ask Hayzen about it.
          </p>
        </>
      )}
    </div>
  );
}

// ── Desk link: the iPad's live view, and this screen's ────────────────────────
const FOLLOW_KEY = "hayzen.sideView.followIpad";
const FOLLOW_PANE_KEY = "hayzen.sideView.followPane";
/** The iPad re-announces its view every minute, so a view this old means it went away. */
const VIEW_STALE_MS = 150_000;
const HEARTBEAT_MS = 60_000;

type FollowPane = "left" | "right" | "both";

function readPref(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function writePref(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // ignore
  }
}

/**
 * The most recently active paired device's view, pushed live over `desk.subscribe` while the Side
 * View is open in live mode. With Follow on, the Side View opens the same document, page and spot
 * on the page; when the iPad has lecture and notes side by side, it shows the left, right or both.
 */
function useIpadFollow(active: boolean) {
  const { transport } = useHayzen();
  const { openMaterialTab } = useStudy();
  const [view, setView] = useState<DeskView | null>(null);
  const [follow, setFollowState] = useState(() => readPref(FOLLOW_KEY) === "1");
  const [pane, setPaneState] = useState<FollowPane>(() => {
    const saved = readPref(FOLLOW_PANE_KEY);
    return saved === "left" || saved === "right" ? saved : "both";
  });

  useEffect(() => {
    if (!active) {
      setView(null);
      return;
    }
    const off = transport.subscribe("desk.subscribe", {}, (next) => {
      if (next.deviceId === "desktop") return;
      setView((prev) =>
        prev && prev.deviceId !== next.deviceId && prev.updatedAt > next.updatedAt ? prev : next,
      );
    });
    const stale = setInterval(
      () =>
        setView((prev) =>
          prev && Date.now() - Date.parse(prev.updatedAt) > VIEW_STALE_MS ? null : prev,
        ),
      30_000,
    );
    return () => {
      off();
      clearInterval(stale);
    };
  }, [active, transport]);

  const panes = view?.panes ?? [];
  const shown: ReadonlyArray<DeskPane> = !follow
    ? []
    : panes.length < 2 || pane === "both"
      ? panes
      : [panes[pane === "left" ? 0 : 1]!];
  const shownKey = shown.map((p) => `${p.materialId}#${p.pageNumber}`).join("|");
  const shownRef = useRef(shown);
  shownRef.current = shown;
  useEffect(() => {
    // Open the right-hand pane first so the left one ends up the active tab.
    for (const p of [...shownRef.current].reverse())
      openMaterialTab(p.materialId, p.pageNumber, { reveal: false });
  }, [shownKey, openMaterialTab]);

  const setFollow = useCallback((next: boolean) => {
    setFollowState(next);
    writePref(FOLLOW_KEY, next ? "1" : "0");
  }, []);
  const setPane = useCallback((next: FollowPane) => {
    setPaneState(next);
    writePref(FOLLOW_PANE_KEY, next);
  }, []);

  return { view, follow, setFollow, pane, setPane, shown };
}

/** Tells the iPad what's open here, so "Open from computer" there lands on the same page. */
function useAnnounceDesktopView(active: boolean, tab: SideTab | undefined) {
  const { transport } = useHayzen();
  const materialId = active && tab?.kind === "material" ? tab.materialId : undefined;
  const pageNumber = Math.max(1, tab?.pageNumber ?? 1);
  useEffect(() => {
    if (!materialId) return;
    const send = () =>
      void transport
        .call("desk.update", { panes: [{ materialId: materialId as MaterialId, pageNumber }] })
        .catch(() => undefined);
    const first = setTimeout(send, 300);
    const beat = setInterval(send, HEARTBEAT_MS);
    return () => {
      clearTimeout(first);
      clearInterval(beat);
    };
  }, [materialId, pageNumber, transport]);
}

function LiveDeviceControl({
  view,
  follow,
  onFollow,
  pane,
  onPane,
}: {
  readonly view: DeskView;
  readonly follow: boolean;
  readonly onFollow: (next: boolean) => void;
  readonly pane: FollowPane;
  readonly onPane: (next: FollowPane) => void;
}) {
  const { materials } = useStudy();
  const titleOf = (p: DeskPane | undefined) =>
    p
      ? `${materials.find((m) => m.id === p.materialId)?.title ?? "a material"} · p.${p.pageNumber}`
      : "";
  const where = view.panes.map(titleOf).join(" and ");
  const split = view.panes.length === 2;
  const name = view.deviceName || "iPad";
  return (
    <div className="flex shrink-0 items-center gap-1 pr-1">
      {follow && split && (
        <div
          role="radiogroup"
          aria-label={`Which side of ${name} to show`}
          className="flex items-center rounded-md bg-muted/70 p-0.5 text-[0.68rem]"
        >
          {(["left", "right", "both"] as const).map((p) => (
            <button
              key={p}
              type="button"
              role="radio"
              aria-checked={pane === p}
              title={p === "both" ? where : titleOf(view.panes[p === "left" ? 0 : 1])}
              onClick={() => onPane(p)}
              className={cx(
                "h-5 cursor-pointer rounded px-1.5 capitalize",
                pane === p
                  ? "bg-background text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {p}
            </button>
          ))}
        </div>
      )}
      <button
        type="button"
        aria-pressed={follow}
        onClick={() => onFollow(!follow)}
        title={
          follow
            ? `Showing the page ${name} is on (${where}). Click to stop.`
            : `${name} is on ${where}. Click to show the same page here.`
        }
        className={cx(
          "flex h-6 cursor-pointer items-center gap-1.5 rounded-md px-2 text-[0.68rem] font-medium transition-colors",
          follow
            ? "bg-success/10 text-success"
            : "text-muted-foreground hover:bg-accent hover:text-foreground",
        )}
      >
        <span aria-hidden className="relative flex size-1.5">
          {follow && (
            <span className="absolute inline-flex size-full animate-ping rounded-full bg-success opacity-60 motion-reduce:hidden" />
          )}
          <span className="relative inline-flex size-1.5 rounded-full bg-success" />
        </span>
        <span className="max-w-28 truncate">{follow ? `Following ${name}` : `Follow ${name}`}</span>
      </button>
    </div>
  );
}

/** Pointer + keyboard resize on the panel's left edge (RightPanelResizeHandle, t3code MIT). */
function ResizeHandle({
  width,
  clamp,
  onLive,
  onCommit,
}: {
  readonly width: number;
  readonly clamp: (w: number) => number;
  readonly onLive: (w: number | null) => void;
  readonly onCommit: (w: number) => void;
}) {
  const drag = useRef<{ readonly x: number; readonly w: number; last: number } | null>(null);
  const onLiveRef = useRef(onLive);
  onLiveRef.current = onLive;
  useEffect(
    () => () => {
      if (drag.current) {
        drag.current = null;
        document.documentElement.style.cursor = "";
        onLiveRef.current(null);
      }
    },
    [],
  );
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, w: width, last: width };
    document.documentElement.style.cursor = "col-resize";
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    d.last = clamp(d.w + (d.x - e.clientX));
    onLive(d.last);
  };
  const end = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    document.documentElement.style.cursor = "";
    if (e.currentTarget.hasPointerCapture(e.pointerId))
      e.currentTarget.releasePointerCapture(e.pointerId);
    onCommit(d.last);
    onLive(null);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 64 : 24;
    if (e.key === "ArrowLeft") onCommit(clamp(width + step));
    else if (e.key === "ArrowRight") onCommit(clamp(width - step));
    else if (e.key === "Home") onCommit(clamp(SIDE_VIEW_DEFAULT_WIDTH));
    else return;
    e.preventDefault();
  };
  return (
    <div
      role="separator"
      aria-label="Resize Side View"
      aria-orientation="vertical"
      aria-valuemin={SIDE_VIEW_MIN_WIDTH}
      aria-valuemax={clamp(SIDE_VIEW_MAX_WIDTH)}
      aria-valuenow={width}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={end}
      onPointerCancel={end}
      onDoubleClick={() => onCommit(clamp(SIDE_VIEW_DEFAULT_WIDTH))}
      onKeyDown={onKeyDown}
      title="Drag to resize · double-click to reset"
      className="group absolute inset-y-0 left-0 z-40 w-1 -translate-x-1/2 cursor-col-resize touch-none select-none outline-none max-lg:hidden any-pointer-coarse:w-2"
    >
      <span
        aria-hidden
        className="pointer-events-none absolute inset-y-0 left-1/2 w-px bg-transparent transition-colors duration-150 group-hover:bg-border group-focus-visible:bg-primary/60 group-active:bg-primary/60"
      />
    </div>
  );
}

export function TabContent({
  tab,
  active,
}: {
  readonly tab: SideTab;
  readonly active: boolean;
}): ReactNode {
  switch (tab.kind) {
    case "browser":
      return <BrowserTab tab={tab} active={active} />;
    case "material":
      return <MaterialViewer tab={tab} visible={active} />;
    case "flashcards":
      return <FlashcardsTab tab={tab} active={active} />;
    case "evidence":
      return tab.sourceId ? <EvidencePanel sourceId={tab.sourceId as SourceId} /> : null;
  }
}

/**
 * Resizable multi-tab panel: course materials, flashcards and citation evidence beside Plan and Ask,
 * or with `desk` the whole of Study mode.
 * Layout & ergonomics adapted from t3code PreviewPanelShell + RightPanelTabs (MIT).
 */
export function SideView({ desk = false }: { readonly desk?: boolean }) {
  const {
    sideView,
    setSideViewOpen,
    setSideViewMaximized,
    setSideViewWidth,
    floatTab,
    activateTab,
  } = useStudy();
  const { mode } = useHayzen();
  const { sidebarOpen } = useUi();
  const [liveWidth, setLiveWidth] = useState<number | null>(null);
  const [viewportWidth, setViewportWidth] = useState(() =>
    typeof window === "undefined" ? 1440 : window.innerWidth,
  );
  const open = desk || sideView.open;
  const ipad = useIpadFollow(mode === "live" && open);
  const activeTab = sideView.tabs.find((t) => t.id === sideView.activeTabId);
  useAnnounceDesktopView(mode === "live" && open, activeTab);
  const stripRef = useRef<HTMLDivElement>(null);
  const previousTab = useRef<string | null>(null);
  const [launcherKey, setLauncherKey] = useState(0);

  // Track viewport width so docked Side View fits beside the open sidebar without overwriting the persisted width.
  useEffect(() => {
    const onResize = () => setViewportWidth(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  // Bring the active tab into view in an overflowing strip.
  useEffect(() => {
    stripRef.current
      ?.querySelector('[data-active-tab="true"]')
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [sideView.activeTabId]);

  // Clear any active resize drag overlay if Side View closes or maximizes mid-drag.
  useEffect(() => {
    if (!sideView.open || sideView.maximized) {
      setLiveWidth(null);
      document.documentElement.style.cursor = "";
    }
  }, [sideView.open, sideView.maximized]);

  if (!open) return null;
  const clampWidth = (w: number) => clampSideViewWidth(w, { viewportWidth, sidebarOpen });
  const dockedWidth = clampWidth(sideView.width);
  const width = liveWidth ?? dockedWidth;
  const maximized = desk || sideView.maximized;
  // Floating tabs keep their place in the strip but show in their own windows, not here.
  const docked = sideView.tabs.filter((t) => !sideView.windows[t.id]);
  const showLauncher = !docked.some((t) => t.id === sideView.activeTabId);
  const showSurfaces = () => {
    if (!showLauncher) previousTab.current = sideView.activeTabId;
    activateTab(null);
    setLauncherKey((key) => key + 1);
  };
  const dismissSurfaces = () => {
    const tab = docked.find((t) => t.id === previousTab.current) ?? docked.at(-1);
    if (tab) activateTab(tab.id);
    else if (!desk) setSideViewOpen(false);
  };
  const popOut = () => {
    if (!sideView.activeTabId || showLauncher) return;
    floatTab(
      sideView.activeTabId,
      newWindowRect(dockedWidth, undefined, Object.keys(sideView.windows).length % 6),
    );
  };
  // Following an iPad with lecture and notes side by side: show both, the way the iPad does.
  // The same document on both sides is one tab, so it shows once.
  const splitTabs =
    ipad.shown.length === 2 &&
    !showLauncher &&
    ipad.shown[0]!.materialId !== ipad.shown[1]!.materialId
      ? ipad.shown.flatMap((p) => {
          const tab = docked.find((t) => t.kind === "material" && t.materialId === p.materialId);
          return tab ? [tab] : [];
        })
      : [];

  const windowFilled = Object.values(sideView.windows).some(
    (w) => !w.minimized && w.snapped === "fill",
  );

  return (
    <aside
      aria-label={desk ? "Desk" : "Side View"}
      data-side-view
      data-maximized={maximized || undefined}
      style={maximized ? undefined : ({ width: `${width}px` } as CSSProperties)}
      className={cx(
        "enter relative flex h-full min-h-0 min-w-0 flex-col bg-background",
        maximized ? "flex-1" : "shrink-0 border-l border-border",
        !desk &&
          "max-lg:fixed max-lg:inset-y-0 max-lg:right-0 max-lg:z-40 max-lg:w-full! max-lg:border-l-0 max-lg:shadow-lg/20",
      )}
    >
      {!maximized && !windowFilled && (
        <ResizeHandle
          width={width}
          clamp={clampWidth}
          onLive={setLiveWidth}
          onCommit={setSideViewWidth}
        />
      )}
      <div className="flex h-10 flex-none items-center gap-1 border-b border-border/70 pl-2 pr-1.5">
        <div
          ref={stripRef}
          role="tablist"
          aria-label="Side View tabs"
          className="flex h-full min-w-0 items-center gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          {sideView.tabs.map((tab) => (
            <SideViewTab
              key={tab.id}
              tab={tab}
              active={!showLauncher && tab.id === sideView.activeTabId}
            />
          ))}
        </div>
        <Button
          aria-label="Open a surface"
          title="Open a surface"
          size="icon-xs"
          variant="ghost-muted"
          className="shrink-0"
          onClick={showSurfaces}
        >
          <Plus className="size-3.5" />
        </Button>
        <div className="ml-auto flex shrink-0 items-center gap-0.5">
          {ipad.view && (
            <LiveDeviceControl
              view={ipad.view}
              follow={ipad.follow}
              onFollow={ipad.setFollow}
              pane={ipad.pane}
              onPane={ipad.setPane}
            />
          )}
          {!showLauncher && splitTabs.length !== 2 && (
            <Button
              size="icon-xs"
              variant="ghost-muted"
              className="max-lg:hidden"
              onClick={popOut}
              aria-label="Open in its own window"
              title="Open in its own window (or drag the tab out)"
            >
              <AppWindow />
            </Button>
          )}
          {!desk && (
            <>
              <Button
                size="icon-xs"
                variant="ghost-muted"
                className="max-lg:hidden"
                onClick={() => setSideViewMaximized(!maximized)}
                aria-label={maximized ? "Restore Side View" : "Maximize Side View"}
                title={maximized ? "Restore" : "Maximize"}
              >
                {maximized ? <Minimize2 /> : <Maximize2 />}
              </Button>
              <Button
                size="icon-xs"
                variant="ghost-muted"
                onClick={() => setSideViewOpen(false)}
                aria-label="Close Side View"
                title="Close Side View"
              >
                <PanelRightClose />
              </Button>
            </>
          )}
        </div>
      </div>
      {/* Iframes swallow pointer events; a shield keeps the resize drag smooth over PDFs. */}
      {liveWidth !== null && (
        <div aria-hidden className="absolute inset-0 top-10 z-30 cursor-col-resize" />
      )}
      <div className="flex min-h-0 flex-1 flex-col">
        {showLauncher && (
          <SurfaceLauncher
            key={launcherKey}
            library={<StudyLibrary />}
            onDismiss={dismissSurfaces}
          />
        )}
        {splitTabs.length === 2 && (
          <div className="@container flex min-h-0 flex-1 flex-col">
            <div className="flex min-h-0 flex-1 flex-col @xl:flex-row">
              {splitTabs.map((tab, i) => (
                <div
                  key={tab.id}
                  className={cx(
                    "flex min-h-0 min-w-0 flex-1 flex-col",
                    i === 1 && "border-t border-border @xl:border-t-0 @xl:border-l",
                  )}
                >
                  <MaterialViewer tab={tab} showTitle />
                </div>
              ))}
            </div>
          </div>
        )}
        {splitTabs.length !== 2 &&
          docked.map((tab) => {
            const active = !showLauncher && tab.id === sideView.activeTabId;
            return (
              <div
                key={tab.id}
                role="tabpanel"
                hidden={!active}
                className={cx("min-h-0 flex-1 flex-col", active ? "flex" : "hidden")}
              >
                <TabContent tab={tab} active={active} />
              </div>
            );
          })}
      </div>
    </aside>
  );
}
