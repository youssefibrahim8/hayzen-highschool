import { createHash, randomUUID } from "node:crypto";
import { extname } from "node:path";
import {
  HayzenRpcError,
  type CourseId,
  type CourseMaterial,
  type MaterialId,
  type UniversityId,
} from "@hayzen/contracts";
import { mapWithConcurrency } from "@hayzen/core";
import { isNamedSyllabus } from "@hayzen/core/syllabus-draft";
import type { BrightspaceBridge, SemesterStore } from "../interfaces.js";
import { isPdfDocument, PDF_TEXT_VERSION } from "./pdf-pages.js";
import { extractDocumentPages, writeBlob } from "./blob-store.js";
import { proposeSyllabusFromMaterial } from "./syllabus-ingestion.js";

const MAX_IMPORT_BYTES = 20 * 1024 * 1024; // 20 MiB per dropped or downloaded file
const MAX_BASE64_CHARS = Math.ceil((MAX_IMPORT_BYTES * 4) / 3) + 1024;
const VALID_MIME_RE = /^[a-z0-9][a-z0-9.+-]{0,63}\/[a-z0-9][a-z0-9.+-]{0,127}$/;
const NUMERIC_ID_RE = /^\d+$/;

const MIME_BY_EXT: Record<string, string> = {
  ".pdf": "application/pdf",
  ".md": "text/markdown",
  ".markdown": "text/markdown",
  ".txt": "text/plain",
  ".csv": "text/csv",
  ".json": "application/json",
  ".html": "text/html",
  ".htm": "text/html",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".ppt": "application/vnd.ms-powerpoint",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".doc": "application/msword",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
};

export function guessMimeType(fileName: string, explicit?: string): string {
  const cleanExplicit = explicit?.split(";")[0]?.trim().toLowerCase();
  if (
    cleanExplicit &&
    cleanExplicit !== "application/octet-stream" &&
    VALID_MIME_RE.test(cleanExplicit)
  ) {
    return cleanExplicit;
  }
  const ext = extname(fileName).toLowerCase();
  return MIME_BY_EXT[ext] ?? "application/octet-stream";
}

function safeDecodeFileName(raw: string): string {
  let decoded = raw;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    decoded = raw;
  }
  return decoded
    .replace(/[\\/\p{Cc}]+/gu, "_")
    .replace(/\.\./g, "_")
    .trim()
    .slice(0, 260);
}

interface MaterialWriteGate {
  wipes: number;
  readonly writes: Set<{ readonly controller: AbortController; readonly done: Promise<void> }>;
}

const materialWriteGates = new WeakMap<SemesterStore, MaterialWriteGate>();

function materialWriteGate(store: SemesterStore): MaterialWriteGate {
  let gate = materialWriteGates.get(store);
  if (!gate) {
    gate = { wipes: 0, writes: new Set() };
    materialWriteGates.set(store, gate);
  }
  return gate;
}

/** Runs a material job that a wipe can cancel and wait for. Refused while a wipe is running. */
export function startMaterialWrite<T>(
  store: SemesterStore,
  controller: AbortController,
  run: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const gate = materialWriteGate(store);
  if (gate.wipes > 0) {
    return Promise.reject(
      new HayzenRpcError("Unavailable", "Your data is being wiped. Try again once it finishes."),
    );
  }
  let settle!: () => void;
  const write = {
    controller,
    done: new Promise<void>((resolve) => {
      settle = resolve;
    }),
  };
  gate.writes.add(write);
  return run(controller.signal).finally(() => {
    gate.writes.delete(write);
    settle();
  });
}

/**
 * Cancels every in-flight material download or import on `store`, waits for each to settle, then runs
 * `wipe`. New downloads and imports are refused until `wipe` finishes, so none can write a blob or row back.
 */
export async function wipeWithMaterialWritesStopped<T>(
  store: SemesterStore,
  wipe: () => Promise<T>,
): Promise<T> {
  const gate = materialWriteGate(store);
  gate.wipes += 1;
  try {
    const writes = [...gate.writes];
    for (const w of writes) w.controller.abort();
    await Promise.all(writes.map((w) => w.done));
    return await wipe();
  } finally {
    gate.wipes -= 1;
  }
}

