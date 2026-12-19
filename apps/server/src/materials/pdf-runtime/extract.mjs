// Loaded by a short-lived Node worker. This module is never imported by Electron main.
// Only the local PDF bytes and the pinned character maps/font resources enter PDF.js.
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { parentPort, workerData } from "node:worker_threads";

const packed = existsSync(new URL("./pdf.min.mjs", import.meta.url));
const root = packed
  ? import.meta.dirname
  : dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json"));
const build = packed ? root : join(root, "legacy", "build");
// PDF.js requires a literal trailing "/" while its Node reader passes the string directly to fs.readFile.
const dirUrl = (dir) => dir.replaceAll("\\", "/").replace(/\/?$/, "/");

async function extract(data) {
  const { getDocument, GlobalWorkerOptions } = await import(
    pathToFileURL(join(build, "pdf.min.mjs")).href
  );
  GlobalWorkerOptions.workerSrc = pathToFileURL(join(build, "pdf.worker.min.mjs")).href;
  const task = getDocument({
    data,
    cMapUrl: dirUrl(join(root, "cmaps")),
    cMapPacked: true,
    standardFontDataUrl: dirUrl(join(root, "standard_fonts")),
    useWorkerFetch: false,
    useSystemFonts: false,
    disableFontFace: true,
    useWasm: false,
    enableXfa: false,
    isOffscreenCanvasSupported: false,
    maxImageSize: 0,
    verbosity: 0,
  });
  try {
    const doc = await task.promise;
    if (doc.numPages < 1 || doc.numPages > 2000) throw Error("Page budget exceeded");
    const pages = [];
    let budget = 2_000_000; // UTF-16 code units per document, including line separators.
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const reader = page.streamTextContent().getReader();
      let text = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        for (const item of value.items) {
          if (typeof item.str !== "string") continue;
          const piece = item.str + (item.hasEOL ? "\n" : "");
          budget -= piece.length;
          if (budget < 0 || text.length + piece.length > 240_000)
            throw Error("Text budget exceeded");
          text += piece;
        }
      }
      text = text.trim();
      const heading = text.split("\n", 1)[0].trim().slice(0, 90);
      pages.push({
        pageNumber: n,
        ...(heading ? { heading } : {}),
        textContent: text,
      });
      page.cleanup();
    }
    return { pageCount: doc.numPages, pages };
  } finally {
    await task.destroy();
  }
}

try {
  parentPort.postMessage(await extract(workerData));
} catch {
  // Never send parser error strings: they may contain content, filenames or paths.
  parentPort.postMessage(null);
}
