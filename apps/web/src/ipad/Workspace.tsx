import { OfflineNotebookDesk } from "./OfflineNotebookDesk";
import type {
  ChatContextItem,
  Course,
  CourseId,
  CourseMaterial,
  DeskView,
  MaterialAnnotation,
  MaterialId,
  NoteFolder,
  NotebookPaper,
  SemesterView,
} from "@hayzen/contracts";
import {
  buildDayTimeline,
  getLocalParts,
  selectToday,
  visibleNotebookAnnotations,
} from "@hayzen/core";
import {
  BookOpen,
  CalendarDays,
  Columns2,
  LassoSelect,
  MonitorDown,
  PanelLeft,
  Sparkles,
} from "lucide-react";
import type { PDFPageProxy } from "pdfjs-dist";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { COURSE_COLOR, cx } from "~/lib/format";
import {
  isLassoSelection,
  renderLassoImage,
  selectionContextItem,
  textInLasso,
  type LassoPoint,
} from "~/lib/lasso";
import { acquirePdf, pageTextRuns } from "~/pdf/pdfjs";
import { errorMessage, type LiveRpcClient, type TransportStatus } from "~/rpc/client";
import {
  AnnotationSync,
  useAnnotations,
  useInkRecoveryCount,
  usePendingCount,
} from "./annotations";
import { NotebookPageControls, saveLocalNotebookFile } from "~/components/NotebookPageControls";
import { HayzenMark } from "~/components/HayzenMark";
import { AskPanel } from "./AskPanel";
import { CalendarSheet } from "./CalendarSheet";
import { DeskHome } from "./DeskHome";
import {
  classBar,
  classMaterials,
  todaysNotebookTitle,
  useClock,
  type ClassBar,
} from "./classMode";
import { useInkActions } from "./inkActions";
import { useSystemUndo } from "./systemUndo";
import { DEFAULT_TOOL, type Tool } from "./InkSurface";
import { PEN_COLORS, PEN_WIDTHS } from "./ink";
import { isWritable, Library, needsDownload } from "./Library";
import { AiMarginNotes } from "./AiMarginNotes";
import { MaterialDocument, NotebookDocument, Notice, type WritingProps } from "./MaterialDocument";
import { NoteSheet, type NoteDraft } from "./NoteSheet";
import type { PageStackHandle } from "./PageStack";
import { pen } from "./palm";
import {
  clampRatio,
  closePane,
  EmptyPane,
  PaneBar,
  PaneFrame,
  SplitDivider,
  toggleSplit,
  type Side,
} from "./Panes";
import { TodayList } from "./TodayList";
import { Toolbar, ToolButton } from "./Toolbar";

const OPEN_KEY = "hayzen.ipad.open";
const RIGHT_KEY = "hayzen.ipad.openRight";
const SPLIT_KEY = "hayzen.ipad.split";
const RATIO_KEY = "hayzen.ipad.splitRatio";
const FINGER_KEY = "hayzen.ipad.fingerDraws";
const PENCIL_KEY = "hayzen.ipad.pencilSeen";
/** The desktop drops a view it hasn't heard about for a while, so re-announce while idle. */
const HEARTBEAT_MS = 60_000;
const ANNOUNCE_MS = 120;

function readPref(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function writePref(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // ignore
  }
}

function useStatus(transport: LiveRpcClient): TransportStatus {
  const [status, setStatus] = useState(transport.status);
  useEffect(() => transport.onStatus(setStatus), [transport]);
  return status;
}

const SIDES: ReadonlyArray<Side> = ["left", "right"];

