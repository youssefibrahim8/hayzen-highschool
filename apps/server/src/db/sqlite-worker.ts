import { parentPort, workerData } from "node:worker_threads";
import { HayzenRpcError } from "@hayzen/contracts/protocol";
import { SqliteEngine } from "./sqlite-engine.js";

interface WorkerRequest {
  readonly id: number;
  readonly op: string;
  readonly args: unknown[];
}

const ALLOWED_ENGINE_OPS = new Set([
  "getOrigin",
  "getSemester",
  "listArchivedTerms",
  "getArchivedSemester",
  "getArchivedStudy",
  "getArchivedPage",
  "archivedBlobReference",
  "updateCourse",
  "createAssessment",
  "updateAssessment",
  "deleteAssessment",
  "createTask",
  "toggleTask",
  "updateTask",
  "deleteTask",
  "getSource",
  "upsertSources",
  "proposeChange",
  "approveChange",
  "dismissChange",
  "undoChange",
  "getConnection",
  "saveConnection",
  "applyBrightspaceSync",
  "applySisSync",
  "applyAuditSync",
  "loadDemo",
  "clearDemo",
  "getSettings",
  "updateSettings",
  "wipeAll",
  "getProviderMeta",
  "saveProviderMeta",
  "listProviderMeta",
  "listThreads",
  "getThread",
  "createThread",
  "renameThread",
  "setThreadPinned",
  "deleteThread",
  "recordStudy",
  "appendMessage",
  "truncateThread",
  "listMaterials",
  "getMaterial",
  "getMaterialBySha256",
  "offlineWorkspaceGeneration",
  "offlineNotebookSnapshot",
  "replayOfflineInk",
  "upsertMaterial",
  "replacePdfIndex",
  "snapshotNotebook",
  "editNotebookPage",
  "deleteMaterial",
  "getLectureAudioStatus",
  "saveLectureAudio",
  "getLectureAudioPlayback",
  "deleteLectureAudio",
  "listFolders",
  "upsertFolder",
  "deleteFolder",
  "readMaterialPages",
  "searchMaterials",
  "listMaterialSearchPages",
  "listAnnotations",
  "upsertAnnotation",
  "deleteAnnotation",
  "listAnnotationOps",
  "listFlashcards",
  "createFlashcards",
  "reviewFlashcard",
  "deleteFlashcard",
]);

const dataDir = (workerData as { dataDir: string }).dataDir;
const engine = new SqliteEngine(dataDir);

parentPort?.on("message", (msg: WorkerRequest) => {
  try {
    if (msg.op === "close") {
      engine.close();
      parentPort?.postMessage({ id: msg.id, ok: true, result: null });
      parentPort?.close();
      return;
    }
    if (!ALLOWED_ENGINE_OPS.has(msg.op)) {
      throw new HayzenRpcError("Internal", `Unknown SQLite worker op: ${msg.op}`);
    }
    const fn = (engine as unknown as Record<string, (...a: unknown[]) => unknown>)[msg.op];
    if (typeof fn !== "function") {
      throw new HayzenRpcError("Internal", `Unknown SQLite worker op: ${msg.op}`);
    }
    const result = fn.apply(engine, msg.args);
    parentPort?.postMessage({ id: msg.id, ok: true, result });
  } catch (err) {
    if (err instanceof HayzenRpcError) {
      parentPort?.postMessage({ id: msg.id, ok: false, error: err.toJSON() });
    } else {
      parentPort?.postMessage({
        id: msg.id,
        ok: false,
        error: {
          code: "Internal",
          message: err instanceof Error ? err.message : String(err),
        },
      });
    }
  }
});
