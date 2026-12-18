import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { PROTOCOL_VERSION, type ChangeId, type RpcServerFrame } from "@hayzen/contracts";
import { createSqliteSemesterStore } from "./store/sqlite-store.js";
import { createBrightspaceService } from "./brightspace/sync.js";
import { startRpcServer } from "./rpc/ws-server.js";
import { createDevFileSecretStore } from "./secrets/file-secret-store.js";
import { HAYZEN_TOOLS } from "./tools/registry.js";
import type { AiService } from "./interfaces.js";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "hayzen-server-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()!;
    rmSync(d, { recursive: true, force: true });
  }
});

const stubAi: AiService = {
  listProviders: async () => [],
  saveProvider: async () => {
    throw new Error("not used");
  },
  testProvider: async () => ({ ok: true, message: "ok" }),
  removeProvider: async () => {
    throw new Error("not used");
  },
  chatGptStatus: async () => ({ signedIn: false, inProgress: false }),
  chatGptSignIn: async () => ({ signedIn: false, inProgress: false }),
  chatGptSignOut: async () => ({ signedIn: false, inProgress: false }),
  async *streamChat() {
    // noop
  },
  cancelChat: () => false,
};

describe("SqliteSemesterStore", () => {
  it("edits tasks, deletes only hand-added assessments, renames threads, and keeps appearance settings", async () => {
    const dir = makeTempDir();
    const store = createSqliteSemesterStore({ dataDir: dir });
    try {
      const sem = await store.getSemester();
      const course = sem.courses[0]!;

      const task = await store.createTask({
        title: "Read ch. 4",
        courseId: course.id,
        due: { date: "2026-10-01", tz: "America/Toronto", dateOnly: true },
      });
      const edited = await store.updateTask({
        id: task.id,
        title: "Read ch. 4 and 5",
        courseId: null,
        due: null,
      });
      expect(edited.title).toBe("Read ch. 4 and 5");
      expect(edited.courseId).toBeUndefined();
      expect(edited.due).toBeUndefined();
      expect((await store.getSemester()).tasks.find((t) => t.id === task.id)?.title).toBe(
        "Read ch. 4 and 5",
      );

      const manual = await store.createAssessment({
        courseId: course.id,
        title: "Bonus quiz",
        kind: "Quiz",
        weight: 2,
      });
      expect(await store.deleteAssessment(manual.id)).toBe(true);
      expect((await store.getSemester()).assessments.some((a) => a.id === manual.id)).toBe(false);
      const synced = sem.assessments.find((a) => a.sourceIds.length > 0 || a.brightspaceKey);
      if (synced) await expect(store.deleteAssessment(synced.id)).rejects.toThrow(/next sync/);

      const thread = await store.createThread("Exam prep");
      const renamed = await store.renameThread(thread.id, "  Midterm plan  ");
      expect(renamed.title).toBe("Midterm plan");
      expect(renamed.pinnedAt).toBeNull();
      await expect(store.renameThread(thread.id, "   ")).rejects.toThrow();

      // Pinning keeps important study threads above newer unpinned chats.
      const newer = await store.createThread("Quick question");
      const pinned = await store.setThreadPinned(thread.id, true);
      expect(typeof pinned.pinnedAt).toBe("string");
      expect((await store.listThreads()).map((t) => t.id)).toEqual([thread.id, newer.id]);
      expect((await store.getThread(thread.id))?.pinnedAt).toBe(pinned.pinnedAt);
      const unpinned = await store.setThreadPinned(thread.id, false);
      expect(unpinned.pinnedAt).toBeNull();
      await expect(store.setThreadPinned("thr_missing" as never, true)).rejects.toThrow(
        /not found/i,
      );

      // Regenerate / edit: truncating from a message removes it and everything after it.
      const at = (s: number) => new Date(Date.UTC(2026, 9, 1, 12, 0, s)).toISOString();
      const msg = (id: string, role: "user" | "assistant", s: number) =>
        store.appendMessage({
          id: id as never,
          threadId: thread.id,
          role,
          content: id,
          verifiedSourceIds: [],
          unverifiedClaims: false,
          toolCalls: [],
          proposedChangeIds: [],
          contextItems: [],
          createdAt: at(s),
        });
      await msg("m1", "user", 1);
      await msg("m2", "assistant", 2);
      await msg("m3", "user", 3);
      await msg("m4", "assistant", 3);
      expect(await store.truncateThread(thread.id, "m3" as never)).toBe(2);
      expect((await store.getThread(thread.id))?.messages.map((m) => m.id)).toEqual(["m1", "m2"]);
      await expect(store.truncateThread(thread.id, "m3" as never)).rejects.toThrow(/no longer/);

      const settings = await store.updateSettings({
        themeId: "grove",
        contrast: "more",
        textSize: "large",
        clock: "24h",
        reminders: true,
      });
      expect(settings).toMatchObject({
        themeId: "grove",
        contrast: "more",
        textSize: "large",
        clock: "24h",
        reminders: true,
      });
      expect((await store.getSettings()).themeId).toBe("grove");
      const afterPartial = await store.updateSettings({ theme: "light", themeId: undefined });
      expect(afterPartial).toMatchObject({
        theme: "light",
        themeId: "grove",
        contrast: "more",
        textSize: "large",
        clock: "24h",
        reminders: true,
      });
    } finally {
      await store.close();
    }
  });

  it("isolates demo.db from hayzen.db and supports transactional approve + undo receipts", async () => {
    const dir = makeTempDir();
    const store = createSqliteSemesterStore({ dataDir: dir });

    try {
      const initial = await store.getSemester();
      expect(initial.origin).toBe("demo");
      expect(initial.courses.length).toBe(4);
      expect(initial.changes.filter((c) => c.status === "pending").length).toBe(3);

      // Approve the deadline extension change and verify assessment updated + receipt stored
      const dueChange = initial.changes.find((c) => c.field === "due")!;
      const beforeAsmt = initial.assessments.find((a) => a.id === dueChange.entityId)!;
      const originalDate = beforeAsmt.due?.date;

      const approved = await store.approveChange(dueChange.id as ChangeId);
      expect(approved.change.status).toBe("approved");
      expect(approved.receipt.action).toBe("approve");

      const afterApprove = await store.getSemester();
      const updatedAsmt = afterApprove.assessments.find((a) => a.id === dueChange.entityId)!;
      expect(updatedAsmt.due?.date).not.toBe(originalDate);

      // Undo reverses the exact snapshot transactionally
      const undone = await store.undoChange(dueChange.id as ChangeId);
      expect(undone.change.status).toBe("undone");
      const afterUndo = await store.getSemester();
      const restoredAsmt = afterUndo.assessments.find((a) => a.id === dueChange.entityId)!;
      expect(restoredAsmt.due?.date).toBe(originalDate);

      // Clearing demo switches cleanly to real hayzen.db without losing settings
      await store.updateSettings({ calmMode: true });
      const realSem = await store.clearDemo();
      expect(realSem.origin).toBe("real");
      expect(realSem.courses.length).toBe(0);
      expect((await store.getSettings()).calmMode).toBe(true);
    } finally {
      await store.close();
    }
  });

  it("persists SIS exams, transcript, holds, degree audit, and serves the expanded AI tool suite", async () => {
    const dir = makeTempDir();
    const store = createSqliteSemesterStore({ dataDir: dir });

    try {
      const demo = await store.getSemester();
      expect(demo.exams.length).toBeGreaterThan(0);
      expect(demo.transcript.length).toBeGreaterThan(0);
      expect(demo.degreeAudit?.requirements.length).toBeGreaterThan(0);

      // Thread create + delete
      const t = await store.createThread("Exam prep");
      expect((await store.listThreads()).some((x) => x.id === t.id)).toBe(true);
      expect(await store.deleteThread(t.id)).toBe(true);
      expect((await store.listThreads()).some((x) => x.id === t.id)).toBe(false);

      // New elite student AI tools execute deterministically
      const examTool = HAYZEN_TOOLS.find((x) => x.name === "get_exam_schedule")!;
      const examRes = await (
        examTool.execute as (
          a: Record<string, unknown>,
          s: typeof store,
        ) => Promise<{ data: { exams: unknown[] } }>
      )({}, store);
      expect(examRes.data.exams.length).toBeGreaterThan(0);

      const cgpaTool = HAYZEN_TOOLS.find((x) => x.name === "simulate_cgpa")!;
      const cgpaRes = await (
        cgpaTool.execute as (
          a: Record<string, unknown>,
          s: typeof store,
        ) => Promise<{ data: { projectedGpa: number } }>
      )({ plannedCourses: [{ credits: 0.5, expectedGrade: "A+" }] }, store);
      expect(cgpaRes.data.projectedGpa).toBeGreaterThan(0);

      const slotsTool = HAYZEN_TOOLS.find((x) => x.name === "find_study_slots")!;
      const slotsRes = await (
        slotsTool.execute as (
          a: Record<string, unknown>,
          s: typeof store,
        ) => Promise<{ data: { slots: unknown[] } }>
      )({ minDurationMinutes: 60 }, store);
      expect(slotsRes.data.slots.length).toBeGreaterThan(0);
    } finally {
      await store.close();
    }
  });
});

