import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cleanupTempDirs, makeTempDir } from "../test-support.js";
import { createSqliteSemesterStore } from "./sqlite-store.js";

afterEach(() => {
  cleanupTempDirs();
});

describe("SQLite worker crash recovery", () => {
  it("respawns the worker thread after an unexpected exit and serves subsequent calls", async () => {
    const dir = makeTempDir();
    const flagPath = join(dir, "crashed-once.flag");
    const workerPath = join(dir, "mock-worker.cjs");
    writeFileSync(
      workerPath,
      `
const { parentPort } = require("node:worker_threads");
const { existsSync, writeFileSync } = require("node:fs");
const flagPath = ${JSON.stringify(flagPath)};
parentPort.on("message", (msg) => {
  if (msg.op === "close") {
    parentPort.postMessage({ id: msg.id, ok: true, result: null });
    parentPort.close();
    return;
  }
  if (msg.op === "getOrigin" && !existsSync(flagPath)) {
    writeFileSync(flagPath, "1");
    process.exit(1);
  }
  parentPort.postMessage({ id: msg.id, ok: true, result: "demo" });
});
`,
    );

    const store = createSqliteSemesterStore({ dataDir: dir, workerScriptPath: workerPath });
    try {
      await expect(store.getOrigin()).rejects.toThrow(/exited unexpectedly/i);
      // Next call should transparently respawn the worker instead of failing permanently.
      await expect(store.getOrigin()).resolves.toBe("demo");
    } finally {
      await store.close();
    }
  });

  it("removes sourceIds added exclusively by an approved change when undone so manual assessments stay deletable", async () => {
    const dir = makeTempDir();
    const store = createSqliteSemesterStore({ dataDir: dir });
    try {
      const sem = await store.getSemester();
      const course = sem.courses[0]!;
      const source = sem.sources[0]!;

      const manual = await store.createAssessment({
        courseId: course.id,
        title: "Self-study bonus problem set",
        kind: "Assignment",
        weight: 5,
      });
      expect(manual.sourceIds).toEqual([]);

      const chg = await store.proposeChange({
        courseId: course.id,
        entityType: "assessment",
        entityId: manual.id,
        entityTitle: manual.title,
        field: "weight",
        oldValue: 5,
        newValue: 10,
        oldDisplay: "5%",
        newDisplay: "10%",
        reason: "Syllabus mention",
        proposedBy: "ai_assistant",
        sourceIds: [source.id],
      });

      await store.approveChange(chg.id);
      const afterApprove = (await store.getSemester()).assessments.find((a) => a.id === manual.id)!;
      expect(afterApprove.sourceIds).toContain(source.id);

      await store.undoChange(chg.id);
      const afterUndo = (await store.getSemester()).assessments.find((a) => a.id === manual.id)!;
      expect(afterUndo.weight).toBe(5);
      expect(afterUndo.sourceIds).toEqual([]);

      // Student must still be able to delete their own manual assessment after undoing an AI proposal.
      await expect(store.deleteAssessment(manual.id)).resolves.toBe(true);
    } finally {
      await store.close();
    }
  });

  it("allows reopening an undone change back to pending and re-approving it without re-proposing on sync", async () => {
    const dir = makeTempDir();
    const store = createSqliteSemesterStore({ dataDir: dir });
    try {
      const sem = await store.getSemester();
      const dueChange = sem.changes.find((c) => c.field === "due")!;
      const beforeAsmt = sem.assessments.find((a) => a.id === dueChange.entityId)!;
      const originalDate = beforeAsmt.due?.date;

      await store.approveChange(dueChange.id);
      const undone = await store.undoChange(dueChange.id);
      expect(undone.change.status).toBe("undone");
      expect(
        (await store.getSemester()).assessments.find((a) => a.id === dueChange.entityId)?.due?.date,
      ).toBe(originalDate);

      // Reopening an undone change puts it back in Needs review so the student can reconsider it.
      const reopened = await store.undoChange(dueChange.id);
      expect(reopened.change.status).toBe("pending");
      expect(reopened.change.resolvedAt).toBeUndefined();

      const reapproved = await store.approveChange(dueChange.id);
      expect(reapproved.change.status).toBe("approved");
      expect(
        (await store.getSemester()).assessments.find((a) => a.id === dueChange.entityId)?.due?.date,
      ).not.toBe(originalDate);
    } finally {
      await store.close();
    }
  });
});

describe("Assessment change conflicts", () => {
  it("refuses to approve a change whose old value is stale and to undo one that a newer edit superseded", async () => {
    const dir = makeTempDir();
    const store = createSqliteSemesterStore({ dataDir: dir });
    try {
      const course = (await store.getSemester()).courses[0]!;
      const asmt = await store.createAssessment({
        courseId: course.id,
        title: "Lab report",
        kind: "Assignment",
        weight: 5,
      });
      const propose = (oldValue: number, newValue: number) =>
        store.proposeChange({
          courseId: course.id,
          entityType: "assessment",
          entityId: asmt.id,
          entityTitle: asmt.title,
          field: "weight",
          oldValue,
          newValue,
          oldDisplay: `${oldValue}%`,
          newDisplay: `${newValue}%`,
          reason: "Outline",
          proposedBy: "ai_assistant",
          sourceIds: [],
        });
      const weightNow = async () =>
        (await store.getSemester()).assessments.find((a) => a.id === asmt.id)!.weight;

      const stale = await propose(5, 10);
      await store.updateAssessment({ id: asmt.id, weight: 7 });
      await expect(store.approveChange(stale.id)).rejects.toThrow(/changed since/);
      expect(await weightNow()).toBe(7);

      const first = await propose(7, 12);
      await store.approveChange(first.id);
      const second = await propose(12, 15);
      await store.approveChange(second.id);
      await expect(store.undoChange(first.id)).rejects.toThrow(/changed after/);
      expect(await weightNow()).toBe(15);

      await store.undoChange(second.id);
      await store.undoChange(first.id);
      expect(await weightNow()).toBe(7);
    } finally {
      await store.close();
    }
  });
});