interface LocalMaterialInput {
  readonly courseId?: CourseId | undefined;
  readonly title?: string | undefined;
  readonly fileName: string;
  readonly mimeType: string;
  readonly modulePath?: string | undefined;
  readonly content: string;
  readonly isBase64?: boolean | undefined;
}

export function importLocalMaterial(
  dataDir: string,
  store: SemesterStore,
  input: LocalMaterialInput,
): Promise<CourseMaterial> {
  return startMaterialWrite(store, new AbortController(), (signal) =>
    runImportLocalMaterial(dataDir, store, input, signal),
  );
}

async function runImportLocalMaterial(
  dataDir: string,
  store: SemesterStore,
  input: LocalMaterialInput,
  signal: AbortSignal,
): Promise<CourseMaterial> {
  const isBase64 = input.isBase64 !== false;
  if (isBase64 && input.content.length > MAX_BASE64_CHARS) {
    throw new HayzenRpcError(
      "Invalid",
      `File exceeds the ${MAX_IMPORT_BYTES / (1024 * 1024)} MB import limit.`,
    );
  }
  if (!isBase64 && Buffer.byteLength(input.content, "utf8") > MAX_IMPORT_BYTES) {
    throw new HayzenRpcError(
      "Invalid",
      `File exceeds the ${MAX_IMPORT_BYTES / (1024 * 1024)} MB import limit.`,
    );
  }
  const bytes = isBase64
    ? Buffer.from(input.content, "base64")
    : Buffer.from(input.content, "utf8");
  if (bytes.byteLength === 0) {
    throw new HayzenRpcError("Invalid", "Cannot import an empty file.");
  }
  if (bytes.byteLength > MAX_IMPORT_BYTES) {
    throw new HayzenRpcError(
      "Invalid",
      `File exceeds the ${MAX_IMPORT_BYTES / (1024 * 1024)} MB import limit.`,
    );
  }

  const safeFileName = safeDecodeFileName(input.fileName) || "document";
  const mimeType = guessMimeType(safeFileName, input.mimeType);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const now = new Date().toISOString();

  // Deduplicate identical file already imported into the same course
  const existingByHash = await store.getMaterialBySha256(sha256, input.courseId);
  if (
    existingByHash &&
    existingByHash.courseId === input.courseId &&
    (existingByHash.downloadState === "indexed" || existingByHash.downloadState === "cached")
  ) {
    await proposeSyllabusFromMaterial(store, existingByHash, undefined, signal);
    return existingByHash;
  }

  // Extract before writing blob so extraction failure doesn't orphan files on disk.
  const { pageCount, pages } = await extractDocumentPages(bytes, mimeType, safeFileName, signal);
  if (signal.aborted) throw new HayzenRpcError("Unavailable", "Import cancelled.");
  const { byteSize } = await writeBlob(dataDir, bytes, sha256);
  if (signal.aborted) throw new HayzenRpcError("Unavailable", "Import cancelled.");
  const cleanTitle = (input.title?.trim() || safeFileName.replace(/\.[^.]+$/, "")).slice(0, 300);

  const isPdf = isPdfDocument(mimeType, safeFileName);
  const material: CourseMaterial = {
    id: `mat_${randomUUID().slice(0, 12)}` as MaterialId,
    ...(input.courseId ? { courseId: input.courseId } : {}),
    sourceKind: "local_import",
    modulePath: input.modulePath?.trim() ?? "Imported",
    title: cleanTitle || safeFileName,
    fileName: safeFileName.slice(0, 300),
    mimeType,
    ...(isPdf && pageCount > 0 ? { pdfTextVersion: PDF_TEXT_VERSION } : {}),
    ...(mimeType === "text/html" ? { htmlIndexed: true } : {}),
    sha256,
    byteSize,
    pageCount,
    downloadState: isPdf && !pageCount ? "cached" : "indexed",
    createdAt: now,
    updatedAt: now,
  };

  const saved = await store.upsertMaterial(material, pages);
  await proposeSyllabusFromMaterial(store, saved, pages, signal);
  return saved;
}

