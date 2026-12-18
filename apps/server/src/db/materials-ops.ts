import { randomUUID } from "node:crypto";
import type { DatabaseSync, StatementSync } from "node:sqlite";
import { HayzenRpcError } from "@hayzen/contracts/protocol";
import type {
  AnnotationColor,
  AnnotationId,
  AnnotationKind,
  AnnotationLayer,
  AnnotationOp,
  AnnotationTag,
  AssessmentId,
  CourseId,
  CourseMaterial,
  Flashcard,
  FlashcardId,
  FolderId,
  FsrsRating,
  InkStroke,
  MaterialAnnotation,
  MaterialId,
  MaterialPage,
  MaterialSearchHit,
  NormalizedRect,
  NoteFolder,
  SemesterView,
} from "@hayzen/contracts";
import { scheduleFlashcardReview } from "@hayzen/core/fsrs";
import { segmentTextDocument } from "@hayzen/core/materials";

const stmtCache = new WeakMap<DatabaseSync, Map<string, StatementSync>>();

function stmt(db: DatabaseSync, sql: string): StatementSync {
  let map = stmtCache.get(db);
  if (!map) {
    map = new Map();
    stmtCache.set(db, map);
  }
  let s = map.get(sql);
  if (!s) {
    s = db.prepare(sql);
    map.set(sql, s);
  }
  return s;
}

