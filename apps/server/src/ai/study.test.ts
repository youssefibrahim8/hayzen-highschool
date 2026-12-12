import { afterEach, it, expect } from "vitest";
import { ChatMessageSchema } from "@hayzen/contracts";
import { createSqliteSemesterStore } from "../store/sqlite-store.js";
import { cleanupTempDirs, makeTempDir } from "../test-support.js";
import { reportedUsage } from "./local-cli.js";
import { parseLesson, lessonContext, rememberPages } from "./study.js";

afterEach(() => cleanupTempDirs());
it("counts completed CLI events once, including separate cache usage", () => {
  expect(
    reportedUsage({
      type: "turn.completed",
      usage: { input_tokens: 200, cached_input_tokens: 50, output_tokens: 3 },
    }),
  ).toMatchObject({ input: 200, output: 3 });
  expect(
    reportedUsage({
      type: "result",
      usage: { input_tokens: 10, cache_read_input_tokens: 30, output_tokens: 5, image_tokens: 4 },
    }),
  ).toEqual({ input: 40, output: 5, imageTokens: 4 });
  expect(reportedUsage({ type: "result", result: "unstructured text" })).toBeUndefined();
});
const fence = (data: unknown) => "```study\n" + JSON.stringify(data) + "\n```";
it("limits figures to material evidence from the same turn", () => {
  const pages = new Set<string>();
  const body = fence({ type: "figure", materialId: "m", page: 4 });
  expect(parseLesson(body, pages).study).toBeUndefined();
  rememberPages(
    pages,
    "tool_call",
    { name: "material_read_pages" },
    { material: { id: "m" }, pages: [{ pageNumber: 4 }] },
  );
  expect(parseLesson(body, pages).study?.blocks[0]).toMatchObject({ type: "figure", page: 4 });
  expect(
    parseLesson(
      fence({
        type: "quiz",
        title: "Bad",
        questions: [{ skill: "x", prompt: "?", options: ["a", "b"], answer: [3] }],
      }),
      pages,
    ).study,
  ).toBeUndefined();
});
it("persists progress with the thread and supplies bounded context across providers", async () => {
  const store = createSqliteSemesterStore({ dataDir: makeTempDir() });
  try {
    const thread = await store.createThread("Study");
    const parsed = parseLesson(
      fence({ type: "quiz", title: "Review", questions: [{ skill: "fractions", prompt: "Half?", answer: "0.5" }] }),
      new Set(),
    );
    const message = ChatMessageSchema.parse({
      id: "msg_test",
      threadId: thread.id,
      role: "assistant",
      ...parsed,
      createdAt: new Date().toISOString(),
      verifiedSourceIds: [],
    });
    await store.appendMessage(message);
    const input = { threadId: thread.id, messageId: message.id, block: 0, item: 0, value: "0.25" };
    await store.recordStudy(input);
    await expect(store.recordStudy({ ...input, item: 4 })).rejects.toThrow();
    const saved = (await store.getThread(thread.id))!.messages[0]!;
    expect(saved.study?.records[0]?.correct).toBe(false);
    const lesson = lessonContext(
      [saved, ...Array(20).fill({ ...saved, content: "x".repeat(5000), study: undefined })],
      "teach me",
      new Date(),
    )!;
    expect(lesson.memory).toContain("0.25");
    const follow = lessonContext([saved], "Explain Q1 please", new Date())!;
    expect(JSON.parse(follow.memory).question.prompt).toBe("Half?");
    expect(JSON.parse(lesson.memory).question).toBeUndefined();
    expect(lesson.recent).toHaveLength(6);
    expect(lesson.recent.every((m) => m.content.length <= 1800)).toBe(true);
  } finally {
    await store.close();
  }
});
it("keeps completed sections across a reordered study plan", () => {
  const block = {
    type: "plan",
    title: "Exam",
    modules: [
      { name: "Algorithms", minutes: 30, sections: 3 },
      { name: "Files", minutes: 15 },
    ],
  };
  const first = ChatMessageSchema.parse({
    id: "m",
    threadId: "t",
    role: "assistant",
    createdAt: new Date().toISOString(),
    verifiedSourceIds: [],
    ...parseLesson(fence(block), new Set()),
  });
  first.study!.records.push({ block: 0, item: 0, attempts: 1, value: 2, at: new Date().toISOString() });
  const revised = parseLesson(fence({ ...block, modules: [...block.modules].reverse() }), new Set(), [first]);
  expect(revised.study?.records).toMatchObject([{ item: 1, value: 2 }]);
});
