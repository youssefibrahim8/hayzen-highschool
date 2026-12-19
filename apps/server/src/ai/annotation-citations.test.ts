import type { ChatContextItem, ChatMessage } from "@hayzen/contracts";
import type { LanguageModel } from "ai";
import { MockLanguageModelV2, simulateReadableStream } from "ai/test";
import { afterEach, expect, it } from "vitest";
import { importLocalMaterial } from "../materials/service.js";
import { createDevFileSecretStore } from "../secrets/file-secret-store.js";
import { createSqliteSemesterStore } from "../store/sqlite-store.js";
import { cleanupTempDirs, makeTempDir } from "../test-support.js";
import { createAiService } from "./service.js";

afterEach(cleanupTempDirs);

type Step = string | { name: string; args: Record<string, unknown> };
type Chunk =
  Awaited<ReturnType<MockLanguageModelV2["doStream"]>> extends {
    stream: ReadableStream<infer Part>;
  }
    ? Part
    : never;

it("keeps annotation citations a tool returned text for this turn and flags the rest", async () => {
  const dir = makeTempDir("hayzen-annotation-citations-");
  const store = createSqliteSemesterStore({ dataDir: dir });
  const steps: Step[] = [];
  let n = 0;
  const model = new MockLanguageModelV2({
    async doStream() {
      const step = steps.shift();
      if (step === undefined) throw new Error("Unexpected scripted step");
      const id = String(++n);
      const chunks: Chunk[] =
        typeof step === "string"
          ? [
              { type: "text-start", id },
              { type: "text-delta", id, delta: step },
              { type: "text-end", id },
            ]
          : [
              {
                type: "tool-call",
                toolCallId: id,
                toolName: step.name,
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
    modelFactory: async () => model as unknown as LanguageModel,
  });
  try {
    await ai.saveProvider({ id: "ollama", enabled: true, model: "scripted" });
    const semester = await store.getSemester();
    const course = semester.courses[0]!;
    const source = semester.sources.find((item) => item.courseId === course.id)!;
    const material = await importLocalMaterial(dir, store, {
      courseId: course.id,
      fileName: "fixture-handout.html",
      mimeType: "text/html",
      isBase64: false,
      content: "<h1>Group worksheet</h1><p>The blue card is for the workshop.</p>",
    });
    const note = (tag: "key" | "exam", comment: string) =>
      store.upsertAnnotation({
        materialId: material.id,
        courseId: course.id,
        pageNumber: 1,
        kind: "note",
        tag,
        comment,
      });
    const { annotation: key } = await note("key", "Workshop team uses the blue card.");
    const visible = `[A:${key.id}]`;
    const other = `[A:${(await note("exam", "Review team uses a purple card.")).annotation.id}]`;
    const ink = await store.upsertAnnotation({
      materialId: material.id,
      courseId: course.id,
      pageNumber: 1,
      kind: "ink",
      tag: "key",
      strokes: [
        {
          color: "blue",
          width: 0.01,
          points: [
            [0.1, 0.1],
            [0.2, 0.2],
          ],
        },
      ],
    });
    const empty = `[A:${ink.annotation.id}]`;
    const { id: threadId } = await store.createThread("Synthetic note references");
    const turn = async (prompt: string, ...script: Step[]): Promise<ChatMessage> => {
      steps.push(...script);
      const contextItems: ChatContextItem[] = [
        {
          id: key.id,
          annotationId: key.id,
          materialId: material.id,
          kind: "annotation",
          label: "Fixture reference card",
          excerpt: "Workshop team uses the blue card.",
        },
      ];
      let done: ChatMessage | undefined;
      for await (const e of ai.streamChat(
        { prompt, threadId, providerId: "ollama", contextItems },
        AbortSignal.timeout(10_000),
      )) {
        if (e.type === "error") throw new Error(e.message);
        if (e.type === "done") done = e.message;
      }
      expect(steps).toEqual([]);
      return done!;
    };
    const unverified = "(annotation reference not verified)";
    const src = `[S:${source.id}]`;

    const first = await turn(
      "Read the key notes and course source.",
      { name: "get_source", args: { sourceId: source.id } },
      {
        name: "tool_call",
        args: { name: "annotations_list", arguments: { materialId: material.id, tag: "key" } },
      },
      `Source ${src}. Note ${visible}. Other ${other}. Empty ${empty}.`,
    );
    expect(first.content).toBe(
      `Source ${src}. Note ${visible}. Other ${unverified}. Empty ${unverified}.`,
    );
    expect(first.unverifiedClaims).toBe(true);

    // An attachment label and a previous turn's tool results are not evidence.
    const next = await turn("Was that checked?", `The attached note ${visible}.`);
    expect(next.content).toBe(`The attached note ${unverified}.`);
    expect(next.unverifiedClaims).toBe(true);

    const page = `[M:${material.id}:p1]`;
    const reread = await turn(
      "Read that page and cite both notes.",
      { name: "material_read_pages", args: { materialId: material.id, startPage: 1, endPage: 1 } },
      `Both notes ${visible} ${other} and the handout ${page}.`,
    );
    expect(reread.content).toBe(`Both notes ${visible} ${other} and the handout ${page}.`);
    expect(reread.unverifiedClaims).toBe(false);
  } finally {
    await store.close();
  }
});