describe("Loopback WS RPC security & MCP", () => {
  it("rejects unauthorized tokens and hostile Origins, and serves valid RPC + MCP requests", async () => {
    const dir = makeTempDir();
    const store = createSqliteSemesterStore({ dataDir: dir });
    const secrets = createDevFileSecretStore(dir);
    const brightspace = createBrightspaceService({ store, bridge: null });
    const rpc = await startRpcServer({
      version: "2.0.0-test",
      store,
      secrets,
      brightspace,
      bridge: null,
      ai: stubAi,
    });

    try {
      // 1. Wrong token rejected (401)
      await expect(
        new Promise((resolve, reject) => {
          const ws = new WebSocket(`${rpc.wsUrl}?token=wrong`);
          ws.once("open", () => resolve("open"));
          ws.once("unexpected-response", (_req, res) => reject(res.statusCode));
          ws.once("error", reject);
        }),
      ).rejects.toBe(401);

      // 2. Hostile web Origin rejected (403) even with valid token
      await expect(
        new Promise((resolve, reject) => {
          const ws = new WebSocket(`${rpc.wsUrl}?token=${rpc.token}`, {
            headers: { Origin: "https://evil.example" },
          });
          ws.once("open", () => resolve("open"));
          ws.once("unexpected-response", (_req, res) => reject(res.statusCode));
          ws.once("error", reject);
        }),
      ).rejects.toBe(403);

      // 3. Valid token + app://hayzen Origin succeeds and answers server.hello
      const hello = await new Promise<RpcServerFrame>((resolve, reject) => {
        const ws = new WebSocket(`${rpc.wsUrl}?token=${rpc.token}`, {
          headers: { Origin: "app://hayzen" },
        });
        ws.once("error", reject);
        ws.once("open", () => {
          ws.send(JSON.stringify({ type: "request", id: "1", method: "server.hello", params: {} }));
        });
        ws.once("message", (data) => {
          ws.close();
          resolve(JSON.parse(String(data)) as RpcServerFrame);
        });
      });

      expect(hello.type).toBe("response");
      if (hello.type === "response" && hello.ok) {
        expect((hello.result as { protocolVersion: number }).protocolVersion).toBe(
          PROTOCOL_VERSION,
        );
      }

      // 4. MCP is disabled by default (403)
      const mcpDisabled = await fetch(`${rpc.httpUrl}/mcp`, { method: "POST" });
      expect(mcpDisabled.status).toBe(403);
    } finally {
      await rpc.close();
      await store.close();
    }
  });
});