interface D2lTocTopic {
  readonly TopicId?: number;
  readonly Title?: string;
  readonly Url?: string;
  readonly TypeIdentifier?: string;
  readonly TopicType?: number;
  readonly IsHidden?: boolean;
  readonly LastModifiedDate?: string;
}

interface D2lTocModule {
  readonly Title?: string;
  readonly IsHidden?: boolean;
  readonly Modules?: ReadonlyArray<D2lTocModule>;
  readonly Topics?: ReadonlyArray<D2lTocTopic>;
}

/**
 * Pure parser for Brightspace `/d2l/api/le/{le}/{orgId}/content/toc`.
 * Extracts downloadable course files (PDFs, slides, outlines, notes) as metadata-only CourseMaterial entries.
 */
export function parseBrightspaceContentToc(
  tocRaw: unknown,
  courseId: CourseId,
  orgUnitId: string,
  observedAt: string,
  brightspaceOrigin?: string,
): CourseMaterial[] {
  if (!tocRaw || typeof tocRaw !== "object") return [];
  const root = tocRaw as { Modules?: ReadonlyArray<D2lTocModule> };
  if (!Array.isArray(root.Modules)) return [];

  const results: CourseMaterial[] = [];
  const seen = new Set<string>();

  const walk = (modules: ReadonlyArray<D2lTocModule>, trail: string[]) => {
    for (const mod of modules) {
      if (mod.IsHidden) continue;
      const nextTrail = mod.Title?.trim() ? [...trail, mod.Title.trim()] : trail;
      if (Array.isArray(mod.Topics)) {
        for (const t of mod.Topics) {
          if (t.IsHidden || typeof t.TopicId !== "number") continue;
          // TopicType 1 = File (TypeIdentifier === "File")
          const isFile = t.TopicType === 1 || t.TypeIdentifier === "File";
          const isLink =
            t.TypeIdentifier === "Link" ||
            t.TopicType === 3 ||
            /lti|external/i.test(t.TypeIdentifier ?? "");
          if (!isFile && !isLink) continue;
          const modified =
            t.LastModifiedDate && !Number.isNaN(Date.parse(t.LastModifiedDate))
              ? t.LastModifiedDate
              : undefined;
          const url = typeof t.Url === "string" ? t.Url : "";
          const rawFileName = url.split("/").pop()?.split("?")[0] ?? `${t.Title ?? "file"}.pdf`;
          const fileName = safeDecodeFileName(rawFileName) || "document.pdf";
          const stream = isLink || /\.(mp4|mov|mkv|avi|webm|wav|mp3)$/i.test(fileName);
          if (stream && !brightspaceOrigin) continue;
          const topicUrl =
            brightspaceOrigin &&
            new URL(
              "/d2l/le/content/" + orgUnitId + "/viewContent/" + t.TopicId + "/View",
              brightspaceOrigin,
            ).href;
          const direct = isLink && /^https:\/\/(?:www\.)?(?:youtube\.com|youtu\.be)\//i.test(url);
          const mimeType = stream ? "application/vnd.hayzen.link" : guessMimeType(fileName);
          // Skip giant video/archive/executable binaries from automatic indexing list
          if (!stream && /\.(zip|tar|gz|7z|rar|exe|dmg|iso)$/i.test(fileName)) continue;

          const id = `mat_bs_${orgUnitId}_${t.TopicId}` as MaterialId;
          if (seen.has(id)) continue;
          seen.add(id);

          results.push({
            id,
            courseId,
            sourceKind: "brightspace_content",
            modulePath: nextTrail.join(" / "),
            title: (t.Title?.trim() || fileName).slice(0, 300),
            fileName: stream ? (t.Title?.trim() || fileName).slice(0, 300) : fileName,
            mimeType,
            byteSize: 0,
            pageCount: 0,
            downloadState: "metadata",
            remoteOrgUnitId: orgUnitId,
            remoteTopicId: String(t.TopicId),
            ...(topicUrl ? { remoteUrl: direct ? url : topicUrl } : {}),
            ...(modified ? { remoteModifiedAt: modified } : {}),
            createdAt: observedAt,
            updatedAt: modified ?? observedAt,
          });
        }
      }
      if (Array.isArray(mod.Modules) && nextTrail.length < 6) {
        walk(mod.Modules, nextTrail);
      }
    }
  };

  walk(root.Modules, []);
  return results;
}

