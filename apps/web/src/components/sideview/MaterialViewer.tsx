import { pageIdentityAt, visibleNotebookAnnotations } from "@hayzen/core";
import { NotebookPageControls } from "~/components/NotebookPageControls";
import type {
  AnnotationTag,
  Course,
  CourseMaterial,
  InkStroke,
  MaterialAnnotation,
  MaterialPage,
  NotebookPageId,
  NormalizedRect,
} from "@hayzen/contracts";
import {
  AlertCircle,
  Check,
  ChevronLeft,
  ChevronRight,
  CloudDownload,
  FileText,
  LassoSelect,
  Layers,
  Loader2,
  MessageSquarePlus,
  Mic,
  Paperclip,
  Play,
  Sparkles,
  StickyNote,
  Trash2,
} from "lucide-react";
import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";
import { QuoteCandidateReview } from "~/components/annotations/QuoteCandidateReview";
import { pageStrokeWidth, projectPageRect } from "~/lib/page-annotation-geometry";
import { useAttachToAi } from "~/components/chat/ComposerContextChips";
import { CourseTag, MOD_KEY } from "~/components/bits";
import { Button } from "~/components/ui/button";
import { notifyFlashcardsChanged } from "~/lib/flashcardEvents";
import { cx, relativeTime } from "~/lib/format";
import {
  ANNOTATION_TONE,
  annotationContextItem,
  materialPageContextItem,
  MAX_CONTEXT_ITEMS,
  setDragContext,
  TAG_COLOR,
  TAG_LABEL,
} from "~/lib/studyContext";
import {
  isLassoSelection,
  MAX_SELECTION_CHARS,
  renderLassoImage,
  selectionContextItem,
  textInLasso,
  type LassoPoint,
} from "~/lib/lasso";
import { NOTEBOOK_ASPECT, paperBackground } from "~/lib/paper";
import { pageAspect, PdfPage, usePdfPage } from "~/pdf/PdfPage";
import { pageTextRuns } from "~/pdf/pdfjs";
import { usePdfDocument } from "~/pdf/usePdfDocument";
import { errorMessage, type RpcTransport } from "~/rpc/client";
import { useHayzen, useNow, useStudy, type SideTab } from "~/state/store";
import { LassoLayer } from "./LassoLayer";
import { MaterialIcon, materialMeta } from "./MaterialRow";

import { useLectureAudio } from "./LectureAudio";
import { formatAudioOffset } from "./lecture-capture";

const QUICK_TAGS: ReadonlyArray<AnnotationTag> = ["key", "confused", "exam", "formula"];
const AI_NOTES_KEY = "hayzen.sideView.aiNotes";
const NOTES_PANEL_KEY = "hayzen.sideView.notesPanel";

function readNotesFlag(): boolean {
  try {
    return localStorage.getItem(NOTES_PANEL_KEY) === "1";
  } catch {
    return false;
  }
}

/** The biggest page that fits whole inside the viewer, with a 16px margin all round. */
function fitWholePage(width: number, height: number, aspect: number, max = 1000): number {
  const byWidth = Math.max(0, width - 32);
  const byHeight = height > 0 ? Math.max(0, height - 32) / aspect : byWidth;
  return Math.min(byWidth, byHeight, max);
}

function readAiFlag(): boolean {
  try {
    return localStorage.getItem(AI_NOTES_KEY) !== "0";
  } catch {
    return true;
  }
}

function toneOf(a: Pick<MaterialAnnotation, "color" | "layer">) {
  return a.layer === "ai" ? ANNOTATION_TONE.purple : ANNOTATION_TONE[a.color];
}

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));

export interface NoteDraft {
  readonly text: string;
  readonly tag: AnnotationTag;
  readonly quote?: string;
  readonly pageId?: NotebookPageId | undefined;
}

export function NoteComposer({
  note,
  page,
  busy,
  onChange,
  onCancel,
  onSubmit,
}: {
  readonly note: NoteDraft;
  readonly page: number;
  readonly busy: boolean;
  readonly onChange: (next: NoteDraft) => void;
  readonly onCancel: () => void;
  readonly onSubmit: () => void;
}) {
  return (
    <form
      className="mx-2.5 mb-2 flex-none rounded-lg border border-border bg-card p-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (!note.text.trim() && !note.quote) return;
        onSubmit();
      }}
    >
      {note.quote && (
        <p className="mb-1.5 line-clamp-2 text-xs italic text-muted-foreground">“{note.quote}”</p>
      )}
      <textarea
        autoFocus
        rows={2}
        value={note.text}
        maxLength={8000}
        onChange={(e) => onChange({ ...note, text: e.target.value })}
        onKeyDown={(e) => {
          if (e.key === "Escape") onCancel();
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) e.currentTarget.form?.requestSubmit();
        }}
        placeholder={`Margin note on page ${page}…`}
        className="block w-full resize-none bg-transparent text-xs leading-relaxed outline-none placeholder:text-muted-foreground"
      />
      <div className="mt-1.5 flex flex-wrap items-center gap-1" data-note-tags>
        {(["key", "confused", "exam", "formula", "note"] as const).map((tag) => (
          <button
            key={tag}
            type="button"
            aria-pressed={note.tag === tag}
            onClick={() => onChange({ ...note, tag })}
            className={cx(
              "flex h-6 cursor-pointer items-center gap-1 rounded-md px-1.5 text-[0.68rem] transition-colors",
              note.tag === tag
                ? "bg-accent text-foreground"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            <span className={cx("size-1.5 rounded-full", ANNOTATION_TONE[TAG_COLOR[tag]].dot)} />
            {TAG_LABEL[tag]}
          </button>
        ))}
      </div>
      <div className="mt-2 flex items-center justify-end gap-1" data-note-actions>
        <span className="mr-auto text-[0.68rem] text-muted-foreground/70">{MOD_KEY}+Enter</span>
        <Button type="button" size="xs" variant="ghost-muted" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" size="xs" disabled={busy || (!note.text.trim() && !note.quote)}>
          Save
        </Button>
      </div>
    </form>
  );
}

export function AiNotesToggle({
  aiCount,
  showAi,
  onToggle,
}: {
  readonly aiCount: number;
  readonly showAi: boolean;
  readonly onToggle: () => void;
}) {
  if (aiCount === 0) return null;
  return (
    <Button
      size="xs"
      variant={showAi ? "secondary" : "ghost-muted"}
      aria-pressed={showAi}
      aria-label={showAi ? "Hide AI notes" : "Show AI notes"}
      onClick={onToggle}
      title={showAi ? "Hide notes written by Hayzen's AI" : "Show notes written by Hayzen's AI"}
    >
      <Sparkles className={showAi ? "text-fuchsia-500" : undefined} />
      <span>AI</span>
      <span className="tabular-nums">{aiCount}</span>
    </Button>
  );
}

