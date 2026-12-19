import { afterEach, it, expect } from "vitest";
import { ChatMessageSchema } from "@hayzen/contracts";
import { createSqliteSemesterStore } from "../store/sqlite-store.js";
import { cleanupTempDirs, makeTempDir } from "../test-support.js";
import { conversationHistory } from "./history.js";
import { reportedUsage } from "./local-cli.js";
import { parseLesson, lessonContext, rememberPages } from "./study.js";

afterEach(() => cleanupTempDirs());
it("counts completed CLI events once, including separate cache usage", () => {
  expect(
    reportedUsage({
      type: "turn.completed",
      usage: { input_tokens: 200, cached_input_tokens: 50, output_tokens: 3 },
    }),
  ).toMatchObject({ input: 200, output: 3, cached: 50 });
  expect(
    reportedUsage({
      type: "result",
      usage: { input_tokens: 10, cache_read_input_tokens: 30, output_tokens: 5, image_tokens: 4 },
    }),
  ).toEqual({ input: 40, output: 5, imageTokens: 4, cached: 30 });
  expect(reportedUsage({ type: "result", result: "unstructured text" })).toBeUndefined();
});
const fence = (data: unknown) => "```study\n" + JSON.stringify(data) + "\n```";
function quizMessage(title: string, prompt: string) {
  return ChatMessageSchema.parse({
    id: "msg_quiz",
    threadId: "thread",
    role: "assistant",
    createdAt: new Date().toISOString(),
    verifiedSourceIds: [],
    ...parseLesson(
      fence({
        type: "quiz",
        title,
        questions: [{ skill: "rates", prompt, answer: "hidden-key", why: "solution-spoiler" }],
      }),
      new Set(),
    ),
  });
}

it("grounds hints in the selected quiz and keeps keys and rationales out of both context paths", () => {
  const first = quizMessage("Algebra", "Find the slope");
  const second = quizMessage("Finance", "Find the yield");
  const history = [first, second];
  const now = new Date();
  for (const prompt of [
    "Hint only for Q1 of the first quiz",
    "Algebra question #1",
    "تلميح للسؤال ١ Algebra",
  ]) {
    const lesson = lessonContext(history, prompt, now)!;
    expect(JSON.parse(lesson.memory).question).toMatchObject({
      quiz: "Algebra",
      number: 1,
      prompt: "Find the slope",
    });
    expect(lesson.memory).not.toMatch(/hidden-key|solution-spoiler/);
  }
  expect(JSON.stringify(conversationHistory(history))).not.toMatch(/hidden-key|solution-spoiler/);
  const ambiguous = JSON.parse(lessonContext(history, "Q1?", now)!.memory);
  expect(ambiguous.question).toBeUndefined();
  expect(ambiguous.quizChoices.map((q: { title: string }) => q.title)).toEqual([
    "Algebra",
    "Finance",
  ]);
  expect(JSON.parse(lessonContext(history, "Q1 and Q2", now)!.memory).question).toBeUndefined();
});

it("retains the specific attempt on a short follow-up, even with a later answer in the same skill", () => {
  const first = quizMessage("Algebra", "Find the slope");
  const second = quizMessage("Finance", "Find the yield");
  const now = new Date();
  const attempt = {
    block: 0,
    item: 0,
    attempts: 1,
    correct: false,
    value: "2",
    at: now.toISOString(),
  };
  first.study!.records.push({ ...attempt, hint: true });
  second.study!.records.push({ ...attempt, value: "12%" });
  const text = { ...first, study: undefined };
  const history = [
    first,
    second,
    { ...text, role: "user" as const, content: "Explain Algebra Q1" },
    { ...text, content: "Compare the rise and run." },
  ];
  for (const prompt of ["another hint", "why?", "ليه؟"]) {
    const lesson = JSON.parse(lessonContext(history, prompt, now)!.memory);
    expect(lesson.question.attempt).toEqual({ response: "2", correct: false, usedHint: true });
  }
  expect(JSON.parse(lessonContext(history, "What's due?", now)!.memory).question).toBeUndefined();
  expect(
    JSON.parse(lessonContext([...history.slice(0, -1), second], "why?", now)!.memory).question,
  ).toBeUndefined();
});

