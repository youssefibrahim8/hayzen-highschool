import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it } from "vitest";
import type { CourseMaterial, MaterialId, NotebookPageId } from "@hayzen/contracts";
import { NOTEBOOK_MIME_TYPE } from "@hayzen/contracts";
import { visibleNotebookAnnotations } from "@hayzen/core";
import { notebookPdf } from "@hayzen/core/notebook-pdf";
import { createDemoSemester } from "@hayzen/core/demo";
import { cleanupTempDirs, connectRpc, makeTempDir, startTestServer } from "../test-support.js";
import { SqliteEngine } from "./sqlite-engine.js";
import { extractPdfPages } from "../materials/pdf-pages.js";

afterEach(cleanupTempDirs);
const ts = "2026-10-10T10:00:00.000Z";
const id = "nb_synthetic_rollover" as MaterialId;
const a = "legacy_1" as NotebookPageId;
const b = "legacy_2" as NotebookPageId;
const stroke = {
  color: "#11223380",
  width: 0.01,
  points: [
    [0.1, 0.25],
    [0.4, 0.6],
  ] as [number, number][],
};
const fixture: CourseMaterial = {
  id,
  title: "Synthetic vector notebook",
  fileName: "Synthetic vector notebook",
  mimeType: NOTEBOOK_MIME_TYPE,
  sourceKind: "notebook",
  modulePath: "",
  pageCount: 2,
  byteSize: 0,
  downloadState: "cached",
  createdAt: ts,
  updatedAt: ts,
  notebook: { pages: [{ paper: "lined" }, { paper: "grid" }] },
};

/** Set up an exact v7-shaped material and annotation on throwaway SQLite, not through new API writers. */
function v7Notebook(dir: string) {
  const engine = new SqliteEngine(dir);
  const db = new DatabaseSync(join(dir, "demo.db"));
  const material = fixture;
  const ink = {
    id: "ann_synthetic_v7",
    materialId: id,
    pageNumber: 1,
    kind: "ink",
    layer: "student",
    color: "purple",
    tag: "note",
    rects: [],
    strokes: [stroke],
    comment: "Synthetic notes: π",
    createdAt: ts,
    updatedAt: ts,
  };
  try {
    db.prepare("INSERT INTO materials (id,updated_at,json) VALUES (?,?,?)").run(
      id,
      ts,
      JSON.stringify(material),
    );
    db.prepare(
      "INSERT INTO annotations (id,material_id,page_number,layer,tag,updated_at,json) VALUES (?,?,?,?,?,?,?)",
    ).run(ink.id, id, 1, "student", "note", ts, JSON.stringify(ink));
    db.prepare(
      "INSERT INTO annotation_ops (op_id,material_id,annotation_id,json) VALUES (?,?,?,?)",
    ).run(
      "op_v7",
      id,
      ink.id,
      JSON.stringify({
        opId: "op_v7",
        deviceId: "synthetic",
        materialId: id,
        annotationId: ink.id,
        opType: "upsert",
        annotation: ink,
        createdAt: ts,
      }),
    );
  } finally {
    db.close();
  }
  return engine;
}

