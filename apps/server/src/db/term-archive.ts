import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type {
  ArchivedTerm,
  CourseMaterial,
  Flashcard,
  MaterialAnnotation,
  MaterialId,
  NoteFolder,
  RpcOutput,
  SemesterView,
  UniversityId,
} from "@hayzen/contracts";
import { HayzenRpcError } from "@hayzen/contracts/protocol";
import { identifyNotebookMaterial, parseAcademicTerm } from "@hayzen/core";

const SEASON_ORDER = ["winter", "spring", "summer", "fall"] as const;
const ACADEMIC_MATERIALS = "SELECT id FROM materials WHERE course_id IS NOT NULL";
const TERM_TASKS_WHERE =
  "json_extract(json, '$.courseId') IS NOT NULL OR json_extract(json, '$.assessmentId') IS NOT NULL OR json_extract(json, '$.due') IS NOT NULL";
const LIVE_SOURCES_DELETE_WHERE =
  "course_id IS NOT NULL OR COALESCE(json_extract(json, '$.kind'), '') NOT IN ('banner_grades','banner_holds','banner_status','uachieve_audit')";
const CLEARED_ACADEMIC = [
  "courses",
  "assessments",
  "meetings",
  "exams",
  "announcements",
  "changes",
] as const;
const STUDY_TABLES: ReadonlyArray<readonly [string, string]> = [
  ["annotations", `course_id IS NOT NULL OR material_id IN (${ACADEMIC_MATERIALS})`],
  ["flashcards", `course_id IS NOT NULL OR material_id IN (${ACADEMIC_MATERIALS})`],
  ["note_folders", "course_id IS NOT NULL"],
  ["materials", "course_id IS NOT NULL"],
];

export function singleAcademicTerm(
  label: string | undefined,
): { readonly label: string; readonly order: number } | null {
  const term = label ? parseAcademicTerm(label) : null;
  if (!term || term.season === "full_year") return null;
  return { label: term.label, order: term.year * 4 + SEASON_ORDER.indexOf(term.season) };
}

function distinctCourseTerms(courses: readonly { term: string }[]): Set<string> {
  const labels = new Set<string>();
  for (const c of courses) {
    const parsed = singleAcademicTerm(c.term);
    if (parsed) labels.add(parsed.label);
  }
  return labels;
}

export function incomingCourseTerm(courses: readonly { term: string }[]): string | null {
  const labels = distinctCourseTerms(courses);
  return labels.size === 1 ? [...labels][0]! : null;
}

/** Legacy v7 workspaces can have a placeholder `term_label` while courses carry dated terms. */
export function liveAcademicTerm(db: DatabaseSync) {
  const header = db.prepare("SELECT value FROM meta WHERE key = 'term_label'").get()?.value;
  const known = singleAcademicTerm(typeof header === "string" ? header : undefined);
  if (known) return known;
  const rows = db
    .prepare("SELECT DISTINCT json_extract(json, '$.term') AS term FROM courses")
    .all();
  return singleAcademicTerm(
    incomingCourseTerm(rows.map((r) => ({ term: String(r.term ?? "") }))) ?? undefined,
  );
}

const hasCourses = (db: DatabaseSync) =>
  db.prepare("SELECT 1 FROM courses LIMIT 1").get() !== undefined;