it("recognizes tutoring requests without turning ordinary questions into lessons", () => {
  const now = new Date();
  for (const prompt of [
    "give me a hint",
    "اختبرني سؤال بسؤال",
    "Interroge-moi sur les fractions",
  ]) {
    expect(lessonContext([], prompt, now)?.instructions).toContain("stop before the answer");
  }
  for (const prompt of [
    "Why?",
    "Q1 earnings",
    "What's due this week?",
    "No spoilers for this movie",
  ]) {
    expect(lessonContext([], prompt, now)).toBeNull();
  }
});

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
      fence({
        type: "quiz",
        title: "Review",
        questions: [{ skill: "fractions", prompt: "Half?", answer: "0.5" }],
      }),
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
    const lookup = { id: "course", name: "get_course", input: {}, outputSummary: "SYSC 2310" };
    const history = [
      { ...saved, toolCalls: [lookup] },
      ...Array(20).fill({ ...saved, content: "x".repeat(5000), study: undefined }),
    ];
    const lesson = lessonContext(history, "teach me", new Date())!;
    expect(lesson.memory).toContain("0.25");
    const follow = lessonContext([saved], "Explain Q1 please", new Date())!;
    expect(JSON.parse(follow.memory).question.prompt).toBe("Half?");
    expect(JSON.parse(lesson.memory).question).toBeUndefined();
    const recent = conversationHistory(history);
    expect(recent.map((m) => m.content).join("").length).toBeLessThanOrEqual(64_000);
    expect(recent.filter((m) => m.content === "x".repeat(5000))).toHaveLength(12);
    expect(recent[0]?.content).toContain("[... omitted ...]");
    expect(recent[0]?.content).toContain("SYSC 2310");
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
  first.study!.records.push({
    block: 0,
    item: 0,
    attempts: 1,
    value: 2,
    at: new Date().toISOString(),
  });
  const revised = parseLesson(
    fence({ ...block, modules: [...block.modules].reverse() }),
    new Set(),
    [first],
  );
  expect(revised.study?.records).toMatchObject([{ item: 1, value: 2 }]);
});

it("replays study questions, attachment text and page references without raw tool inputs or answer keys", () => {
  const message = ChatMessageSchema.parse({
    id: "msg_a",
    threadId: "thread",
    role: "assistant",
    createdAt: new Date().toISOString(),
    verifiedSourceIds: [],
    ...parseLesson(
      fence({
        type: "quiz",
        title: "Review",
        questions: [{ skill: "logic", prompt: "Identify the gate", answer: "hidden-key" }],
      }),
      new Set(),
    ),
    toolCalls: [
      {
        id: "1",
        name: "tool_call",
        input: { name: "material_read_pages", arguments: { materialId: "mat_a" } },
        outputSummary: "Read slides p.1-5",
      },
      {
        id: "2",
        name: "material_read_pages",
        input: { materialId: "mat_b" },
        outputSummary: "Read notes p.2",
      },
      {
        id: "3",
        name: "get_course",
        input: { courseCode: "bad-guess" },
        outputSummary: "Course not found",
      },
      {
        id: "4",
        name: "browser",
        input: { text: "browser-query" },
        outputSummary: "Browser search",
      },
    ],
  });
  const [answer] = conversationHistory([message]);
  for (const text of ["Identify the gate", "mat_a", "mat_b", "Read slides p.1-5"])
    expect(answer?.content).toContain(text);
  expect(answer?.content).not.toMatch(/hidden-key|bad-guess|browser-query/);
  expect(
    lessonContext([], "find me a youtube video to learn the first concepts", new Date()),
  ).toBeNull();
  const [question] = conversationHistory([
    {
      ...message,
      role: "user",
      study: undefined,
      content: "Explain this",
      toolCalls: [],
      contextItems: [
        {
          kind: "selection",
          label: "Week 1",
          id: "s",
          courseCode: "SYSC 2310",
          excerpt: "Timing diagram",
          image: "private-pixels",
        },
      ],
    },
  ]);
  expect(question?.content).toContain("SYSC 2310");
  expect(question?.content).toContain("Timing diagram");
  expect(question?.content).not.toContain("private-pixels");
});
