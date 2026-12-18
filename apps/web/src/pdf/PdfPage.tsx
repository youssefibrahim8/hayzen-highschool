import type { PDFDocumentProxy, PDFPageProxy, RenderTask } from "pdfjs-dist";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { loadPdfJs } from "./pdfjs";
import "./pdf.css";

/** iOS refuses canvases much past 16.7M pixels; stay under it with room for the ink layer. */
const MAX_CANVAS_PIXELS = 12_000_000;

/** Active `usePdfPage` holders per `PDFPageProxy`, so `cleanup()` only runs when the last holder unmounts. */
const pageHolders = new WeakMap<PDFPageProxy, number>();

function releasePdfPage(p: PDFPageProxy): void {
  const next = (pageHolders.get(p) ?? 1) - 1;
  if (next > 0) {
    pageHolders.set(p, next);
    return;
  }
  pageHolders.delete(p);
  try {
    p.cleanup();
  } catch {
    // ignore cleanup errors on destroyed docs
  }
}

export function usePdfPage(doc: PDFDocumentProxy | null, pageNumber: number): PDFPageProxy | null {
  const [page, setPage] = useState<PDFPageProxy | null>(null);
  useEffect(() => {
    setPage(null);
    if (!doc || pageNumber < 1 || pageNumber > doc.numPages) return;
    let alive = true;
    let resolved: PDFPageProxy | null = null;
    doc.getPage(pageNumber).then(
      (p) => {
        if (!alive) {
          if (!pageHolders.has(p)) {
            try {
              p.cleanup();
            } catch {
              // ignore cleanup errors on destroyed docs
            }
          }
          return;
        }
        pageHolders.set(p, (pageHolders.get(p) ?? 0) + 1);
        resolved = p;
        setPage(p);
      },
      () => undefined,
    );
    return () => {
      alive = false;
      if (resolved) releasePdfPage(resolved);
    };
  }, [doc, pageNumber]);
  return page;
}

/** Height / width of a page at its natural size, or US Letter until it loads. */
export function pageAspect(page: PDFPageProxy | null): number {
  if (!page) return 11 / 8.5;
  const vp = page.getViewport({ scale: 1 });
  return vp.height / vp.width;
}

/**
 * One PDF page drawn at `width` CSS pixels (sharp at the device's pixel ratio), with an optional
 * selectable text layer. `children` render on top in the same box, e.g. ink and highlights.
 */
export function PdfPage({
  page,
  width,
  textLayer = false,
  className,
  children,
}: {
  readonly page: PDFPageProxy | null;
  readonly width: number;
  readonly textLayer?: boolean;
  readonly className?: string;
  readonly children?: ReactNode;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textRef = useRef<HTMLDivElement>(null);
  const [rendered, setRendered] = useState(false);
  const [renderWidth, setRenderWidth] = useState(width);
  const height = Math.round(width * pageAspect(page));

  // Coalesce rapid container resize drags (e.g. Side View resizing) so we don't allocate/cancel
  // dozens of high-DPI scratch canvases per second while the canvas CSS smoothly stretches.
  useEffect(() => {
    if (!rendered || width <= 0) {
      setRenderWidth(width);
      return;
    }
    if (width === renderWidth) return;
    const t = window.setTimeout(() => setRenderWidth(width), 90);
    return () => window.clearTimeout(t);
  }, [width, rendered, renderWidth]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!page || !canvas || renderWidth <= 0) return;
    const base = page.getViewport({ scale: 1 });
    const cssScale = renderWidth / base.width;
    const dpr = window.devicePixelRatio || 1;
    const maxDpr = Math.sqrt(MAX_CANVAS_PIXELS / (base.width * cssScale * base.height * cssScale));
    // Deep zoom can push even 1x past the limit; a softer page beats a blank one.
    const viewport = page.getViewport({ scale: cssScale * Math.min(dpr, maxDpr) });
    // Render offscreen first so the old pixels stay up until the sharper ones are ready.
    const scratch = document.createElement("canvas");
    scratch.width = Math.floor(viewport.width);
    scratch.height = Math.floor(viewport.height);
    let alive = true;
    let task: RenderTask | null = page.render({ canvas: scratch, viewport });
    task.promise.then(
      () => {
        task = null;
        if (!alive) {
          scratch.width = 0;
          return;
        }
        canvas.width = scratch.width;
        canvas.height = scratch.height;
        canvas.getContext("2d")?.drawImage(scratch, 0, 0);
        scratch.width = 0;
        setRendered(true);
      },
      () => {
        scratch.width = 0;
      },
    );
    return () => {
      alive = false;
      task?.cancel();
    };
  }, [page, renderWidth]);

  // iOS keeps a canvas's memory until its size is zeroed, and caps the total per tab.
  useEffect(() => {
    const canvas = canvasRef.current;
    return () => {
      if (!canvas) return;
      canvas.width = 0;
      canvas.height = 0;
    };
  }, []);

  useEffect(() => {
    const el = textRef.current;
    if (!textLayer || !page || !el || renderWidth <= 0) return;
    let cancelled = false;
    let layer: { cancel: () => void } | null = null;
    const viewport = page.getViewport({
      scale: renderWidth / page.getViewport({ scale: 1 }).width,
    });
    el.replaceChildren();
    el.style.setProperty("--total-scale-factor", String(viewport.scale));
    void loadPdfJs().then((pdfjs) => {
      if (cancelled) return;
      const tl = new pdfjs.TextLayer({
        textContentSource: page.streamTextContent(),
        container: el,
        viewport,
      });
      layer = tl;
      void tl.render().catch(() => undefined);
    });
    return () => {
      cancelled = true;
      layer?.cancel();
    };
  }, [page, renderWidth, textLayer]);

  return (
    <div
      className={["hz-pdf-page relative overflow-hidden bg-white", className]
        .filter(Boolean)
        .join(" ")}
      style={{ width, height }}
      data-page-number={page?.pageNumber}
    >
      <canvas ref={canvasRef} data-pdf-canvas aria-hidden className="absolute inset-0 size-full" />
      {!rendered && <div aria-hidden className="absolute inset-0 animate-pulse bg-neutral-100" />}
      {textLayer && <div ref={textRef} className="textLayer" />}
      {children}
    </div>
  );
}