/** Caller owns a single transaction covering the archive, reset, and incoming sync. */
function archiveBeforeSync(
  db: DatabaseSync,
  incomingLabel: string,
  universityId: UniversityId,
  syncedAt: string,
  revision: number,
  undatedError: string,
): void {
  const incoming = singleAcademicTerm(incomingLabel);
  if (!incoming) return;
  const current = liveAcademicTerm(db);
  if (!current) {
    if (hasCourses(db)) throw new HayzenRpcError("Conflict", undatedError);
    return;
  }
  if (incoming.order === current.order) return;
  if (incoming.order < current.order) {
    throw new HayzenRpcError(
      "Conflict",
      `Sync returned ${incoming.label}; the live term is ${current.label}. No older data was applied.`,
    );
  }

  const id = randomUUID();
  const priorUni = db
    .prepare("SELECT json_extract(json, '$.universityId') AS id FROM courses LIMIT 1")
    .get()?.id;
  db.prepare("INSERT INTO archived_terms VALUES (?, ?, ?, ?, ?)").run(
    id,
    current.label,
    typeof priorUni === "string" ? priorUni : universityId,
    syncedAt,
    revision,
  );

  const snapshot = (table: string, where = "1") =>
    db
      .prepare(`INSERT INTO term_archive_rows SELECT ?, ?, id, json FROM ${table} WHERE ${where}`)
      .run(id, table);

  for (const table of [...CLEARED_ACADEMIC, "sources", "transcript", "holds"]) snapshot(table);
  snapshot("tasks", TERM_TASKS_WHERE);
  for (const [table, where] of STUDY_TABLES) snapshot(table, where);
  db.prepare(
    `INSERT INTO term_archive_pages
     SELECT ?, material_id, page_number, heading, text_content
     FROM material_pages WHERE material_id IN (${ACADEMIC_MATERIALS})`,
  ).run(id);

  db.exec(`
    DELETE FROM material_chunks_fts
      WHERE rowid IN (SELECT rowid FROM material_pages WHERE material_id IN (${ACADEMIC_MATERIALS}));
    DELETE FROM annotation_ops WHERE material_id IN (${ACADEMIC_MATERIALS});
  `);
  for (const [table, where] of STUDY_TABLES) db.exec(`DELETE FROM ${table} WHERE ${where}`);
  for (const table of [...CLEARED_ACADEMIC, "receipts"]) db.exec(`DELETE FROM ${table}`);
  db.exec(`DELETE FROM tasks WHERE ${TERM_TASKS_WHERE}`);
  db.exec(`DELETE FROM sources WHERE ${LIVE_SOURCES_DELETE_WHERE}`);
}

export function archiveBeforeBrightspaceSync(
  db: DatabaseSync,
  courses: readonly { term: string }[],
  universityId: UniversityId,
  syncedAt: string,
  revision: number,
): string | null {
  if (courses.length === 0) return null;
  const knownTerms = distinctCourseTerms(courses);
  if (knownTerms.size > 1) {
    throw new HayzenRpcError(
      "Conflict",
      "Sync returned courses from multiple terms. No rollover was applied.",
    );
  }
  const detectedTerm = knownTerms.size === 1 ? [...knownTerms][0]! : null;
  if (!detectedTerm) {
    if (liveAcademicTerm(db) && hasCourses(db)) {
      throw new HayzenRpcError(
        "Conflict",
        "The enrollment feed did not identify a semester. Existing courses were left untouched.",
      );
    }
    return null;
  }
  archiveBeforeSync(
    db,
    detectedTerm,
    universityId,
    syncedAt,
    revision,
    "Existing course terms could not be dated. No courses were replaced.",
  );
  return detectedTerm;
}

export function archiveBeforeSisSync(
  db: DatabaseSync,
  payload: {
    readonly termLabel?: string | undefined;
    readonly meetingsCount: number;
    readonly examsCount: number;
    readonly universityId: UniversityId;
    readonly syncedAt: string;
    readonly revision: number;
  },
): string | null {
  // Transcript/holds alone span terms and must not trigger rollover without active timetable/exams.
  const sisTerm =
    payload.meetingsCount > 0 || payload.examsCount > 0
      ? singleAcademicTerm(payload.termLabel)
      : null;
  if (!sisTerm) return null;
  archiveBeforeSync(
    db,
    sisTerm.label,
    payload.universityId,
    payload.syncedAt,
    payload.revision,
    "Existing course terms could not be dated. No timetable was replaced.",
  );
  return sisTerm.label;
}