export function Workspace({
  transport,
  onForgetDevice,
}: {
  readonly transport: LiveRpcClient;
  readonly onForgetDevice: () => Promise<void>;
}) {
  const status = useStatus(transport);
  const statusRef = useRef(status);
  statusRef.current = status;
  const sync = useMemo(() => new AnnotationSync(transport), [transport]);
  useEffect(() => {
    sync.start();
    return () => sync.close();
  }, [sync]);
  const pending = usePendingCount(sync);
  const [offlineOpen, setOfflineOpen] = useState(false);
  const inkRecovery = useInkRecoveryCount(sync);

  // ── Semester + files ──
  const [semester, setSemester] = useState<SemesterView | null>(null);
  const courses: ReadonlyArray<Course> = semester?.courses ?? [];
  const [materials, setMaterials] = useState<ReadonlyArray<CourseMaterial>>([]);
  const [folders, setFolders] = useState<ReadonlyArray<NoteFolder>>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const reload = useCallback(async () => {
    try {
      const [semester, list, folderList] = await Promise.all([
        transport.call("semester.get"),
        transport.call("materials.list", {}),
        transport.call("folders.list", {}),
      ]);
      setSemester(semester);
      setMaterials(list);
      setFolders(folderList);
      setLoadError(null);
    } catch (err) {
      setLoadError(errorMessage(err));
    }
  }, [transport]);
  // The initial child effect can run before the parent connects. Fetch once the
  // socket is really open, including reconnects; the subscription only delivers later edits.
  useEffect(() => {
    if (status.kind === "open") void reload();
  }, [status.kind, reload]);
  useEffect(
    () => transport.subscribe("semester.subscribe", {}, () => void reload()),
    [transport, reload],
  );
  const replaceMaterial = (fresh: CourseMaterial) =>
    setMaterials((list) =>
      list.some((x) => x.id === fresh.id)
        ? list.map((x) => (x.id === fresh.id ? fresh : x))
        : [fresh, ...list],
    );

  // ── What's open: one document, or a lecture and your notes side by side ──
  const [ids, setIds] = useState<Readonly<Record<Side, string | null>>>(() => ({
    left: readPref(OPEN_KEY),
    right: readPref(RIGHT_KEY),
  }));
  const [split, setSplitState] = useState(() => readPref(SPLIT_KEY) === "1");
  const [focus, setFocus] = useState<Side>("left");
  const [ratio, setRatioState] = useState(() => clampRatio(Number(readPref(RATIO_KEY)) || 0.5));
  const [pages, setPages] = useState<Readonly<Record<Side, number>>>({ left: 1, right: 1 });
  const [libraryOpen, setLibraryOpen] = useState(() => !readPref(OPEN_KEY));
  const [downloading, setDownloading] = useState<ReadonlySet<string>>(new Set());
  const [actionError, setActionError] = useState<string | null>(null);
  const splitRef = useRef<HTMLDivElement>(null);

  const docs: Readonly<Record<Side, CourseMaterial | null>> = {
    left: materials.find((m) => m.id === ids.left) ?? null,
    right: split ? (materials.find((m) => m.id === ids.right) ?? null) : null,
  };
  const leftInk = useAnnotations(sync, docs.left?.id ?? null);
  const rightInk = useAnnotations(sync, docs.right?.id ?? null);
  const annotations: Readonly<Record<Side, ReadonlyArray<MaterialAnnotation>>> = {
    left: docs.left?.notebook ? visibleNotebookAnnotations(docs.left, leftInk) : leftInk,
    right: docs.right?.notebook ? visibleNotebookAnnotations(docs.right, rightInk) : rightInk,
  };
  const activeSide: Side = split ? focus : "left";
  const courseOf = (m: CourseMaterial | null) => courses.find((c) => c.id === m?.courseId);

  const stacks = useRef<Record<Side, PageStackHandle | null>>({ left: null, right: null });
  const positions = useRef<Record<Side, { page: number; offset: number }>>({
    left: { page: 1, offset: 0 },
    right: { page: 1, offset: 0 },
  });

  const show = (side: Side, id: string | null, page = 1) => {
    setIds((prev) => ({ ...prev, [side]: id }));
    writePref(side === "left" ? OPEN_KEY : RIGHT_KEY, id);
    positions.current[side] = { page, offset: 0 };
    setPages((prev) => ({ ...prev, [side]: page }));
  };

  const open = async (m: CourseMaterial, page = 1, side: Side = activeSide) => {
    setActionError(null);
    if (needsDownload(m)) {
      setDownloading((s) => new Set(s).add(m.id));
      try {
        replaceMaterial(await transport.call("materials.download", { id: m.id }));
      } catch (err) {
        setActionError(`${m.title}: ${errorMessage(err)}`);
        return;
      } finally {
        setDownloading((s) => {
          const next = new Set(s);
          next.delete(m.id);
          return next;
        });
      }
    }
    setLibraryOpen(false);
    if (docs[side]?.id === m.id) stacks.current[side]?.scrollToPage(page);
    else show(side, m.id, page);
  };

  const applyPanes = (next: ReturnType<typeof closePane>, leftPage?: number) => {
    if (next.left !== ids.left) show("left", next.left, leftPage ?? 1);
    if (next.right !== ids.right) show("right", next.right);
    setSplitState(next.split);
    writePref(SPLIT_KEY, next.split ? "1" : "0");
    setFocus(next.focus);
  };
  const setSplit = (on: boolean) =>
    applyPanes(toggleSplit({ left: ids.left, right: ids.right, split, focus }, on));
  const closeSide = (side: Side) =>
    applyPanes(
      closePane({ left: ids.left, right: ids.right, split, focus }, side),
      side === "left" ? positions.current.right.page : undefined,
    );
  const setRatio = (r: number) => {
    setRatioState(r);
    writePref(RATIO_KEY, r.toFixed(3));
  };

  // ── Desk link: tell the computer what's open, live ──
  const openRef = useRef<Record<Side, string | null>>({ left: null, right: null });
  openRef.current = { left: docs.left?.id ?? null, right: docs.right?.id ?? null };
  const announceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const announce = useCallback(() => {
    if (announceTimer.current) return;
    announceTimer.current = setTimeout(() => {
      announceTimer.current = null;
      if (statusRef.current.kind !== "open") return;
      const panes = SIDES.flatMap((side) => {
        const id = openRef.current[side];
        const at = positions.current[side];
        return id
          ? [
              {
                materialId: id as MaterialId,
                pageNumber: at.page,
                offset: Math.round(at.offset * 1000) / 1000,
              },
            ]
          : [];
      });
      if (panes.length > 0) void transport.call("desk.update", { panes }).catch(() => undefined);
    }, ANNOUNCE_MS);
  }, [transport]);
  useEffect(() => {
    announce();
    const beat = setInterval(announce, HEARTBEAT_MS);
    return () => clearInterval(beat);
  }, [announce, docs.left?.id, docs.right?.id, status.kind]);
  useEffect(() => () => clearTimeout(announceTimer.current ?? undefined), []);

  const track = useMemo(() => {
    const make = (side: Side) => ({
      onVisiblePage: (page: number) =>
        setPages((prev) => (prev[side] === page ? prev : { ...prev, [side]: page })),
      onPosition: (page: number, offset: number) => {
        positions.current[side] = { page, offset };
        announce();
      },
      handleRef: (h: PageStackHandle | null) => {
        stacks.current[side] = h;
      },
    });
    return { left: make("left"), right: make("right") };
  }, [announce]);

  // …and hear what the computer has open, for "Open from computer".
  const [desk, setDesk] = useState<DeskView | null>(null);
  useEffect(
    () =>
      transport.subscribe(
        "desk.subscribe",
        {},
        (view) => view.deviceId === "desktop" && setDesk(view),
      ),
    [transport],
  );
  const deskPane = desk?.panes[0];
  const deskDoc = deskPane
    ? materials.find((m) => m.id === deskPane.materialId && isWritable(m))
    : undefined;
  // Already on screen on either side? Then there's nothing to bring over.
  const deskIsHere = Boolean(
    deskDoc &&
    deskPane &&
    (split ? SIDES : (["left"] as const)).some(
      (side) => docs[side]?.id === deskDoc.id && pages[side] === deskPane.pageNumber,
    ),
  );

  // ── Notebooks and folders ──
  const [sheet, setSheet] = useState<NoteDraft | null>(null);
  // `undefined` is a real choice here: the library's "No class" section.
  const newNotebook = (courseId: CourseId | undefined, folderId?: NoteFolder["id"]) =>
    setSheet({
      kind: "notebook",
      title: `${new Date().toLocaleDateString(undefined, { month: "short", day: "numeric" })} notes`,
      courseId,
      folderId,
      paper: "lined",
    });
  const saveDraft = async (d: NoteDraft) => {
    if (d.kind === "folder") {
      const saved = await transport.call("folders.save", {
        ...(d.id ? { id: d.id } : {}),
        name: d.name,
        ...(d.courseId ? { courseId: d.courseId } : {}),
      });
      setFolders((list) => [saved, ...list.filter((f) => f.id !== saved.id)]);
      return;
    }
    if (d.id) {
      replaceMaterial(
        await transport.call("notebooks.update", {
          id: d.id,
          title: d.title,
          courseId: d.courseId ?? null,
          folderId: d.folderId ?? null,
        }),
      );
      return;
    }
    const created = await transport.call("notebooks.create", {
      title: d.title,
      paper: d.paper,
      ...(d.courseId ? { courseId: d.courseId } : {}),
      ...(d.folderId ? { folderId: d.folderId } : {}),
    });
    replaceMaterial(created);
    void open(created);
  };
  const deleteDraft = async (d: NoteDraft) => {
    if (!d.id) return;
    if (d.kind === "folder") {
      await transport.call("folders.delete", { id: d.id });
      setFolders((list) => list.filter((f) => f.id !== d.id));
      await reload();
      return;
    }
    await transport.call("notebooks.delete", { id: d.id });
    setMaterials((list) => list.filter((m) => m.id !== d.id));
    for (const side of SIDES) if (ids[side] === d.id) show(side, null);
  };
  const addPage = async (side: Side, notebook: CourseMaterial, paper: NotebookPaper) => {
    setActionError(null);
    if (!notebook.notebook) return;
    const position = notebook.notebook.pages.length + 1;
    try {
      replaceMaterial(
        await transport.call("notebooks.pages.edit", {
          id: notebook.id,
          expectedRevision: notebook.notebook.pageRevision ?? 0,
          edit: { kind: "insert", position, paper },
        }),
      );
      requestAnimationFrame(() => stacks.current[side]?.scrollToPage(position));
    } catch (err) {
      setActionError(`Couldn't add a page: ${errorMessage(err)}`);
    }
  };

  // ── Class mode: the class on now, and its lecture beside today's notes in one tap ──
  const now = useClock();
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const bar = useMemo(
    () =>
      semester
        ? classBar(selectToday(semester, now, tz).nextClass, getLocalParts(now, tz).minutesOfDay)
        : null,
    [semester, now, tz],
  );
  const local = getLocalParts(now, tz);
  const today = useMemo(
    () => (semester ? buildDayTimeline(semester, local.date, now, tz) : []),
    [semester, local.date, now, tz],
  );
  const barCourse = bar?.class.course;
  const barPair = barCourse
    ? classMaterials(materials, barCourse.id, todaysNotebookTitle(now))
    : null;
  const barOpen = Boolean(
    barPair?.notebook &&
    (barPair.lecture
      ? ids.left === barPair.lecture.id && split && ids.right === barPair.notebook.id
      : ids.left === barPair.notebook.id),
  );
  const openClass = async () => {
    if (!barCourse || !barPair) return;
    setActionError(null);
    try {
      let notebook = barPair.notebook;
      if (!notebook) {
        notebook = await transport.call("notebooks.create", {
          title: todaysNotebookTitle(now),
          paper: "lined",
          courseId: barCourse.id,
        });
        replaceMaterial(notebook);
      }
      if (!barPair.lecture) {
        applyPanes({ left: notebook.id, right: null, split: false, focus: "left" });
        return;
      }
      await open(barPair.lecture, 1, "left");
      applyPanes({ left: barPair.lecture.id, right: notebook.id, split: true, focus: "right" });
    } catch (err) {
      setActionError(`Couldn't open ${barCourse.code}: ${errorMessage(err)}`);
    }
  };

  // ── Tools ──
  const [tool, setTool] = useState<Tool>(DEFAULT_TOOL);
  const [penColor, setPenColor] = useState<string>(PEN_COLORS[0]);
  const [penWidth, setPenWidth] = useState<number>(PEN_WIDTHS[1]);
  const [highlighter, setHighlighter] = useState(0);
  const [fingerDraws, setFingerDraws] = useState(() => readPref(FINGER_KEY) === "1");
  // The first time a Pencil ever writes, fingers go back to scrolling, so a resting hand can't draw.
  // Turning finger writing back on after that is the student's call.
  useEffect(
    () =>
      pen.subscribe(() => {
        if (!pen.isDown || readPref(PENCIL_KEY)) return;
        writePref(PENCIL_KEY, "1");
        setFingerDraws(false);
        writePref(FINGER_KEY, "0");
      }),
    [],
  );
  // The ink's undo is mirrored into iPadOS's, so the system gestures and the Pencil palette work.
  const systemUndo = useRef<{ record: () => void } | null>(null);
  const ink = useInkActions(sync, () => systemUndo.current?.record());
  const liveOnlyUndo = () => {
    if (statusRef.current.kind === "open") ink.undo();
  };
  const liveOnlyRedo = () => {
    if (statusRef.current.kind === "open") ink.redo();
  };
  systemUndo.current = useSystemUndo(liveOnlyUndo, liveOnlyRedo);

  // ── Lasso → Ask Hayzen ──
  const [askOpen, setAskOpen] = useState(false);
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [selection, setSelection] = useState<ChatContextItem | null>(null);
  const lasso = async (
    side: Side,
    m: CourseMaterial,
    page: number,
    points: ReadonlyArray<LassoPoint>,
  ) => {
    const scope = split ? document.querySelector(`[data-pane="${side}"]`) : document;
    const pageEl = scope?.querySelector<HTMLElement>(`[data-stack-page="${page}"]`);
    const aspect = pageEl ? pageEl.offsetHeight / Math.max(1, pageEl.offsetWidth) : 11 / 8.5;
    if (!isLassoSelection(points, aspect)) return;
    const render = (source: PDFPageProxy | HTMLImageElement | null) =>
      renderLassoImage({
        page: source,
        annotations: annotations[side].filter((a) => a.pageNumber === page),
        polygon: points,
        aspect,
      });
    let text = "";
    let image: string | undefined;
    if (m.mimeType === "application/pdf" && m.sha256) {
      const pdf = acquirePdf(transport.fileUrl(m.sha256) ?? "");
      try {
        const pdfPage = await (await pdf.promise).getPage(page);
        image = await render(pdfPage);
        text = textInLasso(await pageTextRuns(pdfPage), points);
      } catch {
        // The picture still carries it.
      } finally {
        pdf.release();
      }
    }
    image ??= await render(pageEl?.querySelector("img") ?? null);
    setSelection(
      selectionContextItem({ material: m, course: courseOf(m), pageNumber: page, text, image }),
    );
    setAskOpen(true);
  };

  const renderDoc = (side: Side): ReactNode => {
    const m = docs[side];
    if (!m) return null;
    const writing: WritingProps = {
      annotations: annotations[side],
      tool,
      fingerDraws,
      onStroke: (n, s) => {
        if (statusRef.current.kind !== "open") {
          setActionError("Open Offline notebook to draft ink without a connection.");
          return;
        }
        return s.tool.kind === "lasso" ? void lasso(side, m, n, s.points) : ink.stroke(m, n, s);
      },
      onErase: (...args) => {
        if (statusRef.current.kind === "open") ink.erase(...args);
      },
      ...track[side],
      // Read once on mount, so a pane that remounts (split toggled) comes back where you were.
      initialPage: positions.current[side].page,
    };
    if (m.sourceKind === "notebook" && m.notebook) {
      return (
        <NotebookDocument
          key={m.id}
          pages={m.notebook.pages}
          onAddPage={(paper) => void addPage(side, m, paper)}
          {...writing}
        />
      );
    }
    const fileUrl = m.sha256 ? transport.fileUrl(m.sha256) : null;
    if (!isWritable(m) || !fileUrl)
      return (
        <Notice>
          {needsDownload(m)
            ? "This file isn't downloaded yet."
            : "Open this file on your computer."}
        </Notice>
      );
    return <MaterialDocument key={m.id} material={m} fileUrl={fileUrl} {...writing} />;
  };

  const renderMarginNotes = (side: Side) => {
    const id = docs[side]?.id;
    return id ? (
      <AiMarginNotes
        key={`${id}:${pages[side]}`}
        materialId={id}
        page={pages[side]}
        annotations={annotations[side]}
      />
    ) : null;
  };

  const currentBook = docs[activeSide];
  let body: ReactNode;
  if (split) {
    const rightCourse = courseOf(docs.left);
    body = (
      <div ref={splitRef} className="relative flex min-h-0 flex-1">
        <PaneFrame
          side="left"
          onFocus={() => setFocus("left")}
          style={{ width: `${ratio * 100}%` }}
          className="flex-none"
        >
          <PaneBar
            material={docs.left}
            course={courseOf(docs.left)}
            page={pages.left}
            focused={focus === "left"}
            onClose={() => closeSide("left")}
          />
          {renderMarginNotes("left")}
          {docs.left ? (
            renderDoc("left")
          ) : (
            <EmptyPane
              course={undefined}
              heading="Open on this side"
              notebooks={[]}
              onOpen={(m) => void open(m, 1, "left")}
              onNew={() => {
                setFocus("left");
                newNotebook(docs.right?.courseId);
              }}
              onLibrary={() => {
                setFocus("left");
                setLibraryOpen(true);
              }}
            />
          )}
        </PaneFrame>
        <SplitDivider container={splitRef} ratio={ratio} onRatio={setRatio} />
        <PaneFrame side="right" onFocus={() => setFocus("right")} className="flex-1">
          <PaneBar
            material={docs.right}
            course={courseOf(docs.right)}
            page={pages.right}
            focused={focus === "right"}
            onClose={() => closeSide("right")}
          />
          {renderMarginNotes("right")}
          {docs.right ? (
            renderDoc("right")
          ) : (
            <EmptyPane
              course={rightCourse}
              heading={docs.left?.sourceKind === "notebook" ? "Open on this side" : undefined}
              notebooks={materials
                .filter(
                  (m) =>
                    m.sourceKind === "notebook" &&
                    m.courseId === docs.left?.courseId &&
                    m.id !== docs.left?.id,
                )
                .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))}
              onOpen={(m) => void open(m, 1, "right")}
              onNew={() => {
                setFocus("right");
                newNotebook(docs.left?.courseId);
              }}
              onLibrary={() => {
                setFocus("right");
                setLibraryOpen(true);
              }}
            />
          )}
        </PaneFrame>
      </div>
    );
  } else if (docs.left) {
    body = (
      <div className="flex min-h-0 flex-1 flex-col">
        <PaneBar
          material={docs.left}
          course={courseOf(docs.left)}
          page={pages.left}
          focused
          onClose={() => show("left", null)}
        />
        {renderMarginNotes("left")}
        {renderDoc("left")}
      </div>
    );
  } else {
    body = (
      <DeskHome
        course={barCourse}
        courses={courses}
        materials={materials}
        message={loadError}
        onOpen={(m) => void open(m, 1, "left")}
        onNew={() => newNotebook(barCourse?.id)}
        onLibrary={() => setLibraryOpen(true)}
      />
    );
  }

  const writingOpen = Boolean(docs.left || docs.right);
  const changes = semester?.changes.filter((c) => c.status === "pending") ?? [];

  return (
    <div className="relative flex h-full flex-col bg-background text-foreground">
      <header className="hz-safe-top relative z-30 flex-none border-b-[1.5px] border-border bg-card">
        <div className="flex h-[52px] items-center gap-1.5 px-2.5">
          <HayzenMark className="mr-1.5 ml-1 h-[19px] w-[22px] text-foreground" />
          <span className="relative flex-none">
            <ToolButton
              icon={PanelLeft}
              label={
                changes.length > 0
                  ? `Library, today and ${changes.length} changes to approve`
                  : "Library, today and calendar"
              }
              onClick={() => setLibraryOpen(true)}
            />
            {changes.length > 0 && (
              <span
                aria-hidden
                className="pointer-events-none absolute top-1.5 right-1.5 size-2 rounded-full bg-foreground ring-2 ring-card"
              />
            )}
          </span>
          <ToolButton
            icon={Columns2}
            label={split ? "Show one side" : "Lecture and notes side by side"}
            active={split}
            onClick={() => setSplit(!split)}
          />
          {bar && <ClassStrip bar={bar} />}
          <div className="flex min-w-0 flex-1 justify-center-safe px-4">
            {writingOpen && (
              <Toolbar
                tool={tool}
                onTool={setTool}
                penColor={penColor}
                penWidth={penWidth}
                highlighter={highlighter}
                onPen={(c, w) => {
                  setPenColor(c);
                  setPenWidth(w);
                  setTool({ kind: "pen", color: c, width: w });
                }}
                onHighlighter={(i) => {
                  setHighlighter(i);
                  setTool({ kind: "highlighter", index: i });
                }}
                fingerDraws={fingerDraws}
                onFingerDraws={(on) => {
                  setFingerDraws(on);
                  writePref(FINGER_KEY, on ? "1" : "0");
                }}
                canUndo={status.kind === "open" && ink.canUndo}
                canRedo={status.kind === "open" && ink.canRedo}
                onUndo={liveOnlyUndo}
                onRedo={liveOnlyRedo}
                extraTools={
                  <ToolButton
                    icon={LassoSelect}
                    label="Lasso: circle anything to ask about it"
                    active={tool.kind === "lasso"}
                    onClick={() => setTool({ kind: "lasso" })}
                  />
                }
              />
            )}
          </div>
          {deskDoc && deskPane && !deskIsHere && (
            <button
              type="button"
              onClick={() => void open(deskDoc, deskPane.pageNumber)}
              title={`Open ${deskDoc.title}, page ${deskPane.pageNumber}, from your computer`}
              className="flex h-9 max-w-48 flex-none cursor-pointer items-center gap-1.5 rounded-[10px] border-[1.5px] border-border px-2.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <MonitorDown className="size-4 flex-none" />
              <span className="truncate">From computer</span>
            </button>
          )}
          {bar && !barOpen && (
            <button
              type="button"
              onClick={() => void openClass()}
              className="h-9 flex-none cursor-pointer rounded-[10px] border-[1.5px] border-(--button-edge) bg-(--surface-raised) px-3 text-[0.8rem] font-bold"
            >
              <span className="max-lg:hidden">
                {barPair?.lecture ? "Open lecture and notes" : "Open today's notes"}
              </span>
              <span className="lg:hidden">Open class</span>
            </button>
          )}
          <ToolButton
            icon={Sparkles}
            label="Ask Hayzen"
            active={askOpen}
            onClick={() => setAskOpen(!askOpen)}
          />
          <ToolButton
            icon={BookOpen}
            label="Offline notebook"
            active={offlineOpen}
            onClick={() => setOfflineOpen(true)}
          />
          <ConnectionDot status={status} pending={pending} />
        </div>
        {actionError && (
          <p
            className="border-t border-border/70 bg-error-surface px-4 py-1.5 text-xs text-destructive-foreground"
            role="alert"
          >
            {actionError}
          </p>
        )}
      </header>

      {inkRecovery > 0 && (
        <p className="border-b border-border bg-error-surface px-4 py-2 text-xs" role="status">
          {inkRecovery} ink {inkRecovery === 1 ? "change needs" : "changes need"} review. Saved on
          this device instead of sending to the wrong page.
          <button
            className="ml-2 cursor-pointer underline"
            type="button"
            onClick={() =>
              saveLocalNotebookFile(
                new Blob([sync.recoveryJson()], { type: "application/json" }),
                "hayzen-ink-recovery.json",
              )
            }
          >
            Save recovery copy
          </button>
          <button
            className="ml-2 cursor-pointer text-muted-foreground underline"
            type="button"
            onClick={() => sync.clearRecovery()}
          >
            Dismiss
          </button>
        </p>
      )}
      {currentBook?.notebook && (
        <NotebookPageControls
          key={currentBook.id}
          material={currentBook}
          page={pages[activeSide]}
          transport={transport}
          onLayout={(layout, page) => {
            replaceMaterial(layout);
            requestAnimationFrame(() => stacks.current[activeSide]?.scrollToPage(page));
          }}
        />
      )}
      {body}
      {offlineOpen && (
        <OfflineNotebookDesk
          transport={transport}
          online={status.kind === "open"}
          currentNotebook={docs[activeSide]?.notebook ? docs[activeSide]!.id : null}
          onClose={() => setOfflineOpen(false)}
          onForgetDevice={onForgetDevice}
        />
      )}

      {libraryOpen && (
        <div className="absolute inset-0 z-40 flex">
          <Library
            courses={courses}
            materials={materials}
            folders={folders}
            activeId={docs[activeSide]?.id ?? null}
            downloading={downloading}
            onOpen={(m) => void open(m)}
            onClose={() => setLibraryOpen(false)}
            top={
              semester && (
                <div className="mb-2 border-b-[1.5px] border-border pb-2">
                  <button
                    type="button"
                    onClick={() => {
                      setLibraryOpen(false);
                      setCalendarOpen(true);
                    }}
                    className="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 text-left text-sm font-medium hover:bg-accent/70"
                  >
                    <CalendarDays className="size-4.5 text-muted-foreground" /> Calendar
                  </button>
                  <TodayList
                    transport={transport}
                    semester={semester}
                    today={today}
                    nowMin={local.minutesOfDay}
                    changes={changes}
                  />
                </div>
              )
            }
            onNewNotebook={(courseId, folderId) => newNotebook(courseId, folderId)}
            onNewFolder={(courseId) => setSheet({ kind: "folder", name: "", courseId })}
            onEditNotebook={(m) =>
              setSheet({
                kind: "notebook",
                id: m.id,
                title: m.title,
                courseId: m.courseId,
                folderId: m.folderId,
                paper: "lined",
              })
            }
            onEditFolder={(f) =>
              setSheet({ kind: "folder", id: f.id, name: f.name, courseId: f.courseId })
            }
          />
          <button
            type="button"
            aria-label="Close library"
            className="flex-1 cursor-default bg-black/25"
            onClick={() => setLibraryOpen(false)}
          />
        </div>
      )}

      {calendarOpen && semester && (
        <CalendarSheet
          semester={semester}
          now={now}
          tz={tz}
          onClose={() => setCalendarOpen(false)}
        />
      )}

      {askOpen && (
        <AskPanel
          transport={transport}
          selection={selection}
          onSelectionUsed={() => setSelection(null)}
          onOpenMaterial={(id, page) => {
            const m = materials.find((x) => x.id === id);
            if (m && isWritable(m)) void open(m, page);
          }}
          onClose={() => {
            setAskOpen(false);
            setSelection(null);
          }}
        />
      )}

      {sheet && (
        <NoteSheet
          draft={sheet}
          courses={courses}
          folders={folders}
          onSave={saveDraft}
          onDelete={deleteDraft}
          onClose={() => setSheet(null)}
        />
      )}
    </div>
  );
}

