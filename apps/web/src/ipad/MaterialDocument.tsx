import type {
  CourseMaterial,
  MaterialAnnotation,
  NotebookPage,
  NotebookPaper,
} from "@hayzen/contracts";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { AlertCircle, Loader2, Plus } from "lucide-react";
import { cx } from "~/lib/format";
import { NOTEBOOK_ASPECT, PAPER_LABEL, paperBackground } from "~/lib/paper";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { pageAspect, PdfPage, usePdfPage } from "~/pdf/PdfPage";
import { usePdfDocument } from "~/pdf/usePdfDocument";
import type { Point } from "./ink";
import { InkSurface, type FinishedStroke, type Tool } from "./InkSurface";
import { PageStack, type PageStackHandle } from "./PageStack";

export interface WritingProps {
  readonly annotations: ReadonlyArray<MaterialAnnotation>;
  readonly tool: Tool;
  readonly fingerDraws: boolean;
  readonly onStroke: (page: number, stroke: FinishedStroke) => void;
  readonly onErase: (onPage: ReadonlyArray<MaterialAnnotation>, at: Point, aspect: number) => void;
  readonly onVisiblePage: (page: number) => void;
  readonly onPosition: (page: number, offset: number) => void;
  readonly handleRef: (handle: PageStackHandle | null) => void;
  readonly initialPage?: number | undefined;
}

const sameItems = <T,>(a: ReadonlyArray<T>, b: ReadonlyArray<T>) =>
  a.length === b.length && a.every((x, i) => x === b[i]);

/** Annotations grouped by page. A page whose ink didn't change keeps its array, so only the page you wrote on redraws. */
function useByPage(annotations: ReadonlyArray<MaterialAnnotation>) {
  const prev = useRef<ReadonlyMap<number, ReadonlyArray<MaterialAnnotation>>>(new Map());
  return useMemo(() => {
    const map = new Map<number, MaterialAnnotation[]>();
    for (const a of annotations) {
      const list = map.get(a.pageNumber) ?? [];
      list.push(a);
      map.set(a.pageNumber, list);
    }
    const stable = new Map<number, ReadonlyArray<MaterialAnnotation>>();
    for (const [n, list] of map) {
      const old = prev.current.get(n);
      stable.set(n, old && sameItems(old, list) ? old : list);
    }
    prev.current = stable;
    return stable;
  }, [annotations]);
}

const NONE: ReadonlyArray<MaterialAnnotation> = [];

const PAPERS: ReadonlyArray<NotebookPaper> = ["blank", "lined", "grid", "dotted"];

/** A handwritten notebook: ruled pages, plus a strip after the last one to add the next page. */
export function NotebookDocument({
  pages,
  onAddPage,
  ...writing
}: WritingProps & {
  readonly pages: ReadonlyArray<NotebookPage>;
  readonly onAddPage: (paper: NotebookPaper) => void;
}) {
  const [penDown, setPenDown] = useState(false);
  const byPage = useByPage(writing.annotations);
  const lastPaper = pages.at(-1)?.paper ?? "lined";
  return (
    <PageStack
      count={pages.length}
      pageKey={(n) => pages[n - 1]?.id ?? n}
      aspectOf={() => NOTEBOOK_ASPECT}
      penDown={penDown}
      onVisiblePage={writing.onVisiblePage}
      onPosition={writing.onPosition}
      handleRef={writing.handleRef}
      initialPage={writing.initialPage}
      renderPage={(n, width, near) => {
        const onPage = byPage.get(n) ?? NONE;
        return (
          <div
            className="hz-paper relative size-full"
            style={paperBackground(pages[n - 1]?.paper ?? "blank", width)}
          >
            {near && (
              <InkSurface
                annotations={onPage}
                width={width}
                height={Math.round(width * NOTEBOOK_ASPECT)}
                tool={writing.tool}
                fingerDraws={writing.fingerDraws}
                onStroke={(s) => writing.onStroke(n, s)}
                onErase={(p) => writing.onErase(onPage, p, NOTEBOOK_ASPECT)}
                onPenDown={setPenDown}
              />
            )}
          </div>
        );
      }}
      footer={(width) => (
        <div
          className="flex flex-col items-center gap-2 pb-[max(1.5rem,env(safe-area-inset-bottom))]"
          style={{ width }}
        >
          <p className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <Plus className="size-3.5" /> Add a page
          </p>
          <div className="flex gap-2.5">
            {PAPERS.map((paper) => (
              <button
                key={paper}
                type="button"
                onClick={() => onAddPage(paper)}
                className="group flex cursor-pointer flex-col items-center gap-1 text-[0.7rem] text-muted-foreground"
              >
                <span
                  className={cx(
                    "block h-[4.5rem] w-14 hz-paper rounded-[3px] shadow-sm ring-1 transition-transform group-active:scale-95",
                    paper === lastPaper ? "ring-2 ring-primary" : "ring-black/10",
                  )}
                  style={paperBackground(paper, 56)}
                />
                {PAPER_LABEL[paper]}
              </button>
            ))}
          </div>
        </div>
      )}
    />
  );
}

