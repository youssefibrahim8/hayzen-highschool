import { createHash, randomBytes } from "node:crypto";
import { createReadStream, lstatSync, statSync } from "node:fs";
import { access, mkdir, rename, rm, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { pipeline } from "node:stream";
import { promisify } from "node:util";
import { crc32, inflate, inflateRaw } from "node:zlib";
import {
  segmentHtmlDocument,
  extractTextFromPdfStream,
  segmentTextDocument,
  type ExtractedPageDraft,
} from "@hayzen/core";

const inflateAsync = promisify(inflate);
const inflateRawAsync = promisify(inflateRaw);

const SHA256_RE = /^[a-f0-9]{64}$/;
const PDF_MAX_STREAM_BYTES = 4 * 1024 * 1024;
const PDF_MAX_TOTAL_INFLATE_BYTES = 24 * 1024 * 1024;
const PDF_MAX_SCANNED_STREAMS = 600;

/** Only safe non-scripting MIME types may be rendered inline on the server's own origin. */
const SAFE_INLINE_MIMES = new Set([
  "application/pdf",
  "text/plain",
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
]);

function normalizeContentTypeForServing(rawMime: string): { contentType: string; inline: boolean } {
  const base = rawMime.split(";")[0]?.trim().toLowerCase() ?? "";
  if (SAFE_INLINE_MIMES.has(base)) {
    return {
      contentType: base === "text/plain" ? "text/plain; charset=utf-8" : base,
      inline: true,
    };
  }
  return { contentType: "application/octet-stream", inline: false };
}

export function resolveBlobPath(dataDir: string, sha256: string): string | null {
  if (!SHA256_RE.test(sha256)) return null;
  const full = join(dataDir, "blobs", sha256.slice(0, 2), sha256);
  try {
    return lstatSync(full).isFile() ? full : null;
  } catch {
    return null;
  }
}

/** Async so downloads and imports never stall Electron's main thread on disk I/O. */
export async function writeBlob(
  dataDir: string,
  bytes: Buffer,
  precomputedSha256?: string,
): Promise<{ sha256: string; byteSize: number; path: string }> {
  const sha256 =
    precomputedSha256 && SHA256_RE.test(precomputedSha256)
      ? precomputedSha256
      : createHash("sha256").update(bytes).digest("hex");
  const dir = join(dataDir, "blobs", sha256.slice(0, 2));
  await mkdir(dir, { recursive: true });
  const filePath = join(dir, sha256);
  const exists = await access(filePath).then(
    () => true,
    () => false,
  );
  if (!exists) {
    const tmp = `${filePath}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
    try {
      await writeFile(tmp, bytes, { mode: 0o600 });
      await rename(tmp, filePath);
    } catch (err) {
      await rm(tmp, { force: true }).catch(() => undefined);
      // Blobs are content-addressed and immutable: if a concurrent writer just landed the
      // same sha256 file (which causes EPERM/EACCES on Windows rename), treat it as success.
      const nowExists = await access(filePath).then(
        () => true,
        () => false,
      );
      if (!nowExists) throw err;
    }
  }
  return { sha256, byteSize: bytes.byteLength, path: filePath };
}

function groupPdfStreamTexts(
  detectedPages: number,
  streamTexts: ReadonlyArray<string>,
): { pageCount: number; pages: ExtractedPageDraft[] } {
  const pageCount = Math.max(1, detectedPages, streamTexts.length);
  if (streamTexts.length === 0) {
    return {
      pageCount,
      pages: [
        {
          pageNumber: 1,
          heading: "Page 1",
          textContent:
            "(PDF cached — scanned or font-encoded pages can be viewed and annotated visually.)",
        },
      ],
    };
  }

  // Group streams evenly across detected page count when a PDF splits a page across multiple content streams
  const targetPages =
    detectedPages > 0 && detectedPages < streamTexts.length ? detectedPages : streamTexts.length;
  const pages: ExtractedPageDraft[] = [];
  const perPage = Math.ceil(streamTexts.length / targetPages);
  for (let p = 0; p < targetPages; p++) {
    const joined = streamTexts
      .slice(p * perPage, (p + 1) * perPage)
      .join("\n")
      .trim();
    const firstLine = joined.split(/\r?\n/)[0]?.trim().slice(0, 90);
    pages.push({
      pageNumber: p + 1,
      heading: firstLine || `Page ${p + 1}`,
      textContent: joined,
    });
  }
  return { pageCount: Math.max(pageCount, pages.length), pages };
}

/**
 * Lightweight zero-native-dependency PDF text & page extractor using Node's built-in `zlib`.
 * FlateDecode inflation runs on libuv's worker pool and the scan yields every few milliseconds,
 * so a large PDF never freezes Electron's main thread (the server runs there).
 */
async function extractPdfPages(
  bytes: Buffer,
  signal?: AbortSignal,
): Promise<{ pageCount: number; pages: ExtractedPageDraft[] }> {
  const latin1 = bytes.toString("latin1");
  const pageMarkers = latin1.match(/\/Type\s*\/Page\b(?!s)/g);
  const detectedPages = pageMarkers?.length ?? 0;

  const streamTexts: string[] = [];
  let cursor = 0;
  const maxStreams = 240;
  let scannedStreams = 0;
  let inflateBudget = PDF_MAX_TOTAL_INFLATE_BYTES;
  let sliceStart = Date.now();

  while (streamTexts.length < maxStreams && scannedStreams < PDF_MAX_SCANNED_STREAMS) {
    if (signal?.aborted) break;
    const startIdx = latin1.indexOf("stream", cursor);
    if (startIdx === -1) break;
    scannedStreams += 1;
    let bodyStart = startIdx + 6;
    if (latin1[bodyStart] === "\r" && latin1[bodyStart + 1] === "\n") bodyStart += 2;
    else if (latin1[bodyStart] === "\n" || latin1[bodyStart] === "\r") bodyStart += 1;

    const endIdx = latin1.indexOf("endstream", bodyStart);
    if (endIdx === -1) break;
    cursor = endIdx + 9;

    const headerLookback = latin1.slice(Math.max(0, startIdx - 400), startIdx);
    const isFlate = /\/FlateDecode\b/.test(headerLookback);
    const isImage = /\/Subtype\s*\/Image\b/.test(headerLookback);
    if (isImage) continue;

    const rawSlice = bytes.subarray(bodyStart, endIdx);
    let decodedText = "";
    if (isFlate) {
      if (inflateBudget <= 0) break;
      const cap = Math.min(PDF_MAX_STREAM_BYTES, inflateBudget);
      let inflated: Buffer;
      try {
        inflated = await inflateAsync(rawSlice, { maxOutputLength: cap });
      } catch {
        try {
          inflated = await inflateRawAsync(rawSlice, { maxOutputLength: cap });
        } catch {
          continue;
        }
      }
      if (signal?.aborted) break;
      inflateBudget -= inflated.byteLength;
      decodedText = inflated.toString("latin1");
      sliceStart = Date.now();
    } else {
      if (rawSlice.byteLength > PDF_MAX_STREAM_BYTES) continue;
      decodedText = rawSlice.toString("latin1");
    }

    if (decodedText.includes("Tj") || decodedText.includes("TJ")) {
      const extracted = extractTextFromPdfStream(decodedText);
      if (extracted.length >= 2) streamTexts.push(extracted);
    }

    if (Date.now() - sliceStart >= 8) {
      await new Promise<void>((resolve) => setImmediate(resolve));
      sliceStart = Date.now();
    }
  }

  return groupPdfStreamTexts(detectedPages, streamTexts);
}

// ── Zero-dependency ZIP reader (OOXML .pptx / .docx) ─────────────────────────

/** Central-directory listing is metadata only, so this cap is about CPU, not RAM. */
const ZIP_MAX_ENTRIES = 2_000;
/** Largest single XML part we will inflate (a 300-page thesis `document.xml` fits comfortably). */
const ZIP_MAX_ENTRY_BYTES = 8 * 1024 * 1024;
/** Inflate budget across every part read from one archive — the zip-bomb ceiling. */
const ZIP_MAX_TOTAL_BYTES = 24 * 1024 * 1024;
const PPTX_MAX_SLIDES = 1_000;

const SIG_EOCD = 0x06054b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_LOCAL = 0x04034b50;

interface ZipEntry {
  readonly name: string;
  readonly method: number;
  readonly flags: number;
  readonly crc: number;
  readonly compressedSize: number;
  readonly uncompressedSize: number;
  readonly localHeaderOffset: number;
}

interface ZipReader {
  readonly names: ReadonlyArray<string>;
  /** Returns the UTF-8 text of an entry, or null when missing, encrypted, unsupported, corrupt, or over budget. */
  readText(name: string): Promise<string | null>;
}

function findEndOfCentralDirectory(bytes: Buffer): number {
  // EOCD is 22 bytes plus an optional comment of at most 65535 bytes.
  const stop = Math.max(0, bytes.length - 22 - 0xffff);
  for (let i = bytes.length - 22; i >= stop; i--) {
    if (bytes.readUInt32LE(i) === SIG_EOCD) return i;
  }
  return -1;
}

/**
 * Parses a ZIP central directory. Supports STORE (0) and DEFLATE (8); skips encrypted and ZIP64 entries.
 * Every offset is bounds-checked, and inflation is capped per entry (by the declared size) and per archive.
 */
function openZip(bytes: Buffer): ZipReader | null {
  if (bytes.length < 22) return null;
  const eocd = findEndOfCentralDirectory(bytes);
  if (eocd < 0) return null;
  const totalEntries = bytes.readUInt16LE(eocd + 10);
  const cdSize = bytes.readUInt32LE(eocd + 12);
  const cdOffset = bytes.readUInt32LE(eocd + 16);
  if (totalEntries > ZIP_MAX_ENTRIES || cdOffset + cdSize > eocd) return null;

  const entries = new Map<string, ZipEntry>();
  let p = cdOffset;
  for (let i = 0; i < totalEntries; i++) {
    if (p + 46 > eocd || bytes.readUInt32LE(p) !== SIG_CENTRAL) return null;
    const flags = bytes.readUInt16LE(p + 8);
    const method = bytes.readUInt16LE(p + 10);
    const crc = bytes.readUInt32LE(p + 16);
    const compressedSize = bytes.readUInt32LE(p + 20);
    const uncompressedSize = bytes.readUInt32LE(p + 24);
    const nameLen = bytes.readUInt16LE(p + 28);
    const extraLen = bytes.readUInt16LE(p + 30);
    const commentLen = bytes.readUInt16LE(p + 32);
    const localHeaderOffset = bytes.readUInt32LE(p + 42);
    const nameEnd = p + 46 + nameLen;
    if (nameEnd > eocd) return null;
    const rawName = bytes.toString(flags & 0x0800 ? "utf8" : "latin1", p + 46, nameEnd);
    const name = rawName.replace(/\\/g, "/").replace(/^\/+/, "");
    p = nameEnd + extraLen + commentLen;
    if (!name || name.endsWith("/")) continue;
    if (!entries.has(name)) {
      entries.set(name, {
        name,
        method,
        flags,
        crc,
        compressedSize,
        uncompressedSize,
        localHeaderOffset,
      });
    }
  }

  let budget = ZIP_MAX_TOTAL_BYTES;
  return {
    names: [...entries.keys()],
    async readText(name) {
      const e = entries.get(name);
      if (!e) return null;
      if (e.flags & 0x0001) return null; // encrypted
      if (e.compressedSize === 0xffffffff || e.uncompressedSize === 0xffffffff) return null; // ZIP64
      if (e.uncompressedSize > ZIP_MAX_ENTRY_BYTES || e.uncompressedSize > budget) return null;
      const lh = e.localHeaderOffset;
      if (lh + 30 > bytes.length || bytes.readUInt32LE(lh) !== SIG_LOCAL) return null;
      const dataStart = lh + 30 + bytes.readUInt16LE(lh + 26) + bytes.readUInt16LE(lh + 28);
      const dataEnd = dataStart + e.compressedSize;
      if (dataEnd > bytes.length) return null;
      const raw = bytes.subarray(dataStart, dataEnd);

      let out: Buffer;
      if (e.method === 0) {
        if (e.compressedSize !== e.uncompressedSize) return null;
        out = raw;
      } else if (e.method === 8) {
        try {
          // Never trust the stream: refuse to produce more than the declared (already budgeted) size.
          out = (await inflateRawAsync(raw, {
            maxOutputLength: Math.max(1, e.uncompressedSize),
          })) as Buffer;
        } catch {
          return null;
        }
      } else {
        return null;
      }
      // Deduct budget before verifying CRC/length so forged entries cannot spin unlimited inflation work.
      budget -= out.length;
      if (out.length !== e.uncompressedSize || crc32(out) >>> 0 !== e.crc >>> 0) return null;
      return out.toString("utf8");
    },
  };
}

// ── OOXML text extraction ────────────────────────────────────────────────────

const XML_NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

export function decodeXmlEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#[0-9]+|amp|lt|gt|quot|apos);/gi, (whole, ref: string) => {
    if (ref[0] !== "#") return XML_NAMED_ENTITIES[ref.toLowerCase()] ?? whole;
    const code =
      ref[1] === "x" || ref[1] === "X" ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
    const valid =
      Number.isInteger(code) && code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff);
    return valid ? String.fromCodePoint(code) : "";
  });
}

/** Text runs, line breaks, tabs, and paragraph ends for DrawingML (`a:`) and WordprocessingML (`w:`). */
const DRAWINGML_TOKENS = /<a:t(?:\s[^>]*)?(?<!\/)>([\s\S]*?)<\/a:t>|<a:br\b[^>]*>|<\/a:p>/g;
const WORDML_TOKENS =
  /<w:t(?:\s[^>]*)?(?<!\/)>([\s\S]*?)<\/w:t>|<w:(?:br|cr)\b([^>]*)>|<w:tab\b[^>]*\/>|<w:lastRenderedPageBreak\b[^>]*>|<w:pStyle\b[^>]*\bw:val="([^"]*)"[^>]*>|<\/w:p>/g;

function tidyLines(paragraphs: ReadonlyArray<string>): string {
  return paragraphs
    .map((line) => line.replace(/[ \t]+$/g, ""))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Extracts `<a:t>` runs grouped by `<a:p>` paragraphs (one line per paragraph). */
function drawingMlText(xml: string): string {
  const paragraphs: string[] = [];
  let current = "";
  for (const m of xml.matchAll(DRAWINGML_TOKENS)) {
    if (m[1] !== undefined) current += decodeXmlEntities(m[1]);
    else if (m[0].startsWith("<a:br")) current += "\n";
    else {
      paragraphs.push(current);
      current = "";
    }
  }
  if (current) paragraphs.push(current);
  return tidyLines(paragraphs.filter((p) => p.trim().length > 0));
}

/** Notes slides repeat the slide number, date, header/footer, and a slide thumbnail — keep only the body. */
const NOTES_SKIPPED_PLACEHOLDERS = new Set(["sldNum", "sldImg", "hdr", "ftr", "dt"]);

function notesSlideText(xml: string): string {
  const shapes = [...xml.matchAll(/<p:sp\b[\s\S]*?<\/p:sp>/g)].map((m) => m[0]);
  if (shapes.length === 0) return drawingMlText(xml);
  return shapes
    .filter((shape) => {
      const ph = /<p:ph\b[^>]*\btype="([^"]+)"/.exec(shape);
      return !ph?.[1] || !NOTES_SKIPPED_PLACEHOLDERS.has(ph[1]);
    })
    .map(drawingMlText)
    .filter(Boolean)
    .join("\n");
}

/** Extracts `<w:t>` runs grouped by `<w:p>` paragraphs; explicit and rendered page breaks become form feeds. */
function wordMlText(xml: string): string {
  const paragraphs: string[] = [];
  let current = "";
  let prefix = "";
  // Tab-stop definitions (`<w:tabs><w:tab .../></w:tabs>`) live in paragraph properties, not in the text.
  for (const m of xml.replace(/<w:tabs>[\s\S]*?<\/w:tabs>/g, "").matchAll(WORDML_TOKENS)) {
    const token = m[0];
    if (m[1] !== undefined) current += decodeXmlEntities(m[1]);
    else if (m[3] !== undefined) {
      const style = m[3].toLowerCase();
      const level = style === "title" ? 1 : /^heading([1-3])$/.exec(style)?.[1];
      prefix = level ? `${"#".repeat(Number(level))} ` : "";
    } else if (token.startsWith("<w:br") || token.startsWith("<w:cr")) {
      current += /w:type="page"/.test(m[2] ?? "") ? "\f" : "\n";
    } else if (token.startsWith("<w:tab")) current += "\t";
    else if (token.startsWith("<w:lastRenderedPageBreak")) current += "\f";
    else {
      paragraphs.push(current.trim() ? prefix + current : current);
      current = "";
      prefix = "";
    }
  }
  if (current) paragraphs.push(prefix + current);
  return paragraphs
    .map((line) => line.replace(/[ \t]+$/g, ""))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Resolves a relationship `Target` relative to the part that owns the `.rels` file. */
function resolvePartTarget(ownerPart: string, target: string): string {
  if (target.startsWith("/")) return target.slice(1);
  const parts = ownerPart.split("/").slice(0, -1);
  for (const seg of target.split("/")) {
    if (seg === "..") parts.pop();
    else if (seg && seg !== ".") parts.push(seg);
  }
  return parts.join("/");
}

async function readRelationships(
  zip: ZipReader,
  ownerPart: string,
): Promise<Array<{ id: string; type: string; target: string }>> {
  const slash = ownerPart.lastIndexOf("/");
  const relsPath = `${ownerPart.slice(0, slash + 1)}_rels/${ownerPart.slice(slash + 1)}.rels`;
  const xml = await zip.readText(relsPath);
  if (!xml) return [];
  const out: Array<{ id: string; type: string; target: string }> = [];
  for (const m of xml.matchAll(/<Relationship\b([^>]*)\/?>/g)) {
    const attrs = m[1] ?? "";
    const id = /\bId="([^"]*)"/.exec(attrs)?.[1];
    const type = /\bType="([^"]*)"/.exec(attrs)?.[1] ?? "";
    const target = /\bTarget="([^"]*)"/.exec(attrs)?.[1];
    if (id && target && !/\bTargetMode="External"/.test(attrs)) {
      out.push({ id, type, target: resolvePartTarget(ownerPart, decodeXmlEntities(target)) });
    }
  }
  return out;
}

/** Slide parts in presentation order (`p:sldIdLst`), falling back to numeric `slideN.xml` order. */
async function orderedSlideParts(zip: ZipReader): Promise<string[]> {
  const byNumber = zip.names
    .map((name) => ({ name, n: Number(/^ppt\/slides\/slide(\d+)\.xml$/.exec(name)?.[1] ?? NaN) }))
    .filter((s) => Number.isFinite(s.n))
    .sort((a, b) => a.n - b.n)
    .map((s) => s.name);

  const presentation = await zip.readText("ppt/presentation.xml");
  if (presentation) {
    const byNumberSet = new Set(byNumber);
    const rels = new Map(
      (await readRelationships(zip, "ppt/presentation.xml")).map((r) => [r.id, r.target]),
    );
    const ordered: string[] = [];
    const seen = new Set<string>();
    for (const m of presentation.matchAll(/<p:sldId\b[^>]*\br:id="([^"]+)"/g)) {
      const target = rels.get(m[1]!);
      if (target && byNumberSet.has(target) && !seen.has(target)) {
        seen.add(target);
        ordered.push(target);
      }
    }
    if (ordered.length > 0) return [...ordered, ...byNumber.filter((n) => !seen.has(n))];
  }
  return byNumber;
}

async function extractPptxPages(
  zip: ZipReader,
  signal?: AbortSignal,
): Promise<ExtractedPageDraft[]> {
  const pages: ExtractedPageDraft[] = [];
  const slideParts = (await orderedSlideParts(zip)).slice(0, PPTX_MAX_SLIDES);
  for (const slidePart of slideParts) {
    if (signal?.aborted) break;
    const n = pages.length + 1;
    const slideXml = await zip.readText(slidePart);
    const body = slideXml ? drawingMlText(slideXml) : "";

    // Notes are linked through the slide's relationships; numbering only matches when no .rels part exists.
    const slideRels = await readRelationships(zip, slidePart);
    const notesPart =
      slideRels.length > 0
        ? slideRels.find((r) => r.type.endsWith("/notesSlide"))?.target
        : slidePart.replace(/slides\/slide(\d+)\.xml$/, "notesSlides/notesSlide$1.xml");
    const notesXml = notesPart ? await zip.readText(notesPart) : null;
    const notes = notesXml ? notesSlideText(notesXml) : "";

    const textContent = notes ? (body ? `${body}\n\nNotes:\n${notes}` : `Notes:\n${notes}`) : body;
    const firstLine = body
      .split("\n")
      .find((l) => l.trim())
      ?.trim()
      .slice(0, 90);
    pages.push({ pageNumber: n, heading: firstLine || `Slide ${n}`, textContent });
  }
  return pages;
}

async function extractDocxPages(zip: ZipReader): Promise<ExtractedPageDraft[]> {
  const xml = await zip.readText("word/document.xml");
  if (!xml) return [];
  const text = wordMlText(xml);
  return text ? segmentTextDocument(text) : [];
}

function isPptx(mime: string, name: string): boolean {
  return mime.includes("presentationml") || name.endsWith(".pptx");
}

function isDocx(mime: string, name: string): boolean {
  return mime.includes("wordprocessingml") || name.endsWith(".docx");
}

export async function extractDocumentPages(
  bytes: Buffer,
  mimeType: string,
  fileName: string,
  signal?: AbortSignal,
): Promise<{ pageCount: number; pages: ExtractedPageDraft[] }> {
  const lowerMime = mimeType.toLowerCase();
  const lowerName = fileName.toLowerCase();

  if (
    lowerMime === "text/html" ||
    lowerMime === "application/xhtml+xml" ||
    /\.html?$/.test(lowerName)
  ) {
    const pages = segmentHtmlDocument(bytes.toString("utf8"));
    return { pageCount: pages.length, pages };
  }

  if (lowerMime.includes("pdf") || lowerName.endsWith(".pdf")) {
    return extractPdfPages(bytes, signal);
  }

  // OOXML must be matched before the generic text branch: "openxmlformats" contains "xml".
  const pptx = isPptx(lowerMime, lowerName);
  if (pptx || isDocx(lowerMime, lowerName)) {
    const zip = openZip(bytes);
    const pages = zip ? await (pptx ? extractPptxPages(zip, signal) : extractDocxPages(zip)) : [];
    if (pages.length > 0) return { pageCount: pages.length, pages };
    return { pageCount: 1, pages: [{ pageNumber: 1, heading: fileName, textContent: "" }] };
  }

  if (
    lowerMime.startsWith("text/") ||
    lowerMime.includes("json") ||
    lowerMime.includes("xml") ||
    /\.(md|markdown|txt|csv|ts|tsx|js|py|java|c|cpp|h|sql|tex|rst)$/i.test(lowerName)
  ) {
    const pages = segmentTextDocument(bytes.toString("utf8"));
    return { pageCount: Math.max(1, pages.length), pages };
  }

  return {
    pageCount: 1,
    pages: [{ pageNumber: 1, heading: fileName, textContent: "" }],
  };
}

/**
 * Authenticated HTTP byte-range file streaming (`Accept-Ranges: bytes`).
 * Allows Desktop PDF viewers and iPad PDFKit to stream 100+ MB files page-by-page with near-zero RAM.
 */
export function serveBlobHttpRange(
  req: IncomingMessage,
  res: ServerResponse,
  blobPath: string,
  mimeType: string,
  originHeader?: string,
  precomputedSize?: number,
): void {
  let total: number;
  if (precomputedSize !== undefined) {
    total = precomputedSize;
  } else {
    try {
      total = statSync(blobPath).size;
    } catch {
      if (!res.headersSent) {
        res.writeHead(404);
        res.end();
      }
      return;
    }
  }

  const { contentType, inline } = normalizeContentTypeForServing(
    mimeType || "application/octet-stream",
  );
  const baseHeaders: Record<string, string | number> = {
    "content-type": contentType,
    "x-content-type-options": "nosniff",
    "content-security-policy": inline
      ? "default-src 'none'; object-src 'self'"
      : "default-src 'none'; sandbox",
    ...(inline ? {} : { "content-disposition": "attachment" }),
    "accept-ranges": "bytes",
    "cache-control": "private, max-age=31536000, immutable",
    ...(originHeader ? { "access-control-allow-origin": originHeader, vary: "Origin" } : {}),
  };

  if (req.method === "HEAD") {
    res.writeHead(200, { ...baseHeaders, "content-length": total });
    res.end();
    return;
  }

  const pipeSafe = (stream: ReturnType<typeof createReadStream>) => {
    pipeline(stream, res, () => {
      // Ignore client disconnects (EPIPE / ERR_STREAM_PREMATURE_CLOSE) without crashing process
    });
  };

  const range = req.headers.range;
  if (range && range.startsWith("bytes=")) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (!match || (!match[1] && !match[2]) || total === 0) {
      res.writeHead(416, { ...baseHeaders, "content-range": `bytes */${total}` });
      res.end();
      return;
    }
    let start: number;
    let end: number;
    if (!match[1]) {
      // Suffix byte-range: bytes=-N (last N bytes)
      const suffix = Number(match[2]);
      if (!Number.isSafeInteger(suffix) || suffix <= 0) {
        res.writeHead(416, { ...baseHeaders, "content-range": `bytes */${total}` });
        res.end();
        return;
      }
      start = Math.max(0, total - suffix);
      end = total - 1;
    } else {
      start = Number(match[1]);
      end = match[2] ? Math.min(total - 1, Number(match[2])) : total - 1;
    }
    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start < 0 ||
      start >= total ||
      end < start
    ) {
      res.writeHead(416, { ...baseHeaders, "content-range": `bytes */${total}` });
      res.end();
      return;
    }
    res.writeHead(206, {
      ...baseHeaders,
      "content-range": `bytes ${start}-${end}/${total}`,
      "content-length": end - start + 1,
    });
    pipeSafe(createReadStream(blobPath, { start, end }));
    return;
  }

  res.writeHead(200, { ...baseHeaders, "content-length": total });
  pipeSafe(createReadStream(blobPath));
}