/** The class on now or about to start, in the top bar: which, where (when there's room), and how long. */
function ClassStrip({ bar }: { readonly bar: ClassBar }) {
  const { meeting, course } = bar.class;
  const color = course ? COURSE_COLOR[course.color] : null;
  return (
    <div
      className="ml-1.5 flex min-w-0 flex-none items-center gap-2 text-[0.8rem] whitespace-nowrap"
      title={meeting.location ?? undefined}
    >
      <span aria-hidden className={cx("h-4 w-1 flex-none rounded-full", color?.bar)} />
      <span className={cx("font-mono font-bold", color?.text)}>{course?.code}</span>
      {meeting.location && (
        <span className="text-muted-foreground max-xl:hidden">{meeting.location} ·</span>
      )}
      {bar.kind === "now" ? (
        <span className="font-semibold tabular-nums">{bar.minutesLeft} min left</span>
      ) : (
        <span className="text-muted-foreground">
          {bar.startsIn <= 0 ? "starting now" : `in ${bar.startsIn} min`}
        </span>
      )}
    </div>
  );
}

function ConnectionDot({
  status,
  pending,
}: {
  readonly status: TransportStatus;
  readonly pending: number;
}) {
  const online = status.kind === "open";
  const label = online
    ? pending > 0
      ? `Syncing ${pending}…`
      : "Synced with your computer"
    : `Not connected to your computer${pending > 0 ? ` · ${pending} waiting` : ""}`;
  return (
    <span
      className="flex flex-none items-center gap-1.5 px-2 text-xs text-muted-foreground"
      title={label}
      role="status"
      aria-label={label}
    >
      <span
        className={cx(
          "size-2 rounded-full",
          online ? (pending > 0 ? "bg-amber-400" : "bg-emerald-500") : "bg-red-500",
        )}
      />
      {!online && (
        <span className="max-lg:hidden">{pending > 0 ? `Offline · ${pending}` : "Offline"}</span>
      )}
    </span>
  );
}