export interface DownloadMaterialOptions {
  readonly signal?: AbortSignal | undefined;
  /** Set false during background prefetch so per-file writes do not trigger a client refetch storm. */
  readonly notify?: boolean | undefined;
}

interface InFlightDownload {
  readonly controller: AbortController;
  readonly promise: Promise<CourseMaterial>;
  liveCallers: number;
  notify: boolean;
}

const inFlightDownloads = new WeakMap<SemesterStore, Map<MaterialId, InFlightDownload>>();

async function runDownloadBrightspaceMaterial(
  dataDir: string,
  store: SemesterStore,
  bridge: BrightspaceBridge | null,
  universityId: UniversityId,
  id: MaterialId,
  signal: AbortSignal,
  shouldNotify: () => boolean,
): Promise<CourseMaterial> {
  const startOrigin = await store.getOrigin();
  const mat = await store.getMaterial(id);
  if (!mat) throw new HayzenRpcError("NotFound", `Material ${id} not found.`);
  if (
    mat.mimeType === "application/vnd.hayzen.link" ||
    ((mat.downloadState === "indexed" || mat.downloadState === "cached") && mat.sha256)
  )
    return mat;
  if (mat.sourceKind !== "brightspace_content" || !mat.remoteOrgUnitId || !mat.remoteTopicId) {
    return mat;
  }
  if (!bridge?.fetchBinary) {
    throw new HayzenRpcError(
      "Unavailable",
      "Downloading Brightspace files requires the Hayzen Desktop app.",
    );
  }

  if (!NUMERIC_ID_RE.test(mat.remoteOrgUnitId) || !NUMERIC_ID_RE.test(mat.remoteTopicId)) {
    throw new HayzenRpcError("Invalid", "Material has invalid Brightspace identifiers.");
  }
  if (signal.aborted) {
    throw new HayzenRpcError("Unavailable", "Download cancelled.");
  }

  const now = new Date().toISOString();
  const apiPath = `/d2l/api/le/1.75/${mat.remoteOrgUnitId}/content/topics/${mat.remoteTopicId}/file?stream=1`;
  const res = await bridge.fetchBinary(universityId, apiPath, signal);
  if (signal.aborted) {
    throw new HayzenRpcError("Unavailable", "Download cancelled.");
  }
  if (res.redirectedToSso || res.status === 401) {
    throw new HayzenRpcError(
      "Unauthorized",
      "Brightspace session expired — sign in again to download this file.",
    );
  }

  // Never write across a real <-> demo switch or resurrect a deleted/wiped row.
  if ((await store.getOrigin()) !== startOrigin) {
    throw new HayzenRpcError("Conflict", "Active workspace changed while downloading material.");
  }
  const latest = await store.getMaterial(id);
  if (!latest) {
    throw new HayzenRpcError("NotFound", `Material ${id} not found.`);
  }
  if ((latest.downloadState === "indexed" || latest.downloadState === "cached") && latest.sha256)
    return latest;

  if (res.bytes.byteLength > MAX_IMPORT_BYTES) {
    const failed: CourseMaterial = {
      ...latest,
      downloadState: "error",
      error: `File exceeds the ${MAX_IMPORT_BYTES / (1024 * 1024)} MB download limit.`,
      updatedAt: now,
    };
    return store.upsertMaterial(failed, undefined, { notify: shouldNotify() });
  }
  if (res.status !== 200 || res.bytes.byteLength === 0) {
    const failed: CourseMaterial = {
      ...latest,
      downloadState: "error",
      error: `Brightspace returned HTTP ${res.status} while downloading.`,
      updatedAt: now,
    };
    return store.upsertMaterial(failed, undefined, { notify: shouldNotify() });
  }

  const mimeType = guessMimeType(latest.fileName, res.contentType);
  const { pageCount, pages } = await extractDocumentPages(
    res.bytes,
    mimeType,
    latest.fileName,
    signal,
  );
  if (signal.aborted) {
    throw new HayzenRpcError("Unavailable", "Download cancelled.");
  }
  if ((await store.getOrigin()) !== startOrigin) {
    throw new HayzenRpcError("Conflict", "Active workspace changed while downloading material.");
  }
  const current = await store.getMaterial(id);
  if (!current) {
    throw new HayzenRpcError("NotFound", `Material ${id} not found.`);
  }

  const { sha256, byteSize } = await writeBlob(dataDir, res.bytes);
  if (signal.aborted) throw new HayzenRpcError("Unavailable", "Download cancelled.");
  const isPdf = isPdfDocument(mimeType, current.fileName);
  const indexed: CourseMaterial = {
    ...current,
    mimeType,
    ...(isPdf && pageCount > 0 ? { pdfTextVersion: PDF_TEXT_VERSION } : {}),
    ...(mimeType === "text/html" ? { htmlIndexed: true } : {}),
    sha256,
    byteSize,
    pageCount,
    downloadState: isPdf && !pageCount ? "cached" : "indexed",
    updatedAt: now,
  };
  delete (indexed as { error?: string }).error;
  const saved = await store.upsertMaterial(indexed, pages, { notify: shouldNotify() });
  await proposeSyllabusFromMaterial(store, saved, pages, signal);
  return saved;
}