export function AnnotationTagFilter({
  tagFilter,
  onChange,
}: {
  readonly tagFilter: AnnotationTag | null;
  readonly onChange: (next: AnnotationTag | null) => void;
}) {
  return (
    <div
      role="group"
      aria-label="Filter annotations by tag"
      className="flex flex-wrap items-center gap-1"
    >
      {QUICK_TAGS.map((tag) => (
        <button
          key={tag}
          type="button"
          aria-pressed={tagFilter === tag}
          onClick={() => onChange(tagFilter === tag ? null : tag)}
          title={tagFilter === tag ? `Clear ${TAG_LABEL[tag]} filter` : `Only ${TAG_LABEL[tag]}`}
          className={cx(
            "flex h-6 cursor-pointer items-center gap-1 rounded-md px-1.5 text-[0.68rem] transition-colors",
            tagFilter === tag
              ? "bg-accent text-foreground ring-1 ring-inset ring-border"
              : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
          )}
        >
          <span
            aria-hidden="true"
            className={cx("size-1.5 rounded-full", ANNOTATION_TONE[TAG_COLOR[tag]].dot)}
          />
          {TAG_LABEL[tag]}
        </button>
      ))}
    </div>
  );
}

const isBareInk = (a: MaterialAnnotation) =>
  a.kind === "ink" && !a.quote && !a.comment && !a.ocrText;

// ═════════════════════════════════════════════════════════════════════════════
// Page text: light Markdown blocks with inline highlight marks
// ═════════════════════════════════════════════════════════════════════════════
type Block =
  | { readonly kind: "h1" | "h2" | "p" | "formula"; readonly text: string }
  | { readonly kind: "list"; readonly items: ReadonlyArray<string> };

function toBlocks(text: string): Block[] {
  const blocks: Block[] = [];
  let list: string[] | null = null;
  const flushList = () => {
    if (list) blocks.push({ kind: "list", items: list });
    list = null;
  };
  for (const raw of text.replace(/\r\n/g, "\n").split("\n")) {
    const line = raw.trimEnd();
    if (!line.trim()) {
      flushList();
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line.trim());
    if (heading) {
      flushList();
      blocks.push({ kind: (heading[1]?.length ?? 1) === 1 ? "h1" : "h2", text: heading[2] ?? "" });
      continue;
    }
    const bullet = /^\s*(?:[-*•]|\d+\.)\s+(.*)$/.exec(line);
    if (bullet) {
      (list ??= []).push(bullet[1] ?? "");
      continue;
    }
    flushList();
    if (/^[A-Za-z][\w()]*\s*(<=|>=|=|≈|<|>)\s*\S/.test(line.trim()) && line.length < 120)
      blocks.push({ kind: "formula", text: line.trim() });
    else blocks.push({ kind: "p", text: line.trim() });
  }
  flushList();
  return blocks;
}

interface Mark {
  readonly start: number;
  readonly end: number;
  readonly ann: MaterialAnnotation;
}

function findMarks(text: string, anns: ReadonlyArray<MaterialAnnotation>): Mark[] {
  const marks: Mark[] = [];
  const lower = text.toLowerCase();
  for (const ann of anns) {
    const quote = ann.quote?.trim();
    if (!quote) continue;
    let start = text.indexOf(quote);
    if (start < 0) start = lower.indexOf(quote.toLowerCase());
    if (start >= 0) {
      marks.push({ start, end: start + quote.length, ann });
      continue;
    }
    // A quote that spans several blocks still marks each block it fully contains.
    if (text.length >= 12 && quote.toLowerCase().includes(lower.trim()))
      marks.push({ start: 0, end: text.length, ann });
  }
  marks.sort((a, b) => a.start - b.start || b.end - a.end);
  const out: Mark[] = [];
  let cursor = 0;
  for (const m of marks) {
    if (m.start < cursor) continue;
    out.push(m);
    cursor = m.end;
  }
  return out;
}

function renderInlineMd(text: string): ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).map((part, i) => {
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4)
      return (
        <strong key={i} className="font-semibold text-foreground">
          {part.slice(2, -2)}
        </strong>
      );
    if (part.startsWith("`") && part.endsWith("`") && part.length > 2)
      return <code key={i}>{part.slice(1, -1)}</code>;
    return <Fragment key={i}>{part}</Fragment>;
  });
}

function Highlighted({
  text,
  anns,
  focusedId,
  onFocusAnnotation,
}: {
  readonly text: string;
  readonly anns: ReadonlyArray<MaterialAnnotation>;
  readonly focusedId: string | null;
  readonly onFocusAnnotation: (id: string) => void;
}) {
  const marks = findMarks(text, anns);
  if (marks.length === 0) return <>{renderInlineMd(text)}</>;
  const parts: ReactNode[] = [];
  let cursor = 0;
  marks.forEach((m, i) => {
    if (m.start > cursor)
      parts.push(<Fragment key={`t${i}`}>{renderInlineMd(text.slice(cursor, m.start))}</Fragment>);
    const tone = toneOf(m.ann);
    const ai = m.ann.layer === "ai";
    parts.push(
      <mark
        key={`m${i}`}
        data-annotation-id={m.ann.id}
        onClick={() => onFocusAnnotation(m.ann.id)}
        title={`${ai ? "AI note" : TAG_LABEL[m.ann.tag]}${m.ann.comment ? ` — ${m.ann.comment}` : ""}`}
        className={cx(
          "-mx-0.5 cursor-pointer rounded-[3px] px-0.5 text-inherit transition-shadow",
          ai
            ? "bg-transparent underline decoration-fuchsia-500/80 decoration-dashed decoration-[1.5px] underline-offset-[3px]"
            : tone.mark,
          focusedId === m.ann.id && "ring-2 ring-primary/60",
        )}
      >
        {text.slice(m.start, m.end)}
      </mark>,
    );
    cursor = m.end;
  });
  if (cursor < text.length)
    parts.push(<Fragment key="tail">{renderInlineMd(text.slice(cursor))}</Fragment>);
  return <>{parts}</>;
}

// ═════════════════════════════════════════════════════════════════════════════
// Ink: strokes in [0..1] page coordinates (Apple Pencil / PDFKit compatible)
// ═════════════════════════════════════════════════════════════════════════════
function useElementSize<T extends HTMLElement>(): [(el: T | null) => void, number, number] {
  const [size, setSize] = useState({ width: 0, height: 0 });
  const observer = useRef<ResizeObserver | null>(null);
  const attached = useRef<T | null>(null);
  // Callers attach this through inline refs, which React detaches (null) and re-attaches on every
  // render. Re-measuring each time would set state each render and loop, so the same element is
  // measured once and keeps its observer; only a different element starts over.
  const ref = useCallback((el: T | null) => {
    if (!el || el === attached.current) return;
    observer.current?.disconnect();
    attached.current = el;
    const update = (width: number, height: number) =>
      setSize((prev) =>
        prev.width === width && prev.height === height ? prev : { width, height },
      );
    const box = el.getBoundingClientRect();
    update(box.width, box.height);
    observer.current = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect) update(rect.width, rect.height);
    });
    observer.current.observe(el);
  }, []);
  useEffect(() => () => observer.current?.disconnect(), []);
  return [ref, size.width, size.height];
}

/**
 * Renders ink strokes (and, for fixed-layout pages like images, highlight rects) over the page.
 * Text pages reflow, so their highlights are drawn as inline marks instead of rects.
 */
