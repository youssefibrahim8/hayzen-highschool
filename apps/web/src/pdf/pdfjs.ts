import type { PDFDocumentLoadingTask, PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist";

/**
 * Hayzen's own PDF renderer (pdf.js), shared by the desktop Side View and the iPad app, so a PDF
 * never shows a browser's built-in viewer with its print, download and sidebar controls.
 *
 * pdf.js is loaded on first use only. The legacy build is used because the iPad's Safari can be a
 * few versions behind the desktop's Chromium.
 */
type PdfJs = typeof import("pdfjs-dist");

let pdfjsPromise: Promise<PdfJs> | null = null;

export function loadPdfJs(): Promise<PdfJs> {
  pdfjsPromise ??= Promise.all([
    import("pdfjs-dist/legacy/build/pdf.mjs") as unknown as Promise<PdfJs>,
    import("pdfjs-dist/legacy/build/pdf.worker.min.mjs?url"),
  ])
    .then(([pdfjs, worker]) => {
      pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
      return pdfjs;
    })
    .catch((err: unknown) => {
      pdfjsPromise = null;
      throw err;
    });
  return pdfjsPromise;
}

interface CachedDoc {
  readonly promise: Promise<PDFDocumentProxy>;
  readonly task: Promise<PDFDocumentLoadingTask>;
  users: number;
  lastUsed: number;
}

/** Open documents keyed by URL; a few stay warm so flipping between two PDFs doesn't re-download. */
const docs = new Map<string, CachedDoc>();
const KEEP_WARM = 3;

function evictIdle(): void {
  const idle = [...docs.entries()]
    .filter(([, d]) => d.users === 0)
    .sort((a, b) => a[1].lastUsed - b[1].lastUsed);
  for (const [url, d] of idle.slice(0, Math.max(0, idle.length - KEEP_WARM))) {
    docs.delete(url);
    void d.task.then((task) => task.destroy()).catch(() => undefined);
  }
}

/** pdf.js load errors quote the file URL, which carries the session or device token: name the failure without it. */
export function pdfLoadErrorMessage(err: unknown): string {
  const fallback = "This PDF couldn't be opened.";
  if (!(err instanceof Error)) return fallback;
  const message = err.message
    .replace(/[a-z][a-z0-9+.-]*:\/\/[^\s"']+|\/files\/[^\s"']+/gi, "the file")
    .trim();
  return message || fallback;
}

/** Opens (or reuses) the document at `url`. Call the returned `release` when the view unmounts. */
export function acquirePdf(url: string): {
  readonly promise: Promise<PDFDocumentProxy>;
  readonly release: () => void;
} {
  let entry = docs.get(url);
  if (!entry) {
    // No forms or XFA: a lecture PDF is something to read and write on.
    const task = loadPdfJs().then((pdfjs) => pdfjs.getDocument({ url, enableXfa: false }));
    const promise = task.then((t) => t.promise);
    entry = { promise, task, users: 0, lastUsed: Date.now() };
    docs.set(url, entry);
    promise.catch(() => {
      if (docs.get(url) === entry) docs.delete(url);
    });
  }
  const held = entry;
  held.users += 1;
  let released = false;
  return {
    promise: held.promise,
    release: () => {
      if (released) return;
      released = true;
      held.users -= 1;
      held.lastUsed = Date.now();
      evictIdle();
    },
  };
}

export interface PdfTextRun {
  readonly text: string;
  /** Normalized [0..1] box on the page, top-left origin (same space as ink and highlight rects). */
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/** Text runs with page-normalized boxes, so a lasso or highlight rect can pick out the words under it. */
export async function pageTextRuns(page: PDFPageProxy): Promise<PdfTextRun[]> {
  const viewport = page.getViewport({ scale: 1 });
  const content = await page.getTextContent();
  const runs: PdfTextRun[] = [];
  for (const item of content.items) {
    if (!("str" in item) || !item.str.trim()) continue;
    const [a, b, c, d, e, f] = item.transform as [number, number, number, number, number, number];
    // Box the run along its own baseline and up-vector, then map the corners through the viewport,
    // so rotated pages (and rotated text) land where they're drawn.
    const along = Math.hypot(a, b) || 1;
    const upLen = Math.hypot(c, d) || 1;
    const height = Math.abs(item.height || upLen) || 10;
    const dx = (a / along) * item.width;
    const dy = (b / along) * item.width;
    const ux = (c / upLen) * height;
    const uy = (d / upLen) * height;
    const corners = [
      [e, f],
      [e + dx, f + dy],
      [e + ux, f + uy],
      [e + dx + ux, f + dy + uy],
    ].map(([px, py]) => viewport.convertToViewportPoint(px!, py!) as [number, number]);
    const xs = corners.map((p) => p[0]);
    const ys = corners.map((p) => p[1]);
    const left = Math.min(...xs);
    const top = Math.min(...ys);
    runs.push({
      text: item.str,
      x: left / viewport.width,
      y: top / viewport.height,
      w: (Math.max(...xs) - left) / viewport.width,
      h: (Math.max(...ys) - top) / viewport.height,
    });
  }
  return runs;
}
