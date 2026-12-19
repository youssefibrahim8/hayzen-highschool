import { offlineNotebookSnapshot, replayOfflineInk } from "./offline-notebook.js";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import {
  AssessmentSchema,
  CourseSyllabusSchema,
  DueAtSchema,
  ExamEventSchema,
} from "@hayzen/contracts/domain";
import { HayzenRpcError } from "@hayzen/contracts/protocol";
import { AppSettingsSchema } from "@hayzen/contracts/settings";
import type {
  AiProviderId,
  Announcement,
  AppSettings,
  AppSettingsPatch,
  Assessment,
  AssessmentId,
  AssessmentKind,
  AssessmentState,
  CategoryId,
  Change,
  ChangeId,
  ChatMessage,
  ChatThread,
  ChatThreadDetail,
  ClassMeeting,
  Connection,
  Course,
  CourseColor,
  CourseGradingRules,
  CourseId,
  CourseMaterial,
  CourseSyllabus,
  DegreeAuditSummary,
  DueAt,
  ExamEvent,
  MaterialId,
  LectureAudioSave,
  MessageId,
  Receipt,
  ReceiptId,
  RpcParsedInput,
  SemesterOrigin,
  SemesterView,
  Source,
  SourceId,
  StudentHold,
  StudentProfile,
  Task,
  TaskId,
  ThreadId,
  TranscriptCourse,
  UniversityId,
} from "@hayzen/contracts";
import { createDemoSemester } from "@hayzen/core/demo";
import { mergeSyncedAssessment } from "@hayzen/core/lms-activity";
import { recordStudyAnswer } from "@hayzen/core/study";
import {
  canScanSyllabus,
  extractSyllabusDraft,
  isOutlineCandidate,
  SYLLABUS_PAGE_LIMIT,
} from "@hayzen/core/syllabus-draft";
import type { ProposeChangeInput } from "../interfaces.js";
import { configureSqliteDatabase, migrateSqliteDatabase } from "./schema.js";
import {
  archiveBeforeBrightspaceSync,
  archiveBeforeSisSync,
  archiveList,
  archivedMaterialByHash,
  incomingCourseTerm,
  readArchive,
  readArchivePage,
  readArchiveStudy,
} from "./term-archive.js";
import {
  readLectureAudioInfo,
  readLectureAudioPlayback,
  removeLectureAudio,
  removeMaterialLectureAudio,
  writeLectureAudio,
} from "./lecture-audio.js";
import * as matOps from "./materials-ops.js";

interface ProviderMetaRow {
  readonly id: AiProviderId;
  readonly enabled: boolean;
  readonly isDefault: boolean;
  readonly model: string;
  readonly baseUrl?: string;
  readonly accountEmail?: string;
}

