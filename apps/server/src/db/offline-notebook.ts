import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  MAX_OFFLINE_NOTEBOOK_PAGES,
  MAX_OFFLINE_SAVED_INK,
  OFFLINE_NOTEBOOK_BYTE_LIMIT,
  type AnnotationOp,
  type CourseMaterial,
  type MaterialAnnotation,
  type MaterialId,
  type OfflineInkReplay,
  type OfflineNotebookSnapshot,
} from "@hayzen/contracts";
import { HayzenRpcError } from "@hayzen/contracts/protocol";
import { getMaterialDb, upsertAnnotationDb } from "./materials-ops.js";

function target(db: DatabaseSync, id: MaterialId) {
  const material = getMaterialDb(db, id);
  if (material?.sourceKind !== "notebook" || !material.notebook)
    throw new HayzenRpcError("NotFound", "This notebook is no longer available on the computer.");
  if (material.notebook.pages.length > MAX_OFFLINE_NOTEBOOK_PAGES)
    throw new HayzenRpcError("Invalid", "Offline notebooks support at most 128 pages.");
  const pages = material.notebook.pages.map((p, i) => ({
    key: p.id ?? `ordinal_${i + 1}`,
    paper: p.paper,
  }));
  // Any change in membership, order, paper style or creation identity invalidates an older draft.
  const epoch = material.notebook.pageRevision ?? 0;
  const layout = createHash("sha256")
    .update(JSON.stringify([id, material.createdAt, epoch, pages]))
    .digest("hex");
  return { material, notebook: material.notebook, pages, layout };
}

function visibleInk(db: DatabaseSync, material: CourseMaterial): OfflineNotebookSnapshot["ink"] {
  const count = material.notebook?.pages.length ?? 0;
  const where = `WHERE material_id=? AND layer='student' AND page_number BETWEEN 1 AND ?
    AND COALESCE(json_extract(json,'$.pageHidden'),0)=0
    AND (json_array_length(json,'$.strokes')>0 OR json_array_length(json,'$.rects')>0)`;
  const size = db
    .prepare(
      `SELECT COUNT(*) as count, COALESCE(SUM(length(CAST(json AS BLOB))),0) AS bytes FROM annotations ${where}`,
    )
    .get(material.id, count);
  if (
    Number(size?.count) > MAX_OFFLINE_SAVED_INK ||
    Number(size?.bytes) > OFFLINE_NOTEBOOK_BYTE_LIMIT
  )
    throw new HayzenRpcError(
      "Invalid",
      "This notebook has too much ink to keep an offline copy. Try a smaller notebook.",
    );
  return db
    .prepare(`SELECT json FROM annotations ${where} ORDER BY page_number, updated_at,id`)
    .all(material.id, count)
    .map((row) => {
      const a = JSON.parse(row.json as string) as MaterialAnnotation;
      return { page: a.pageNumber, color: a.color, strokes: a.strokes, rects: a.rects };
    });
}

export function offlineNotebookSnapshot(db: DatabaseSync, id: MaterialId): OfflineNotebookSnapshot {
  const { material, pages, layout } = target(db, id);
  const ink = visibleInk(db, material);
  const snapshot = { materialId: id, title: material.title, layout, pages, ink };
  if (
    ink.length > MAX_OFFLINE_SAVED_INK ||
    Buffer.byteLength(JSON.stringify(snapshot)) > OFFLINE_NOTEBOOK_BYTE_LIMIT
  )
    throw new HayzenRpcError(
      "Invalid",
      "This notebook has too much ink to keep an offline copy. Try a smaller notebook.",
    );
  return snapshot;
}

/** Each replay runs serially on the SQLite worker. Check the exact layout before any append. */
export function replayOfflineInk(
  db: DatabaseSync,
  getRevision: () => number,
  input: OfflineInkReplay,
): { result: "applied" | "already_applied"; op?: AnnotationOp } {
  const { material, notebook, pages, layout } = target(db, input.materialId);
  if (layout !== input.layout || pages[input.page - 1]?.key !== input.pageKey)
    throw new HayzenRpcError(
      "Conflict",
      "The notebook layout changed. Your draft ink is still on this device.",
    );
  const row = db.prepare("SELECT json FROM annotations WHERE id=?").get(input.id);
  if (row) {
    const previous = JSON.parse(row.json as string) as MaterialAnnotation;
    if (
      previous.materialId === input.materialId &&
      previous.pageNumber === input.page &&
      previous.kind === "ink" &&
      JSON.stringify(previous.strokes) === JSON.stringify([input.stroke])
    )
      return { result: "already_applied" };
    throw new HayzenRpcError(
      "Conflict",
      "An existing stroke has this ID. No saved ink was overwritten.",
    );
  }
  const pageId = notebook.pages[input.page - 1]!.id;
  const newInk = {
    id: input.id,
    materialId: material.id,
    pageNumber: input.page,
    ...(pageId ? { pageId } : {}),
    kind: "ink" as const,
    layer: "student" as const,
    color: "purple" as const,
    tag: "note" as const,
    strokes: [input.stroke],
    deviceId: "offline-replay",
  };
  const { op } = upsertAnnotationDb(db, getRevision, newInk);
  return { result: "applied", op };
}