it("hydrates legacy pages under v7, moves durable IDs/ink/flashcards, and restores them after a restart", () => {
  const dir = makeTempDir();
  let e = v7Notebook(dir);
  try {
    expect(e.getMaterial(id)?.notebook?.pages.map((p) => p.id)).toEqual([a, b]);
    expect(e.listAnnotationOps(0, id)[0]?.annotation?.pageId).toBe(a);
    e.createFlashcards([
      { materialId: id, pageNumber: 1, front: "One synthetic card", back: "One synthetic answer" },
    ]);
    const inserted = e.editNotebookPage({
      id,
      expectedRevision: 0,
      edit: { kind: "insert", position: 1, paper: "dotted" },
    });
    const fresh = inserted.material.notebook!.pages[0]!.id!;
    expect(fresh).not.toBe(a);
    expect(inserted.ops[0]).toMatchObject({
      opType: "upsert",
      annotation: { pageId: a, pageNumber: 2, strokes: [stroke] },
    });
    const move = e.editNotebookPage({
      id,
      expectedRevision: 1,
      edit: { kind: "move", pageId: a, position: 3 },
    });
    expect(move.material.notebook?.pages.map((p) => p.id)).toEqual([fresh, b, a]);
    expect(e.listFlashcards({ materialId: id })[0]).toMatchObject({ pageId: a, pageNumber: 3 });
    // A stale ordinal must not send a legacy offline stroke to a different page.
    expect(() =>
      e.upsertAnnotation({ materialId: id, pageNumber: 1, kind: "ink", strokes: [stroke] }),
    ).toThrow(/stable page ID/);
    const offline = e.upsertAnnotation({
      materialId: id,
      pageId: a,
      pageNumber: 1,
      kind: "highlight",
      strokes: [stroke],
    });
    expect(offline.annotation).toMatchObject({ pageId: a, pageNumber: 3 });
    const removed = e.editNotebookPage({
      id,
      expectedRevision: 2,
      edit: { kind: "remove", pageId: a },
    });
    expect(removed.ops.map((op) => op.opType)).toEqual(["delete", "delete"]);
    expect(e.snapshotNotebook({ id, expectedRevision: 3 }).annotations).toEqual([]);
    expect(e.listFlashcards({ materialId: id })).toEqual([]);
    const during = e.upsertAnnotation({
      materialId: id,
      pageId: a,
      pageNumber: 2,
      kind: "note",
      comment: "Queued while removed",
    });
    expect(during.annotation.pageHidden).toBe(true);
    expect(during.op.opType).toBe("delete");
    e.close();
    e = new SqliteEngine(dir);
    expect(e.getMaterial(id)?.notebook?.removedPages?.[0]?.page.id).toBe(a);
    const restore = e.editNotebookPage({
      id,
      expectedRevision: 3,
      edit: { kind: "restore", pageId: a },
    });
    expect(restore.ops).toHaveLength(3);
    expect(e.snapshotNotebook({ id, expectedRevision: 4 }).annotations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          pageNumber: 3,
          pageId: a,
          strokes: [stroke],
          comment: "Synthetic notes: π",
        }),
        expect.objectContaining({ pageNumber: 3, pageId: a, comment: "Queued while removed" }),
      ]),
    );
    expect(e.listFlashcards({ materialId: id })[0]).toMatchObject({
      pageId: a,
      pageNumber: 3,
      front: "One synthetic card",
    });
    expect(() =>
      e.editNotebookPage({ id, expectedRevision: 3, edit: { kind: "remove", pageId: a } }),
    ).toThrow(/layout changed/i);
  } finally {
    e.close();
  }
});

it("rolls back reordered annotations, cards and journal if publishing the layout fails", () => {
  const dir = makeTempDir();
  const e = v7Notebook(dir);
  try {
    e.createFlashcards([{ materialId: id, pageNumber: 1, front: "Keep this", back: "Test" }]);
    const revision = e.getSemester().revision;
    const sql = new DatabaseSync(join(dir, "demo.db"));
    try {
      sql.exec(
        "CREATE TRIGGER reject_mutation BEFORE UPDATE ON materials BEGIN SELECT RAISE(ABORT,'notebook fixture failure'); END;",
      );
    } finally {
      sql.close();
    }
    expect(() =>
      e.editNotebookPage({
        id,
        expectedRevision: 0,
        edit: { kind: "move", pageId: a, position: 2 },
      }),
    ).toThrow("notebook fixture failure");
    expect(e.getMaterial(id)?.notebook?.pages.map((p) => p.id)).toEqual([a, b]);
    expect(e.listAnnotations({ materialId: id })[0]).toMatchObject({
      pageNumber: 1,
      strokes: [stroke],
    });
    expect(e.listFlashcards({ materialId: id })[0]?.pageNumber).toBe(1);
    expect(e.listAnnotationOps(0, id)).toHaveLength(1);
    expect(e.getSemester().revision).toBe(revision);
  } finally {
    e.close();
  }
});