export async function downloadBrightspaceMaterial(
  dataDir: string,
  store: SemesterStore,
  bridge: BrightspaceBridge | null,
  universityId: UniversityId,
  id: MaterialId,
  options?: DownloadMaterialOptions,
): Promise<CourseMaterial> {
  const callerSignal = options?.signal;
  if (callerSignal?.aborted) {
    throw new HayzenRpcError("Unavailable", "Download cancelled.");
  }

  let byId = inFlightDownloads.get(store);
  if (!byId) {
    byId = new Map();
    inFlightDownloads.set(store, byId);
  }

  const wantsNotify = options?.notify !== false;
  let entry = byId.get(id);
  if (!entry) {
    const controller = new AbortController();
    const created: InFlightDownload = {
      controller,
      liveCallers: 0,
      notify: wantsNotify,
      promise: Promise.resolve() as unknown as Promise<CourseMaterial>,
    };
    const promise = startMaterialWrite(store, controller, (signal) =>
      runDownloadBrightspaceMaterial(
        dataDir,
        store,
        bridge,
        universityId,
        id,
        signal,
        () => created.notify,
      ),
    ).finally(() => {
      if (byId!.get(id) === created) byId!.delete(id);
    });
    // Avoid unhandled rejections if every caller aborts before the underlying fetch settles.
    promise.catch(() => undefined);
    (created as { promise: Promise<CourseMaterial> }).promise = promise;
    byId.set(id, created);
    entry = created;
  } else if (wantsNotify) {
    entry.notify = true;
  }

  entry.liveCallers += 1;
  let released = false;
  const release = (abortIfLast: boolean) => {
    if (released) return;
    released = true;
    entry!.liveCallers = Math.max(0, entry!.liveCallers - 1);
    if (abortIfLast && entry!.liveCallers === 0) {
      entry!.controller.abort();
    }
  };

  if (!callerSignal) {
    try {
      const res = await entry.promise;
      if (wantsNotify) store.flushNotifications?.();
      return res;
    } finally {
      release(false);
    }
  }

  return new Promise<CourseMaterial>((resolve, reject) => {
    const onAbort = () => {
      release(true);
      reject(new HayzenRpcError("Unavailable", "Download cancelled."));
    };
    callerSignal.addEventListener("abort", onAbort, { once: true });
    entry!.promise.then(
      (res) => {
        callerSignal.removeEventListener("abort", onAbort);
        release(false);
        if (wantsNotify) store.flushNotifications?.();
        resolve(res);
      },
      (err) => {
        callerSignal.removeEventListener("abort", onAbort);
        release(false);
        reject(err);
      },
    );
  });
}