export function archiveList(db: DatabaseSync): ArchivedTerm[] {
  return db
    .prepare(
      `SELECT id, label, university_id AS universityId, archived_at AS archivedAt
       FROM archived_terms ORDER BY archived_at DESC, id`,
    )
    .all() as unknown as ArchivedTerm[];
}

function readRows<T>(db: DatabaseSync, termId: string, kind: string): T[] {
  return db
    .prepare("SELECT json FROM term_archive_rows WHERE term_id = ? AND kind = ? ORDER BY rowid")
    .all(termId, kind)
    .map((r) => JSON.parse(r.json as string) as T);
}

export function readArchive(db: DatabaseSync, id: string): SemesterView {
  const term = db.prepare("SELECT * FROM archived_terms WHERE id = ?").get(id);
  if (!term) throw new HayzenRpcError("NotFound", "Archived term not found.");
  return {
    origin: "real",
    universityId: term.university_id as UniversityId,
    revision: Number(term.revision),
    termLabel: String(term.label),
    archivedTermId: id,
    courses: readRows(db, id, "courses"),
    assessments: readRows(db, id, "assessments"),
    meetings: readRows(db, id, "meetings"),
    exams: readRows(db, id, "exams"),
    tasks: readRows(db, id, "tasks"),
    announcements: readRows(db, id, "announcements"),
    sources: readRows(db, id, "sources"),
    changes: readRows(db, id, "changes"),
    transcript: readRows(db, id, "transcript"),
    holds: readRows(db, id, "holds"),
    connections: [],
  };
}

export function readArchiveStudy(db: DatabaseSync, id: string): RpcOutput<"terms.study"> {
  if (!db.prepare("SELECT 1 FROM archived_terms WHERE id = ?").get(id)) {
    throw new HayzenRpcError("NotFound", "Archived term not found.");
  }
  return {
    materials: readRows<CourseMaterial>(db, id, "materials").map(identifyNotebookMaterial),
    flashcards: readRows<Flashcard>(db, id, "flashcards").filter((card) => !card.pageHidden),
    folders: readRows<NoteFolder>(db, id, "note_folders"),
  };
}

export function readArchivePage(
  db: DatabaseSync,
  input: { readonly termId: string; readonly materialId: MaterialId; readonly pageNumber: number },
): RpcOutput<"terms.page"> {
  const page = db
    .prepare(
      `SELECT text_content AS text FROM term_archive_pages
       WHERE term_id = ? AND material_id = ? AND page_number = ?`,
    )
    .get(input.termId, input.materialId, input.pageNumber);
  const annotations = db
    .prepare(
      `SELECT json FROM term_archive_rows
       WHERE term_id = ? AND kind = 'annotations'
         AND json_extract(json, '$.materialId') = ?
         AND json_extract(json, '$.pageNumber') = ?
         AND COALESCE(json_extract(json, '$.pageHidden'), 0) = 0
       ORDER BY rowid`,
    )
    .all(input.termId, input.materialId, input.pageNumber)
    .map((r) => JSON.parse(r.json as string) as MaterialAnnotation);
  if (
    !page &&
    annotations.length === 0 &&
    !db
      .prepare(
        "SELECT 1 FROM term_archive_rows WHERE term_id = ? AND kind = 'materials' AND entity_id = ?",
      )
      .get(input.termId, input.materialId)
  ) {
    throw new HayzenRpcError("NotFound", "Archived material not found in this term.");
  }
  return { text: String(page?.text ?? ""), annotations };
}

export function archivedMaterialByHash(db: DatabaseSync, hash: string): CourseMaterial | null {
  const row = db
    .prepare(
      "SELECT json FROM term_archive_rows WHERE kind = 'materials' AND json_extract(json, '$.sha256') = ? LIMIT 1",
    )
    .get(hash);
  return row ? (JSON.parse(row.json as string) as CourseMaterial) : null;
}
