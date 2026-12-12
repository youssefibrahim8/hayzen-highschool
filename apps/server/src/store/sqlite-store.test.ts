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