/** A lecture PDF or image as pages to write on, drawn by Hayzen's own renderer. */
export function MaterialDocument({
  material,
  fileUrl,
  ...writing
}: WritingProps & { readonly material: CourseMaterial; readonly fileUrl: string }) {
  if (material.mimeType.startsWith("image/"))
    return <ImageDocument fileUrl={fileUrl} {...writing} />;
  return <PdfDocument fileUrl={fileUrl} {...writing} />;
}

function PdfDocument({ fileUrl, ...writing }: WritingProps & { readonly fileUrl: string }) {
  const pdf = usePdfDocument(fileUrl);
  const [aspects, setAspects] = useState<ReadonlyMap<number, number>>(new Map());
  const first = usePdfPage(pdf.doc, 1);
  const fallback = pageAspect(first);
  const noteAspect = useCallback((n: number, a: number) => {
    setAspects((prev) =>
      Math.abs((prev.get(n) ?? 0) - a) < 0.001 ? prev : new Map(prev).set(n, a),
    );
  }, []);
  const [penDown, setPenDown] = useState(false);
  const byPage = useByPage(writing.annotations);

  if (pdf.status === "error") return <Notice error>{pdf.message}</Notice>;
  // Wait for page 1's shape so jumping to the start page doesn't land on letter-sized guesses.
  if (!pdf.doc || !first)
    return (
      <Notice>
        <Loader2 className="size-4 animate-spin" /> Opening…
      </Notice>
    );
  const doc = pdf.doc;
  return (
    <PageStack
      count={doc.numPages}
      aspectOf={(n) => aspects.get(n) ?? fallback}
      penDown={penDown}
      onVisiblePage={writing.onVisiblePage}
      onPosition={writing.onPosition}
      handleRef={writing.handleRef}
      initialPage={writing.initialPage}
      renderPage={(n, width, near) =>
        near ? (
          <PdfStackPage
            doc={doc}
            n={n}
            width={width}
            onAspect={noteAspect}
            onPage={byPage.get(n) ?? NONE}
            writing={writing}
            setPenDown={setPenDown}
          />
        ) : (
          <div className="hz-paper size-full" />
        )
      }
    />
  );
}

function PdfStackPage({
  doc,
  n,
  width,
  onAspect,
  onPage,
  writing,
  setPenDown,
}: {
  readonly doc: PDFDocumentProxy;
  readonly n: number;
  readonly width: number;
  readonly onAspect: (n: number, aspect: number) => void;
  readonly onPage: ReadonlyArray<MaterialAnnotation>;
  readonly writing: WritingProps;
  readonly setPenDown: (down: boolean) => void;
}) {
  const page = usePdfPage(doc, n);
  const aspect = pageAspect(page);
  useEffect(() => {
    if (page) onAspect(n, aspect);
  }, [page, n, aspect, onAspect]);
  const height = Math.round(width * aspect);
  return (
    <PdfPage page={page} width={width}>
      <InkSurface
        annotations={onPage}
        width={width}
        height={height}
        tool={writing.tool}
        fingerDraws={writing.fingerDraws}
        onStroke={(s) => writing.onStroke(n, s)}
        onErase={(p) => writing.onErase(onPage, p, aspect)}
        onPenDown={setPenDown}
      />
    </PdfPage>
  );
}

function ImageDocument({ fileUrl, ...writing }: WritingProps & { readonly fileUrl: string }) {
  const [aspect, setAspect] = useState(0.75);
  const [penDown, setPenDown] = useState(false);
  const byPage = useByPage(writing.annotations);
  const onPage = byPage.get(1) ?? NONE;
  return (
    <PageStack
      count={1}
      aspectOf={() => aspect}
      penDown={penDown}
      onVisiblePage={writing.onVisiblePage}
      onPosition={writing.onPosition}
      handleRef={writing.handleRef}
      initialPage={writing.initialPage}
      renderPage={(_n, width) => (
        <div className="hz-paper relative size-full">
          <img
            src={fileUrl}
            alt=""
            draggable={false}
            onLoad={(e) =>
              setAspect(e.currentTarget.naturalHeight / Math.max(1, e.currentTarget.naturalWidth))
            }
            className="absolute inset-0 size-full object-contain"
          />
          <InkSurface
            annotations={onPage}
            width={width}
            height={Math.round(width * aspect)}
            tool={writing.tool}
            fingerDraws={writing.fingerDraws}
            onStroke={(s) => writing.onStroke(1, s)}
            onErase={(p) => writing.onErase(onPage, p, aspect)}
            onPenDown={setPenDown}
          />
        </div>
      )}
    />
  );
}

export function Notice({
  children,
  error = false,
}: {
  readonly children: ReactNode;
  readonly error?: boolean;
}) {
  return (
    <div
      className={`hz-desk flex flex-1 items-center justify-center gap-2 p-8 text-sm ${error ? "text-destructive-foreground" : "text-muted-foreground"}`}
    >
      {error && <AlertCircle className="size-4" />}
      {children}
    </div>
  );
}