export function seedDemoStudyData(db: DatabaseSync, semester: SemesterView): void {
  const now = new Date().toISOString();
  const comp = semester.courses[0];
  const sysc = semester.courses[1] ?? comp;
  if (!comp) return;

  const lectureMd = [
    "# Lecture 4: B+ Trees & Query Indexing",
    "",
    "## 1. Why B+ Trees for Disk Storage",
    "A B+ tree of order d keeps every internal and leaf node between d and 2d keys (except the root). Because all record pointers live in linked leaf pages, range scans follow leaf sibling pointers in O(log_B N + K/B) I/Os.",
    "",
    "## 2. Insertion & Leaf Split Rule",
    "When inserting key k into a full leaf node (2d keys): allocate a new right leaf, keep the first d keys on the left, move the remaining d+1 keys to the right, and COPY UP the smallest key of the right leaf into the parent.",
    "",
    "## 3. Internal Node Split vs Leaf Split",
    "Unlike leaf splits (copy up), splitting an internal node PUSHES UP the middle key so it does not remain in either child. Confusing copy-up vs push-up is the #1 midterm mistake.",
    "",
    "## 4. Bulk Loading & Cost Model",
    "Sorting entries first and filling leaves to 67% occupancy avoids repeated random splits. For a 100,000-tuple relation with fanout 100, tree height is only 3 levels.",
  ].join("\n");

  const formulaMd = [
    "# Midterm Formula & Finite State Machine Sheet",
    "",
    "## Moore vs Mealy Machines",
    "- Moore machine: outputs depend ONLY on the current state Q(t). Glitch-free, typically needs 1 extra state.",
    "- Mealy machine: outputs depend on BOTH current state Q(t) and current inputs X(t). Faster response (same clock cycle).",
    "",
    "## Setup & Hold Time Constraints",
    "T_clk >= T_cq + T_comb_max + T_setup",
    "T_hold <= T_cq_min + T_comb_min",
    "Violating hold time CANNOT be fixed by slowing down the clock frequency!",
  ].join("\n");

  const docs: Array<{
    id: MaterialId;
    courseId: CourseId;
    modulePath: string;
    title: string;
    fileName: string;
    text: string;
  }> = [
    {
      id: "mat_demo_bplustree" as MaterialId,
      courseId: comp.id,
      modulePath: "Week 4 / Lecture Notes",
      title: "Lecture 4: B+ Trees & Query Indexing",
      fileName: "L04_BPlus_Trees.md",
      text: lectureMd,
    },
    {
      id: "mat_demo_fsm" as MaterialId,
      courseId: sysc!.id,
      modulePath: "Midterm Prep / Summary Sheets",
      title: "Midterm Formula & FSM Sheet",
      fileName: "Midterm_FSM_Timing.md",
      text: formulaMd,
    },
  ];

  const insMat = db.prepare(
    "INSERT OR REPLACE INTO materials (id, course_id, sha256, updated_at, json) VALUES (?, ?, ?, ?, ?)",
  );
  const delFts = stmt(
    db,
    "DELETE FROM material_chunks_fts WHERE rowid IN (SELECT rowid FROM material_pages WHERE material_id = ?)",
  );
  const delPages = stmt(db, "DELETE FROM material_pages WHERE material_id = ?");
  const insPage = stmt(
    db,
    "INSERT INTO material_pages (material_id, page_number, heading, text_content) VALUES (?, ?, ?, ?)",
  );
  const insFts = stmt(
    db,
    "INSERT INTO material_chunks_fts (rowid, material_id, course_id, page_number, heading, content) VALUES (?, ?, ?, ?, ?, ?)",
  );

  // SAVEPOINT nests safely: seedSemester() calls this inside its own transaction,
  // while the constructor calls it standalone.
  db.exec("SAVEPOINT seed_demo_study;");
  try {
    for (const d of docs) {
      const pages = segmentTextDocument(d.text);
      const mat: CourseMaterial = {
        id: d.id,
        courseId: d.courseId,
        sourceKind: "lecture_note",
        modulePath: d.modulePath,
        title: d.title,
        fileName: d.fileName,
        mimeType: "text/markdown",
        byteSize: Buffer.byteLength(d.text, "utf8"),
        pageCount: pages.length,
        downloadState: "indexed",
        createdAt: now,
        updatedAt: now,
      };
      delFts.run(mat.id);
      delPages.run(mat.id);
      insMat.run(mat.id, mat.courseId ?? null, null, mat.updatedAt, JSON.stringify(mat));
      for (const p of pages) {
        const res = insPage.run(mat.id, p.pageNumber, p.heading ?? null, p.textContent);
        insFts.run(
          res.lastInsertRowid,
          mat.id,
          mat.courseId ?? "",
          String(p.pageNumber),
          p.heading ?? "",
          p.textContent,
        );
      }
    }

    const demoAnnotations: MaterialAnnotation[] = [
      {
        id: "ann_demo_1" as AnnotationId,
        materialId: "mat_demo_bplustree" as MaterialId,
        courseId: comp.id,
        pageNumber: 1,
        kind: "highlight",
        layer: "student",
        color: "red",
        tag: "confused",
        quote: "Unlike leaf splits (copy up), splitting an internal node PUSHES UP the middle key",
        comment:
          "Wait — when deleting from an internal node, does borrowing rotate through the parent too?",
        rects: [],
        strokes: [],
        createdAt: now,
        updatedAt: now,
      },
      {
        id: "ann_demo_2" as AnnotationId,
        materialId: "mat_demo_fsm" as MaterialId,
        courseId: sysc!.id,
        pageNumber: 1,
        kind: "highlight",
        layer: "student",
        color: "blue",
        tag: "exam",
        quote: "Violating hold time CANNOT be fixed by slowing down the clock frequency!",
        comment: "Prof emphasized this twice in lecture — almost certainly on the midterm.",
        rects: [],
        strokes: [],
        createdAt: now,
        updatedAt: now,
      },
    ];

    const insAnn = db.prepare(
      "INSERT OR REPLACE INTO annotations (id, material_id, course_id, page_number, layer, tag, updated_at, json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    );
    for (const a of demoAnnotations) {
      insAnn.run(
        a.id,
        a.materialId,
        a.courseId ?? null,
        a.pageNumber,
        a.layer,
        a.tag,
        a.updatedAt,
        JSON.stringify(a),
      );
    }

    const demoCards: Flashcard[] = [
      {
        id: "fc_demo_1" as FlashcardId,
        courseId: comp.id,
        materialId: "mat_demo_bplustree" as MaterialId,
        pageNumber: 1,
        annotationId: "ann_demo_1" as AnnotationId,
        front:
          "In a B+ tree, what is the key difference between a leaf node split and an internal node split?",
        back: "Leaf split COPIES UP the smallest key of the new right leaf (key stays in leaf). Internal node split PUSHES UP the middle key (key moves out of both children).",
        tags: [comp.code, "indexing"],
        state: "new",
        dueAt: now,
        stability: 0,
        difficulty: 5,
        reps: 0,
        lapses: 0,
        createdAt: now,
      },
      {
        id: "fc_demo_2" as FlashcardId,
        courseId: sysc!.id,
        materialId: "mat_demo_fsm" as MaterialId,
        pageNumber: 1,
        annotationId: "ann_demo_2" as AnnotationId,
        front: "Can you fix a flip-flop hold-time violation by reducing the clock frequency?",
        back: "No. Hold time (T_hold <= T_cq_min + T_comb_min) does not depend on clock period T_clk. You must add combinational delay or fix clock skew.",
        tags: [sysc!.code, "timing"],
        state: "new",
        dueAt: now,
        stability: 0,
        difficulty: 5,
        reps: 0,
        lapses: 0,
        createdAt: now,
      },
      {
        id: "fc_demo_3" as FlashcardId,
        courseId: comp.id,
        materialId: "mat_demo_bplustree" as MaterialId,
        pageNumber: 1,
        front: "What is the I/O cost of a range scan of K records in a B+ tree of height log_B(N)?",
        back: "O(log_B N + K/B) — descend once to the starting leaf, then follow sequential leaf sibling pointers.",
        tags: [comp.code, "complexity"],
        state: "new",
        dueAt: now,
        stability: 0,
        difficulty: 5,
        reps: 0,
        lapses: 0,
        createdAt: now,
      },
    ];
    const insCard = db.prepare(
      "INSERT OR REPLACE INTO flashcards (id, course_id, material_id, due_at, json) VALUES (?, ?, ?, ?, ?)",
    );
    for (const c of demoCards) {
      insCard.run(c.id, c.courseId ?? null, c.materialId ?? null, c.dueAt, JSON.stringify(c));
    }
    db.exec("RELEASE seed_demo_study;");
  } catch (err) {
    try {
      db.exec("ROLLBACK TO seed_demo_study;");
      db.exec("RELEASE seed_demo_study;");
    } catch {
      // Already rolled back
    }
    throw err;
  }
}

export function listMaterialsDb(db: DatabaseSync, courseId?: CourseId): CourseMaterial[] {
  const rows = courseId
    ? (stmt(db, "SELECT json FROM materials WHERE course_id = ? ORDER BY updated_at DESC").all(
        courseId,
      ) as { json: string }[])
    : (stmt(db, "SELECT json FROM materials ORDER BY updated_at DESC").all() as {
        json: string;
      }[]);
  return rows.map((r) => JSON.parse(r.json) as CourseMaterial);
}

export function getMaterialDb(db: DatabaseSync, id: MaterialId): CourseMaterial | null {
  const row = stmt(db, "SELECT json FROM materials WHERE id = ?").get(id) as
    | { json: string }
    | undefined;
  return row ? (JSON.parse(row.json) as CourseMaterial) : null;
}

export function getMaterialBySha256Db(
  db: DatabaseSync,
  sha256: string,
  courseId?: CourseId,
): CourseMaterial | null {
  const row = courseId
    ? (stmt(db, "SELECT json FROM materials WHERE sha256 = ? AND course_id = ? LIMIT 1").get(
        sha256,
        courseId,
      ) as { json: string } | undefined)
    : (stmt(db, "SELECT json FROM materials WHERE sha256 = ? LIMIT 1").get(sha256) as
        | { json: string }
        | undefined);
  return row ? (JSON.parse(row.json) as CourseMaterial) : null;
}

export function upsertMaterialDb(
  db: DatabaseSync,
  bumpRevision: () => number,
  material: CourseMaterial,
  pages?: ReadonlyArray<{ pageNumber: number; heading?: string | undefined; textContent: string }>,
): { material: CourseMaterial; revision: number } {
  db.exec("BEGIN IMMEDIATE;");
  try {
    const prevRow = stmt(db, "SELECT course_id FROM materials WHERE id = ?").get(material.id) as
      | { course_id: string | null }
      | undefined;
    stmt(
      db,
      `INSERT INTO materials (id, course_id, sha256, updated_at, json)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         course_id = excluded.course_id,
         sha256 = excluded.sha256,
         updated_at = excluded.updated_at,
         json = excluded.json`,
    ).run(
      material.id,
      material.courseId ?? null,
      material.sha256 ?? null,
      material.updatedAt,
      JSON.stringify(material),
    );

    if (pages) {
      stmt(
        db,
        "DELETE FROM material_chunks_fts WHERE rowid IN (SELECT rowid FROM material_pages WHERE material_id = ?)",
      ).run(material.id);
      stmt(db, "DELETE FROM material_pages WHERE material_id = ?").run(material.id);
      const insPage = stmt(
        db,
        "INSERT INTO material_pages (material_id, page_number, heading, text_content) VALUES (?, ?, ?, ?)",
      );
      const insFts = stmt(
        db,
        "INSERT INTO material_chunks_fts (rowid, material_id, course_id, page_number, heading, content) VALUES (?, ?, ?, ?, ?, ?)",
      );
      for (const p of pages) {
        const res = insPage.run(material.id, p.pageNumber, p.heading ?? null, p.textContent);
        insFts.run(
          res.lastInsertRowid,
          material.id,
          material.courseId ?? "",
          String(p.pageNumber),
          p.heading ?? "",
          p.textContent,
        );
      }
    } else if (prevRow && (prevRow.course_id ?? "") !== (material.courseId ?? "")) {
      // Keep FTS course_id in sync when a material moves between courses without re-extracting pages.
      const existingPages = stmt(
        db,
        "SELECT rowid, page_number, heading, text_content FROM material_pages WHERE material_id = ?",
      ).all(material.id) as Array<{
        rowid: number;
        page_number: number;
        heading: string | null;
        text_content: string;
      }>;
      stmt(
        db,
        "DELETE FROM material_chunks_fts WHERE rowid IN (SELECT rowid FROM material_pages WHERE material_id = ?)",
      ).run(material.id);
      const insFts = stmt(
        db,
        "INSERT INTO material_chunks_fts (rowid, material_id, course_id, page_number, heading, content) VALUES (?, ?, ?, ?, ?, ?)",
      );
      for (const p of existingPages) {
        insFts.run(
          p.rowid,
          material.id,
          material.courseId ?? "",
          String(p.page_number),
          p.heading ?? "",
          p.text_content,
        );
      }
    }

    const revision = bumpRevision();
    db.exec("COMMIT;");
    return { material, revision };
  } catch (err) {
    db.exec("ROLLBACK;");
    throw err;
  }
}

export function deleteMaterialDb(
  db: DatabaseSync,
  bumpRevision: () => number,
  getRevision: () => number,
  id: MaterialId,
): { deleted: boolean; revision: number } {
  db.exec("BEGIN IMMEDIATE;");
  try {
    stmt(
      db,
      "DELETE FROM material_chunks_fts WHERE rowid IN (SELECT rowid FROM material_pages WHERE material_id = ?)",
    ).run(id);
    stmt(db, "DELETE FROM annotation_ops WHERE material_id = ?").run(id);
    const res = stmt(db, "DELETE FROM materials WHERE id = ?").run(id);
    const deleted = Number(res.changes) > 0;
    const revision = deleted ? bumpRevision() : getRevision();
    db.exec("COMMIT;");
    return { deleted, revision };
  } catch (err) {
    db.exec("ROLLBACK;");
    throw err;
  }
}

export function listFoldersDb(db: DatabaseSync): NoteFolder[] {
  const rows = stmt(db, "SELECT json FROM note_folders ORDER BY updated_at DESC").all() as Array<{
    json: string;
  }>;
  return rows.map((r) => JSON.parse(r.json) as NoteFolder);
}

export function upsertFolderDb(
  db: DatabaseSync,
  bumpRevision: () => number,
  folder: NoteFolder,
): { folder: NoteFolder; revision: number } {
  db.exec("BEGIN IMMEDIATE;");
  try {
    stmt(
      db,
      `INSERT INTO note_folders (id, course_id, updated_at, json) VALUES (?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET course_id = excluded.course_id, updated_at = excluded.updated_at, json = excluded.json`,
    ).run(folder.id, folder.courseId ?? null, folder.updatedAt, JSON.stringify(folder));
    const revision = bumpRevision();
    db.exec("COMMIT;");
    return { folder, revision };
  } catch (err) {
    db.exec("ROLLBACK;");
    throw err;
  }
}

export function deleteFolderDb(
  db: DatabaseSync,
  bumpRevision: () => number,
  getRevision: () => number,
  id: FolderId,
): { deleted: boolean; revision: number } {
  db.exec("BEGIN IMMEDIATE;");
  try {
    const res = stmt(db, "DELETE FROM note_folders WHERE id = ?").run(id);
    const deleted = Number(res.changes) > 0;
    const revision = deleted ? bumpRevision() : getRevision();
    db.exec("COMMIT;");
    return { deleted, revision };
  } catch (err) {
    db.exec("ROLLBACK;");
    throw err;
  }
}

const MAX_READ_PAGES_RANGE = 50;

export function readMaterialPagesDb(
  db: DatabaseSync,
  materialId: MaterialId,
  startPage = 1,
  endPage?: number,
): MaterialPage[] {
  const safeStart = Number.isFinite(startPage) ? Math.floor(startPage) : 1;
  const start = Math.max(1, safeStart);
  const rawEnd =
    endPage !== undefined && Number.isFinite(endPage) ? Math.floor(endPage) : start + 4;
  const end = Math.min(start + MAX_READ_PAGES_RANGE - 1, Math.max(start, rawEnd));
  const rows = stmt(
    db,
    `SELECT material_id, page_number, heading, text_content
       FROM material_pages
       WHERE material_id = ? AND page_number >= ? AND page_number <= ?
       ORDER BY page_number ASC`,
  ).all(materialId, start, end) as Array<{
    material_id: string;
    page_number: number;
    heading: string | null;
    text_content: string;
  }>;
  return rows.map((r) => ({
    materialId: r.material_id as MaterialId,
    pageNumber: Number(r.page_number),
    ...(r.heading ? { heading: r.heading } : {}),
    textContent: r.text_content,
  }));
}

export function searchMaterialsDb(
  db: DatabaseSync,
  input: {
    query: string;
    courseId?: CourseId | undefined;
    materialId?: MaterialId | undefined;
    limit?: number | undefined;
  },
): MaterialSearchHit[] {
  const rawLimit =
    input.limit !== undefined && Number.isFinite(input.limit) ? Math.floor(input.limit) : 10;
  const limit = Math.max(1, Math.min(30, rawLimit));
  const terms = input.query
    .trim()
    .split(/[^\p{L}\p{N}_]+/u)
    .filter((t) => t.length >= 2)
    .slice(0, 8);
  if (terms.length === 0) return [];

  const ftsQuery = terms.map((t) => `"${t.replace(/"/g, "")}"*`).join(" OR ");

  try {
    const clauses = ["material_chunks_fts MATCH ?"];
    const params: Array<string | number> = [ftsQuery];
    if (input.courseId) {
      clauses.push("course_id = ?");
      params.push(input.courseId);
    }
    if (input.materialId) {
      clauses.push("material_id = ?");
      params.push(input.materialId);
    }
    params.push(limit);

    const rows = stmt(
      db,
      `SELECT material_id, course_id, page_number, heading,
              snippet(material_chunks_fts, 4, '[', ']', '…', 24) AS snippet,
              bm25(material_chunks_fts) AS rank
       FROM material_chunks_fts
       WHERE ${clauses.join(" AND ")}
       ORDER BY rank ASC
       LIMIT ?`,
    ).all(...params) as Array<{
      material_id: string;
      course_id: string;
      page_number: string;
      heading: string;
      snippet: string;
      rank: number;
    }>;

    if (rows.length === 0) return [];
    const distinctIds = [...new Set(rows.map((r) => r.material_id))];
    const matMap = new Map<string, CourseMaterial>();
    const getMat = stmt(db, "SELECT json FROM materials WHERE id = ?");
    for (const id of distinctIds) {
      const mRow = getMat.get(id) as { json: string } | undefined;
      if (mRow) matMap.set(id, JSON.parse(mRow.json) as CourseMaterial);
    }

    return rows.map((r) => {
      const mat = matMap.get(r.material_id);
      return {
        materialId: r.material_id as MaterialId,
        ...(mat?.courseId ? { courseId: mat.courseId } : {}),
        title: mat?.title ?? r.material_id,
        pageNumber: Number(r.page_number) || 1,
        ...(r.heading ? { heading: r.heading } : {}),
        snippet: r.snippet,
        score: Math.round(Math.abs(Number(r.rank) || 0) * 100) / 100,
      };
    });
  } catch {
    return [];
  }
}

export function listAnnotationsDb(
  db: DatabaseSync,
  filter?: {
    materialId?: MaterialId | undefined;
    courseId?: CourseId | undefined;
    tag?: AnnotationTag | undefined;
    layer?: AnnotationLayer | undefined;
  },
): MaterialAnnotation[] {
  const clauses: string[] = [];
  const params: string[] = [];
  if (filter?.materialId) {
    clauses.push("material_id = ?");
    params.push(filter.materialId);
  }
  if (filter?.courseId) {
    clauses.push("course_id = ?");
    params.push(filter.courseId);
  }
  if (filter?.tag) {
    clauses.push("tag = ?");
    params.push(filter.tag);
  }
  if (filter?.layer) {
    clauses.push("layer = ?");
    params.push(filter.layer);
  }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
  const rows = stmt(
    db,
    `SELECT json FROM annotations ${where} ORDER BY page_number ASC, updated_at DESC`,
  ).all(...params) as { json: string }[];
  return rows.map((r) => JSON.parse(r.json) as MaterialAnnotation);
}

export function upsertAnnotationDb(
  db: DatabaseSync,
  getRevision: () => number,
  input: {
    id?: AnnotationId | undefined;
    materialId: MaterialId;
    courseId?: CourseId | undefined;
    pageNumber: number;
    kind: AnnotationKind;
    layer?: AnnotationLayer | undefined;
    color?: AnnotationColor | undefined;
    tag?: AnnotationTag | undefined;
    quote?: string | undefined;
    comment?: string | undefined;
    ocrText?: string | undefined;
    rects?: ReadonlyArray<NormalizedRect> | undefined;
    strokes?: ReadonlyArray<InkStroke> | undefined;
    audioOffsetMs?: number | undefined;
    linkedAssessmentId?: AssessmentId | undefined;
    deviceId?: string | undefined;
  },
): { annotation: MaterialAnnotation; op: AnnotationOp; revision: number } {
  const mat = getMaterialDb(db, input.materialId);
  if (!mat) throw new HayzenRpcError("NotFound", `Material ${input.materialId} not found.`);
  const now = new Date().toISOString();
  const id = input.id ?? (`ann_${randomUUID().slice(0, 12)}` as AnnotationId);
  const existingRow = stmt(db, "SELECT json FROM annotations WHERE id = ?").get(id) as
    | { json: string }
    | undefined;
  const existing = existingRow ? (JSON.parse(existingRow.json) as MaterialAnnotation) : null;
  if (existing && existing.materialId !== input.materialId) {
    throw new HayzenRpcError("Conflict", `Annotation ${id} belongs to a different material.`);
  }

  const annotation: MaterialAnnotation = {
    id,
    materialId: input.materialId,
    ...((input.courseId ?? mat.courseId) ? { courseId: (input.courseId ?? mat.courseId)! } : {}),
    pageNumber: Math.max(1, input.pageNumber),
    kind: input.kind,
    layer: input.layer ?? existing?.layer ?? (input.kind === "ai_note" ? "ai" : "student"),
    color: input.color ?? existing?.color ?? "yellow",
    tag: input.tag ?? existing?.tag ?? "key",
    ...(input.quote !== undefined
      ? { quote: input.quote }
      : existing?.quote !== undefined
        ? { quote: existing.quote }
        : {}),
    ...(input.comment !== undefined
      ? { comment: input.comment }
      : existing?.comment !== undefined
        ? { comment: existing.comment }
        : {}),
    ...(input.ocrText !== undefined
      ? { ocrText: input.ocrText }
      : existing?.ocrText !== undefined
        ? { ocrText: existing.ocrText }
        : {}),
    rects: [...(input.rects ?? existing?.rects ?? [])],
    strokes: [...(input.strokes ?? existing?.strokes ?? [])],
    ...(input.audioOffsetMs !== undefined
      ? { audioOffsetMs: input.audioOffsetMs }
      : existing?.audioOffsetMs !== undefined
        ? { audioOffsetMs: existing.audioOffsetMs }
        : {}),
    ...(input.linkedAssessmentId !== undefined
      ? { linkedAssessmentId: input.linkedAssessmentId }
      : existing?.linkedAssessmentId !== undefined
        ? { linkedAssessmentId: existing.linkedAssessmentId }
        : {}),
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };

  const annJson = JSON.stringify(annotation);
  const opId = `op_${randomUUID().slice(0, 12)}`;
  const deviceId = input.deviceId ?? "desktop";
  const opBase = {
    opId,
    deviceId,
    materialId: annotation.materialId,
    annotationId: annotation.id,
    opType: "upsert" as const,
    annotation,
    createdAt: now,
  };
  // Embed the already-serialized annotation JSON once; seq is stored in the PK column and attached on read.
  const opJson = `{"opId":${JSON.stringify(opId)},"deviceId":${JSON.stringify(deviceId)},"materialId":${JSON.stringify(annotation.materialId)},"annotationId":${JSON.stringify(annotation.id)},"opType":"upsert","annotation":${annJson},"createdAt":${JSON.stringify(now)}}`;

  db.exec("BEGIN IMMEDIATE;");
  try {
    stmt(
      db,
      `INSERT INTO annotations (id, material_id, course_id, page_number, layer, tag, updated_at, json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         course_id = excluded.course_id,
         page_number = excluded.page_number,
         layer = excluded.layer,
         tag = excluded.tag,
         updated_at = excluded.updated_at,
         json = excluded.json`,
    ).run(
      annotation.id,
      annotation.materialId,
      annotation.courseId ?? null,
      annotation.pageNumber,
      annotation.layer,
      annotation.tag,
      annotation.updatedAt,
      annJson,
    );

    const ins = stmt(
      db,
      "INSERT INTO annotation_ops (op_id, material_id, annotation_id, json) VALUES (?, ?, ?, ?)",
    ).run(opId, annotation.materialId, annotation.id, opJson);
    const seq = Number(ins.lastInsertRowid);
    const op: AnnotationOp = { ...opBase, seq };

    db.exec("COMMIT;");
    return { annotation, op, revision: getRevision() };
  } catch (err) {
    db.exec("ROLLBACK;");
    throw err;
  }
}

export function deleteAnnotationDb(
  db: DatabaseSync,
  getRevision: () => number,
  id: AnnotationId,
  deviceId = "desktop",
): { deleted: boolean; op?: AnnotationOp | undefined; revision: number } {
  const existingRow = stmt(db, "SELECT json FROM annotations WHERE id = ?").get(id) as
    | { json: string }
    | undefined;
  if (!existingRow) return { deleted: false, revision: getRevision() };
  const existing = JSON.parse(existingRow.json) as MaterialAnnotation;
  const now = new Date().toISOString();

  db.exec("BEGIN IMMEDIATE;");
  try {
    stmt(db, "DELETE FROM annotations WHERE id = ?").run(id);
    const opId = `op_${randomUUID().slice(0, 12)}`;
    const opBase = {
      opId,
      deviceId,
      materialId: existing.materialId,
      annotationId: id,
      opType: "delete" as const,
      createdAt: now,
    };
    const ins = stmt(
      db,
      "INSERT INTO annotation_ops (op_id, material_id, annotation_id, json) VALUES (?, ?, ?, ?)",
    ).run(opId, existing.materialId, id, JSON.stringify(opBase));
    const seq = Number(ins.lastInsertRowid);
    const op: AnnotationOp = { ...opBase, seq };

    db.exec("COMMIT;");
    return { deleted: true, op, revision: getRevision() };
  } catch (err) {
    db.exec("ROLLBACK;");
    throw err;
  }
}

export function listAnnotationOpsDb(
  db: DatabaseSync,
  sinceSeq = 0,
  materialId?: MaterialId,
): AnnotationOp[] {
  const rows = materialId
    ? (stmt(
        db,
        "SELECT seq, json FROM annotation_ops WHERE seq > ? AND material_id = ? ORDER BY seq ASC LIMIT 500",
      ).all(sinceSeq, materialId) as { seq: number; json: string }[])
    : (stmt(
        db,
        "SELECT seq, json FROM annotation_ops WHERE seq > ? ORDER BY seq ASC LIMIT 500",
      ).all(sinceSeq) as { seq: number; json: string }[]);
  return rows.map((r) => ({ ...(JSON.parse(r.json) as AnnotationOp), seq: Number(r.seq) }));
}

export function listFlashcardsDb(
  db: DatabaseSync,
  filter?: {
    courseId?: CourseId | undefined;
    materialId?: MaterialId | undefined;
    dueOnly?: boolean | undefined;
  },
): Flashcard[] {
  const clauses: string[] = [];
  const params: string[] = [];
  if (filter?.courseId) {
    clauses.push("course_id = ?");
    params.push(filter.courseId);
  }
  if (filter?.materialId) {
    clauses.push("material_id = ?");
    params.push(filter.materialId);
  }
  if (filter?.dueOnly) {
    clauses.push("due_at <= ?");
    params.push(new Date().toISOString());
  }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
  const rows = stmt(db, `SELECT json FROM flashcards ${where} ORDER BY due_at ASC`).all(
    ...params,
  ) as {
    json: string;
  }[];
  return rows.map((r) => JSON.parse(r.json) as Flashcard);
}

export function createFlashcardsDb(
  db: DatabaseSync,
  bumpRevision: () => number,
  cards: ReadonlyArray<{
    courseId?: CourseId | undefined;
    materialId?: MaterialId | undefined;
    pageNumber?: number | undefined;
    annotationId?: AnnotationId | undefined;
    front: string;
    back: string;
    tags?: ReadonlyArray<string> | undefined;
  }>,
): { cards: Flashcard[]; revision: number } {
  const now = new Date().toISOString();
  const created: Flashcard[] = [];
  db.exec("BEGIN IMMEDIATE;");
  try {
    const ins = stmt(
      db,
      "INSERT INTO flashcards (id, course_id, material_id, due_at, json) VALUES (?, ?, ?, ?, ?)",
    );
    for (const c of cards) {
      const card: Flashcard = {
        id: `fc_${randomUUID().slice(0, 12)}` as FlashcardId,
        ...(c.courseId ? { courseId: c.courseId } : {}),
        ...(c.materialId ? { materialId: c.materialId } : {}),
        ...(c.pageNumber ? { pageNumber: c.pageNumber } : {}),
        ...(c.annotationId ? { annotationId: c.annotationId } : {}),
        front: c.front.trim(),
        back: c.back.trim(),
        tags: [...(c.tags ?? [])],
        state: "new",
        dueAt: now,
        stability: 0,
        difficulty: 5,
        reps: 0,
        lapses: 0,
        createdAt: now,
      };
      ins.run(
        card.id,
        card.courseId ?? null,
        card.materialId ?? null,
        card.dueAt,
        JSON.stringify(card),
      );
      created.push(card);
    }
    const revision = bumpRevision();
    db.exec("COMMIT;");
    return { cards: created, revision };
  } catch (err) {
    db.exec("ROLLBACK;");
    throw err;
  }
}

export function reviewFlashcardDb(
  db: DatabaseSync,
  bumpRevision: () => number,
  id: FlashcardId,
  rating: FsrsRating,
): { card: Flashcard; revision: number } {
  db.exec("BEGIN IMMEDIATE;");
  try {
    const row = stmt(db, "SELECT json FROM flashcards WHERE id = ?").get(id) as
      | { json: string }
      | undefined;
    if (!row) throw new HayzenRpcError("NotFound", `Flashcard ${id} not found.`);
    const existing = JSON.parse(row.json) as Flashcard;
    const next = scheduleFlashcardReview(existing, rating, new Date());
    const updated: Flashcard = {
      ...existing,
      state: next.state,
      stability: next.stability,
      difficulty: next.difficulty,
      reps: next.reps,
      lapses: next.lapses,
      dueAt: next.dueAt,
      lastReviewedAt: next.lastReviewedAt,
    };
    stmt(db, "UPDATE flashcards SET due_at = ?, json = ? WHERE id = ?").run(
      updated.dueAt,
      JSON.stringify(updated),
      id,
    );
    const revision = bumpRevision();
    db.exec("COMMIT;");
    return { card: updated, revision };
  } catch (err) {
    db.exec("ROLLBACK;");
    throw err;
  }
}

export function deleteFlashcardDb(
  db: DatabaseSync,
  bumpRevision: () => number,
  getRevision: () => number,
  id: FlashcardId,
): { deleted: boolean; revision: number } {
  db.exec("BEGIN IMMEDIATE;");
  try {
    const res = stmt(db, "DELETE FROM flashcards WHERE id = ?").run(id);
    const deleted = Number(res.changes) > 0;
    const revision = deleted ? bumpRevision() : getRevision();
    db.exec("COMMIT;");
    return { deleted, revision };
  } catch (err) {
    db.exec("ROLLBACK;");
    throw err;
  }
}
