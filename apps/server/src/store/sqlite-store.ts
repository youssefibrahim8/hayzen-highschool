import { Worker } from "node:worker_threads";
import { HayzenRpcError, type AnnotationOp, type SemesterOrigin } from "@hayzen/contracts";
import { KeyedLock } from "@hayzen/core";
import type { SqliteEngine } from "../db/sqlite-engine.js";
import type { SemesterStore } from "../interfaces.js";

interface WorkerResponse {
  readonly id: number;
  readonly ok: boolean;
  readonly result?: unknown;
  readonly error?: {
    code: "NotFound" | "Invalid" | "Conflict" | "Unauthorized" | "Unavailable" | "Internal";
    message: string;
    details?: unknown;
  };
}

export interface SqliteStoreOptions {
  readonly dataDir: string;
  /**
   * Absolute path to the compiled JS worker script (`sqlite-worker.cjs`) when running in production Electron.
   * When omitted (e.g. unit tests or dev tsx), executes cleanly on a serialized async queue without crashing on TS worker paths.
   */
  readonly workerScriptPath?: string | undefined;
}

/**
 * Local-first SQLite store implementing SemesterStore.
 * Runs all SQLite I/O off the Electron main thread via `worker_threads` whenever `workerScriptPath` is provided,
 * and falls back cleanly to a serialized async facade in unit tests.
 */
