import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { selectToday } from "@hayzen/core";
import { createDemoSemester } from "@hayzen/core/demo";
import type { AssessmentId, CourseId, CourseMaterial, MaterialId } from "@hayzen/contracts";
import { cleanupTempDirs, makeTempDir } from "../test-support.js";
import { SqliteEngine } from "./sqlite-engine.js";
import { createSqliteSemesterStore } from "../store/sqlite-store.js";
import { searchToolCatalog } from "../tools/exposure.js";
import { HAYZEN_TOOLS } from "../tools/registry.js";

afterEach(cleanupTempDirs);
const id = "course_bs_reused" as CourseId;
const assessmentId = "asmt_bs_reused" as AssessmentId;
const materialId = "mat_binder" as MaterialId;
const hash = "a".repeat(64);
const timestamp = "2027-01-03T10:00:00.000Z";
const synthetic = createDemoSemester();
function feed(term: string, title = term, courseId = id) {
  return {
    universityId: synthetic.universityId,
    courses: [{ ...synthetic.courses[0]!, id: courseId, code: "TEST 1000", name: title, term }],
    assessments: [
      {
        id: assessmentId,
        courseId,
        title,
        kind: "Assignment" as const,
        weight: 10,
        score: null,
        state: "upcoming" as const,
        due: { date: "2027-01-04", tz: "UTC", dateOnly: true },
        sourceIds: [],
      },
    ],
    proposedChanges: [],
    sources: [],
    syncedAt: timestamp,
  };
}
const notebook: CourseMaterial = {
  id: materialId,
  courseId: id,
  sourceKind: "local_import",
  title: "Practice sheet",
  fileName: "practice.txt",
  mimeType: "text/plain",
  byteSize: 18,
  pageCount: 1,
  modulePath: "",
  sha256: hash,
  downloadState: "indexed",
  createdAt: timestamp,
  updatedAt: timestamp,
};
describe("term archive", () => {
  it("separates retakes, study files, annotations, and deadlines without switching live data", () => {
    const dir = makeTempDir();
    let engine = new SqliteEngine(dir);
    try {
      engine.applyBrightspaceSync(feed("Fall 2026", "Old test"));
      engine.updateAssessment({ id: assessmentId, score: 83, notes: "keep my work" });
      engine.createTask({ title: "Fall deadline", assessmentId });
      engine.createTask({ title: "Personal reminder" });
      const chat = engine.createThread("Long-running study chat");
      engine.upsertMaterial(notebook, [{ pageNumber: 1, textContent: "Original worksheet" }]);
      engine.upsertAnnotation({ materialId, pageNumber: 1, kind: "highlight", quote: "Original" });
      engine.createFlashcards([{ materialId, front: "Fall-only question", back: "Fall answer" }]);
      // An unfiled personal item is not owned by the departing term.
      const { courseId: _course, sha256: _hash, ...unfiled } = notebook;
      const personalId = "mat_personal" as MaterialId;
      engine.upsertMaterial({ ...unfiled, id: personalId });
      engine.applyBrightspaceSync(feed("Winter 2027", "New test"));
      const terms = engine.listArchivedTerms();
      expect(terms.map((t) => t.label)).toEqual(["Fall 2026"]);
      const termId = terms[0]!.id;
      expect(engine.getArchivedSemester(termId).assessments).toMatchObject([
        { id: assessmentId, score: 83, notes: "keep my work", title: "Old test" },
      ]);
      expect(engine.getArchivedSemester(termId).tasks.map((t) => t.title)).toEqual([
        "Fall deadline",
      ]);
      expect(engine.searchMaterials({ query: "Original worksheet" })).toEqual([]);
      expect(engine.getArchivedStudy(termId).materials.map((m) => m.id)).toEqual([materialId]);
      expect(engine.getArchivedPage({ termId, materialId, pageNumber: 1 })).toMatchObject({
        text: "Original worksheet",
        annotations: [{ quote: "Original" }],
      });
      expect(engine.getArchivedStudy(termId).flashcards.map((c) => c.front)).toEqual([
        "Fall-only question",
      ]);
      expect(engine.listFlashcards()).toEqual([]);
      expect(engine.archivedBlobReference(hash)?.id).toBe(materialId);
      expect(engine.getMaterialBySha256(hash)).toBeNull();
      expect(engine.listMaterials().map((m) => m.id)).toEqual([personalId]);
      expect(engine.listThreads().map((t) => t.id)).toContain(chat.id);
      const current = engine.getSemester();
      expect(current.termLabel).toBe("Winter 2027");
      expect(current.assessments).toMatchObject([{ title: "New test", score: null }]);
      const today = selectToday(current, new Date(timestamp), "UTC");
      expect(today.openTasks.map((t) => t.title)).toEqual(["Personal reminder"]);
      expect(today.urgentAssessments.map((x) => x.assessment.title)).toEqual(["New test"]);
      engine.applyBrightspaceSync(feed("Winter 2027", "New test"));
      engine.close();
      engine = new SqliteEngine(dir);
      expect(engine.listArchivedTerms()).toHaveLength(1);
      expect(engine.getArchivedSemester(termId).courses[0]!.name).toBe("Old test");
      expect(engine.getSemester().courses[0]!.name).toBe("New test");
      expect(() => engine.applyBrightspaceSync(feed("Fall 2026", "Late response"))).toThrow(
        /older data/i,
      );
      expect(engine.getSemester().courses[0]!.name).toBe("New test");
    } finally {
      engine.close();
    }
  });
  it("leaves the old semester untouched when an incoming transaction fails after archiving", () => {
    const dir = makeTempDir();
    const engine = new SqliteEngine(dir);
    try {
      engine.applyBrightspaceSync(feed("Fall 2026"));
      const db = new DatabaseSync(join(dir, "hayzen.db"));
      try {
        db.exec(
          "CREATE TRIGGER reject_fixture BEFORE INSERT ON courses BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END;",
        );
      } finally {
        db.close();
      }
      expect(() => engine.applyBrightspaceSync(feed("Winter 2027"))).toThrow("synthetic failure");
      expect(engine.listArchivedTerms()).toEqual([]);
      expect(engine.getSemester().courses.map((c) => c.term)).toEqual(["Fall 2026"]);
    } finally {
      engine.close();
    }
  });
  it("migrates an existing v7 workspace without moving or reseeding live records", () => {
    const dir = makeTempDir();
    let engine = new SqliteEngine(dir);
    engine.applyBrightspaceSync(feed("Fall 2026"));
    engine.close();
    const db = new DatabaseSync(join(dir, "hayzen.db"));
    try {
      db.exec(
        "DROP TABLE term_archive_pages; DROP TABLE term_archive_rows; DROP TABLE archived_terms; PRAGMA user_version = 7;",
      );
    } finally {
      db.close();
    }
    engine = new SqliteEngine(dir);
    try {
      expect(engine.listArchivedTerms()).toEqual([]);
      expect(engine.getSemester().assessments[0]?.id).toBe(assessmentId);
      engine.applyBrightspaceSync(feed("Winter 2027"));
      expect(engine.getArchivedSemester(engine.listArchivedTerms()[0]!.id).courses[0]?.id).toBe(id);
    } finally {
      engine.close();
    }
  });
  it("ignores empty enrollment and transcript-only SIS feeds and rejects uncertain term changes", () => {
    const engine = new SqliteEngine(makeTempDir());
    try {
      engine.applyBrightspaceSync(feed("Fall 2026"));
      engine.applyBrightspaceSync({ ...feed("Winter 2027"), courses: [], assessments: [] });
      engine.applySisSync({
        universityId: synthetic.universityId,
        meetings: [],
        exams: [],
        transcript: [],
        holds: [],
        sources: [],
        termLabel: "Winter 2027",
        syncedAt: timestamp,
      });
      const mixed = feed("Winter 2027");
      expect(() =>
        engine.applyBrightspaceSync({
          ...mixed,
          courses: [
            ...mixed.courses,
            ...feed("Fall 2026", "Fall", "course_bs_other" as CourseId).courses,
          ],
        }),
      ).toThrow(/multiple terms/i);
      expect(engine.listArchivedTerms()).toEqual([]);
      expect(engine.getSemester().termLabel).toBe("Fall 2026");
    } finally {
      engine.close();
    }
  });
  it("handles a SIS timetable arriving before the LMS and leaves one archive across both syncs", () => {
    const engine = new SqliteEngine(makeTempDir());
    try {
      engine.applyBrightspaceSync(feed("Fall 2026"));
      const sis = (termLabel: string) => ({
        universityId: synthetic.universityId,
        meetings: [{ ...synthetic.meetings[0]!, courseId: id }],
        exams: [],
        transcript: [],
        holds: [],
        sources: [],
        termLabel,
        syncedAt: timestamp,
      });
      engine.applySisSync(sis("Fall 2026"));
      engine.applySisSync(sis("Winter 2027"));
      expect(engine.listArchivedTerms().map((t) => t.label)).toEqual(["Fall 2026"]);
      expect(engine.getArchivedSemester(engine.listArchivedTerms()[0]!.id).meetings).toHaveLength(
        1,
      );
      expect(engine.getSemester().assessments).toHaveLength(0);
      engine.applyBrightspaceSync(feed("Winter 2027"));
      expect(engine.getSemester().courses.map((c) => c.term)).toEqual(["Winter 2027"]);
      expect(() => engine.applySisSync(sis("Fall 2026"))).toThrow(/older data/i);
      expect(engine.listArchivedTerms()).toHaveLength(1);
    } finally {
      engine.close();
    }
  });
  it("rolls over cleanly with a full-year course alongside single-term courses and keeps demo isolated", () => {
    const engine = new SqliteEngine(makeTempDir());
    try {
      const fullYearCourse = feed("2026-2027", "Capstone", "course_bs_fy" as CourseId).courses[0]!;
      const fall = feed("Fall 2026", "Fall Course");
      engine.applyBrightspaceSync({ ...fall, courses: [...fall.courses, fullYearCourse] });
      const winter = feed("Winter 2027", "Winter Course");
      engine.applyBrightspaceSync({ ...winter, courses: [...winter.courses, fullYearCourse] });
      expect(engine.listArchivedTerms().map((t) => t.label)).toEqual(["Fall 2026"]);
      expect(engine.getSemester().termLabel).toBe("Winter 2027");
      engine.loadDemo();
      expect(engine.listArchivedTerms()).toEqual([]);
    } finally {
      engine.close();
    }
  });
  it("scopes AI lookup and search to current data unless the archive ID is explicit", async () => {
    const store = createSqliteSemesterStore({ dataDir: makeTempDir() });
    try {
      await store.applyBrightspaceSync(feed("Fall 2026", "Archive-only fiction"));
      await store.applyBrightspaceSync(feed("Winter 2027", "Current fiction"));
      const termId = (await store.listArchivedTerms())[0]!.id;
      expect(searchToolCatalog(HAYZEN_TOOLS, "past semester archive").map((t) => t.name)).toContain(
        "list_terms",
      );
      const dispatcher = HAYZEN_TOOLS.find((t) => t.name === "tool_call")!;
      const call = (name: string, args: Record<string, unknown>) =>
        dispatcher.execute({ name, arguments: args }, store);
      expect(JSON.stringify((await call("get_course", { courseId: id })).data)).not.toContain(
        "Archive-only fiction",
      );
      expect(JSON.stringify((await call("get_course", { courseId: id, termId })).data)).toContain(
        "Archive-only fiction",
      );
      expect(
        JSON.stringify((await call("search_semester", { query: "Archive-only", termId })).data),
      ).toContain("Archive-only fiction");
      expect(
        JSON.stringify((await call("search_semester", { query: "Archive-only" })).data),
      ).not.toContain("Archive-only fiction");
      expect(
        JSON.stringify((await call("get_course", { courseId: id, termId })).data),
      ).not.toContain(assessmentId);
      expect(JSON.stringify((await call("list_terms", {})).data)).toContain(termId);
    } finally {
      await store.close();
    }
  });
});