it("exports visible pages and original vector commands plus UTF-16 notes into a readable local PDF", async () => {
  const dir = makeTempDir();
  const e = v7Notebook(dir);
  try {
    e.upsertAnnotation({
      materialId: id,
      pageNumber: 1,
      pageId: a,
      kind: "highlight",
      color: "yellow",
      rects: [{ x: 0.1, y: 0.2, w: 0.3, h: 0.1 }],
    });
    e.upsertAnnotation({
      materialId: id,
      pageNumber: 2,
      kind: "ink",
      comment: "HIDDEN synthetic note",
      strokes: [stroke],
    });
    e.editNotebookPage({ id, expectedRevision: 0, edit: { kind: "move", pageId: a, position: 2 } });
    e.editNotebookPage({ id, expectedRevision: 1, edit: { kind: "remove", pageId: b } });
    const snap = e.snapshotNotebook({ id, expectedRevision: 2 });
    const bytes = notebookPdf(snap.material, snap.annotations);
    const text = new TextDecoder().decode(bytes);
    expect(text).toMatch(/\/Count 1\b/);
    expect(text).toContain("64.26 0 m 64.26 792 l S");
    expect(text).toContain("61.2 554.4 183.6 79.2 re f");
    expect(text).toContain("61.2 594 m\n244.8 316.8 l");
    expect(text).toContain("/CA 0.502");
    expect(text).toMatch(/\/Subtype \/Text.*\/Contents <FEFF[0-9a-fA-F]*03c0>/);
    expect(text).not.toContain("00480049004400440045004e");
    expect(text).not.toContain("/Subtype /Image");
    const start = Number(text.match(/startxref\n(\d+)/)?.[1]);
    expect(text.slice(start, start + 4)).toBe("xref");
    await expect(extractPdfPages(Buffer.from(bytes))).resolves.toMatchObject({ pageCount: 1 });
    // Bare-ordinal annotations remain visible on new pg_* notebooks before reorder, but not after.
    const freshBook: CourseMaterial = {
      ...fixture,
      notebook: { pages: [{ id: "pg_one" as NotebookPageId, paper: "blank" }] },
    };
    const bareAnn = { ...snap.annotations[0]!, pageId: undefined, pageNumber: 1 };
    expect(visibleNotebookAnnotations(freshBook, [bareAnn])).toHaveLength(1);
    expect(
      visibleNotebookAnnotations(
        { ...freshBook, notebook: { ...freshBook.notebook!, positionsChanged: true } },
        [bareAnn],
      ),
    ).toEqual([]);
  } finally {
    e.close();
  }
});