const prefetching = new Set<string>();

/**
 * Sync only lists Brightspace files; this downloads the PDFs among them while the session is
 * still live, so they open later without signing in. Files that failed before are left for a
 * manual retry, and the run stops at the first expired session. One run per data dir at a time.
 */
export async function prefetchBrightspacePdfs(
  dataDir: string,
  store: SemesterStore,
  bridge: BrightspaceBridge | null,
  universityId: UniversityId,
  signal?: AbortSignal,
): Promise<number> {
  if (!bridge?.fetchBinary || signal?.aborted || prefetching.has(dataDir)) return 0;
  prefetching.add(dataDir);
  try {
    // Demo materials point at made-up Brightspace ids.
    if ((await store.getOrigin()) !== "real") return 0;
    const listed = (await store.listMaterials()).filter(
      (m) => m.sourceKind === "brightspace_content",
    );
    const outlines = listed
      .filter((m) => m.courseId && isNamedSyllabus(m))
      .sort(
        (a, b) =>
          (b.remoteModifiedAt ?? b.updatedAt).localeCompare(a.remoteModifiedAt ?? a.updatedAt) ||
          a.id.localeCompare(b.id),
      );
    const cachedOutlines = outlines.filter((m) => m.downloadState === "indexed").slice(0, 30);
    if (cachedOutlines.length > 0) {
      const scanController = new AbortController();
      const onCallerAbort = () => scanController.abort();
      signal?.addEventListener("abort", onCallerAbort, { once: true });
      try {
        await startMaterialWrite(store, scanController, async (scanSignal) => {
          for (const m of cachedOutlines) {
            if (scanSignal.aborted) return;
            await proposeSyllabusFromMaterial(store, m, undefined, scanSignal);
          }
        });
      } catch (err) {
        if (err instanceof HayzenRpcError && err.code === "Unavailable") return 0;
        throw err;
      } finally {
        signal?.removeEventListener("abort", onCallerAbort);
      }
    }
    // Prioritize clearly named documents on the existing authenticated sync path. Other PDFs/HTML retain normal prefetch.
    const supportedOutline = (m: CourseMaterial) =>
      /^text\/(?:plain|markdown|html)$/.test(m.mimeType) ||
      m.mimeType === "application/pdf" ||
      m.mimeType === "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    const first = outlines
      .filter((m) => m.downloadState === "metadata" && supportedOutline(m))
      .slice(0, 30);
    const prioritized = new Set(first.map((m) => m.id));
    const pending = [
      ...first,
      ...listed.filter(
        (m) =>
          m.downloadState === "metadata" &&
          !prioritized.has(m.id) &&
          (m.mimeType === "application/pdf" || m.mimeType === "text/html"),
      ),
    ];
    let downloaded = 0;
    let stop = false;
    await mapWithConcurrency(pending, 2, async (m) => {
      if (stop || signal?.aborted) return;
      try {
        const res = await downloadBrightspaceMaterial(dataDir, store, bridge, universityId, m.id, {
          signal,
          notify: false,
        });
        if (res.downloadState === "indexed" || res.downloadState === "cached") downloaded += 1;
      } catch (err) {
        if (
          err instanceof HayzenRpcError &&
          (err.code === "Unauthorized" || err.code === "Conflict")
        ) {
          stop = true;
        }
      }
      if (stop || signal?.aborted) return;
      // Yield between files so RPCs and the UI stay responsive.
      await new Promise<void>((resolve) => setImmediate(resolve));
    });
    return downloaded;
  } finally {
    store.flushNotifications?.();
    prefetching.delete(dataDir);
  }
}