export function createSqliteSemesterStore(options: SqliteStoreOptions): SemesterStore {
  const listeners = new Set<(event: { revision: number; origin: SemesterOrigin }) => void>();
  const annotationListeners = new Set<(op: AnnotationOp) => void>();
  const lock = new KeyedLock();

  let worker: Worker | null = null;
  let directEngine: SqliteEngine | null = null;
  let closed = false;
  let nextReqId = 1;
  const pending = new Map<
    number,
    { resolve: (v: unknown) => void; reject: (e: unknown) => void }
  >();

  const rejectAllPending = (err: unknown) => {
    for (const [, entry] of pending) entry.reject(err);
    pending.clear();
  };

  const MAX_RESPAWNS_IN_WINDOW = 3;
  const RESPAWN_WINDOW_MS = 30_000;
  const respawnTimestamps: number[] = [];

  const spawnWorker = (): Worker => {
    const w = new Worker(options.workerScriptPath!, {
      workerData: { dataDir: options.dataDir },
    });
    w.on("message", (msg: WorkerResponse) => {
      const entry = pending.get(msg.id);
      if (!entry) return;
      pending.delete(msg.id);
      if (msg.ok) {
        entry.resolve(msg.result);
      } else {
        entry.reject(
          new HayzenRpcError(
            msg.error?.code ?? "Internal",
            msg.error?.message ?? "SQLite worker error",
            msg.error?.details,
          ),
        );
      }
    });
    w.on("error", (err) => {
      if (worker === w) {
        worker = null;
        rejectAllPending(err);
      }
    });
    w.on("messageerror", (err) => {
      if (worker === w) {
        rejectAllPending(err);
      }
    });
    w.on("exit", (code) => {
      if (worker === w) {
        worker = null;
        if (pending.size > 0) {
          rejectAllPending(
            new HayzenRpcError("Unavailable", `SQLite worker exited unexpectedly (code ${code}).`),
          );
        }
      }
    });
    worker = w;
    return w;
  };

  if (options.workerScriptPath) {
    spawnWorker();
  }

  const call = <T>(op: string, ...args: unknown[]): Promise<T> => {
    if (closed && op !== "close") {
      return Promise.reject(new HayzenRpcError("Unavailable", "SQLite store is closed."));
    }
    if (options.workerScriptPath) {
      if (!worker && !closed && op !== "close") {
        const now = Date.now();
        while (respawnTimestamps.length > 0 && now - respawnTimestamps[0]! > RESPAWN_WINDOW_MS) {
          respawnTimestamps.shift();
        }
        if (respawnTimestamps.length < MAX_RESPAWNS_IN_WINDOW) {
          respawnTimestamps.push(now);
          try {
            spawnWorker();
          } catch (err) {
            return Promise.reject(
              new HayzenRpcError(
                "Unavailable",
                err instanceof Error ? err.message : "Failed to restart SQLite worker.",
              ),
            );
          }
        }
      }
      if (!worker) {
        return Promise.reject(new HayzenRpcError("Unavailable", "SQLite worker is not running."));
      }
      const targetWorker = worker;
      return new Promise<T>((resolve, reject) => {
        const id = nextReqId++;
        pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
        try {
          targetWorker.postMessage({ id, op, args });
        } catch (err) {
          pending.delete(id);
          reject(err);
        }
      });
    }
    return lock.run("sqlite", async () => {
      if (!directEngine) {
        if (closed) throw new HayzenRpcError("Unavailable", "SQLite store is closed.");
        // Loaded on first use so a worker-backed store never pulls node:sqlite onto the main thread.
        const { SqliteEngine } = await import("../db/sqlite-engine.js");
        if (closed) throw new HayzenRpcError("Unavailable", "SQLite store is closed.");
        directEngine = new SqliteEngine(options.dataDir);
      }
      const fn = (directEngine as unknown as Record<string, (...a: unknown[]) => unknown>)[op];
      if (typeof fn !== "function") {
        throw new HayzenRpcError("Internal", `Unknown SQLite op: ${op}`);
      }
      return fn.apply(directEngine, args) as T;
    });
  };

  let deferredRevision: number | null = null;
  let cachedOrigin: SemesterOrigin | null = null;
  const notifyAnnotation = (op: AnnotationOp) => {
    for (const l of annotationListeners) {
      try {
        l(op);
      } catch {}
    }
  };
  const notify = async (revision: number, knownOrigin?: SemesterOrigin) => {
    if (deferredRevision !== null && revision >= deferredRevision) deferredRevision = null;
    if (knownOrigin) cachedOrigin = knownOrigin;
    if (closed || listeners.size === 0) return;
    let origin: SemesterOrigin;
    if (cachedOrigin) {
      origin = cachedOrigin;
    } else {
      try {
        origin = await call<SemesterOrigin>("getOrigin");
        cachedOrigin = origin;
      } catch {
        return;
      }
    }
    for (const listener of listeners) {
      try {
        listener({ revision, origin });
      } catch {
        // Isolate subscriber errors
      }
    }
  };

  return {
    async getOrigin() {
      if (cachedOrigin) return cachedOrigin;
      const origin = await call<SemesterOrigin>("getOrigin");
      cachedOrigin = origin;
      return origin;
    },
    listArchivedTerms: () => call("listArchivedTerms"),
    getArchivedSemester: (id) => call("getArchivedSemester", id),
    getArchivedStudy: (id) => call("getArchivedStudy", id),
    getArchivedPage: (input) => call("getArchivedPage", input),
    archivedBlobReference: (hash) => call("archivedBlobReference", hash),
    async getSemester() {
      const sem = await call<Awaited<ReturnType<SemesterStore["getSemester"]>>>("getSemester");
      cachedOrigin = sem.origin;
      return sem;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    async updateCourse(input) {
      const res = await call<{
        course: Awaited<ReturnType<SemesterStore["updateCourse"]>>;
        revision: number;
      }>("updateCourse", input);
      void notify(res.revision);
      return res.course;
    },
    async createAssessment(input) {
      const res = await call<{
        assessment: Awaited<ReturnType<SemesterStore["createAssessment"]>>;
        revision: number;
      }>("createAssessment", input);
      void notify(res.revision);
      return res.assessment;
    },
    async updateAssessment(input) {
      const res = await call<{
        assessment: Awaited<ReturnType<SemesterStore["updateAssessment"]>>;
        revision: number;
      }>("updateAssessment", input);
      void notify(res.revision);
      return res.assessment;
    },
    async deleteAssessment(id) {
      const res = await call<{ deleted: boolean; revision: number }>("deleteAssessment", id);
      if (res.deleted) void notify(res.revision);
      return res.deleted;
    },

    async createTask(input) {
      const res = await call<{
        task: Awaited<ReturnType<SemesterStore["createTask"]>>;
        revision: number;
      }>("createTask", input);
      void notify(res.revision);
      return res.task;
    },
    async toggleTask(id, done) {
      const res = await call<{
        task: Awaited<ReturnType<SemesterStore["toggleTask"]>>;
        revision: number;
      }>("toggleTask", id, done);
      void notify(res.revision);
      return res.task;
    },
    async updateTask(input) {
      const res = await call<{
        task: Awaited<ReturnType<SemesterStore["updateTask"]>>;
        revision: number;
      }>("updateTask", input);
      void notify(res.revision);
      return res.task;
    },
    async deleteTask(id) {
      const res = await call<{ deleted: boolean; revision: number }>("deleteTask", id);
      if (res.deleted) void notify(res.revision);
      return res.deleted;
    },

    getSource: (id) => call("getSource", id),
    async upsertSources(sources) {
      const revision = await call<number>("upsertSources", sources);
      void notify(revision);
    },

    async proposeChange(input) {
      const res = await call<{
        change: Awaited<ReturnType<SemesterStore["proposeChange"]>>;
        revision: number;
      }>("proposeChange", input);
      void notify(res.revision);
      return res.change;
    },
    async approveChange(id) {
      const res = await call<
        Awaited<ReturnType<SemesterStore["approveChange"]>> & { revision: number }
      >("approveChange", id);
      void notify(res.revision);
      return { change: res.change, receipt: res.receipt };
    },
    async dismissChange(id) {
      const res = await call<
        Awaited<ReturnType<SemesterStore["dismissChange"]>> & { revision: number }
      >("dismissChange", id);
      void notify(res.revision);
      return { change: res.change, receipt: res.receipt };
    },
    async undoChange(id) {
      const res = await call<
        Awaited<ReturnType<SemesterStore["undoChange"]>> & { revision: number }
      >("undoChange", id);
      void notify(res.revision);
      return { change: res.change, receipt: res.receipt };
    },

    getConnection: () => call("getConnection"),
    async saveConnection(connection) {
      const res = await call<{ connection: typeof connection; revision: number }>(
        "saveConnection",
        connection,
      );
      void notify(res.revision);
      return res.connection;
    },
    async applyBrightspaceSync(payload) {
      const res = await call<{ coursesSynced: number; changesProposed: number; revision: number }>(
        "applyBrightspaceSync",
        payload,
      );
      void notify(res.revision, "real");
      return { coursesSynced: res.coursesSynced, changesProposed: res.changesProposed };
    },
    async applySisSync(payload) {
      const res = await call<{
        meetingsSynced: number;
        examsSynced: number;
        transcriptCoursesSynced: number;
        revision: number;
      }>("applySisSync", payload);
      void notify(res.revision, "real");
      return {
        meetingsSynced: res.meetingsSynced,
        examsSynced: res.examsSynced,
        transcriptCoursesSynced: res.transcriptCoursesSynced,
      };
    },
    async applyAuditSync(payload) {
      const res = await call<{ revision: number }>("applyAuditSync", payload);
      void notify(res.revision, "real");
    },

    async loadDemo() {
      const semester = await call<Awaited<ReturnType<SemesterStore["loadDemo"]>>>("loadDemo");
      void notify(semester.revision, semester.origin);
      return semester;
    },
    async clearDemo() {
      const semester = await call<Awaited<ReturnType<SemesterStore["clearDemo"]>>>("clearDemo");
      void notify(semester.revision, semester.origin);
      return semester;
    },

    getSettings: () => call("getSettings"),
    updateSettings: (patch) => call("updateSettings", patch),
    async wipeAll() {
      await call("wipeAll");
      void notify(1, "real");
    },

    getProviderMeta: (id) => call("getProviderMeta", id),
    saveProviderMeta: (id, meta) => call("saveProviderMeta", id, meta),
    listProviderMeta: () => call("listProviderMeta"),

    listThreads: () => call("listThreads"),
    getThread: (threadId) => call("getThread", threadId),
    createThread: (title) => call("createThread", title),
    renameThread: (threadId, title) => call("renameThread", threadId, title),
    setThreadPinned: (threadId, pinned) => call("setThreadPinned", threadId, pinned),
    deleteThread: (threadId) => call("deleteThread", threadId),
    recordStudy: (input) => call("recordStudy", input),
    appendMessage: (message) => call("appendMessage", message),
    truncateThread: (threadId, fromMessageId) => call("truncateThread", threadId, fromMessageId),

    listMaterials: (courseId) => call("listMaterials", courseId),
    getMaterial: (id) => call("getMaterial", id),
    getMaterialBySha256: (sha256, courseId) => call("getMaterialBySha256", sha256, courseId),
    async replacePdfIndex(origin, id, sha256, version, pages, options) {
      const revision = await call<number | null>(
        "replacePdfIndex",
        origin,
        id,
        sha256,
        version,
        pages,
      );
      if (revision === null) return false;
      if (options?.notify === false) {
        deferredRevision = Math.max(deferredRevision ?? 0, revision);
      } else {
        deferredRevision = null;
        void notify(revision);
      }
      return true;
    },
    offlineWorkspaceGeneration: () => call("offlineWorkspaceGeneration"),
    offlineNotebookSnapshot: (id) => call("offlineNotebookSnapshot", id),
    async replayOfflineInk(input) {
      const out = await call<{ result: "applied" | "already_applied"; op?: AnnotationOp }>(
        "replayOfflineInk",
        input,
      );
      if (out.op) notifyAnnotation(out.op);
      return { result: out.result };
    },
    async upsertMaterial(material, pages, options) {
      const r = await call<{ material: typeof material; revision: number }>(
        "upsertMaterial",
        material,
        pages,
      );
      if (options?.notify === false) {
        deferredRevision = Math.max(deferredRevision ?? 0, r.revision);
      } else {
        deferredRevision = null;
        void notify(r.revision);
      }
      return r.material;
    },
    flushNotifications() {
      if (deferredRevision === null) return;
      const rev = deferredRevision;
      deferredRevision = null;
      void notify(rev);
    },
    snapshotNotebook: (input) => call("snapshotNotebook", input),
    async editNotebookPage(input) {
      const result = await call<{
        material: Awaited<ReturnType<SemesterStore["editNotebookPage"]>>;
        revision: number;
        ops: AnnotationOp[];
      }>("editNotebookPage", input);
      for (const op of result.ops) notifyAnnotation(op);
      void notify(result.revision);
      return result.material;
    },
    async deleteMaterial(id) {
      const r = await call<{ deleted: boolean; revision: number }>("deleteMaterial", id);
      if (r.deleted) void notify(r.revision);
      return r.deleted;
    },
    getLectureAudioStatus: (materialId) => call("getLectureAudioStatus", materialId),
    saveLectureAudio: (input) => call("saveLectureAudio", input),
    getLectureAudioPlayback: (materialId, id) => call("getLectureAudioPlayback", materialId, id),
    deleteLectureAudio: (materialId, id) => call("deleteLectureAudio", materialId, id),
    listFolders: () => call("listFolders"),
    async upsertFolder(folder) {
      const r = await call<{ folder: typeof folder; revision: number }>("upsertFolder", folder);
      void notify(r.revision);
      return r.folder;
    },
    async deleteFolder(id) {
      const r = await call<{ deleted: boolean; revision: number }>("deleteFolder", id);
      if (r.deleted) void notify(r.revision);
      return r.deleted;
    },
    readMaterialPages: (materialId, startPage, endPage) =>
      call("readMaterialPages", materialId, startPage, endPage),
    searchMaterials: (input) => call("searchMaterials", input),
    listMaterialSearchPages: (input) => call("listMaterialSearchPages", input),
    listAnnotations: (filter) => call("listAnnotations", filter),
    // Ink streams on annotations.subscribe; a semester revision event per stroke would make every client refetch the whole semester.
    async upsertAnnotation(input) {
      const r = await call<{
        annotation: Awaited<ReturnType<SemesterStore["upsertAnnotation"]>>["annotation"];
        op: AnnotationOp;
        revision: number;
      }>("upsertAnnotation", input);
      notifyAnnotation(r.op);
      return { annotation: r.annotation, op: r.op };
    },
    async deleteAnnotation(id, deviceId) {
      const r = await call<{ deleted: boolean; op?: AnnotationOp; revision: number }>(
        "deleteAnnotation",
        id,
        deviceId,
      );
      if (r.op) notifyAnnotation(r.op);
      return { deleted: r.deleted, ...(r.op ? { op: r.op } : {}) };
    },
    listAnnotationOps: (sinceSeq, materialId) => call("listAnnotationOps", sinceSeq, materialId),
    subscribeAnnotations(listener) {
      annotationListeners.add(listener);
      return () => {
        annotationListeners.delete(listener);
      };
    },
    listFlashcards: (filter) => call("listFlashcards", filter),
    async createFlashcards(cards) {
      const r = await call<{
        cards: Awaited<ReturnType<SemesterStore["createFlashcards"]>>;
        revision: number;
      }>("createFlashcards", cards);
      void notify(r.revision);
      return r.cards;
    },
    async reviewFlashcard(id, rating) {
      const r = await call<{
        card: Awaited<ReturnType<SemesterStore["reviewFlashcard"]>>;
        revision: number;
      }>("reviewFlashcard", id, rating);
      void notify(r.revision);
      return r.card;
    },
    async deleteFlashcard(id) {
      const r = await call<{ deleted: boolean; revision: number }>("deleteFlashcard", id);
      if (r.deleted) void notify(r.revision);
      return r.deleted;
    },
    async close() {
      if (closed) return;
      closed = true;
      if (worker) {
        const w = worker;
        await call("close").catch(() => undefined);
        worker = null;
        rejectAllPending(new HayzenRpcError("Unavailable", "SQLite store closed."));
        await w.terminate().catch(() => undefined);
      } else if (!options.workerScriptPath) {
        await lock.run("sqlite", async () => {
          directEngine?.close();
          directEngine = null;
        });
      }
    },
  };
}