it("round-trips stable page operations through the real loopback RPC and does not let old layouts overwrite them", async () => {
  const server = await startTestServer();
  const client = await connectRpc(server.rpc.wsUrl, server.rpc.token);
  try {
    const created = await client.call("notebooks.create", {
      title: "Local test only",
      paper: "blank",
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const n = created.result as CourseMaterial;
    const edit = await client.call("notebooks.pages.edit", {
      id: n.id,
      expectedRevision: 0,
      edit: { kind: "insert", position: 1, paper: "grid" },
    });
    expect(edit.ok).toBe(true);
    const stale = await client.call("notebooks.update", {
      id: n.id,
      pages: [{ paper: "blank" }, { paper: "lined" }],
    });
    expect(stale).toMatchObject({ ok: false, error: { code: "Conflict" } });
    const snap = await client.call("notebooks.pages.snapshot", { id: n.id, expectedRevision: 1 });
    expect(snap).toMatchObject({
      ok: true,
      result: {
        annotations: [],
        material: {
          pageCount: 2,
          notebook: {
            pages: [{ paper: "grid" }, { id: n.notebook?.pages[0]?.id, paper: "blank" }],
          },
        },
      },
    });
    // Paired tablets may edit/snapshot notebooks, never non-notebook course materials.
    const grant = server.rpc.pairing.createPairingGrant();
    const { deviceToken } = server.rpc.pairing.redeemPairingGrant(grant.code, "Test iPad", "ipad");
    const tablet = await connectRpc(server.rpc.wsUrl, deviceToken);
    try {
      const tabletSnap = await tablet.call("notebooks.pages.snapshot", {
        id: n.id,
        expectedRevision: 1,
      });
      expect(tabletSnap.ok).toBe(true);
      const nonBook = await tablet.call("notebooks.pages.snapshot", {
        id: "mat_demo_bplustree" as MaterialId,
        expectedRevision: 0,
      });
      expect(nonBook).toMatchObject({ ok: false, error: { code: "NotFound" } });
    } finally {
      tablet.close();
    }
  } finally {
    client.close();
    await server.close();
  }
});

it("keeps notebook recovery data when rolling terms, without exposing a hidden page's ink or cards in the archive", () => {
  const dir = makeTempDir();
  const engine = new SqliteEngine(dir);
  const demo = createDemoSemester();
  const course = demo.courses[0]!;
  const payload = {
    universityId: demo.universityId,
    assessments: [],
    sources: [],
    proposedChanges: [],
    syncedAt: ts,
  };
  try {
    engine.applyBrightspaceSync({ ...payload, courses: [{ ...course, term: "Fall 2026" }] });
    const { material } = engine.upsertMaterial({ ...fixture, courseId: course.id });
    const [first, second] = material.notebook!.pages;
    engine.upsertAnnotation({
      materialId: id,
      pageNumber: 1,
      pageId: first!.id,
      kind: "note",
      comment: "Hidden synthetic note",
    });
    engine.upsertAnnotation({
      materialId: id,
      pageNumber: 2,
      pageId: second!.id,
      kind: "note",
      comment: "Visible synthetic note",
    });
    engine.createFlashcards([
      {
        materialId: id,
        pageNumber: 1,
        front: "Hidden synthetic card",
        back: "Stored for recovery",
      },
      { materialId: id, pageNumber: 2, front: "Visible synthetic card", back: "Still on the page" },
    ]);
    engine.editNotebookPage({
      id,
      expectedRevision: 0,
      edit: { kind: "remove", pageId: first!.id! },
    });
    engine.applyBrightspaceSync({
      ...payload,
      courses: [{ ...course, term: "Winter 2027" }],
      syncedAt: "2027-01-09T12:00:00.000Z",
    });
    const [term] = engine.listArchivedTerms();
    expect(term?.label).toBe("Fall 2026");
    const termId = term!.id;
    const archive = engine.getArchivedStudy(termId);
    expect(archive.materials[0]?.notebook?.pages[0]?.id).toBe(second!.id);
    expect(archive.materials[0]?.notebook?.removedPages?.[0]?.page.id).toBe(first!.id);
    expect(archive.flashcards.map((c) => c.front)).toEqual(["Visible synthetic card"]);
    expect(
      engine
        .getArchivedPage({ termId, materialId: id, pageNumber: 1 })
        .annotations.map((a) => a.comment),
    ).toEqual(["Visible synthetic note"]);
    const db = new DatabaseSync(join(dir, "hayzen.db"), { readOnly: true });
    try {
      const hidden = db
        .prepare(
          "SELECT kind FROM term_archive_rows WHERE term_id=? AND json_extract(json,'$.pageHidden')=1 ORDER BY kind",
        )
        .all(termId);
      expect(hidden.map((row) => row.kind)).toEqual(["annotations", "flashcards"]);
    } finally {
      db.close();
    }
  } finally {
    engine.close();
  }
});