/** Field value as stored, normalized so key order and schema defaults never make equal values look different. */
function assessmentFieldKey(field: string, value: unknown): string {
  let v = value ?? null;
  if (field === "due" && v !== null) {
    const parsed = DueAtSchema.safeParse(v);
    if (parsed.success) v = parsed.data;
  }
  return JSON.stringify(v, (_k, val: unknown) =>
    val && typeof val === "object" && !Array.isArray(val)
      ? Object.fromEntries(Object.entries(val).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : val,
  );
}

/**
 * Synchronous SQLite engine that executes inside a dedicated worker_threads worker (or directly in tests).
 * Keeps demo data (`demo.db`), real data (`hayzen.db`), and shared app config (`config.db`) strictly isolated.
 */
export class SqliteEngine {
  private readonly dataDir: string;
  private configDb: DatabaseSync;
  private activeDb: DatabaseSync;
  private origin: SemesterOrigin;
  private lectureAudioGeneration = randomUUID();
  private readonly stmtCache = new WeakMap<DatabaseSync, Map<string, StatementSync>>();
  private cachedSettings: AppSettings | null = null;
  private cachedSemester: SemesterView | null = null;
  private cachedRevision: number | null = null;

  constructor(dataDir: string) {
    this.dataDir = dataDir;
    mkdirSync(dataDir, { recursive: true });

    this.configDb = this.openDb(join(dataDir, "config.db"));
    const storedOrigin = this.getMeta(this.configDb, "active_origin");
    if (storedOrigin === "real" || storedOrigin === "demo") {
      this.origin = storedOrigin;
    } else {
      // First launch starts on the Demo semester (PRODUCT-THESIS onboarding rule)
      this.origin = "demo";
      this.setMeta(this.configDb, "active_origin", "demo");
    }

    this.activeDb = this.openOriginDb(this.origin);
    if (this.origin === "demo" && this.countRows(this.activeDb, "courses") === 0) {
      this.seedSemester(this.activeDb, createDemoSemester());
    }
    if (this.origin === "demo" && this.countRows(this.activeDb, "materials") === 0) {
      matOps.seedDemoStudyData(this.activeDb, this.getSemester());
    }
  }

  private openDb(path: string): DatabaseSync {
    const db = new DatabaseSync(path);
    configureSqliteDatabase(db);
    migrateSqliteDatabase(db);
    return db;
  }

  private openOriginDb(origin: SemesterOrigin): DatabaseSync {
    const filename = origin === "demo" ? "demo.db" : "hayzen.db";
    return this.openDb(join(this.dataDir, filename));
  }

  private stmt(db: DatabaseSync, sql: string): StatementSync {
    let map = this.stmtCache.get(db);
    if (!map) {
      map = new Map();
      this.stmtCache.set(db, map);
    }
    let s = map.get(sql);
    if (!s) {
      s = db.prepare(sql);
      map.set(sql, s);
    }
    return s;
  }

  private switchOrigin(next: SemesterOrigin, persistMeta = true): void {
    if (this.origin === next) return;
    this.lectureAudioGeneration = randomUUID();
    this.cachedSemester = null;
    this.cachedRevision = null;
    this.stmtCache.delete(this.activeDb);
    this.activeDb.close();
    this.origin = next;
    if (persistMeta) {
      this.setMeta(this.configDb, "active_origin", next);
    }
    this.activeDb = this.openOriginDb(next);
  }

  private runTx<T>(fn: () => T): T {
    this.activeDb.exec("BEGIN IMMEDIATE;");
    try {
      const result = fn();
      this.activeDb.exec("COMMIT;");
      return result;
    } catch (err) {
      this.cachedSemester = null;
      this.cachedRevision = null;
      try {
        this.activeDb.exec("ROLLBACK;");
      } catch {
        // Already rolled back
      }
      throw err;
    }
  }

  /**
   * Executes a sync transaction against `hayzen.db`, deferring `active_origin = "real"` persistence
   * until after COMMIT so a rolled-back initial sync never strands the student on an empty real DB.
   */
  private runRealDbTransaction<T>(fn: () => T): T {
    const prevOrigin = this.origin;
    if (prevOrigin === "demo") {
      this.switchOrigin("real", false);
    }
    this.activeDb.exec("BEGIN IMMEDIATE;");
    try {
      const result = fn();
      this.activeDb.exec("COMMIT;");
      if (prevOrigin === "demo") {
        this.setMeta(this.configDb, "active_origin", "real");
      }
      return result;
    } catch (err) {
      this.cachedSemester = null;
      this.cachedRevision = null;
      try {
        this.activeDb.exec("ROLLBACK;");
      } catch {
        // Already rolled back
      }
      if (prevOrigin === "demo") {
        this.switchOrigin("demo", false);
      }
      throw err;
    }
  }

  private getMeta(db: DatabaseSync, key: string): string | null {
    const row = this.stmt(db, "SELECT value FROM meta WHERE key = ?").get(key) as
      | { value: string }
      | undefined;
    return row ? row.value : null;
  }

  private setMeta(db: DatabaseSync, key: string, value: string): void {
    this.stmt(
      db,
      "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    ).run(key, value);
  }

  private countRows(db: DatabaseSync, table: string): number {
    const row = this.stmt(db, `SELECT COUNT(*) AS c FROM ${table}`).get() as
      | { c: number }
      | undefined;
    return row?.c ?? 0;
  }

  private bumpRevision(): number {
    this.cachedSemester = null;
    const current = this.cachedRevision ?? Number(this.getMeta(this.activeDb, "revision") ?? "0");
    const next = current + 1;
    this.setMeta(this.activeDb, "revision", String(next));
    this.cachedRevision = next;
    return next;
  }

  private getRevision(): number {
    if (this.cachedRevision !== null) return this.cachedRevision;
    const raw = this.getMeta(this.activeDb, "revision");
    const rev = raw !== null ? Number(raw) : 1;
    this.cachedRevision = rev;
    return rev;
  }

  private readAllJson<T>(table: string, orderBy = "rowid ASC"): T[] {
    const rows = this.stmt(
      this.activeDb,
      `SELECT json FROM ${table} ORDER BY ${orderBy}`,
    ).all() as {
      json: string;
    }[];
    return rows.map((r) => JSON.parse(r.json) as T);
  }

  private seedSemester(db: DatabaseSync, semester: SemesterView): void {
    this.cachedSemester = null;
    this.cachedRevision = null;
    db.exec("BEGIN IMMEDIATE;");
    try {
      for (const tbl of [
        "courses",
        "assessments",
        "meetings",
        "exams",
        "transcript",
        "holds",
        "tasks",
        "announcements",
        "sources",
        "changes",
        "receipts",
        "connections",
      ]) {
        db.exec(`DELETE FROM ${tbl};`);
      }
      const insCourse = db.prepare("INSERT INTO courses (id, json) VALUES (?, ?)");
      for (const c of semester.courses) insCourse.run(c.id, JSON.stringify(c));

      const insAsmt = db.prepare("INSERT INTO assessments (id, course_id, json) VALUES (?, ?, ?)");
      for (const a of semester.assessments) insAsmt.run(a.id, a.courseId, JSON.stringify(a));

      const insMtg = db.prepare("INSERT INTO meetings (id, course_id, json) VALUES (?, ?, ?)");
      for (const m of semester.meetings) insMtg.run(m.id, m.courseId, JSON.stringify(m));

      const insExam = db.prepare("INSERT INTO exams (id, date, json) VALUES (?, ?, ?)");
      for (const ex of semester.exams ?? []) insExam.run(ex.id, ex.date, JSON.stringify(ex));

      const insTr = db.prepare("INSERT INTO transcript (id, term_code, json) VALUES (?, ?, ?)");
      for (const tr of semester.transcript ?? []) {
        const key = `${tr.termCode}_${tr.courseCode.replace(/\s+/g, "")}_${tr.section ?? ""}`;
        insTr.run(key, tr.termCode, JSON.stringify(tr));
      }

      const insHold = db.prepare("INSERT INTO holds (id, json) VALUES (?, ?)");
      for (const h of semester.holds ?? []) insHold.run(h.id, JSON.stringify(h));

      if (semester.profile)
        this.setMeta(db, "student_profile_json", JSON.stringify(semester.profile));
      if (semester.degreeAudit)
        this.setMeta(db, "degree_audit_json", JSON.stringify(semester.degreeAudit));

      const insTask = db.prepare("INSERT INTO tasks (id, done, json) VALUES (?, ?, ?)");
      for (const t of semester.tasks) insTask.run(t.id, t.done ? 1 : 0, JSON.stringify(t));

      const insAnn = db.prepare(
        "INSERT INTO announcements (id, course_id, external_id, posted_at, dismissed, json) VALUES (?, ?, ?, ?, ?, ?)",
      );
      for (const ann of semester.announcements ?? []) {
        insAnn.run(
          ann.id,
          ann.courseId,
          ann.externalId,
          ann.postedAt,
          ann.dismissed ? 1 : 0,
          JSON.stringify(ann),
        );
      }

      const insSrc = db.prepare(
        "INSERT INTO sources (id, course_id, content_hash, json) VALUES (?, ?, ?, ?)",
      );
      for (const s of semester.sources) {
        insSrc.run(s.id, s.courseId ?? null, s.contentHash ?? null, JSON.stringify(s));
      }

      const insChg = db.prepare(
        "INSERT INTO changes (id, status, created_at, json) VALUES (?, ?, ?, ?)",
      );
      for (const chg of semester.changes) {
        insChg.run(chg.id, chg.status, chg.createdAt, JSON.stringify(chg));
      }

      const insConn = db.prepare("INSERT INTO connections (provider, json) VALUES (?, ?)");
      for (const conn of semester.connections) insConn.run(conn.provider, JSON.stringify(conn));

      for (const tbl of [
        "materials",
        "material_pages",
        "material_chunks_fts",
        "annotations",
        "annotation_ops",
        "flashcards",
        "note_folders",
      ]) {
        db.exec(`DELETE FROM ${tbl};`);
      }
      if (semester.origin === "demo" && semester.courses.length > 0) {
        matOps.seedDemoStudyData(db, semester);
      }
      this.setMeta(db, "revision", String(semester.revision));
      this.setMeta(db, "term_label", semester.termLabel);
      if (semester.lastSyncedAt) this.setMeta(db, "last_synced_at", semester.lastSyncedAt);
      db.exec("COMMIT;");
    } catch (err) {
      db.exec("ROLLBACK;");
      throw err;
    }
  }

  private assertLectureAudioMaterial(materialId: MaterialId): void {
    if (this.origin !== "real")
      throw new HayzenRpcError("Unavailable", "Lecture recording is not available in Sample Data.");
    if (!this.getMaterial(materialId))
      throw new HayzenRpcError("NotFound", "This document is no longer in the active workspace.");
  }

  getLectureAudioStatus(materialId: MaterialId) {
    this.assertLectureAudioMaterial(materialId);
    return {
      generation: this.lectureAudioGeneration,
      clip: readLectureAudioInfo(this.dataDir, materialId),
    };
  }

  saveLectureAudio(input: LectureAudioSave) {
    this.assertLectureAudioMaterial(input.materialId);
    if (input.generation !== this.lectureAudioGeneration)
      throw new HayzenRpcError(
        "Conflict",
        "The workspace changed before the recording could save.",
      );
    const validIds = new Set(
      this.listAnnotations({ materialId: input.materialId, layer: "student" })
        .filter((annotation) => annotation.kind === "note" || annotation.kind === "highlight")
        .map((annotation) => annotation.id),
    );
    const seen = new Set<string>();
    const cues = input.cues
      .filter(({ annotationId, offsetMs }) => {
        if (offsetMs >= input.durationMs || !validIds.has(annotationId) || seen.has(annotationId))
          return false;
        seen.add(annotationId);
        return true;
      })
      .sort((a, b) => a.offsetMs - b.offsetMs);
    return writeLectureAudio(this.dataDir, { ...input, cues });
  }

  getLectureAudioPlayback(materialId: MaterialId, id: string) {
    this.assertLectureAudioMaterial(materialId);
    return readLectureAudioPlayback(this.dataDir, materialId, id);
  }

  deleteLectureAudio(materialId: MaterialId, id: string) {
    this.assertLectureAudioMaterial(materialId);
    return { deleted: removeLectureAudio(this.dataDir, materialId, id) };
  }

  // ── Public Operations ──────────────────────────────────────────────────────

  getOrigin(): SemesterOrigin {
    return this.origin;
  }

  getSemester(): SemesterView {
    if (this.cachedSemester) return this.cachedSemester;
    const settings = this.getSettings();
    const connections = this.readAllJson<Connection>("connections");
    const lastSyncedAt = this.getMeta(this.activeDb, "last_synced_at") ?? undefined;
    const termLabel =
      this.getMeta(this.activeDb, "term_label") ??
      (this.origin === "demo" ? "Fall 2026 (Demo)" : "Current Semester");

    const profileRaw = this.getMeta(this.activeDb, "student_profile_json");
    const auditRaw = this.getMeta(this.activeDb, "degree_audit_json");
    const profile = profileRaw ? (JSON.parse(profileRaw) as StudentProfile) : undefined;
    const degreeAudit = auditRaw ? (JSON.parse(auditRaw) as DegreeAuditSummary) : undefined;

    const base: SemesterView = {
      revision: this.getRevision(),
      origin: this.origin,
      universityId: settings.universityId,
      termLabel,
      courses: this.readAllJson<Course>("courses"),
      assessments: this.readAllJson<Assessment>("assessments"),
      meetings: this.readAllJson<ClassMeeting>("meetings"),
      exams: this.readAllJson<ExamEvent>("exams", "date ASC"),
      transcript: this.readAllJson<TranscriptCourse>("transcript", "term_code DESC"),
      holds: this.readAllJson<StudentHold>("holds"),
      ...(profile ? { profile } : {}),
      ...(degreeAudit ? { degreeAudit } : {}),
      tasks: this.readAllJson<Task>("tasks"),
      announcements: this.readAllJson<Announcement>("announcements", "posted_at DESC"),
      changes: this.readAllJson<Change>("changes", "created_at DESC"),
      sources: this.readAllJson<Source>("sources"),
      connections:
        connections.length > 0
          ? connections
          : [
              {
                provider: "brightspace",
                universityId: settings.universityId,
                state: "disconnected",
                courseCount: 0,
              },
            ],
      ...(lastSyncedAt ? { lastSyncedAt } : {}),
    };
    this.cachedSemester = base;
    return base;
  }

  listArchivedTerms() {
    return archiveList(this.activeDb);
  }
  getArchivedSemester(id: string) {
    return readArchive(this.activeDb, id);
  }
  getArchivedStudy(id: string) {
    return readArchiveStudy(this.activeDb, id);
  }
  getArchivedPage(input: { termId: string; materialId: MaterialId; pageNumber: number }) {
    return readArchivePage(this.activeDb, input);
  }
  archivedBlobReference(hash: string) {
    return archivedMaterialByHash(this.activeDb, hash);
  }

  updateCourse(input: {
    id: CourseId;
    name?: string | undefined;
    color?: CourseColor | undefined;
    instructor?: string | undefined;
    grading?: CourseGradingRules | undefined;
  }): { course: Course; revision: number } {
    return this.runTx(() => {
      const row = this.stmt(this.activeDb, "SELECT json FROM courses WHERE id = ?").get(
        input.id,
      ) as { json: string } | undefined;
      if (!row) throw new HayzenRpcError("NotFound", `Course ${input.id} not found.`);
      const existing = JSON.parse(row.json) as Course;
      const updated: Course = {
        ...existing,
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.color !== undefined ? { color: input.color } : {}),
        ...(input.instructor !== undefined ? { instructor: input.instructor } : {}),
        ...(input.grading !== undefined ? { grading: input.grading } : {}),
      };
      this.stmt(this.activeDb, "UPDATE courses SET json = ? WHERE id = ?").run(
        JSON.stringify(updated),
        updated.id,
      );
      return { course: updated, revision: this.bumpRevision() };
    });
  }

  createAssessment(input: {
    courseId: CourseId;
    title: string;
    kind: AssessmentKind;
    due?: DueAt | undefined;
    weight: number | null;
    notes?: string | undefined;
    categoryId?: CategoryId | undefined;
  }): { assessment: Assessment; revision: number } {
    return this.runTx(() => {
      const courseRow = this.stmt(this.activeDb, "SELECT json FROM courses WHERE id = ?").get(
        input.courseId,
      ) as { json: string } | undefined;
      if (!courseRow) throw new HayzenRpcError("NotFound", `Course ${input.courseId} not found.`);
      if (input.categoryId !== undefined)
        this.assertCategory(JSON.parse(courseRow.json) as Course, input.categoryId);

      const assessment: Assessment = {
        id: `asmt_${randomUUID().slice(0, 12)}` as AssessmentId,
        courseId: input.courseId,
        title: input.title,
        kind: input.kind,
        ...(input.due !== undefined ? { due: input.due } : {}),
        weight: input.weight,
        score: null,
        state: "upcoming",
        ...(input.notes !== undefined ? { notes: input.notes } : {}),
        ...(input.categoryId !== undefined ? { categoryId: input.categoryId } : {}),
        sourceIds: [],
      };
      this.stmt(
        this.activeDb,
        "INSERT INTO assessments (id, course_id, json) VALUES (?, ?, ?)",
      ).run(assessment.id, assessment.courseId, JSON.stringify(assessment));
      return { assessment, revision: this.bumpRevision() };
    });
  }

  updateAssessment(input: {
    id: AssessmentId;
    title?: string | undefined;
    kind?: AssessmentKind | undefined;
    due?: DueAt | null | undefined;
    weight?: number | null | undefined;
    score?: number | null | undefined;
    state?: AssessmentState | undefined;
    notes?: string | undefined;
    categoryId?: CategoryId | undefined;
  }): { assessment: Assessment; revision: number } {
    return this.runTx(() => {
      const row = this.stmt(this.activeDb, "SELECT json FROM assessments WHERE id = ?").get(
        input.id,
      ) as { json: string } | undefined;
      if (!row) throw new HayzenRpcError("NotFound", `Assessment ${input.id} not found.`);
      const existing = JSON.parse(row.json) as Assessment;
      if (input.categoryId !== undefined) {
        const courseRow = this.stmt(this.activeDb, "SELECT json FROM courses WHERE id = ?").get(
          existing.courseId,
        ) as { json: string } | undefined;
        if (courseRow) this.assertCategory(JSON.parse(courseRow.json) as Course, input.categoryId);
      }
      const next: Assessment = {
        ...existing,
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.kind !== undefined ? { kind: input.kind } : {}),
        ...(input.weight !== undefined ? { weight: input.weight } : {}),
        ...(input.score !== undefined ? { score: input.score } : {}),
        ...(input.state !== undefined ? { state: input.state } : {}),
        ...(input.notes !== undefined ? { notes: input.notes } : {}),
        ...(input.categoryId !== undefined ? { categoryId: input.categoryId } : {}),
      };
      if (input.due === null) {
        delete (next as { due?: DueAt }).due;
      } else if (input.due !== undefined) {
        next.due = input.due;
      }
      if (input.score !== undefined && input.score !== null && input.state === undefined) {
        next.state = "graded";
      } else if (input.score === null && input.state === undefined && existing.state === "graded") {
        next.state = "upcoming";
      }
      this.stmt(this.activeDb, "UPDATE assessments SET json = ? WHERE id = ?").run(
        JSON.stringify(next),
        next.id,
      );
      return { assessment: next, revision: this.bumpRevision() };
    });
  }

  private assertCategory(course: Course, categoryId: CategoryId): void {
    if (!(course.grading?.categories ?? []).some((c) => c.id === categoryId)) {
      throw new HayzenRpcError("Invalid", `${course.code} has no grading category ${categoryId}.`);
    }
  }

  /** Removes an assessment the student added by hand. Synced ones would just come back. */
  deleteAssessment(id: AssessmentId): { deleted: boolean; revision: number } {
    return this.runTx(() => {
      const row = this.stmt(this.activeDb, "SELECT json FROM assessments WHERE id = ?").get(id) as
        | { json: string }
        | undefined;
      if (!row) return { deleted: false, revision: this.getRevision() };
      const existing = JSON.parse(row.json) as Assessment;
      if (existing.brightspaceKey || existing.sourceIds.length > 0) {
        throw new HayzenRpcError(
          "Invalid",
          "This assessment comes from your university and would return on the next sync. Mark it excused instead.",
        );
      }
      this.stmt(this.activeDb, "DELETE FROM assessments WHERE id = ?").run(id);
      return { deleted: true, revision: this.bumpRevision() };
    });
  }

  createTask(input: {
    title: string;
    courseId?: CourseId | undefined;
    assessmentId?: AssessmentId | undefined;
    due?: DueAt | undefined;
  }): { task: Task; revision: number } {
    return this.runTx(() => {
      const task: Task = {
        id: `task_${randomUUID().slice(0, 12)}` as TaskId,
        title: input.title,
        ...(input.courseId !== undefined ? { courseId: input.courseId } : {}),
        ...(input.assessmentId !== undefined ? { assessmentId: input.assessmentId } : {}),
        ...(input.due !== undefined ? { due: input.due } : {}),
        done: false,
        createdAt: new Date().toISOString(),
      };
      this.stmt(this.activeDb, "INSERT INTO tasks (id, done, json) VALUES (?, ?, ?)").run(
        task.id,
        0,
        JSON.stringify(task),
      );
      return { task, revision: this.bumpRevision() };
    });
  }

  toggleTask(id: TaskId, done?: boolean): { task: Task; revision: number } {
    return this.runTx(() => {
      const row = this.stmt(this.activeDb, "SELECT json FROM tasks WHERE id = ?").get(id) as
        | { json: string }
        | undefined;
      if (!row) throw new HayzenRpcError("NotFound", `Task ${id} not found.`);
      const existing = JSON.parse(row.json) as Task;
      const nextDone = done ?? !existing.done;
      const updated: Task = {
        ...existing,
        done: nextDone,
        ...(nextDone ? { completedAt: new Date().toISOString() } : {}),
      };
      if (!nextDone) {
        delete (updated as { completedAt?: string }).completedAt;
      }
      this.stmt(this.activeDb, "UPDATE tasks SET done = ?, json = ? WHERE id = ?").run(
        nextDone ? 1 : 0,
        JSON.stringify(updated),
        updated.id,
      );
      return { task: updated, revision: this.bumpRevision() };
    });
  }

  updateTask(input: {
    id: TaskId;
    title?: string | undefined;
    courseId?: CourseId | null | undefined;
    due?: DueAt | null | undefined;
  }): { task: Task; revision: number } {
    return this.runTx(() => {
      const row = this.stmt(this.activeDb, "SELECT json FROM tasks WHERE id = ?").get(input.id) as
        | { json: string }
        | undefined;
      if (!row) throw new HayzenRpcError("NotFound", `Task ${input.id} not found.`);
      const next: Task = { ...(JSON.parse(row.json) as Task) };
      if (input.title !== undefined) next.title = input.title;
      if (input.courseId === null) delete (next as { courseId?: CourseId }).courseId;
      else if (input.courseId !== undefined) {
        const courseExists = this.stmt(this.activeDb, "SELECT 1 FROM courses WHERE id = ?").get(
          input.courseId,
        );
        if (!courseExists)
          throw new HayzenRpcError("NotFound", `Course ${input.courseId} not found.`);
        next.courseId = input.courseId;
      }
      if (input.due === null) delete (next as { due?: DueAt }).due;
      else if (input.due !== undefined) next.due = input.due;
      this.stmt(this.activeDb, "UPDATE tasks SET json = ? WHERE id = ?").run(
        JSON.stringify(next),
        next.id,
      );
      return { task: next, revision: this.bumpRevision() };
    });
  }

  deleteTask(id: TaskId): { deleted: boolean; revision: number } {
    return this.runTx(() => {
      const res = this.stmt(this.activeDb, "DELETE FROM tasks WHERE id = ?").run(id);
      const deleted = Number(res.changes) > 0;
      return { deleted, revision: deleted ? this.bumpRevision() : this.getRevision() };
    });
  }

  getSource(id: SourceId): Source | null {
    const row = this.stmt(this.activeDb, "SELECT json FROM sources WHERE id = ?").get(id) as
      | { json: string }
      | undefined;
    return row ? (JSON.parse(row.json) as Source) : null;
  }

  upsertSources(sources: ReadonlyArray<Source>): number {
    if (sources.length === 0) return this.getRevision();
    this.activeDb.exec("BEGIN IMMEDIATE;");
    try {
      const stmt = this.activeDb.prepare(`
        INSERT INTO sources (id, course_id, content_hash, json) VALUES (?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET course_id = excluded.course_id, content_hash = excluded.content_hash, json = excluded.json
      `);
      for (const s of sources) {
        stmt.run(s.id, s.courseId ?? null, s.contentHash ?? null, JSON.stringify(s));
      }
      const rev = this.bumpRevision();
      this.activeDb.exec("COMMIT;");
      return rev;
    } catch (err) {
      this.activeDb.exec("ROLLBACK;");
      throw err;
    }
  }

  /** Automatic drafts must be reproducible from today's active course, assessments and exact source pages. */
  private assertAutoSyllabusEvidence(
    course: Course | undefined,
    next: CourseSyllabus,
    mode: "propose" | "approve",
  ): void {
    const material = this.getMaterial(next.materialId as MaterialId);
    if (
      this.origin !== "real" ||
      !course ||
      course.term !== next.sourceTerm ||
      !material ||
      material.courseId !== course.id ||
      material.sha256 !== next.contentHash ||
      !canScanSyllabus(material)
    )
      throw new HayzenRpcError(
        "Conflict",
        "Course or outline changed. Review the current term's outline.",
      );
    const pages = this.readMaterialPages(material.id, 1, SYLLABUS_PAGE_LIMIT + 1);
    const rows = this.stmt(this.activeDb, "SELECT json FROM assessments WHERE course_id = ?").all(
      course.id,
    ) as Array<{ json: string }>;
    const assessments = rows.map((r) => JSON.parse(r.json) as Assessment);
    const { facts, plan } = extractSyllabusDraft(pages, assessments);
    const planMismatch =
      (mode === "propose" || next.plan !== undefined) &&
      JSON.stringify(plan ?? null) !== JSON.stringify(next.plan ?? null);
    if (
      !isOutlineCandidate(material, pages) ||
      !facts.length ||
      JSON.stringify(facts) !== JSON.stringify(next.facts) ||
      planMismatch ||
      (course.syllabus?.plan && !next.plan)
    )
      throw new HayzenRpcError(
        "Conflict",
        "Outline citations or linked assessments changed. Review the source again.",
      );
  }

  proposeChange(input: ProposeChangeInput): { change: Change; revision: number } {
    let newValue = input.newValue;
    if (input.field === "syllabus") {
      const next = CourseSyllabusSchema.parse(input.newValue);
      newValue = next;
      const changes = this.readAllJson<Change>("changes").filter(
        (c) => c.entityId === input.entityId && c.field === "syllabus",
      );
      const priorDraft = (c: Change) => c.newValue as CourseSyllabus;
      const sameTerm = (c: Change) =>
        !next.sourceTerm ||
        !priorDraft(c).sourceTerm ||
        priorDraft(c).sourceTerm === next.sourceTerm;
      const previous = changes.find(
        (c) => sameTerm(c) && priorDraft(c).contentHash === next.contentHash,
      );
      if (previous) return { change: previous, revision: this.getRevision() };
      if (next.sourceTerm !== undefined) {
        const row = this.stmt(this.activeDb, "SELECT json FROM courses WHERE id = ?").get(
          input.entityId,
        ) as { json: string } | undefined;
        const course = row ? (JSON.parse(row.json) as Course) : undefined;
        this.assertAutoSyllabusEvidence(course, next, "propose");
        if (JSON.stringify(course?.syllabus ?? null) !== JSON.stringify(input.oldValue))
          throw new HayzenRpcError(
            "Conflict",
            "The accepted outline changed before this review was prepared.",
          );
        // Do not silently dismiss a manual review or a different document's pending review.
        if (
          changes.some(
            (c) =>
              sameTerm(c) &&
              c.status === "pending" &&
              (!priorDraft(c).sourceTerm || priorDraft(c).materialId !== next.materialId),
          )
        )
          throw new HayzenRpcError("Conflict", "Review the course's pending outline first.");
      }
      for (const c of changes) {
        if (sameTerm(c) && c.status === "pending") this.dismissChange(c.id);
      }
    }
    const change: Change = {
      id: `chg_${randomUUID().slice(0, 12)}` as ChangeId,
      ...(input.courseId !== undefined ? { courseId: input.courseId } : {}),
      entityType: input.entityType,
      entityId: input.entityId,
      entityTitle: input.entityTitle,
      field: input.field,
      oldValue: input.oldValue,
      newValue,
      oldDisplay: input.oldDisplay,
      newDisplay: input.newDisplay,
      reason: input.reason,
      proposedBy: input.proposedBy,
      sourceIds: [...input.sourceIds],
      status: "pending",
      createdAt: new Date().toISOString(),
    };
    this.activeDb
      .prepare("INSERT INTO changes (id, status, created_at, json) VALUES (?, ?, ?, ?)")
      .run(change.id, change.status, change.createdAt, JSON.stringify(change));
    return { change, revision: this.bumpRevision() };
  }

  /**
   * Single-transaction approve: applies the proposed change, records an immutable Receipt
   * containing the exact prior snapshot, appends an outbox record, and bumps revision atomically.
   */
  private replaceExam(expected: unknown, replacement: unknown): ExamEvent {
    const before = ExamEventSchema.parse(expected);
    const after = ExamEventSchema.parse(replacement);
    const row = this.stmt(this.activeDb, "SELECT json FROM exams WHERE id = ?").get(before.id) as
      | { json: string }
      | undefined;
    const current = row ? (JSON.parse(row.json) as ExamEvent) : undefined;
    if (
      !current ||
      before.id !== after.id ||
      JSON.stringify(ExamEventSchema.parse(current)) !== JSON.stringify(before)
    )
      throw new HayzenRpcError(
        "Conflict",
        "The exam schedule changed. Review the latest exam first.",
      );
    this.stmt(this.activeDb, "UPDATE exams SET date = ?, json = ? WHERE id = ?").run(
      after.date,
      JSON.stringify(after),
      after.id,
    );
    return current;
  }

  approveChange(id: ChangeId): { change: Change; receipt: Receipt; revision: number } {
    this.activeDb.exec("BEGIN IMMEDIATE;");
    try {
      const row = this.activeDb.prepare("SELECT json FROM changes WHERE id = ?").get(id) as
        | { json: string }
        | undefined;
      if (!row) throw new HayzenRpcError("NotFound", `Change ${id} not found.`);
      const change = JSON.parse(row.json) as Change;
      if (change.status !== "pending") {
        throw new HayzenRpcError("Conflict", `Change ${id} is already ${change.status}.`);
      }

      let previousSnapshot: unknown = null;
      if (change.entityType === "exam" && change.field === "deferral") {
        previousSnapshot = this.replaceExam(change.oldValue, change.newValue);
      } else if (change.entityType === "course" && change.field === "syllabus") {
        const cRow = this.stmt(this.activeDb, "SELECT json FROM courses WHERE id = ?").get(
          change.entityId,
        ) as { json: string } | undefined;
        const current = cRow ? (JSON.parse(cRow.json) as Course) : undefined;
        const next = CourseSyllabusSchema.parse(change.newValue);
        const material = this.getMaterial(next.materialId as MaterialId);
        if (
          !current ||
          material?.courseId !== current.id ||
          material.sha256 !== next.contentHash ||
          JSON.stringify(current.syllabus ?? null) !== JSON.stringify(change.oldValue)
        )
          throw new HayzenRpcError(
            "Conflict",
            "Course or outline changed. Review the latest outline.",
          );
        if (next.sourceTerm !== undefined)
          this.assertAutoSyllabusEvidence(current, next, "approve");
        previousSnapshot = current;
        this.stmt(this.activeDb, "UPDATE courses SET json = ? WHERE id = ?").run(
          JSON.stringify({ ...current, syllabus: next }),
          current.id,
        );
      } else if (change.entityType === "assessment") {
        const aRow = this.activeDb
          .prepare("SELECT json FROM assessments WHERE id = ?")
          .get(change.entityId) as { json: string } | undefined;
        if (!aRow) {
          throw new HayzenRpcError("NotFound", `Assessment ${change.entityId} no longer exists.`);
        }
        const existing = JSON.parse(aRow.json) as Assessment;
        if (
          assessmentFieldKey(change.field, (existing as Record<string, unknown>)[change.field]) !==
          assessmentFieldKey(change.field, change.oldValue)
        ) {
          throw new HayzenRpcError(
            "Conflict",
            `${existing.title} changed since this was proposed. Review the latest value first.`,
          );
        }
        previousSnapshot = existing;
        const patched: Assessment = { ...existing };
        if (change.field === "due") {
          if (change.newValue == null) delete (patched as { due?: DueAt }).due;
          else patched.due = change.newValue as DueAt;
        } else if (change.field === "weight") {
          if (change.newValue !== null && typeof change.newValue !== "number") {
            throw new HayzenRpcError("Invalid", "Proposed weight must be a number or null.");
          }
          patched.weight = change.newValue;
        } else if (change.field === "score") {
          if (change.newValue !== null && typeof change.newValue !== "number") {
            throw new HayzenRpcError("Invalid", "Proposed score must be a number or null.");
          }
          patched.score = change.newValue;
          if (patched.score !== null) patched.state = "graded";
        } else if (change.field === "title") {
          if (typeof change.newValue !== "string" || !change.newValue.trim()) {
            throw new HayzenRpcError("Invalid", "Proposed title must be a non-empty string.");
          }
          patched.title = change.newValue.trim();
        } else if (change.field === "state") {
          patched.state = change.newValue as AssessmentState;
        } else if (change.field === "notes") {
          patched.notes = String(change.newValue ?? "");
        } else {
          throw new HayzenRpcError(
            "Invalid",
            `Unsupported assessment change field: ${change.field}`,
          );
        }
        const mergedSources = new Set([...patched.sourceIds, ...change.sourceIds]);
        patched.sourceIds = [...mergedSources];
        const validated = AssessmentSchema.safeParse(patched);
        if (!validated.success) {
          throw new HayzenRpcError(
            "Invalid",
            "Proposed change produces an invalid assessment.",
            validated.error.issues,
          );
        }
        this.activeDb
          .prepare("UPDATE assessments SET json = ? WHERE id = ?")
          .run(JSON.stringify(validated.data), validated.data.id);
      } else {
        throw new HayzenRpcError("Invalid", `Unsupported change entityType: ${change.entityType}`);
      }

      const now = new Date().toISOString();
      const receipt: Receipt = {
        id: `rcpt_${randomUUID().slice(0, 12)}` as ReceiptId,
        changeId: change.id,
        action: "approve",
        previousSnapshot,
        appliedAt: now,
      };
      const updatedChange: Change = {
        ...change,
        status: "approved",
        receiptId: receipt.id,
        resolvedAt: now,
      };

      this.activeDb
        .prepare("INSERT INTO receipts (id, change_id, applied_at, json) VALUES (?, ?, ?, ?)")
        .run(receipt.id, receipt.changeId, receipt.appliedAt, JSON.stringify(receipt));
      this.activeDb
        .prepare("UPDATE changes SET status = ?, json = ? WHERE id = ?")
        .run(updatedChange.status, JSON.stringify(updatedChange), updatedChange.id);
      this.activeDb
        .prepare(
          "INSERT INTO outbox (id, lane_key, entity_id, kind, payload, status, created_at) VALUES (?, ?, ?, ?, ?, 'done', ?)",
        )
        .run(
          `out_${randomUUID().slice(0, 12)}`,
          `change:${change.entityType}`,
          change.entityId,
          "change.approved",
          JSON.stringify({ changeId: change.id, receiptId: receipt.id }),
          now,
        );

      const revision = this.bumpRevision();
      this.activeDb.exec("COMMIT;");
      return { change: updatedChange, receipt, revision };
    } catch (err) {
      this.activeDb.exec("ROLLBACK;");
      throw err;
    }
  }

  dismissChange(id: ChangeId): { change: Change; receipt: Receipt; revision: number } {
    this.activeDb.exec("BEGIN IMMEDIATE;");
    try {
      const row = this.activeDb.prepare("SELECT json FROM changes WHERE id = ?").get(id) as
        | { json: string }
        | undefined;
      if (!row) throw new HayzenRpcError("NotFound", `Change ${id} not found.`);
      const change = JSON.parse(row.json) as Change;
      if (change.status !== "pending") {
        throw new HayzenRpcError("Conflict", `Change ${id} is already ${change.status}.`);
      }

      const now = new Date().toISOString();
      const receipt: Receipt = {
        id: `rcpt_${randomUUID().slice(0, 12)}` as ReceiptId,
        changeId: change.id,
        action: "dismiss",
        previousSnapshot: null,
        appliedAt: now,
      };
      const updated: Change = {
        ...change,
        status: "dismissed",
        receiptId: receipt.id,
        resolvedAt: now,
      };

      this.activeDb
        .prepare("INSERT INTO receipts (id, change_id, applied_at, json) VALUES (?, ?, ?, ?)")
        .run(receipt.id, receipt.changeId, receipt.appliedAt, JSON.stringify(receipt));
      this.activeDb
        .prepare("UPDATE changes SET status = ?, json = ? WHERE id = ?")
        .run(updated.status, JSON.stringify(updated), updated.id);

      const revision = this.bumpRevision();
      this.activeDb.exec("COMMIT;");
      return { change: updated, receipt, revision };
    } catch (err) {
      this.activeDb.exec("ROLLBACK;");
      throw err;
    }
  }

  /** Reverses an approved or dismissed change (or reopens an undone change) in one transaction. */
  undoChange(id: ChangeId): { change: Change; receipt: Receipt; revision: number } {
    this.activeDb.exec("BEGIN IMMEDIATE;");
    try {
      const row = this.activeDb.prepare("SELECT json FROM changes WHERE id = ?").get(id) as
        | { json: string }
        | undefined;
      if (!row) throw new HayzenRpcError("NotFound", `Change ${id} not found.`);
      const change = JSON.parse(row.json) as Change;
      if (
        change.status !== "approved" &&
        change.status !== "dismissed" &&
        change.status !== "undone"
      ) {
        throw new HayzenRpcError(
          "Conflict",
          `Change ${id} cannot be undone from status ${change.status}.`,
        );
      }

      let restoredFrom: unknown = null;
      const reopenPending = change.status === "dismissed" || change.status === "undone";
      if (change.status === "approved" && change.receiptId) {
        const rRow = this.activeDb
          .prepare("SELECT json FROM receipts WHERE id = ?")
          .get(change.receiptId) as { json: string } | undefined;
        const priorReceipt = rRow ? (JSON.parse(rRow.json) as Receipt) : null;
        if (
          priorReceipt?.previousSnapshot &&
          change.entityType === "exam" &&
          change.field === "deferral"
        ) {
          restoredFrom = this.replaceExam(change.newValue, priorReceipt.previousSnapshot);
        } else if (
          priorReceipt?.previousSnapshot &&
          change.entityType === "course" &&
          change.field === "syllabus"
        ) {
          const prev = priorReceipt.previousSnapshot as Course;
          const cRow = this.stmt(this.activeDb, "SELECT json FROM courses WHERE id = ?").get(
            prev.id,
          ) as { json: string } | undefined;
          const current = cRow ? (JSON.parse(cRow.json) as Course) : undefined;
          if (!current || JSON.stringify(current.syllabus) !== JSON.stringify(change.newValue))
            throw new HayzenRpcError("Conflict", "A newer outline has already been applied.");
          restoredFrom = current;
          this.stmt(this.activeDb, "UPDATE courses SET json = ? WHERE id = ?").run(
            JSON.stringify({ ...current, syllabus: prev.syllabus }),
            current.id,
          );
        } else if (priorReceipt?.previousSnapshot && change.entityType === "assessment") {
          const prevAsmt = priorReceipt.previousSnapshot as Assessment;
          const currentRow = this.activeDb
            .prepare("SELECT json FROM assessments WHERE id = ?")
            .get(prevAsmt.id) as { json: string } | undefined;
          if (!currentRow) {
            throw new HayzenRpcError(
              "NotFound",
              `Assessment ${prevAsmt.id} no longer exists to undo.`,
            );
          }
          const currentAsmt = JSON.parse(currentRow.json) as Assessment;
          const applied =
            change.field === "title"
              ? String(change.newValue ?? "").trim()
              : change.field === "notes"
                ? String(change.newValue ?? "")
                : change.newValue;
          if (
            assessmentFieldKey(
              change.field,
              (currentAsmt as Record<string, unknown>)[change.field],
            ) !== assessmentFieldKey(change.field, applied)
          ) {
            throw new HayzenRpcError(
              "Conflict",
              `${currentAsmt.title} changed after this was approved, so undoing it would overwrite the newer value.`,
            );
          }
          const restored: Assessment = { ...currentAsmt };
          if (change.field === "due") {
            if (prevAsmt.due === undefined) delete (restored as { due?: DueAt }).due;
            else restored.due = prevAsmt.due;
          } else if (change.field === "weight") {
            restored.weight = prevAsmt.weight;
          } else if (change.field === "score") {
            restored.score = prevAsmt.score;
            restored.state = prevAsmt.state;
          } else if (change.field === "title") {
            restored.title = prevAsmt.title;
          } else if (change.field === "state") {
            restored.state = prevAsmt.state;
          } else if (change.field === "notes") {
            if (prevAsmt.notes === undefined) delete (restored as { notes?: string }).notes;
            else restored.notes = prevAsmt.notes;
          }
          if (change.sourceIds.length > 0) {
            const prevSources = new Set(prevAsmt.sourceIds);
            const addedByChange = new Set(change.sourceIds.filter((sid) => !prevSources.has(sid)));
            if (addedByChange.size > 0) {
              restored.sourceIds = currentAsmt.sourceIds.filter((sid) => !addedByChange.has(sid));
            }
          }
          restoredFrom = prevAsmt;
          const upd = this.activeDb
            .prepare("UPDATE assessments SET json = ? WHERE id = ?")
            .run(JSON.stringify(restored), restored.id);
          if (Number(upd.changes) === 0) {
            throw new HayzenRpcError(
              "NotFound",
              `Assessment ${prevAsmt.id} no longer exists to undo.`,
            );
          }
        }
      }

      const now = new Date().toISOString();
      const undoReceipt: Receipt = {
        id: `rcpt_${randomUUID().slice(0, 12)}` as ReceiptId,
        changeId: change.id,
        action: "undo",
        previousSnapshot: restoredFrom,
        appliedAt: now,
      };
      const updated: Change = {
        ...change,
        status: reopenPending ? "pending" : "undone",
        receiptId: undoReceipt.id,
        ...(reopenPending ? {} : { resolvedAt: now }),
      };
      if (reopenPending) {
        delete (updated as { resolvedAt?: string }).resolvedAt;
      }

      this.activeDb
        .prepare("INSERT INTO receipts (id, change_id, applied_at, json) VALUES (?, ?, ?, ?)")
        .run(
          undoReceipt.id,
          undoReceipt.changeId,
          undoReceipt.appliedAt,
          JSON.stringify(undoReceipt),
        );
      this.activeDb
        .prepare("UPDATE changes SET status = ?, json = ? WHERE id = ?")
        .run(updated.status, JSON.stringify(updated), updated.id);

      const revision = this.bumpRevision();
      this.activeDb.exec("COMMIT;");
      return { change: updated, receipt: undoReceipt, revision };
    } catch (err) {
      this.activeDb.exec("ROLLBACK;");
      throw err;
    }
  }

  getConnection(): Connection {
    const settings = this.getSettings();
    const row = this.activeDb
      .prepare("SELECT json FROM connections WHERE provider = 'brightspace'")
      .get() as { json: string } | undefined;
    if (row) return JSON.parse(row.json) as Connection;
    return {
      provider: "brightspace",
      universityId: settings.universityId,
      state: "disconnected",
      courseCount: 0,
    };
  }

  saveConnection(connection: Connection): { connection: Connection; revision: number } {
    return this.runTx(() => {
      this.stmt(
        this.activeDb,
        "INSERT INTO connections (provider, json) VALUES (?, ?) ON CONFLICT(provider) DO UPDATE SET json = excluded.json",
      ).run(connection.provider, JSON.stringify(connection));
      return { connection, revision: this.bumpRevision() };
    });
  }

  applyBrightspaceSync(payload: {
    universityId: UniversityId;
    /** Which LMS wrote these rows: "bs" Brightspace (default) or "gc" Google Classroom. Pruning only touches that LMS's rows. */
    idPrefix?: "bs" | "gc" | undefined;
    lmsDriver?: "canvas_lms" | "moodle_lms";
    courses: ReadonlyArray<Course>;
    assessments: ReadonlyArray<Assessment>;
    announcements?: ReadonlyArray<Announcement> | undefined;
    sources: ReadonlyArray<Source>;
    materials?: ReadonlyArray<CourseMaterial> | undefined;
    proposedChanges: ReadonlyArray<ProposeChangeInput>;
    retiredAssessments?:
      | ReadonlyArray<{ readonly id: AssessmentId; readonly into: AssessmentId }>
      | undefined;
    syncedAt: string;
  }): { coursesSynced: number; changesProposed: number; revision: number } {
    const prefix = payload.idPrefix ?? "bs";
    return this.runRealDbTransaction(() => {
      // Google Classroom is an extra account next to the school LMS, not a term feed: it must never
      // trigger the semester rollover archive, and it prunes only its own `gc` rows.
      const isClassroom = prefix === "gc";
      const shouldPruneBrightspace = payload.lmsDriver === undefined && !isClassroom;
      const detectedTerm = shouldPruneBrightspace
        ? archiveBeforeBrightspaceSync(
            this.activeDb,
            payload.courses,
            payload.universityId,
            payload.syncedAt,
            this.getRevision(),
          )
        : incomingCourseTerm(payload.courses);
      const existingCourses = new Map(this.readAllJson<Course>("courses").map((c) => [c.id, c]));

      // Prune stale Brightspace-synced courses (old terms, clubs, previous retake attempts)
      // when a non-empty current-term course set arrives from Brightspace.
      if (payload.courses.length > 0 && (isClassroom || (shouldPruneBrightspace && detectedTerm))) {
        const keepIds = new Set<string>(payload.courses.map((c) => c.id));
        const delCourse = this.activeDb.prepare("DELETE FROM courses WHERE id = ?");
        const delCourseAsmts = this.activeDb.prepare(
          `DELETE FROM assessments WHERE course_id = ? AND id LIKE 'asmt_${prefix}_%'`,
        );
        const delCourseMatsFts = this.stmt(
          this.activeDb,
          "DELETE FROM material_chunks_fts WHERE rowid IN (SELECT mp.rowid FROM material_pages mp JOIN materials m ON m.id = mp.material_id WHERE m.course_id = ? AND m.id LIKE 'mat_bs_%')",
        );
        const delCourseMats = this.activeDb.prepare(
          `DELETE FROM materials WHERE course_id = ? AND id LIKE 'mat_${prefix}_%'`,
        );
        const delCourseSources = this.activeDb.prepare(
          `DELETE FROM sources WHERE course_id = ? AND id LIKE 'src_${prefix}_%'`,
        );
        const delCourseAnnouncements = this.activeDb.prepare(
          `DELETE FROM announcements WHERE course_id = ? AND id LIKE 'ann_${prefix}_%'`,
        );
        for (const [id] of existingCourses) {
          if (id.startsWith(`course_${prefix}_`) && !keepIds.has(id)) {
            delCourseAsmts.run(id);
            delCourseMatsFts.run(id);
            delCourseMats.run(id);
            delCourseSources.run(id);
            delCourseAnnouncements.run(id);
            delCourse.run(id);
          }
        }
      }

      const insCourse = this.activeDb.prepare(
        "INSERT INTO courses (id, json) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET json = excluded.json",
      );
      for (const c of payload.courses) {
        const prev = existingCourses.get(c.id);
        // The student's own edits (name, colour, instructor) outlive a resync; the LMS fills blanks.
        const merged: Course = {
          ...c,
          ...(prev ? { name: prev.name, color: prev.color } : {}),
          ...(prev?.syllabus ? { syllabus: prev.syllabus } : {}),
          ...(!c.grading && prev?.grading ? { grading: prev.grading } : {}),
          ...(prev?.instructor ? { instructor: prev.instructor } : {}),
          ...(prev?.email ? { email: prev.email } : {}),
        };
        insCourse.run(merged.id, JSON.stringify(merged));
      }

      const insAsmt = this.activeDb.prepare(
        "INSERT INTO assessments (id, course_id, json) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET json = excluded.json",
      );
      const prevAssessments = new Map(
        this.readAllJson<Assessment>("assessments").map((a) => [a.id, a]),
      );
      // An item folded into another passes the student's notes, score and tasks to the survivor.
      const retiredInto = new Map<string, Assessment[]>();
      const delAsmt = this.activeDb.prepare(
        "DELETE FROM assessments WHERE id = ? AND id LIKE 'asmt_bs_%'",
      );
      for (const { id, into } of payload.retiredAssessments ?? []) {
        const prev = prevAssessments.get(id);
        if (!prev) continue;
        retiredInto.set(into, [...(retiredInto.get(into) ?? []), prev]);
        delAsmt.run(id);
        prevAssessments.delete(id);
      }
      if (payload.retiredAssessments && payload.retiredAssessments.length > 0) {
        const into = new Map(payload.retiredAssessments.map((r) => [r.id as string, r.into]));
        const updTask = this.activeDb.prepare("UPDATE tasks SET json = ? WHERE id = ?");
        for (const task of this.readAllJson<Task>("tasks")) {
          const target = task.assessmentId ? into.get(task.assessmentId) : undefined;
          if (target) updTask.run(JSON.stringify({ ...task, assessmentId: target }), task.id);
        }
        const updChange = this.activeDb.prepare("UPDATE changes SET json = ? WHERE id = ?");
        const pending = this.activeDb
          .prepare("SELECT json FROM changes WHERE status = 'pending'")
          .all() as Array<{ json: string }>;
        for (const row of pending) {
          const change = JSON.parse(row.json) as Change;
          const target = change.entityType === "assessment" ? into.get(change.entityId) : undefined;
          if (target) updChange.run(JSON.stringify({ ...change, entityId: target }), change.id);
        }
      }
      for (const fresh of payload.assessments) {
        const own = prevAssessments.get(fresh.id);
        const retired = retiredInto.get(fresh.id) ?? [];
        const base = own ?? retired[0];
        const earlier = [own, ...retired].filter((x): x is Assessment => x !== undefined);
        const notes = [
          ...new Set(earlier.map((x) => x.notes?.trim()).filter((n): n is string => Boolean(n))),
        ]
          .join("\n\n")
          .slice(0, 4000);
        const prev: Assessment | undefined = base && {
          ...base,
          score: earlier.find((x) => x.score !== null)?.score ?? null,
          weight: earlier.find((x) => x.weight !== null)?.weight ?? null,
          ...(earlier.some((x) => x.state === "excused") ? { state: "excused" as const } : {}),
          ...(notes ? { notes } : {}),
        };
        const a = mergeSyncedAssessment(prev, fresh);
        insAsmt.run(a.id, a.courseId, JSON.stringify(a));
      }

      const insSrc = this.activeDb.prepare(
        "INSERT INTO sources (id, course_id, content_hash, json) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET content_hash = excluded.content_hash, json = excluded.json",
      );
      for (const s of payload.sources) {
        insSrc.run(s.id, s.courseId ?? null, s.contentHash ?? null, JSON.stringify(s));
      }

      if (payload.announcements !== undefined) {
        const dismissedByExt = new Set(
          (
            this.activeDb
              .prepare("SELECT external_id FROM announcements WHERE dismissed = 1")
              .all() as Array<{ external_id: string }>
          ).map((r) => r.external_id),
        );
        const delSyncedCourseAnns = this.activeDb.prepare(
          `DELETE FROM announcements WHERE course_id = ? AND id LIKE 'ann_${prefix}_%'`,
        );
        for (const c of payload.courses) {
          delSyncedCourseAnns.run(c.id);
        }
        const insAnn = this.activeDb.prepare(`
          INSERT INTO announcements (id, course_id, external_id, posted_at, dismissed, json)
          VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT(external_id) DO UPDATE SET
            id = excluded.id,
            course_id = excluded.course_id,
            posted_at = excluded.posted_at,
            dismissed = CASE WHEN announcements.dismissed = 1 THEN 1 ELSE excluded.dismissed END,
            json = excluded.json
        `);
        for (const rawAnn of payload.announcements) {
          const wasDismissed = rawAnn.dismissed === true || dismissedByExt.has(rawAnn.externalId);
          const ann: Announcement = wasDismissed ? { ...rawAnn, dismissed: true } : rawAnn;
          insAnn.run(
            ann.id,
            ann.courseId,
            ann.externalId,
            ann.postedAt,
            wasDismissed ? 1 : 0,
            JSON.stringify(ann),
          );
        }
      }

      if (payload.materials && payload.materials.length > 0) {
        const getMat = this.stmt(this.activeDb, "SELECT json FROM materials WHERE id = ?");
        const delMatFts = this.stmt(
          this.activeDb,
          "DELETE FROM material_chunks_fts WHERE rowid IN (SELECT rowid FROM material_pages WHERE material_id = ?)",
        );
        const delMatPages = this.stmt(
          this.activeDb,
          "DELETE FROM material_pages WHERE material_id = ?",
        );
        const insMat = this.stmt(
          this.activeDb,
          `INSERT INTO materials (id, course_id, sha256, updated_at, json)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             course_id = excluded.course_id,
             sha256 = excluded.sha256,
             updated_at = excluded.updated_at,
             json = excluded.json`,
        );
        for (const mat of payload.materials) {
          const prevRow = getMat.get(mat.id) as { json: string } | undefined;
          const existing = prevRow ? (JSON.parse(prevRow.json) as CourseMaterial) : null;
          const changed =
            mat.remoteModifiedAt && mat.remoteModifiedAt !== existing?.remoteModifiedAt;
          const rawHtml = existing?.mimeType === "text/html" && !existing.htmlIndexed;
          if (
            existing &&
            (existing.downloadState === "indexed" || existing.downloadState === "cached") &&
            !changed &&
            !rawHtml
          ) {
            const nextCourseId = mat.courseId ?? existing.courseId;
            if (
              nextCourseId === existing.courseId &&
              mat.modulePath === existing.modulePath &&
              mat.title === existing.title
            ) {
              continue;
            }
            // Preserve already-downloaded/indexed local copy while updating metadata
            const updated: CourseMaterial = {
              ...existing,
              courseId: nextCourseId,
              modulePath: mat.modulePath,
              title: mat.title,
            };
            insMat.run(
              updated.id,
              updated.courseId ?? null,
              updated.sha256 ?? null,
              updated.updatedAt,
              JSON.stringify(updated),
            );
          } else {
            if (existing?.downloadState === "indexed" || existing?.downloadState === "cached") {
              delMatFts.run(mat.id);
              delMatPages.run(mat.id);
            }
            insMat.run(
              mat.id,
              mat.courseId ?? null,
              mat.sha256 ?? null,
              mat.updatedAt,
              JSON.stringify(mat),
            );
          }
        }
      }

      const insChg = this.activeDb.prepare(
        "INSERT INTO changes (id, status, created_at, json) VALUES (?, ?, ?, ?)",
      );
      // The stored value stays put until the student approves, so every later sync sees the same
      // difference. Propose it once: skip it while it is pending, and after it was dismissed or undone.
      const proposalKey = (entityId: string, field: string, newValue: unknown) =>
        `${entityId}|${field}|${JSON.stringify(newValue ?? null)}`;
      const alreadyProposed = new Set(
        (
          this.activeDb
            .prepare("SELECT json FROM changes WHERE status IN ('pending', 'dismissed', 'undone')")
            .all() as Array<{ json: string }>
        ).map((r) => {
          const c = JSON.parse(r.json) as Change;
          return proposalKey(c.entityId, c.field, c.newValue);
        }),
      );
      let changesProposed = 0;
      for (const p of payload.proposedChanges) {
        const key = proposalKey(p.entityId, p.field, p.newValue);
        if (alreadyProposed.has(key)) continue;
        alreadyProposed.add(key);
        changesProposed += 1;
        const chg: Change = {
          id: `chg_${randomUUID().slice(0, 12)}` as ChangeId,
          ...(p.courseId !== undefined ? { courseId: p.courseId } : {}),
          entityType: p.entityType,
          entityId: p.entityId,
          entityTitle: p.entityTitle,
          field: p.field,
          oldValue: p.oldValue,
          newValue: p.newValue,
          oldDisplay: p.oldDisplay,
          newDisplay: p.newDisplay,
          reason: p.reason,
          proposedBy: p.proposedBy,
          sourceIds: [...p.sourceIds],
          status: "pending",
          createdAt: payload.syncedAt,
        };
        insChg.run(chg.id, chg.status, chg.createdAt, JSON.stringify(chg));
      }

      this.setMeta(this.activeDb, "last_synced_at", payload.syncedAt);
      if (isClassroom) {
        // The school LMS knows the real term ("Fall 2026"); Classroom only fills the label when nothing better is there.
        const currentTerm = this.getMeta(this.activeDb, "term_label");
        if (!currentTerm || currentTerm === "Current Semester") {
          this.setMeta(this.activeDb, "term_label", detectedTerm ?? "Current Semester");
        }
      } else if (detectedTerm) this.setMeta(this.activeDb, "term_label", detectedTerm);

      const conn: Connection = {
        provider: prefix === "gc" ? "google_classroom" : "brightspace",
        universityId: payload.universityId,
        state: "connected",
        lastSuccessAt: payload.syncedAt,
        lastAttemptAt: payload.syncedAt,
        courseCount: payload.courses.length,
      };
      this.activeDb
        .prepare(
          "INSERT INTO connections (provider, json) VALUES (?, ?) ON CONFLICT(provider) DO UPDATE SET json = excluded.json",
        )
        .run(conn.provider, JSON.stringify(conn));

      const revision = this.bumpRevision();
      return {
        coursesSynced: payload.courses.length,
        changesProposed,
        revision,
      };
    });
  }

  applySisSync(payload: {
    universityId: UniversityId;
    meetings: ReadonlyArray<ClassMeeting>;
    exams: ReadonlyArray<ExamEvent>;
    transcript: ReadonlyArray<TranscriptCourse>;
    holds: ReadonlyArray<StudentHold>;
    holdsSynced?: boolean | undefined;
    profile?: StudentProfile | undefined;
    sources: ReadonlyArray<Source>;
    termLabel?: string | undefined;
    syncedAt: string;
  }): {
    meetingsSynced: number;
    examsSynced: number;
    transcriptCoursesSynced: number;
    revision: number;
  } {
    return this.runRealDbTransaction(() => {
      const sisTerm = archiveBeforeSisSync(this.activeDb, {
        termLabel: payload.termLabel,
        meetingsCount: payload.meetings.length,
        examsCount: payload.exams.length,
        universityId: payload.universityId,
        syncedAt: payload.syncedAt,
        revision: this.getRevision(),
      });
      if (payload.meetings.length > 0) {
        this.activeDb.exec("DELETE FROM meetings;");
        const insMtg = this.activeDb.prepare(
          "INSERT INTO meetings (id, course_id, json) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET course_id = excluded.course_id, json = excluded.json",
        );
        for (const m of payload.meetings) insMtg.run(m.id, m.courseId, JSON.stringify(m));

        // Backfill missing course instructors from synced Banner meetings (preferring Lecture instructors).
        const normCode = (s: string) => s.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
        const instrByCourseId = new Map<string, { instructor: string; isLecture: boolean }>();
        const instrByCode = new Map<string, { instructor: string; isLecture: boolean }>();
        for (const m of payload.meetings) {
          const instr = m.instructor?.trim();
          if (!instr) continue;
          const isLecture = m.kind === "Lecture";
          const prevId = instrByCourseId.get(m.courseId);
          if (!prevId || (isLecture && !prevId.isLecture)) {
            instrByCourseId.set(m.courseId, { instructor: instr, isLecture });
          }
          if (m.courseCode) {
            const key = normCode(m.courseCode);
            const prevCode = instrByCode.get(key);
            if (!prevCode || (isLecture && !prevCode.isLecture)) {
              instrByCode.set(key, { instructor: instr, isLecture });
            }
          }
        }
        const updCourse = this.activeDb.prepare("UPDATE courses SET json = ? WHERE id = ?");
        for (const course of this.readAllJson<Course>("courses")) {
          const matched =
            instrByCourseId.get(course.id)?.instructor ??
            instrByCode.get(normCode(course.code))?.instructor;
          if (matched && course.instructor !== matched) {
            updCourse.run(JSON.stringify({ ...course, instructor: matched }), course.id);
          }
        }
      }

      if (payload.exams.length > 0) {
        const moves = this.readAllJson<ExamEvent>("exams").filter((e) => e.deferral);
        this.activeDb.exec("DELETE FROM exams;");
        const insExam = this.activeDb.prepare(
          "INSERT INTO exams (id, date, json) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET date = excluded.date, json = excluded.json",
        );
        for (const official of payload.exams) {
          const move = moves.find(
            (e) => e.id === official.id && e.deferral?.originalDate === official.date,
          );
          const ex =
            move &&
            !payload.exams.some(
              (e) =>
                e.courseCode === move.courseCode &&
                e.termCode === move.termCode &&
                e.examType === "Deferred",
            )
              ? move
              : official;
          insExam.run(ex.id, ex.date, JSON.stringify(ex));
        }
      }

      if (payload.transcript.length > 0) {
        const insTr = this.activeDb.prepare(
          "INSERT INTO transcript (id, term_code, json) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET term_code = excluded.term_code, json = excluded.json",
        );
        for (const tr of payload.transcript) {
          const key = `${tr.termCode}_${tr.courseCode.replace(/\s+/g, "")}_${tr.section ?? ""}`;
          insTr.run(key, tr.termCode, JSON.stringify(tr));
        }
      }

      if (payload.holdsSynced !== false) {
        this.activeDb.exec("DELETE FROM holds;");
        const insHold = this.activeDb.prepare("INSERT INTO holds (id, json) VALUES (?, ?)");
        for (const h of payload.holds) insHold.run(h.id, JSON.stringify(h));
      }

      if (payload.profile) {
        this.setMeta(this.activeDb, "student_profile_json", JSON.stringify(payload.profile));
      }
      if (sisTerm) {
        this.setMeta(this.activeDb, "term_label", sisTerm);
      }

      const insSrc = this.activeDb.prepare(
        "INSERT INTO sources (id, course_id, content_hash, json) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET content_hash = excluded.content_hash, json = excluded.json",
      );
      for (const s of payload.sources) {
        insSrc.run(s.id, s.courseId ?? null, s.contentHash ?? null, JSON.stringify(s));
      }

      this.setMeta(this.activeDb, "last_synced_at", payload.syncedAt);
      const conn: Connection = {
        provider: "banner_sis",
        universityId: payload.universityId,
        state: "connected",
        lastSuccessAt: payload.syncedAt,
        lastAttemptAt: payload.syncedAt,
        courseCount: new Set(payload.meetings.map((m) => m.courseCode ?? m.courseId)).size,
      };
      this.activeDb
        .prepare(
          "INSERT INTO connections (provider, json) VALUES (?, ?) ON CONFLICT(provider) DO UPDATE SET json = excluded.json",
        )
        .run(conn.provider, JSON.stringify(conn));

      const revision = this.bumpRevision();
      return {
        meetingsSynced: payload.meetings.length,
        examsSynced: payload.exams.length,
        transcriptCoursesSynced: payload.transcript.length,
        revision,
      };
    });
  }

  applyAuditSync(payload: {
    universityId: UniversityId;
    degreeAudit: DegreeAuditSummary;
    sources: ReadonlyArray<Source>;
    syncedAt: string;
  }): { revision: number } {
    return this.runRealDbTransaction(() => {
      this.setMeta(this.activeDb, "degree_audit_json", JSON.stringify(payload.degreeAudit));
      const insSrc = this.activeDb.prepare(
        "INSERT INTO sources (id, course_id, content_hash, json) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET content_hash = excluded.content_hash, json = excluded.json",
      );
      for (const s of payload.sources) {
        insSrc.run(s.id, s.courseId ?? null, s.contentHash ?? null, JSON.stringify(s));
      }
      const conn: Connection = {
        provider: "uachieve_audit",
        universityId: payload.universityId,
        state: "connected",
        lastSuccessAt: payload.syncedAt,
        lastAttemptAt: payload.syncedAt,
        courseCount: payload.degreeAudit.requirements.length,
      };
      this.activeDb
        .prepare(
          "INSERT INTO connections (provider, json) VALUES (?, ?) ON CONFLICT(provider) DO UPDATE SET json = excluded.json",
        )
        .run(conn.provider, JSON.stringify(conn));
      const revision = this.bumpRevision();
      return { revision };
    });
  }

  loadDemo(): SemesterView {
    this.switchOrigin("demo");
    this.seedSemester(this.activeDb, createDemoSemester());
    return this.getSemester();
  }

  clearDemo(): SemesterView {
    this.switchOrigin("real");
    // Delete demo.db safely without ever touching hayzen.db
    for (const suffix of ["", "-wal", "-shm"]) {
      const p = join(this.dataDir, `demo.db${suffix}`);
      if (existsSync(p)) rmSync(p, { force: true });
    }
    this.bumpRevision();
    return this.getSemester();
  }

  getSettings(): AppSettings {
    if (this.cachedSettings) return this.cachedSettings;
    const raw = this.getMeta(this.configDb, "settings_json");
    const parsed = raw ? AppSettingsSchema.parse(JSON.parse(raw)) : AppSettingsSchema.parse({});
    this.cachedSettings = parsed;
    return parsed;
  }

  updateSettings(patch: AppSettingsPatch): AppSettings {
    const current = this.getSettings();
    const defined: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(patch)) {
      if (v !== undefined) defined[k] = v;
    }
    const next = AppSettingsSchema.parse({ ...current, ...defined });
    this.setMeta(this.configDb, "settings_json", JSON.stringify(next));
    this.cachedSettings = next;
    this.cachedSemester = null;
    return next;
  }

  wipeAll(): void {
    this.lectureAudioGeneration = randomUUID();
    this.cachedSettings = null;
    this.cachedSemester = null;
    this.cachedRevision = null;
    this.stmtCache.delete(this.activeDb);
    this.activeDb.close();
    for (const base of ["demo.db", "hayzen.db"]) {
      for (const suffix of ["", "-wal", "-shm"]) {
        const p = join(this.dataDir, `${base}${suffix}`);
        if (existsSync(p)) rmSync(p, { force: true });
      }
    }
    const blobsDir = join(this.dataDir, "blobs");
    if (existsSync(blobsDir)) {
      rmSync(blobsDir, { recursive: true, force: true });
    }
    this.configDb
      .prepare(
        "DELETE FROM meta WHERE key IN ('provider_meta_json', 'settings_json', 'offline_workspace_generation')",
      )
      .run();
    this.origin = "real";
    this.setMeta(this.configDb, "active_origin", "real");
    this.activeDb = this.openOriginDb("real");
    this.bumpRevision();
  }

  listProviderMeta(): ProviderMetaRow[] {
    const raw = this.getMeta(this.configDb, "provider_meta_json");
    if (!raw) return [];
    return JSON.parse(raw) as ProviderMetaRow[];
  }

  getProviderMeta(id: AiProviderId): ProviderMetaRow | null {
    return this.listProviderMeta().find((p) => p.id === id) ?? null;
  }

  saveProviderMeta(
    id: AiProviderId,
    meta: {
      enabled: boolean;
      isDefault: boolean;
      model: string;
      baseUrl?: string | undefined;
      accountEmail?: string | undefined;
    },
  ): void {
    const list = this.listProviderMeta();
    const next: ProviderMetaRow[] = list
      .filter((p) => p.id !== id)
      .map((p) => (meta.isDefault ? { ...p, isDefault: false } : p));
    next.push({
      id,
      enabled: meta.enabled,
      isDefault: meta.isDefault,
      model: meta.model,
      ...(meta.baseUrl !== undefined ? { baseUrl: meta.baseUrl } : {}),
      ...(meta.accountEmail !== undefined ? { accountEmail: meta.accountEmail } : {}),
    });
    this.setMeta(this.configDb, "provider_meta_json", JSON.stringify(next));
  }

  listThreads(): ChatThread[] {
    const rows = this.activeDb
      .prepare(
        `SELECT t.id, t.title, t.created_at, t.updated_at, t.pinned_at, COUNT(m.id) AS message_count
         FROM chat_threads t
         LEFT JOIN chat_messages m ON m.thread_id = t.id
         GROUP BY t.id
         ORDER BY (t.pinned_at IS NOT NULL) DESC, t.pinned_at DESC, t.updated_at DESC`,
      )
      .all() as {
      id: string;
      title: string;
      created_at: string;
      updated_at: string;
      pinned_at: string | null;
      message_count: number;
    }[];
    return rows.map((r) => ({
      id: r.id as ThreadId,
      title: r.title,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      pinnedAt: r.pinned_at ?? null,
      messageCount: Number(r.message_count),
    }));
  }

  getThread(threadId: ThreadId): ChatThreadDetail | null {
    const t = this.activeDb
      .prepare("SELECT id, title, created_at, updated_at, pinned_at FROM chat_threads WHERE id = ?")
      .get(threadId) as
      | {
          id: string;
          title: string;
          created_at: string;
          updated_at: string;
          pinned_at: string | null;
        }
      | undefined;
    if (!t) return null;
    const msgRows = this.activeDb
      .prepare(
        "SELECT json FROM chat_messages WHERE thread_id = ? ORDER BY created_at ASC, rowid ASC",
      )
      .all(threadId) as { json: string }[];
    const messages = msgRows.map((r) => JSON.parse(r.json) as ChatMessage);
    return {
      id: t.id as ThreadId,
      title: t.title,
      createdAt: t.created_at,
      updatedAt: t.updated_at,
      pinnedAt: t.pinned_at ?? null,
      messageCount: messages.length,
      messages,
    };
  }

  createThread(title: string): ChatThread {
    const now = new Date().toISOString();
    const id = `thr_${randomUUID().slice(0, 12)}` as ThreadId;
    const cleanTitle = title.trim().slice(0, 80) || "New conversation";
    this.activeDb
      .prepare("INSERT INTO chat_threads (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)")
      .run(id, cleanTitle, now, now);
    return {
      id,
      title: cleanTitle,
      createdAt: now,
      updatedAt: now,
      pinnedAt: null,
      messageCount: 0,
    };
  }

  private getThreadSummary(threadId: ThreadId): ChatThread | null {
    const r = this.stmt(
      this.activeDb,
      `SELECT t.id, t.title, t.created_at, t.updated_at, t.pinned_at,
              (SELECT COUNT(*) FROM chat_messages m WHERE m.thread_id = t.id) AS message_count
       FROM chat_threads t
       WHERE t.id = ?`,
    ).get(threadId) as
      | {
          id: string;
          title: string;
          created_at: string;
          updated_at: string;
          pinned_at: string | null;
          message_count: number;
        }
      | undefined;
    if (!r) return null;
    return {
      id: r.id as ThreadId,
      title: r.title,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      pinnedAt: r.pinned_at ?? null,
      messageCount: Number(r.message_count),
    };
  }

  renameThread(threadId: ThreadId, title: string): ChatThread {
    const clean = title.trim().slice(0, 80);
    if (!clean) throw new HayzenRpcError("Invalid", "A thread needs a title.");
    const res = this.stmt(this.activeDb, "UPDATE chat_threads SET title = ? WHERE id = ?").run(
      clean,
      threadId,
    );
    if (Number(res.changes) === 0)
      throw new HayzenRpcError("NotFound", `Thread ${threadId} not found.`);
    const thread = this.getThreadSummary(threadId);
    if (!thread) throw new HayzenRpcError("NotFound", `Thread ${threadId} not found.`);
    return thread;
  }

  setThreadPinned(threadId: ThreadId, pinned: boolean): ChatThread {
    const pinnedAt = pinned ? new Date().toISOString() : null;
    const res = this.stmt(this.activeDb, "UPDATE chat_threads SET pinned_at = ? WHERE id = ?").run(
      pinnedAt,
      threadId,
    );
    if (Number(res.changes) === 0)
      throw new HayzenRpcError("NotFound", `Thread ${threadId} not found.`);
    const thread = this.getThreadSummary(threadId);
    if (!thread) throw new HayzenRpcError("NotFound", `Thread ${threadId} not found.`);
    return thread;
  }

  deleteThread(threadId: ThreadId): boolean {
    const res = this.activeDb.prepare("DELETE FROM chat_threads WHERE id = ?").run(threadId);
    return Number(res.changes) > 0;
  }

  recordStudy(input: import("@hayzen/contracts").StudyRecord): ChatMessage {
    const row = this.activeDb
      .prepare("SELECT json FROM chat_messages WHERE id=? AND thread_id=?")
      .get(input.messageId, input.threadId) as { json: string } | undefined;
    if (!row) throw new HayzenRpcError("NotFound", "This lesson is no longer available.");
    const message = JSON.parse(row.json) as ChatMessage;
    const study = message.study && recordStudyAnswer(message.study, input, new Date());
    if (!study) throw new HayzenRpcError("Invalid", "Invalid study response.");
    message.study = study;
    this.activeDb
      .prepare("UPDATE chat_messages SET json=? WHERE id=? AND thread_id=?")
      .run(JSON.stringify(message), input.messageId, input.threadId);
    return message;
  }

  appendMessage(message: ChatMessage): ChatMessage {
    this.activeDb.exec("BEGIN IMMEDIATE;");
    try {
      this.activeDb
        .prepare("INSERT INTO chat_messages (id, thread_id, created_at, json) VALUES (?, ?, ?, ?)")
        .run(message.id, message.threadId, message.createdAt, JSON.stringify(message));
      this.activeDb
        .prepare("UPDATE chat_threads SET updated_at = ? WHERE id = ?")
        .run(message.createdAt, message.threadId);
      this.activeDb.exec("COMMIT;");
      return message;
    } catch (err) {
      this.activeDb.exec("ROLLBACK;");
      throw err;
    }
  }

  truncateThread(threadId: ThreadId, fromMessageId: MessageId): number {
    const target = this.activeDb
      .prepare("SELECT rowid AS rid, created_at FROM chat_messages WHERE id = ? AND thread_id = ?")
      .get(fromMessageId, threadId) as { rid: number; created_at: string } | undefined;
    if (!target)
      throw new HayzenRpcError("NotFound", "That message is no longer in this conversation.");
    // Same order getThread uses: created_at, then insertion order.
    const res = this.activeDb
      .prepare(
        "DELETE FROM chat_messages WHERE thread_id = ? AND (created_at > ? OR (created_at = ? AND rowid >= ?))",
      )
      .run(threadId, target.created_at, target.created_at, target.rid);
    return Number(res.changes);
  }

  listMaterials(courseId?: Parameters<typeof matOps.listMaterialsDb>[1]) {
    return matOps.listMaterialsDb(this.activeDb, courseId);
  }
  getMaterial(id: Parameters<typeof matOps.getMaterialDb>[1]) {
    return matOps.getMaterialDb(this.activeDb, id);
  }
  getMaterialBySha256(sha256: string, courseId?: CourseId) {
    return matOps.getMaterialBySha256Db(this.activeDb, sha256, courseId);
  }
  offlineWorkspaceGeneration(): string {
    const existing = this.getMeta(this.configDb, "offline_workspace_generation");
    if (existing) return existing;
    const value = randomUUID();
    this.setMeta(this.configDb, "offline_workspace_generation", value);
    return value;
  }
  offlineNotebookSnapshot(id: Parameters<typeof offlineNotebookSnapshot>[1]) {
    return offlineNotebookSnapshot(this.activeDb, id);
  }
  replayOfflineInk(input: Parameters<typeof replayOfflineInk>[2]) {
    return replayOfflineInk(this.activeDb, () => this.getRevision(), input);
  }
  upsertMaterial(
    material: Parameters<typeof matOps.upsertMaterialDb>[2],
    pages?: Parameters<typeof matOps.upsertMaterialDb>[3],
  ) {
    return matOps.upsertMaterialDb(this.activeDb, () => this.bumpRevision(), material, pages);
  }
  replacePdfIndex(
    origin: SemesterOrigin,
    id: MaterialId,
    sha256: string,
    version: number,
    pages: ReadonlyArray<import("@hayzen/core").ExtractedPageDraft>,
  ) {
    if (this.origin !== origin || !pages.length) return null;
    const current = this.getMaterial(id);
    if (
      !current ||
      current.sha256 !== sha256 ||
      (current.downloadState !== "indexed" && current.downloadState !== "cached") ||
      (current.pdfTextVersion ?? 0) >= version
    )
      return null;
    // Never reinsert a deleted material. Keep every field edited since the extraction began.
    return this.upsertMaterial(
      { ...current, downloadState: "indexed", pdfTextVersion: version, pageCount: pages.length },
      pages,
    ).revision;
  }
  snapshotNotebook(input: RpcParsedInput<"notebooks.pages.snapshot">) {
    const material = this.getMaterial(input.id);
    if (!material?.notebook || material.sourceKind !== "notebook")
      throw new HayzenRpcError("NotFound", "Notebook not found.");
    if ((material.notebook.pageRevision ?? 0) !== input.expectedRevision)
      throw new HayzenRpcError(
        "Conflict",
        "The notebook layout changed. Refresh before exporting.",
      );
    return {
      material,
      annotations: matOps.listAnnotationsDb(this.activeDb, { materialId: material.id }),
    };
  }
  editNotebookPage(input: Parameters<typeof matOps.editNotebookPageDb>[3]) {
    return matOps.editNotebookPageDb(
      this.activeDb,
      () => this.bumpRevision(),
      () => this.getRevision(),
      input,
    );
  }
  deleteMaterial(id: Parameters<typeof matOps.deleteMaterialDb>[3]) {
    if (this.origin === "real" && this.getMaterial(id))
      removeMaterialLectureAudio(this.dataDir, id);
    return matOps.deleteMaterialDb(
      this.activeDb,
      () => this.bumpRevision(),
      () => this.getRevision(),
      id,
    );
  }
  listFolders() {
    return matOps.listFoldersDb(this.activeDb);
  }
  upsertFolder(folder: Parameters<typeof matOps.upsertFolderDb>[2]) {
    return matOps.upsertFolderDb(this.activeDb, () => this.bumpRevision(), folder);
  }
  deleteFolder(id: Parameters<typeof matOps.deleteFolderDb>[3]) {
    return matOps.deleteFolderDb(
      this.activeDb,
      () => this.bumpRevision(),
      () => this.getRevision(),
      id,
    );
  }
  readMaterialPages(
    materialId: Parameters<typeof matOps.readMaterialPagesDb>[1],
    startPage?: number,
    endPage?: number,
  ) {
    return matOps.readMaterialPagesDb(this.activeDb, materialId, startPage, endPage);
  }
  listMaterialSearchPages(input: Parameters<typeof matOps.listMaterialSearchPagesDb>[1]) {
    return matOps.listMaterialSearchPagesDb(this.activeDb, input);
  }
  searchMaterials(input: Parameters<typeof matOps.searchMaterialsDb>[1]) {
    return matOps.searchMaterialsDb(this.activeDb, input);
  }
  listAnnotations(filter?: Parameters<typeof matOps.listAnnotationsDb>[1]) {
    return matOps.listAnnotationsDb(this.activeDb, filter);
  }
  upsertAnnotation(input: Parameters<typeof matOps.upsertAnnotationDb>[2]) {
    return matOps.upsertAnnotationDb(this.activeDb, () => this.getRevision(), input);
  }
  deleteAnnotation(id: Parameters<typeof matOps.deleteAnnotationDb>[2], deviceId?: string) {
    return matOps.deleteAnnotationDb(this.activeDb, () => this.getRevision(), id, deviceId);
  }
  listAnnotationOps(
    sinceSeq?: number,
    materialId?: Parameters<typeof matOps.listAnnotationOpsDb>[2],
  ) {
    return matOps.listAnnotationOpsDb(this.activeDb, sinceSeq, materialId);
  }
  listFlashcards(filter?: Parameters<typeof matOps.listFlashcardsDb>[1]) {
    return matOps.listFlashcardsDb(this.activeDb, filter);
  }
  createFlashcards(cards: Parameters<typeof matOps.createFlashcardsDb>[2]) {
    return matOps.createFlashcardsDb(this.activeDb, () => this.bumpRevision(), cards);
  }
  reviewFlashcard(
    id: Parameters<typeof matOps.reviewFlashcardDb>[2],
    rating: Parameters<typeof matOps.reviewFlashcardDb>[3],
  ) {
    return matOps.reviewFlashcardDb(this.activeDb, () => this.bumpRevision(), id, rating);
  }
  deleteFlashcard(id: Parameters<typeof matOps.deleteFlashcardDb>[3]) {
    return matOps.deleteFlashcardDb(
      this.activeDb,
      () => this.bumpRevision(),
      () => this.getRevision(),
      id,
    );
  }
  close(): void {
    try {
      this.activeDb.exec("PRAGMA incremental_vacuum;");
    } catch {
      // Ignore vacuum error on shutdown
    }
    this.activeDb.close();
    this.configDb.close();
  }
}
