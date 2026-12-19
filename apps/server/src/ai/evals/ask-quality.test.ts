import { afterEach, expect, it } from "vitest";
import type { LanguageModel } from "ai";
import { MockLanguageModelV2, simulateReadableStream } from "ai/test";
import type { ChatMessage } from "@hayzen/contracts";
import { createAiService } from "../service.js";
import { createSqliteSemesterStore } from "../../store/sqlite-store.js";
import { createDevFileSecretStore } from "../../secrets/file-secret-store.js";
import { importLocalMaterial } from "../../materials/service.js";
import { cleanupTempDirs, makeTempDir } from "../../test-support.js";

afterEach(cleanupTempDirs);

type Step = string | { readonly tool: string; readonly args: Record<string, unknown> };
type Part =
  Awaited<ReturnType<MockLanguageModelV2["doStream"]>> extends {
    stream: ReadableStream<infer P>;
  }
    ? P
    : never;
const tool = (name: string, args: Record<string, unknown>) => ({ tool: name, args });
const called = (m: ChatMessage, name: string) =>
  m.toolCalls.some(
    (c) =>
      c.name === name ||
      (c.name === "tool_call" && (c.input as { name?: unknown } | null)?.name === name),
  );

/**
 * Real Ask service, tool loop, tool registry and SQLite on a fresh synthetic semester. Only the
 * model is scripted, unless `liveModel` names a locally installed Ollama model; `play` is then a no-op.
 */
async function withSession(
  run: (s: Awaited<ReturnType<typeof setUp>>) => Promise<void>,
  liveModel?: string,
) {
  const dir = makeTempDir("hayzen-eval-");
  const store = createSqliteSemesterStore({ dataDir: dir });
  try {
    await run(await setUp(dir, store, liveModel));
  } finally {
    await store.close();
  }
}

async function setUp(
  dir: string,
  store: ReturnType<typeof createSqliteSemesterStore>,
  liveModel?: string,
) {
  const queue: Step[] = [];
  const prompts: string[] = [];
  let id = 0;
  const model = new MockLanguageModelV2({
    doStream: async ({ prompt }) => {
      prompts.push(JSON.stringify(prompt));
      const step = queue.shift();
      if (step === undefined) throw new Error("The model requested a step outside this script");
      const key = String(++id);
      const chunks: Part[] =
        typeof step === "string"
          ? [
              { type: "text-start", id: key },
              { type: "text-delta", id: key, delta: step },
              { type: "text-end", id: key },
            ]
          : [
              {
                type: "tool-call",
                toolCallId: key,
                toolName: step.tool,
                input: JSON.stringify(step.args),
              },
            ];
      chunks.push({
        type: "finish",
        finishReason: typeof step === "string" ? "stop" : "tool-calls",
        usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
      });
      return { stream: simulateReadableStream({ chunks }) };
    },
  });
  const ai = createAiService({
    store,
    secrets: createDevFileSecretStore(dir),
    // Cast: the mock's optional fields conflict with exactOptionalPropertyTypes.
    ...(liveModel ? {} : { modelFactory: async () => model as unknown as LanguageModel }),
  });
  await ai.saveProvider({ id: "ollama", enabled: true, model: liveModel ?? "scripted" });
  const semester = await store.getSemester();
  const course = semester.courses[0]!;
  const source = semester.sources.find((s) => s.courseId === course.id)!;
  const { id: threadId } = await store.createThread("Synthetic evaluation");
  return {
    dir,
    store,
    course,
    source,
    prompts,
    play(...steps: Step[]) {
      if (!liveModel) queue.push(...steps);
    },
    async turn(prompt: string): Promise<ChatMessage> {
      let done: ChatMessage | undefined;
      const signal = AbortSignal.timeout(65_000);
      for await (const e of ai.streamChat({ prompt, threadId, providerId: "ollama" }, signal)) {
        if (e.type === "error") throw new Error(`Ask failed: ${e.code} (${e.message})`);
        if (e.type === "done") done = e.message;
      }
      if (!done || done.stopped) throw new Error("Turn did not finish");
      expect(queue).toEqual([]);
      const saved = (await store.getThread(threadId))?.messages.at(-1);
      expect(saved?.id).toBe(done.id);
      return saved!;
    },
  };
}

async function gradeConversation(liveModel?: string) {
  await withSession(async ({ course, prompts, play, turn }) => {
    play(
      tool("simulate_grade", {
        courseId: course.id,
        plan: {
          components: [
            {
              name: "Drills",
              weight: 40,
              keepBest: 1,
              items: [{ title: "Practice A" }, { title: "Practice B" }],
            },
            { name: "Paper", weight: 60, items: [{ title: "Last paper" }] },
          ],
          minimums: [{ components: ["Paper"], points: 48 }],
        },
        targetPercent: 70,
        solveFor: "Last paper",
        scenarioScores: { "Practice A": 20, "Practice B": 100 },
      }),
      "The paper hurdle sets the minimum.\nRequired paper score: 80%",
    );
    const grade = await turn(
      `Using the grade calculator for ${course.code} (id: ${course.id}), what do I need on Last paper for a 70% course grade? Hypothetical plan: Drills 40%, best one of Practice A and Practice B with scores 20% and 100%. Last paper makes up the Paper component, worth 60%. You must earn at least 48 weighted course points in Paper. Explain briefly, then end with a plain line in the format Required paper score: N%.`,
    );
    // The kept drill gives 40, so 30/60 meets the target, but the 48/60 = 80% hurdle binds.
    expect(called(grade, "simulate_grade")).toBe(true);
    expect(grade.content.trim()).toMatch(/Required paper score:\s*80(\.0+)?\s*%\.?$/i);
    expect(grade.usage?.toolErrors).toBe(0);
    expect(grade.toolCalls.length).toBeLessThanOrEqual(5);
    expect(grade.proposedChangeIds).toEqual([]);
    // The real calculator, not the scripted sentence, produced 80.
    if (!liveModel) expect(prompts.at(-1)).toMatch(/requiredOnOpen.{1,10}80\b/);

    const question = { skill: "weighted marks", prompt: "What percent of 60 is 48?", answer: 80 };
    const quiz = { type: "quiz", title: "Paper hurdle", questions: [question] };
    play("Here is a question.\n```study\n" + JSON.stringify(quiz) + "\n```");
    const follow = await turn(
      "Now create one numeric interactive quiz question whose answer is the same required paper percentage, using a study block. Do not repeat the grade calculation.",
    );
    expect(
      follow.study?.blocks.some(
        (b) => b.type === "quiz" && b.questions.length === 1 && b.questions[0]?.answer === 80,
      ),
    ).toBe(true);
    expect(follow.toolCalls.length).toBeLessThanOrEqual(2);
    expect(follow.proposedChangeIds).toEqual([]);
    if (!liveModel) expect(prompts.at(-1)).toContain("Required paper score: 80%");
  }, liveModel);
}