describe("Assessment score edits", () => {
  it("returns a graded assessment to upcoming when its score is cleared", async () => {
    const dir = makeTempDir();
    const store = createSqliteSemesterStore({ dataDir: dir });
    try {
      const course = (await store.getSemester()).courses[0]!;
      const asmt = await store.createAssessment({
        courseId: course.id,
        title: "Lab report",
        kind: "Assignment",
        weight: 5,
      });
      expect((await store.updateAssessment({ id: asmt.id, score: 88 })).state).toBe("graded");
      const cleared = await store.updateAssessment({ id: asmt.id, score: null });
      expect(cleared.score).toBeNull();
      expect(cleared.state).toBe("upcoming");
    } finally {
      await store.close();
    }
  });
});

describe("Assessment categories", () => {
  it("files a new assessment under one of its course's grading categories and refuses unknown ones", async () => {
    const dir = makeTempDir();
    const store = createSqliteSemesterStore({ dataDir: dir });
    try {
      const course = (await store.getSemester()).courses.find(
        (c) => (c.grading?.categories?.length ?? 0) > 0,
      )!;
      const category = course.grading!.categories![0]!;
      const asmt = await store.createAssessment({
        courseId: course.id,
        title: "Bonus lab",
        kind: "Lab",
        weight: null,
        categoryId: category.id,
      });
      expect(asmt.categoryId).toBe(category.id);
      await expect(
        store.createAssessment({
          courseId: course.id,
          title: "Stray",
          kind: "Lab",
          weight: null,
          categoryId: "cat_nope" as never,
        }),
      ).rejects.toThrow(/no grading category/);
    } finally {
      await store.close();
    }
  });
});

describe("Brightspace duplicate retirement", () => {
  it("removes a quiz folded into its dropbox and hands its notes, score and tasks to the dropbox", async () => {
    const dir = makeTempDir();
    const store = createSqliteSemesterStore({ dataDir: dir });
    try {
      const semester = await store.getSemester();
      const course = semester.courses[0]!;
      const synced = (id: string, title: string) => ({
        id: id as never,
        courseId: course.id,
        title,
        kind: "Assignment" as const,
        weight: null,
        score: null,
        state: "upcoming" as const,
        sourceIds: [],
        brightspaceKey: id,
      });
      const base = {
        universityId: semester.universityId,
        courses: [course],
        sources: [],
        proposedChanges: [],
      };
      await store.applyBrightspaceSync({
        ...base,
        assessments: [
          synced("asmt_bs_1_drop_11", "Assignment 1"),
          synced("asmt_bs_1_quiz_21", "Assignment 1"),
        ],
        syncedAt: "2026-10-01T12:00:00.000Z",
      });
      await store.updateAssessment({
        id: "asmt_bs_1_quiz_21" as never,
        notes: "Question 4 was tricky",
        score: 80,
      });
      const task = await store.createTask({
        title: "Redo question 4",
        assessmentId: "asmt_bs_1_quiz_21" as never,
      });
      const change = await store.proposeChange({
        courseId: course.id,
        entityType: "assessment",
        entityId: "asmt_bs_1_quiz_21",
        entityTitle: "Assignment 1",
        field: "weight",
        oldValue: null,
        newValue: 5,
        oldDisplay: "Not set",
        newDisplay: "5%",
        reason: "Outline lists Assignment 1 at 5%.",
        proposedBy: "brightspace_sync",
        sourceIds: [],
      });

      await store.applyBrightspaceSync({
        ...base,
        assessments: [synced("asmt_bs_1_drop_11", "Assignment 1")],
        retiredAssessments: [
          { id: "asmt_bs_1_quiz_21" as never, into: "asmt_bs_1_drop_11" as never },
        ],
        syncedAt: "2026-10-02T12:00:00.000Z",
      });

      const after = await store.getSemester();
      const items = after.assessments.filter(
        (a) => a.title === "Assignment 1" && a.courseId === course.id,
      );
      expect(items.map((a) => a.id)).toEqual(["asmt_bs_1_drop_11"]);
      expect(items[0]).toMatchObject({
        notes: "Question 4 was tricky",
        score: 80,
        state: "graded",
      });
      expect(after.tasks.find((t) => t.id === task.id)?.assessmentId).toBe("asmt_bs_1_drop_11");
      expect((await store.approveChange(change.id)).change.status).toBe("approved");
    } finally {
      await store.close();
    }
  });
});

describe("SQLite direct store lifecycle", () => {
  it("opens the database on first use, and a store closed before any use never opens one", async () => {
    const unusedDir = join(makeTempDir(), "unused");
    const unused = createSqliteSemesterStore({ dataDir: unusedDir });
    await unused.close();
    expect(existsSync(join(unusedDir, "config.db"))).toBe(false);
    await expect(unused.getOrigin()).rejects.toThrow(/closed/i);

    const usedDir = join(makeTempDir(), "used");
    const used = createSqliteSemesterStore({ dataDir: usedDir });
    try {
      expect(existsSync(join(usedDir, "config.db"))).toBe(false);
      await expect(used.getOrigin()).resolves.toMatch(/^(real|demo)$/);
      expect(existsSync(join(usedDir, "config.db"))).toBe(true);
    } finally {
      await used.close();
    }
  });
});