function InkOverlay({
  annotations,
  width,
  showRects = false,
}: {
  readonly annotations: ReadonlyArray<MaterialAnnotation>;
  readonly width: number;
  readonly showRects?: boolean;
}) {
  const strokes: Array<{ readonly key: string; readonly stroke: InkStroke }> = [];
  for (const a of annotations)
    a.strokes.forEach((s, i) => strokes.push({ key: `${a.id}:${i}`, stroke: s }));
  const rects: Array<{
    readonly key: string;
    readonly rect: NormalizedRect;
    readonly fill: string;
  }> = [];
  if (showRects)
    for (const a of annotations)
      a.rects.forEach((r, i) => {
        const rect = projectPageRect(r, 1, 1);
        if (rect) rects.push({ key: `${a.id}:r${i}`, rect, fill: toneOf(a).stroke });
      });
  if (strokes.length === 0 && rects.length === 0) return null;
  return (
    <svg
      aria-hidden
      className="pointer-events-none absolute inset-0 z-10 size-full"
      viewBox="0 0 1 1"
      preserveAspectRatio="none"
    >
      {rects.map(({ key, rect, fill }) => (
        <rect
          key={key}
          x={rect.x}
          y={rect.y}
          width={rect.w}
          height={rect.h}
          fill={fill}
          fillOpacity={0.28}
        />
      ))}
      {strokes.map(({ key, stroke }) => (
        <polyline
          key={key}
          points={stroke.points.map(([x, y]) => `${x},${y}`).join(" ")}
          fill="none"
          stroke={stroke.color}
          strokeOpacity={0.85}
          strokeWidth={pageStrokeWidth(stroke.width, width)}
          strokeLinecap="round"
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
        />
      ))}
    </svg>
  );
}

// ═════════════════════════════════════════════════════════════════════════════
// Annotation card
// ═════════════════════════════════════════════════════════════════════════════
function AnnotationCard({
  ann,
  material,
  course,
  focused,
  onFocus,
  onDelete,
  onMakeCard,
  audioCue,
  onListen,
}: {
  readonly ann: MaterialAnnotation;
  readonly material: CourseMaterial;
  readonly course: Course | undefined;
  readonly focused: boolean;
  readonly onFocus: () => void;
  readonly onDelete: () => void;
  readonly onMakeCard?: (() => void) | undefined;
  readonly audioCue?: number | undefined;
  readonly onListen?: (() => void) | undefined;
}) {
  const attach = useAttachToAi();
  const now = useNow();
  const tone = toneOf(ann);
  const ai = ann.layer === "ai";
  const [attached, setAttached] = useState(false);
  useEffect(() => {
    if (!attached) return;
    const t = setTimeout(() => setAttached(false), 1400);
    return () => clearTimeout(t);
  }, [attached]);
  return (
    <li
      draggable
      onDragStart={(e) => setDragContext(e, annotationContextItem(ann, material, course))}
      data-annotation-card={ann.id}
      className={cx(
        "group/ann relative cursor-pointer overflow-hidden rounded-lg border bg-card py-2 pl-3 pr-2 text-xs transition-colors",
        focused
          ? "border-primary/50 ring-1 ring-primary/30"
          : "border-border/70 hover:border-border",
      )}
      onClick={onFocus}
    >
      <span
        aria-hidden
        className={cx("absolute inset-y-0 left-0 w-[3px]", tone.bar, ai && "opacity-70")}
      />
      <div className="flex items-center gap-1.5">
        <span className={cx("font-semibold", tone.text)}>
          {ai ? "AI note" : TAG_LABEL[ann.tag]}
        </span>
        {ann.kind === "ink" && <span className="text-muted-foreground">· Ink</span>}
        {ann.kind === "note" && <span className="text-muted-foreground">· Margin note</span>}
        <span className="tabular-nums text-muted-foreground">· p.{ann.pageNumber}</span>
        <span className="ml-auto flex items-center gap-0.5 opacity-0 transition-opacity group-hover/ann:opacity-100 group-focus-within/ann:opacity-100 pointer-coarse:opacity-100">
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label="Attach to AI"
            title="Attach to AI"
            onClick={(e) => {
              e.stopPropagation();
              setAttached(attach(annotationContextItem(ann, material, course)));
            }}
          >
            {attached ? <Check className="text-success" /> : <Paperclip />}
          </Button>
          {onMakeCard && (
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label="Make flashcard"
              title="Make flashcard"
              onClick={(e) => {
                e.stopPropagation();
                onMakeCard();
              }}
            >
              <Layers />
            </Button>
          )}
          <Button
            size="icon-xs"
            variant="ghost-destructive"
            aria-label="Delete annotation"
            title="Delete"
            onClick={(e) => {
              e.stopPropagation();
              onDelete();
            }}
          >
            <Trash2 />
          </Button>
        </span>
      </div>
      {ann.quote && <p className="mt-1 line-clamp-3 italic text-foreground/80">“{ann.quote}”</p>}
      {ann.comment && (
        <p className="mt-1 whitespace-pre-line text-muted-foreground">{ann.comment}</p>
      )}
      {ann.ocrText && !ann.comment && <p className="mt-1 text-muted-foreground">{ann.ocrText}</p>}
      <QuoteCandidateReview material={material} ann={ann} />
      <div className="mt-1 flex items-center justify-between gap-1">
        <p className="text-[0.68rem] text-muted-foreground/70">
          {relativeTime(ann.updatedAt, now)}
        </p>
        {audioCue !== undefined && onListen && (
          <Button
            size="xs"
            variant="ghost-muted"
            aria-label={`Listen from ${formatAudioOffset(audioCue)}`}
            title={`Replay this part of the lecture from ${formatAudioOffset(audioCue)}`}
            className="shrink-0 text-primary"
            onClick={(e) => {
              e.stopPropagation();
              onListen();
            }}
          >
            <Play className="size-3 fill-current" />
            Replay <span className="font-mono tabular-nums">{formatAudioOffset(audioCue)}</span>
          </Button>
        )}
      </div>
    </li>
  );
}

// ═════════════════════════════════════════════════════════════════════════════
// Viewer
// ═════════════════════════════════════════════════════════════════════════════
export interface CardDraft {
  readonly front: string;
  readonly back: string;
  readonly pageNumber: number;
  readonly annotationId?: MaterialAnnotation["id"];
  readonly tag?: AnnotationTag;
}

export async function createMaterialFlashcard(
  transport: Pick<RpcTransport, "call">,
  material: Pick<CourseMaterial, "id" | "courseId">,
  draft: CardDraft,
): Promise<boolean> {
  const front = draft.front.trim();
  const back = draft.back.trim();
  if (!front || !back) return false;
  await transport.call("flashcards.create", {
    cards: [
      {
        materialId: material.id,
        pageNumber: draft.pageNumber,
        front,
        back,
        ...(material.courseId ? { courseId: material.courseId } : {}),
        ...(draft.annotationId ? { annotationId: draft.annotationId } : {}),
        ...(draft.tag && draft.tag !== "note" ? { tags: [draft.tag] } : {}),
      },
    ],
  });
  notifyFlashcardsChanged();
  return true;
}

interface SelectionDraft {
  readonly text: string;
  readonly rects: ReadonlyArray<NormalizedRect>;
  readonly x: number;
  readonly y: number;
}

type PageState =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly page: MaterialPage | null }
  | { readonly status: "error"; readonly message: string };