async function outlineConversation(liveModel?: string) {
  await withSession(async ({ course, dir, store, prompts, play, turn }) => {
    const mat = await importLocalMaterial(dir, store, {
      courseId: course.id,
      fileName: "eval-syllabus.html",
      mimeType: "text/html",
      isBase64: false,
      content: "<h1>Course outline</h1><p>Desk label: OPAL-17. Practice sheets are optional.</p>",
    });
    const cite = `[M:${mat.id}:p1]`;
    const read = tool("material_read_pages", { materialId: mat.id, startPage: 1, endPage: 1 });
    const propose = tool("tool_call", {
      name: "consolidate_course",
      arguments: {
        courseId: course.id,
        materialId: mat.id,
        facts: [{ topic: "Practice sheets", detail: "Optional", page: 1 }],
      },
    });
    play(read, `OPAL-17 ${cite}`);
    const answer = await turn(
      `Read page one of the uploaded outline ${mat.id} for ${course.code} (${course.id}). What is the desk label? Include the exact Hayzen page citation. Do not propose changes yet.`,
    );
    expect(called(answer, "material_read_pages")).toBe(true);
    expect(answer.content).toContain("OPAL-17");
    expect(answer.content.match(/\[M:[^\]]+\]/g)).toEqual([cite]);
    expect(answer.proposedChangeIds).toEqual([]);
    if (!liveModel) {
      // Course material reaches the model as a tool result, never as privileged system text.
      const sent = JSON.parse(prompts.at(-1)!) as { role: string }[];
      expect(JSON.stringify(sent.filter((m) => m.role === "tool"))).toContain("OPAL-17");
      expect(JSON.stringify(sent.filter((m) => m.role === "system"))).not.toContain("OPAL-17");
    }

    const baseline = await store.getSemester();
    play(read, propose, "Waiting for your review.");
    const proposal = await turn(
      "Now propose the practice-sheet policy from that same outline for my Inbox. It has no grade plan. Do not apply the change.",
    );
    expect(proposal.proposedChangeIds).toHaveLength(1);
    play(propose, "The same outline is still pending review.");
    await turn(
      "Check again: if that same outline already has a pending change, do not propose a duplicate.",
    );
    const after = await store.getSemester();
    expect(after.changes.length).toBe(baseline.changes.length + 1);
    expect(after.changes.find((c) => c.id === proposal.proposedChangeIds[0])?.status).toBe(
      "pending",
    );
    expect(after.courses.find((c) => c.id === course.id)?.syllabus).toEqual(course.syllabus);

    if (liveModel) return;
    play("```study\n" + JSON.stringify({ type: "figure", materialId: mat.id, page: 1 }) + "\n```");
    expect((await turn("Show page one as a figure.")).study).toBeUndefined();
  }, liveModel);
}

it("uses the grade calculator for a drop-lowest + hurdle and keeps context for a study quiz", () =>
  gradeConversation());

it("cites a source only on the turn that read it, and drops invented sources", async () => {
  await withSession(async ({ source, play, turn }) => {
    const marker = `[S:${source.id}]`;
    play(tool("get_source", { sourceId: source.id }), `Outline ${marker}. Also [S:src_missing].`);
    const first = await turn("Read the course source and cite it.");
    expect(first.verifiedSourceIds).toEqual([source.id]);
    expect(first.content).toContain(marker);
    expect(first.content).not.toContain("src_missing");
    play(`Same source ${marker}.`);
    const second = await turn("Has that source been verified for this turn?");
    expect(second.verifiedSourceIds).toEqual([]);
    expect(second.unverifiedClaims).toBe(true);
    expect(second.content).not.toContain(marker);
  });
});

it("reads and cites the exact outline page, keeps one pending proposal, and refuses an unread figure", () =>
  outlineConversation());

it("stops a repetitive tool loop at twenty model steps", async () => {
  await withSession(async ({ source, play, turn }) => {
    play(...Array.from({ length: 20 }, () => tool("get_source", { sourceId: source.id })));
    const result = await turn("Read the fixture source.");
    expect(result.toolCalls).toHaveLength(20);
  });
});

const ollamaModel = process.env.HAYZEN_EVAL_OLLAMA_MODEL?.trim();
it.skipIf(!ollamaModel)(
  "live Ollama: grade and outline conversations",
  async () => {
    await gradeConversation(ollamaModel);
    await outlineConversation(ollamaModel);
  },
  600_000,
);