/** `showTitle` names the document in its own header, for when the tab strip doesn't (side by side). */
export function MaterialViewer({
  tab,
  showTitle = false,
  visible: paneVisible = true,
}: {
  readonly tab: SideTab;
  readonly showTitle?: boolean;
  readonly visible?: boolean;
}) {
  const { transport, semester, mode } = useHayzen();
  const {
    materials,
    reloadMaterials,
    fileUrl,
    setTabPage,
    onAnnotationOp,
    annotationEpoch,
    openFlashcardsTab,
    openBrowser,
  } = useStudy();
  const attach = useAttachToAi();
  const materialId = tab.materialId;

  // ── Material ──
  const listed = materials.find((m) => m.id === materialId);
  const [fetched, setFetched] = useState<CourseMaterial | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  useEffect(() => {
    setLoadError(null);
    if (!materialId || listed) return;
    let alive = true;
    transport.call("materials.get", { id: materialId }).then(
      (m) => alive && setFetched(m),
      (e) => alive && setLoadError(errorMessage(e)),
    );
    return () => {
      alive = false;
    };
  }, [materialId, listed, transport]);
  const material = listed ?? (fetched?.id === materialId ? fetched : null);
  const course = semester?.courses.find((c) => c.id === material?.courseId);
  const lectureAudio = useLectureAudio(
    transport,
    mode === "live" &&
      semester?.origin === "real" &&
      window.hayzen &&
      material &&
      !material.mimeType.startsWith("audio/") &&
      material.mimeType !== "application/vnd.hayzen.link"
      ? material.id
      : undefined,
    paneVisible,
  );

  const page = Math.max(
    1,
    Math.min(tab.pageNumber ?? 1, material?.notebook ? material.pageCount : Infinity),
  );

  const isPdf = material?.mimeType === "application/pdf";
  const isImage = material?.mimeType.startsWith("image/") ?? false;
  const notebook = material?.sourceKind === "notebook" ? material.notebook : undefined;
  const blobUrl = material?.sha256 ? fileUrl(material.sha256) : null;
  const hasDocument = Boolean(blobUrl) && (isPdf || isImage);
  const [view, setView] = useState<"document" | "text">("document");
  const showDocument = hasDocument && (isImage || view === "document");
  const pdf = usePdfDocument(isPdf && blobUrl ? blobUrl : null);
  const pdfPage = usePdfPage(pdf.doc, page);
  const pageCount = material?.pageCount || pdf.doc?.numPages || 0;
  const setPage = useCallback(
    (n: number) => setTabPage(tab.id, Math.max(1, pageCount > 0 ? Math.min(pageCount, n) : n)),
    [setTabPage, tab.id, pageCount],
  );

  // ── Page text (lazy, cached per material revision) ──
  const [pages, setPages] = useState<ReadonlyMap<number, PageState>>(new Map());
  const revision = material ? `${material.id}:${material.updatedAt}:${material.downloadState}` : "";
  const revisionRef = useRef(revision);
  revisionRef.current = revision;
  const requested = useRef(new Set<string>());
  useEffect(() => setPages(new Map()), [revision]);
  const canReadPages =
    Boolean(material) &&
    !isImage &&
    !notebook &&
    material?.downloadState !== "metadata" &&
    material?.downloadState !== "downloading";
  useEffect(() => {
    if (!material || !canReadPages) return;
    const key = `${revision}#${page}`;
    if (requested.current.has(key)) return;
    requested.current.add(key);
    setPages((prev) => new Map(prev).set(page, { status: "loading" }));
    const settle = (state: PageState) => {
      if (revisionRef.current === revision) setPages((prev) => new Map(prev).set(page, state));
    };
    transport
      .call("materials.readPages", { materialId: material.id, startPage: page, endPage: page })
      .then(
        (list) =>
          settle({ status: "ready", page: list.find((p) => p.pageNumber === page) ?? null }),
        (e) => {
          requested.current.delete(key);
          settle({ status: "error", message: errorMessage(e) });
        },
      );
  }, [material, canReadPages, revision, page, transport]);
  const pageState = pages.get(page);
  const pageText = pageState?.status === "ready" ? (pageState.page?.textContent ?? "") : "";

  // ── Annotations (+ live ops) ──
  const [annotations, setAnnotations] = useState<ReadonlyArray<MaterialAnnotation>>([]);
  const [annError, setAnnError] = useState<string | null>(null);
  useEffect(() => {
    setAnnError(null);
    if (!materialId) return;
    let alive = true;
    transport.call("annotations.list", { materialId }).then(
      (list) => alive && setAnnotations(list),
      (e) => alive && setAnnError(errorMessage(e)),
    );
    return () => {
      alive = false;
    };
  }, [materialId, transport, annotationEpoch]);
  const upsertLocal = useCallback((a: MaterialAnnotation) => {
    setAnnotations((prev) =>
      prev.some((x) => x.id === a.id) ? prev.map((x) => (x.id === a.id ? a : x)) : [...prev, a],
    );
  }, []);
  useEffect(
    () =>
      onAnnotationOp((op) => {
        if (op.materialId !== materialId) return;
        if (op.opType === "delete")
          setAnnotations((prev) => prev.filter((a) => a.id !== op.annotationId));
        else if (op.annotation) upsertLocal(op.annotation);
      }),
    [onAnnotationOp, materialId, upsertLocal],
  );

  const [showAi, setShowAiState] = useState(readAiFlag);
  const setShowAi = (v: boolean) => {
    setShowAiState(v);
    try {
      localStorage.setItem(AI_NOTES_KEY, v ? "1" : "0");
    } catch {
      // ignore
    }
  };
  const baseAnnotations = useMemo(
    () => (material?.notebook ? visibleNotebookAnnotations(material, annotations) : annotations),
    [annotations, material],
  );
  const visible = useMemo(
    () => baseAnnotations.filter((a) => showAi || a.layer !== "ai"),
    [baseAnnotations, showAi],
  );
  const onPage = useMemo(() => visible.filter((a) => a.pageNumber === page), [visible, page]);
  const aiCount = baseAnnotations.filter((a) => a.layer === "ai").length;

  // ── Focus / selection / notes ──
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [scope, setScope] = useState<"page" | "all">("page");
  const [tagFilter, setTagFilter] = useState<AnnotationTag | null>(null);
  const [selection, setSelection] = useState<SelectionDraft | null>(null);
  const [note, setNote] = useState<NoteDraft | null>(null);
  const [busy, setBusy] = useState(false);
  const [card, setCard] = useState<CardDraft | null>(null);
  const [cardSaved, setCardSaved] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [attachedPage, setAttachedPage] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [lassoOn, setLassoOn] = useState(false);
  const docScroller = useRef<HTMLDivElement | null>(null);
  const pageCard = useRef<HTMLDivElement | null>(null);
  const [pageWidthRef, pageWidth] = useElementSize<HTMLDivElement>();
  const [docWidthRef, docWidth, docHeight] = useElementSize<HTMLDivElement>();
  const [notesOpen, setNotesOpenState] = useState(readNotesFlag);
  const setNotesOpen = (v: boolean) => {
    setNotesOpenState(v);
    try {
      localStorage.setItem(NOTES_PANEL_KEY, v ? "1" : "0");
    } catch {
      // ignore
    }
  };
  const listRef = useRef<HTMLUListElement>(null);

  useEffect(() => {
    setSelection(null);
    setLassoOn(false);
    docScroller.current?.scrollTo({ top: 0 });
  }, [page]);
  // A whole page fits, so the wheel turns pages: one per gesture, however long a trackpad's momentum
  // keeps sending events. A page that still scrolls (zoomed text) scrolls instead.
  const wheel = useRef({ delta: 0, lockedUntilQuiet: false, quietTimer: 0 });
  const onWheel = (e: { deltaY: number; ctrlKey: boolean; currentTarget: HTMLDivElement }) => {
    const el = e.currentTarget;
    if (e.ctrlKey || el.scrollHeight > el.clientHeight + 1) return;
    const w = wheel.current;
    window.clearTimeout(w.quietTimer);
    w.quietTimer = window.setTimeout(() => {
      w.lockedUntilQuiet = false;
      w.delta = 0;
    }, 220);
    if (w.lockedUntilQuiet) return;
    w.delta += e.deltaY;
    if (Math.abs(w.delta) < 60) return;
    const next = page + (w.delta > 0 ? 1 : -1);
    w.delta = 0;
    w.lockedUntilQuiet = true;
    if (next >= 1 && (pageCount === 0 || next <= pageCount)) setPage(next);
  };
  useEffect(() => () => window.clearTimeout(wheel.current.quietTimer), []);
  useEffect(() => {
    if (!cardSaved) return;
    const t = setTimeout(() => setCardSaved(false), 2600);
    return () => clearTimeout(t);
  }, [cardSaved]);
  useEffect(() => {
    if (!attachedPage) return;
    const t = setTimeout(() => setAttachedPage(false), 1400);
    return () => clearTimeout(t);
  }, [attachedPage]);

  const focusAnnotation = (id: string) => {
    setFocusedId(id);
    setNotesOpenState(true);
    const ann = annotations.find((a) => a.id === id);
    if (ann && ann.pageNumber !== page) setPage(ann.pageNumber);
    requestAnimationFrame(() => {
      listRef.current
        ?.querySelector(`[data-annotation-card="${CSS.escape(id)}"]`)
        ?.scrollIntoView({ block: "nearest", behavior: "smooth" });
      docScroller.current
        ?.querySelector(`[data-annotation-id="${CSS.escape(id)}"]`)
        ?.scrollIntoView({ block: "center", behavior: "smooth" });
    });
  };

  const captureSelection = () => {
    const card = pageCard.current;
    const sel = window.getSelection();
    if (!card || !sel || sel.isCollapsed || sel.rangeCount === 0) {
      setSelection(null);
      return;
    }
    const range = sel.getRangeAt(0);
    if (!card.contains(range.commonAncestorContainer)) return;
    const text = sel.toString().replace(/\s+/g, " ").trim();
    if (text.length < 2) {
      setSelection(null);
      return;
    }
    const box = card.getBoundingClientRect();
    if (box.width <= 0 || box.height <= 0) return;
    const rects = Array.from(range.getClientRects())
      .filter((r) => r.width > 1 && r.height > 1)
      .slice(0, 32)
      .map((r) => ({
        x: clamp01((r.left - box.left) / box.width),
        y: clamp01((r.top - box.top) / box.height),
        w: clamp01(r.width / box.width),
        h: clamp01(r.height / box.height),
      }));
    const anchor = range.getBoundingClientRect();
    setSelection({
      text: text.slice(0, 4000),
      rects,
      x: Math.min(box.width - 24, Math.max(24, anchor.left + anchor.width / 2 - box.left)),
      y: Math.max(0, anchor.top - box.top),
    });
  };

  const save = async (input: {
    readonly kind: "highlight" | "note";
    readonly tag: AnnotationTag;
    readonly quote?: string;
    readonly comment?: string;
    readonly rects?: ReadonlyArray<NormalizedRect>;
    readonly pageId?: NotebookPageId | undefined;
  }) => {
    if (!material) return;
    setBusy(true);
    setActionError(null);
    try {
      const created = transport.call("annotations.upsert", {
        materialId: material.id,
        pageNumber: page,
        pageId: input.pageId ?? pageIdentityAt(material, page),
        kind: input.kind,
        tag: input.tag,
        color: TAG_COLOR[input.tag],
        layer: "student",
        ...(material.courseId ? { courseId: material.courseId } : {}),
        ...(input.quote ? { quote: input.quote } : {}),
        ...(input.comment ? { comment: input.comment } : {}),
        ...(input.rects && input.rects.length > 0 ? { rects: [...input.rects] } : {}),
      });
      lectureAudio.mark(created);
      const res = await created;
      upsertLocal(res.annotation);
      setFocusedId(res.annotation.id);
      window.getSelection()?.removeAllRanges();
      setSelection(null);
      setNote(null);
    } catch (err) {
      setActionError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id: string) => {
    let removed: MaterialAnnotation | undefined;
    setAnnotations((list) => {
      removed = list.find((a) => a.id === id);
      return list.filter((a) => a.id !== id);
    });
    try {
      await transport.call("annotations.delete", { id: id as MaterialAnnotation["id"] });
    } catch (err) {
      if (removed) {
        const restore = removed;
        setAnnotations((list) =>
          list.some((a) => a.id === restore.id) ? list : [...list, restore],
        );
      }
      setActionError(errorMessage(err));
    }
  };

  /** Opens the inline card editor with sensible defaults: the passage is the answer, the student's note (or a recall prompt) the question. */
  const draftCard = (source: {
    readonly text: string;
    readonly pageNumber: number;
    readonly comment?: string | undefined;
    readonly annotation?: MaterialAnnotation | undefined;
  }) => {
    if (!material) return;
    const passage = source.text.replace(/\s+/g, " ").trim();
    const comment = source.comment?.trim();
    const front =
      comment && passage
        ? comment
        : `What's the key idea on p.${source.pageNumber} of “${material.title}”?`;
    setNote(null);
    setSelection(null);
    window.getSelection()?.removeAllRanges();
    setCardSaved(false);
    setCard({
      front: front.slice(0, 2000),
      back: (passage || comment || "").slice(0, 4000),
      pageNumber: source.pageNumber,
      ...(source.annotation
        ? { annotationId: source.annotation.id, tag: source.annotation.tag }
        : {}),
    });
  };

  const saveCard = async (draft: CardDraft) => {
    if (!material) return;
    if (!draft.front.trim() || !draft.back.trim()) return;
    setBusy(true);
    setActionError(null);
    try {
      await createMaterialFlashcard(transport, material, draft);
      setCard(null);
      setCardSaved(true);
    } catch (err) {
      setActionError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const download = async () => {
    if (!material) return;
    setDownloading(true);
    setActionError(null);
    try {
      const next = await transport.call("materials.download", { id: material.id });
      setFetched(next);
      await reloadMaterials();
    } catch (err) {
      setActionError(errorMessage(err));
    } finally {
      setDownloading(false);
    }
  };

  const fullMessage = `A message can carry up to ${MAX_CONTEXT_ITEMS} attachments. Remove one first.`;
  const attachPage = () => {
    if (!material) return;
    const ok = attach(materialPageContextItem(material, page, course, pageText || undefined));
    if (ok) setAttachedPage(true);
    setActionError(ok ? null : fullMessage);
  };

  if (!materialId) return null;
  if (!material) {
    return (
      <div className="flex flex-1 items-center justify-center p-6 text-sm text-muted-foreground">
        {loadError ? (
          <span className="flex items-center gap-2 text-destructive-foreground">
            <AlertCircle className="size-4" /> {loadError}
          </span>
        ) : (
          <span className="flex items-center gap-2">
            <Loader2 className="size-4 animate-spin" /> Opening material…
          </span>
        )}
      </div>
    );
  }

  const needsDownload =
    !material.sha256 &&
    (material.downloadState === "metadata" || material.downloadState === "error");
  // Page chips ask for the page; a selection must keep the exact words even if that page is already attached.
  const attachSelection = (text: string, image?: string) => {
    if (!text && !image) {
      setActionError("Couldn't capture that area. Try again or attach the page.");
      return;
    }
    if (text.length > MAX_SELECTION_CHARS) {
      setActionError(`Select up to ${MAX_SELECTION_CHARS} characters or attach the whole page.`);
      return;
    }
    if (!attach(selectionContextItem({ material, course, pageNumber: page, text, image }))) {
      setActionError(fullMessage);
      return;
    }
    setActionError(null);
    setSelection(null);
  };
  // Handwriting shows on the page itself; a card per pen stroke would bury the real notes.
  const listItems = (scope === "page" ? onPage : visible).filter(
    (a) => !isBareInk(a) && (!tagFilter || a.tag === tagFilter),
  );
  const textAnns = onPage.filter((a) => a.kind !== "ink");
  const inkAnns = onPage.filter((a) => a.strokes.length > 0);

  const selectionPopover = selection && (
    <div
      data-selection-popover
      role="toolbar"
      aria-label="Annotate selection"
      onMouseDown={(e) => e.preventDefault()}
      style={{ left: selection.x, top: selection.y }}
      className="dropdown-glass absolute z-20 flex -translate-x-1/2 -translate-y-[calc(100%+6px)] items-center gap-0.5 rounded-lg p-1 shadow-lg/10"
    >
      {QUICK_TAGS.map((tag) => (
        <button
          key={tag}
          type="button"
          disabled={busy}
          onClick={() =>
            void save({
              kind: "highlight",
              tag,
              quote: selection.text,
              ...(showDocument ? { rects: selection.rects } : {}),
            })
          }
          className="flex h-6 cursor-pointer items-center gap-1 rounded-md px-1.5 text-xs text-foreground hover:bg-accent disabled:opacity-50"
          title={`Highlight as ${TAG_LABEL[tag]}`}
        >
          <span
            aria-hidden
            className={cx("size-2 rounded-full", ANNOTATION_TONE[TAG_COLOR[tag]].dot)}
          />
          {TAG_LABEL[tag]}
        </button>
      ))}
      <span aria-hidden className="mx-0.5 h-4 w-px bg-border" />
      <button
        type="button"
        onClick={() => {
          setNote({ text: "", tag: "note", quote: selection.text });
          setSelection(null);
        }}
        className="flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
        title="Add a margin note"
        aria-label="Add a margin note"
      >
        <StickyNote className="size-3.5" />
      </button>
      <button
        type="button"
        onClick={() => draftCard({ text: selection.text, pageNumber: page })}
        className="flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
        title="Make flashcard"
        aria-label="Make a flashcard from this selection"
      >
        <Layers className="size-3.5" />
      </button>
      <button
        type="button"
        onClick={() => attachSelection(selection.text)}
        className="flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
        title="Ask AI about this"
        aria-label="Ask AI about this selection"
      >
        <Sparkles className="size-3.5" />
      </button>
    </div>
  );

  // ── Lasso: draw around part of the page and ask Hayzen about it ──
  const canLasso = Boolean(notebook) || (showDocument && isPdf);
  const askAbout = async (points: ReadonlyArray<LassoPoint>) => {
    setLassoOn(false);
    const card = pageCard.current;
    if (!card || !material) return;
    const aspect = card.offsetHeight / Math.max(1, card.offsetWidth);
    if (!isLassoSelection(points, aspect)) return;
    const page = notebook ? null : pdfPage;
    let text = "";
    if (page) {
      try {
        text = textInLasso(await pageTextRuns(page), points);
      } catch {
        // The picture still carries it.
      }
    }
    const image = await renderLassoImage({ page, annotations: onPage, polygon: points, aspect });
    attachSelection(text, image);
  };

  const pageCardHandlers = {
    onMouseUp: captureSelection,
    onMouseDown: (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest("[data-selection-popover]")) setSelection(null);
    },
  };

  // ── Document area ──
  let documentArea: ReactNode;
  if (needsDownload) {
    documentArea = (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center">
        <span className="grid size-10 place-items-center rounded-xl border border-border bg-card text-muted-foreground">
          <CloudDownload className="size-5" />
        </span>
        <div>
          <p className="text-sm font-medium">
            {material.downloadState === "error" ? "The last download failed" : "Not downloaded yet"}
          </p>
          <p className="mt-1 max-w-xs text-xs text-muted-foreground">
            {material.error ??
              "Hayzen only knows this file's name so far. Download it once to read, search and annotate it offline."}
          </p>
        </div>
        <Button size="sm" onClick={() => void download()} disabled={downloading}>
          {downloading ? <Loader2 className="animate-spin" /> : <CloudDownload />}
          {downloading ? "Downloading…" : "Download"}
        </Button>
      </div>
    );
  } else if (material.downloadState === "downloading") {
    documentArea = (
      <div className="flex h-full items-center justify-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" /> Downloading…
      </div>
    );
  } else if (showDocument && isPdf && blobUrl) {
    const fit = fitWholePage(docWidth, docHeight, pageAspect(pdfPage));
    documentArea =
      pdf.status === "error" ? (
        <p className="flex h-full items-center justify-center gap-2 p-6 text-sm text-destructive-foreground">
          <AlertCircle className="size-4" /> {pdf.message}
        </p>
      ) : (
        <div className="flex min-h-full items-center justify-center p-4">
          <div
            ref={(el) => {
              pageCard.current = el;
            }}
            {...pageCardHandlers}
            className="relative rounded-sm shadow-md ring-1 ring-black/5"
          >
            <PdfPage page={pdfPage} width={fit} textLayer>
              <InkOverlay annotations={onPage} width={fit} showRects />
            </PdfPage>
            {lassoOn && <LassoLayer onDone={(pts) => void askAbout(pts)} />}
            {selectionPopover}
          </div>
        </div>
      );
  } else if (notebook) {
    const fit = fitWholePage(docWidth, docHeight, NOTEBOOK_ASPECT);
    documentArea = (
      <div className="flex min-h-full items-center justify-center p-4">
        <div
          ref={(el) => {
            pageCard.current = el;
          }}
          className="relative rounded-sm bg-white shadow-md ring-1 ring-black/5"
          style={{
            width: fit,
            height: fit * NOTEBOOK_ASPECT,
            ...paperBackground(notebook.pages[page - 1]?.paper ?? "blank", fit),
          }}
        >
          <InkOverlay annotations={onPage} width={fit} />
          {lassoOn && <LassoLayer onDone={(pts) => void askAbout(pts)} />}
        </div>
      </div>
    );
  } else if (isImage && blobUrl) {
    documentArea = (
      <div className="flex min-h-full items-start justify-center p-4">
        <div
          ref={pageWidthRef}
          className="relative inline-block max-w-full overflow-hidden rounded-lg border border-border shadow-xs"
        >
          <img
            src={blobUrl}
            alt={material.title}
            referrerPolicy="no-referrer"
            className="block max-h-[80vh] max-w-full"
            draggable={false}
          />
          <InkOverlay annotations={onPage} width={pageWidth} showRects />
        </div>
      </div>
    );
  } else {
    const blocks = toBlocks(pageText);
    documentArea = (
      <div className="px-4 py-4">
        <div
          ref={(el) => {
            pageCard.current = el;
            pageWidthRef(el);
          }}
          {...pageCardHandlers}
          className="relative mx-auto max-w-[760px] rounded-xl border border-border/70 bg-card px-6 py-5 text-[0.875rem] leading-[1.7] text-foreground/90 shadow-xs/5"
        >
          {pageState?.status === "loading" || !pageState ? (
            <div className="space-y-2.5" aria-label="Loading page">
              <div className="h-5 w-2/3 animate-pulse rounded bg-muted" />
              <div className="h-3.5 w-full animate-pulse rounded bg-muted" />
              <div className="h-3.5 w-11/12 animate-pulse rounded bg-muted" />
              <div className="h-3.5 w-4/5 animate-pulse rounded bg-muted" />
            </div>
          ) : pageState.status === "error" ? (
            <p className="flex items-center gap-2 text-sm text-destructive-foreground">
              <AlertCircle className="size-4" /> {pageState.message}
            </p>
          ) : blocks.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No extracted text on this page
              {isPdf && hasDocument ? " — switch to Document to see it." : "."}
            </p>
          ) : (
            <div className="space-y-3">
              {blocks.map((b, i) => {
                const hl = (text: string) => (
                  <Highlighted
                    text={text}
                    anns={textAnns}
                    focusedId={focusedId}
                    onFocusAnnotation={focusAnnotation}
                  />
                );
                switch (b.kind) {
                  case "h1":
                    return (
                      <h2
                        key={i}
                        className="text-[1.05rem] font-semibold leading-snug tracking-tight text-foreground"
                      >
                        {hl(b.text)}
                      </h2>
                    );
                  case "h2":
                    return (
                      <h3 key={i} className="pt-1 text-[0.9rem] font-semibold text-foreground">
                        {hl(b.text)}
                      </h3>
                    );
                  case "formula":
                    return (
                      <p
                        key={i}
                        className="rounded-md bg-muted/60 px-2.5 py-1 font-mono text-[0.8rem] text-foreground"
                      >
                        {hl(b.text)}
                      </p>
                    );
                  case "list":
                    return (
                      <ul key={i} className="list-disc space-y-1 pl-5 marker:text-muted-foreground">
                        {b.items.map((item, j) => (
                          <li key={j}>{hl(item)}</li>
                        ))}
                      </ul>
                    );
                  case "p":
                    return <p key={i}>{hl(b.text)}</p>;
                }
              })}
            </div>
          )}
          <InkOverlay annotations={inkAnns} width={pageWidth} />
          {selectionPopover}
        </div>
      </div>
    );
  }

  const noteCount = visible.filter((a) => !isBareInk(a)).length;
  const panelOpen = notesOpen || Boolean(note) || Boolean(card) || cardSaved;

  return (
    <div className="@container flex min-h-0 flex-1 flex-col">
      {/* One row: page, then the tools for it. The tab strip already names the document unless it's side by side. */}
      <div className="flex h-10 flex-none items-center gap-1 border-b border-border/70 px-1.5">
        {showTitle && (
          <div
            className="flex min-w-0 flex-1 items-center gap-1.5 pl-1"
            title={[material.title, material.modulePath, materialMeta(material)]
              .filter(Boolean)
              .join(" · ")}
          >
            <MaterialIcon material={material} className="shrink-0 text-muted-foreground" />
            <span className="truncate text-[0.8125rem] font-medium">{material.title}</span>
            <span className="hidden shrink-0 @md:inline">
              <CourseTag course={course} />
            </span>
          </div>
        )}
        <div className="flex shrink-0 items-center">
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label="Previous page"
            disabled={page <= 1}
            onClick={() => setPage(page - 1)}
          >
            <ChevronLeft />
          </Button>
          <span
            className="min-w-[3.25rem] text-center text-xs tabular-nums text-muted-foreground"
            aria-label={`Page ${page}${pageCount > 0 ? ` of ${pageCount}` : ""}`}
          >
            {page}
            {pageCount > 0 ? ` / ${pageCount}` : ""}
          </span>
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label="Next page"
            disabled={pageCount > 0 && page >= pageCount}
            onClick={() => setPage(page + 1)}
          >
            <ChevronRight />
          </Button>
        </div>
        {!showTitle && <span className="flex-1" />}
        <div className="flex shrink-0 items-center gap-0.5">
          {hasDocument && isPdf && (
            <div
              role="radiogroup"
              aria-label="View"
              className="mr-0.5 flex items-center rounded-md bg-muted/60 p-0.5 text-xs"
            >
              {(["document", "text"] as const).map((v) => (
                <button
                  key={v}
                  type="button"
                  role="radio"
                  aria-checked={view === v}
                  onClick={() => setView(v)}
                  title={
                    v === "document"
                      ? "The page as it looks"
                      : "The page's text, with your highlights"
                  }
                  className={cx(
                    "h-5 cursor-pointer rounded-[5px] px-2 transition-colors",
                    view === v
                      ? "bg-background text-foreground shadow-xs/5"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {v === "document" ? "Page" : "Text"}
                </button>
              ))}
            </div>
          )}
          {lectureAudio.capability && (
            <Button
              size="icon-xs"
              variant={lectureAudio.open ? "secondary" : "ghost-muted"}
              aria-pressed={lectureAudio.open}
              aria-label="Lecture audio"
              title="Lecture audio"
              disabled={lectureAudio.busy}
              onClick={lectureAudio.toggle}
            >
              <Mic />
            </Button>
          )}
          {canLasso && (
            <Button
              size="icon-xs"
              variant={lassoOn ? "secondary" : "ghost-muted"}
              aria-pressed={lassoOn}
              aria-label="Ask about an area"
              onClick={() => setLassoOn(!lassoOn)}
              title="Ask about an area: draw around part of the page"
            >
              <LassoSelect />
            </Button>
          )}
          <AiNotesToggle aiCount={aiCount} showAi={showAi} onToggle={() => setShowAi(!showAi)} />
          <Button
            size="xs"
            variant={panelOpen ? "secondary" : "ghost-muted"}
            aria-pressed={panelOpen}
            aria-label="Notes and highlights"
            onClick={() => {
              if (panelOpen) {
                setNote(null);
                setCard(null);
                setCardSaved(false);
              }
              setNotesOpen(!panelOpen);
            }}
            title="Notes and highlights"
          >
            <StickyNote />
            {noteCount > 0 && <span className="tabular-nums">{noteCount}</span>}
          </Button>
          {material.remoteUrl &&
            (material.mimeType === "text/html" || material.downloadState === "error") && (
              <Button
                size="xs"
                variant="ghost-muted"
                onClick={() => openBrowser(material.remoteUrl, course?.universityId)}
              >
                Brightspace
              </Button>
            )}
          <Button
            size="icon-xs"
            variant="ghost-muted"
            onClick={attachPage}
            disabled={needsDownload}
            aria-label="Attach page to AI"
            title="Attach this page to your next AI message"
          >
            {attachedPage ? <Check className="text-success" /> : <Paperclip />}
          </Button>
        </div>
      </div>
      {lectureAudio.panel}

      {material?.notebook && (
        <NotebookPageControls
          key={material.id}
          material={material}
          page={page}
          transport={transport}
          onLayout={(next, p) => {
            setFetched(next);
            setTabPage(tab.id, Math.max(1, Math.min(next.pageCount, p)));
            void reloadMaterials();
          }}
        />
      )}

      {(actionError || annError) && (
        <p
          role="alert"
          className="flex flex-none items-center gap-1.5 border-b border-border/70 bg-error-surface px-3 py-1.5 text-xs text-destructive-foreground"
        >
          <AlertCircle className="size-3.5 shrink-0" /> {actionError ?? annError}
          <button
            type="button"
            className="ml-auto cursor-pointer underline-offset-2 hover:underline"
            onClick={() => {
              setActionError(null);
              setAnnError(null);
            }}
          >
            Dismiss
          </button>
        </p>
      )}

      <div className="flex min-h-0 flex-1 flex-col @3xl:flex-row">
        <div
          ref={(el) => {
            docScroller.current = el;
            docWidthRef(el);
          }}
          onWheel={onWheel}
          className="relative min-h-0 flex-1 overflow-y-auto"
        >
          {documentArea}
        </div>

        {/* Annotation bar: closed unless asked for, so the page gets the room */}
        {panelOpen && (
          <section
            aria-label="Annotations"
            className="flex max-h-[42%] min-h-0 flex-none flex-col border-t border-border/70 bg-background @3xl:max-h-none @3xl:w-[300px] @3xl:border-l @3xl:border-t-0"
          >
            <div className="flex flex-none flex-col gap-1.5 px-2.5 pb-1.5 pt-2">
              <div className="flex items-center gap-1">
                <div
                  role="radiogroup"
                  aria-label="Annotation scope"
                  className="flex items-center rounded-md bg-muted/60 p-0.5 text-xs"
                >
                  {(["page", "all"] as const).map((s) => (
                    <button
                      key={s}
                      type="button"
                      role="radio"
                      aria-checked={scope === s}
                      onClick={() => setScope(s)}
                      className={cx(
                        "h-5 cursor-pointer rounded-[5px] px-2 tabular-nums transition-colors",
                        scope === s
                          ? "bg-background text-foreground shadow-xs/5"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {s === "page"
                        ? `This page ${onPage.filter((a) => !isBareInk(a)).length}`
                        : `All ${visible.filter((a) => !isBareInk(a)).length}`}
                    </button>
                  ))}
                </div>
                <Button
                  size="xs"
                  variant="ghost-muted"
                  className="ml-auto"
                  onClick={() =>
                    setNote({ text: "", tag: "note", pageId: pageIdentityAt(material, page) })
                  }
                  disabled={needsDownload}
                >
                  <MessageSquarePlus /> Note
                </Button>
              </div>
              <AnnotationTagFilter tagFilter={tagFilter} onChange={setTagFilter} />
            </div>

            {note && (
              <NoteComposer
                note={note}
                page={page}
                busy={busy}
                onChange={setNote}
                onCancel={() => setNote(null)}
                onSubmit={() => {
                  void save({
                    kind: note.quote ? "highlight" : "note",
                    tag: note.tag,
                    pageId: note.pageId,
                    ...(note.quote ? { quote: note.quote } : {}),
                    ...(note.text.trim() ? { comment: note.text.trim() } : {}),
                  });
                }}
              />
            )}

            {card && (
              <form
                aria-label="New flashcard"
                className="mx-2.5 mb-2 flex-none space-y-1.5 rounded-lg border border-border bg-card p-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  void saveCard(card);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Escape") setCard(null);
                }}
              >
                <p className="flex items-center gap-1.5 text-[0.68rem] font-medium text-muted-foreground">
                  <Layers className="size-3" /> New flashcard · p.{card.pageNumber}
                </p>
                <input
                  autoFocus
                  onFocus={(e) => e.currentTarget.select()}
                  value={card.front}
                  maxLength={2000}
                  onChange={(e) => setCard({ ...card, front: e.target.value })}
                  placeholder="Front — the question"
                  aria-label="Flashcard front"
                  className="block w-full rounded-md bg-muted/50 px-2 py-1 text-xs font-medium outline-none placeholder:text-muted-foreground focus-visible:ring-1 focus-visible:ring-ring"
                />
                <textarea
                  rows={3}
                  value={card.back}
                  maxLength={4000}
                  onChange={(e) => setCard({ ...card, back: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && (e.metaKey || e.ctrlKey))
                      e.currentTarget.form?.requestSubmit();
                  }}
                  placeholder="Back — the answer"
                  aria-label="Flashcard back"
                  className="block w-full resize-none rounded-md bg-muted/50 px-2 py-1 text-xs leading-relaxed outline-none placeholder:text-muted-foreground focus-visible:ring-1 focus-visible:ring-ring"
                />
                <div className="flex items-center gap-1">
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost-muted"
                    className="ml-auto"
                    onClick={() => setCard(null)}
                  >
                    Cancel
                  </Button>
                  <Button
                    type="submit"
                    size="xs"
                    disabled={busy || !card.front.trim() || !card.back.trim()}
                  >
                    {busy ? <Loader2 className="animate-spin" /> : <Layers />} Add card
                  </Button>
                </div>
              </form>
            )}
            {cardSaved && (
              <p
                role="status"
                className="mx-2.5 mb-2 flex flex-none items-center gap-1.5 rounded-md bg-success/10 px-2 py-1 text-xs text-success"
              >
                <Check className="size-3.5 shrink-0" /> Flashcard added
                <button
                  type="button"
                  onClick={() => openFlashcardsTab(material.courseId)}
                  className="ml-auto cursor-pointer font-medium underline-offset-2 hover:underline"
                >
                  Open deck
                </button>
              </p>
            )}

            <ul ref={listRef} className="min-h-0 flex-1 space-y-1.5 overflow-y-auto px-2.5 pb-3">
              {listItems.length === 0 ? (
                <li className="flex items-start gap-2 rounded-lg border border-dashed border-border px-3 py-2.5 text-xs text-muted-foreground">
                  <FileText className="mt-0.5 size-3.5 shrink-0" />
                  {annotations.length === 0
                    ? "Select text to highlight it as Key, Confused, Exam or Formula — or add a margin note."
                    : tagFilter
                      ? `No ${TAG_LABEL[tagFilter]} notes ${scope === "page" ? "on this page" : "yet"}.`
                      : "Nothing on this page yet."}
                </li>
              ) : (
                listItems.map((ann) => (
                  <AnnotationCard
                    key={ann.id}
                    ann={ann}
                    material={material}
                    course={course}
                    focused={focusedId === ann.id}
                    onFocus={() => focusAnnotation(ann.id)}
                    onDelete={() => void remove(ann.id)}
                    audioCue={lectureAudio.cueFor(ann.id)}
                    onListen={() => void lectureAudio.play(lectureAudio.cueFor(ann.id))}

                    onMakeCard={
                      ann.quote || ann.comment || ann.ocrText
                        ? () =>
                            draftCard({
                              text: ann.quote ?? ann.ocrText ?? "",
                              pageNumber: ann.pageNumber,
                              comment: ann.comment,
                              annotation: ann,
                            })
                        : undefined
                    }
                  />
                ))
              )}
            </ul>
            {mode === "offline" && (
              <p className="flex-none px-3 pb-2 text-[0.68rem] text-muted-foreground/70">
                Offline preview — notes last until you reload.
              </p>
            )}
          </section>
        )}
      </div>
    </div>
  );
}
