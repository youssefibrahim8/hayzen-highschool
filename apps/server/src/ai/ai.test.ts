import type {
  AiProviderId,
  ChatEvent,
  ChatMessage,
  ChatThread,
  ChatThreadDetail,
  Source,
  SourceId,
  ThreadId,
} from "@hayzen/contracts";
import { createDemoSemester } from "@hayzen/core";
import { MockLanguageModelV2, simulateReadableStream } from "ai/test";
import type { LanguageModel } from "ai";
import { describe, expect, it, vi } from "vitest";
import type { SecretStore, SemesterStore } from "../interfaces.js";
import { CHATGPT_SECRET_KEY } from "./chatgpt-oauth.js";
import { createAiService, providerKeySecret } from "./service.js";
import { createLanguageModel, type ModelFactory } from "./providers.js";
import { parseCliToolCall, effortArgs, streamLocalCliChat } from "./local-cli.js";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

type Meta = {
  id: AiProviderId;
  enabled: boolean;
  isDefault: boolean;
  model: string;
  baseUrl?: string;
  accountEmail?: string;
};

function memorySecrets(): SecretStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    isEncrypted: false,
    get: async (k) => data.get(k) ?? null,
    set: async (k, v) => void data.set(k, v),
    delete: async (k) => void data.delete(k),
  };
}

function fakeStore() {
  const metas = new Map<AiProviderId, Meta>();
  const threads = new Map<ThreadId, ChatThreadDetail>();
  const sources = new Map<string, Source>();
  let n = 0;
  const store = {
    async getProviderMeta(id: AiProviderId) {
      const m = metas.get(id);
      if (!m) return null;
      const { id: _id, ...rest } = m;
      return rest;
    },
    async saveProviderMeta(id: AiProviderId, meta: Omit<Meta, "id">) {
      const clean: Meta = {
        id,
        enabled: meta.enabled,
        isDefault: meta.isDefault,
        model: meta.model,
      };
      if (meta.baseUrl !== undefined) clean.baseUrl = meta.baseUrl;
      if (meta.accountEmail !== undefined) clean.accountEmail = meta.accountEmail;
      if (meta.isDefault) for (const other of metas.values()) other.isDefault = false;
      metas.set(id, clean);
    },
    async listProviderMeta() {
      return [...metas.values()];
    },
    async getSettings() {
      return { timezone: "America/Toronto" };
    },
    async getSource(id: SourceId) {
      return sources.get(id) ?? null;
    },
    async listThreads() {
      return [...threads.values()];
    },
    async getThread(id: ThreadId) {
      return threads.get(id) ?? null;
    },
    async createThread(title: string): Promise<ChatThread> {
      const now = new Date().toISOString();
      const t: ChatThreadDetail = {
        id: `thr_${++n}` as ThreadId,
        title,
        createdAt: now,
        updatedAt: now,
        messageCount: 0,
        messages: [],
      };
      threads.set(t.id, t);
      return t;
    },
    async appendMessage(message: ChatMessage) {
      const t = threads.get(message.threadId);
      if (!t) throw new Error("no thread");
      t.messages.push(message);
      t.messageCount++;
      return message;
    },
    async truncateThread(id: ThreadId, fromMessageId: string) {
      const t = threads.get(id);
      const at = t?.messages.findIndex((m) => m.id === fromMessageId) ?? -1;
      if (!t || at < 0) throw new Error("no message");
      const removed = t.messages.length - at;
      t.messages.splice(at);
      t.messageCount = t.messages.length;
      return removed;
    },
  };
  return { store: store as unknown as SemesterStore, metas, threads, sources };
}

async function collect(iter: AsyncIterable<ChatEvent>): Promise<ChatEvent[]> {
  const out: ChatEvent[] = [];
  for await (const e of iter) out.push(e);
  return out;
}

const usage = { inputTokens: 1, outputTokens: 1, totalTokens: 2 };
type StreamPart =
  Awaited<ReturnType<MockLanguageModelV2["doStream"]>> extends {
    stream: ReadableStream<infer Part>;
  }
    ? Part
    : never;

/** Step 1 calls get_source(src_real); step 2 answers citing a real and a fabricated source. */
function scriptedModel(): ModelFactory {
  let call = 0;
  return async () =>
    // Cast: the mock's optional fields conflict with exactOptionalPropertyTypes.
    new MockLanguageModelV2({
      doStream: async () => {
        call++;
        const chunks: StreamPart[] =
          call === 1
            ? [
                {
                  type: "tool-call",
                  toolCallId: "tc1",
                  toolName: "get_source",
                  input: JSON.stringify({ sourceId: "src_real" }),
                },
                { type: "finish", finishReason: "tool-calls", usage },
              ]
            : [
                { type: "response-metadata", modelId: "claude-opus-5-5" },
                { type: "text-start", id: "t1" },
                { type: "text-delta", id: "t1", delta: "The midterm is worth 25% [S:src_real]" },
                {
                  type: "text-delta",
                  id: "t1",
                  delta: " and the final is open book [S:src_fake].",
                },
                { type: "text-end", id: "t1" },
                { type: "finish", finishReason: "stop", usage },
              ];
        return { stream: simulateReadableStream({ chunks }) };
      },
    }) as unknown as LanguageModel;
}

describe("AiService providers", () => {
  it("keeps Claude available when Gemini stalls and another credential read fails", async () => {
    const { store } = fakeStore();
    const secrets = memorySecrets();
    const ai = createAiService({
      store,
      secrets: {
        ...secrets,
        async get(key) {
          if (key === providerKeySecret("gemini")) return new Promise<never>(() => {});
          if (key === providerKeySecret("anthropic")) throw new Error("keychain unavailable");
          return secrets.get(key);
        },
      },
    });
    await ai.saveProvider({ id: "claude_cli", enabled: true });
    vi.useFakeTimers();
    try {
      const listing = ai.listProviders();
      await vi.advanceTimersByTimeAsync(2_000);
      const list = await listing;
      expect(list).toHaveLength(8);
      expect(list.find((p) => p.id === "claude_cli")).toMatchObject({
        enabled: true,
        isDefault: true,
      });
      expect(list.filter((p) => p.unavailable).map((p) => p.id)).toEqual(["anthropic", "gemini"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("uses only visible ChatGPT models in account order and sends the selected slug", async () => {
    const { store } = fakeStore();
    const secrets = memorySecrets();
    secrets.data.set(
      CHATGPT_SECRET_KEY,
      JSON.stringify({
        clientId: "test",
        accessToken: "fake-access",
        expiresAt: Date.now() + 3_600_000,
      }),
    );
    await store.saveProviderMeta("chatgpt_oauth", {
      enabled: true,
      isDefault: true,
      model: "gpt-5-mini",
    });
    const fetch = vi.fn(async () =>
      Response.json({
        models: [
          { slug: "hidden", visibility: "hide" },
          { slug: "test-b", display_name: "First", visibility: "list" },
          { slug: "test-a", display_name: "Second", visibility: "list" },
          { slug: "test-b", visibility: "list" },
          { id: "wrong-shape" },
        ],
      }),
    );
    const modelFactory = vi.fn(scriptedModel());
    const ai = createAiService({ store, secrets, fetch, modelFactory });
    expect((await ai.listProviders())[0]?.model).toBe("default");
    expect(fetch).not.toHaveBeenCalled();
    const catalog = await ai.testProvider("chatgpt_oauth");
    expect(catalog).toMatchObject({
      ok: true,
      models: ["test-b", "test-a"],
      modelNames: { "test-b": "First", "test-a": "Second" },
    });
    expect(fetch).toHaveBeenCalledWith(
      "https://api.openai.com/v1/models",
      expect.objectContaining({
        headers: expect.objectContaining({ authorization: "Bearer fake-access" }),
      }),
    );
    expect(JSON.stringify(catalog)).not.toContain("fake-access");
    for (const model of [undefined, "test-a"]) {
      await collect(
        ai.streamChat(
          { prompt: "hello", ...(model ? { model } : {}) },
          new AbortController().signal,
        ),
      );
      expect(modelFactory).toHaveBeenLastCalledWith(
        expect.objectContaining({ model: model ?? "test-b" }),
      );
    }
    fetch.mockImplementation(async () => new Response(null, { status: 503 }));
    expect(await ai.testProvider("chatgpt_oauth")).toMatchObject({
      ok: false,
      models: ["test-b", "test-a"],
    });
    fetch.mockImplementation(async () => new Response(null, { status: 403 }));
    expect(await ai.testProvider("chatgpt_oauth")).toMatchObject({ ok: false, models: [] });
    fetch.mockImplementation(async () =>
      Response.json({ models: [{ slug: "new", visibility: "list" }] }),
    );
    expect(await ai.testProvider("chatgpt_oauth")).toMatchObject({ ok: true, models: ["new"] });
    const rejected = await collect(
      ai.streamChat({ prompt: "hello", model: "test-a" }, new AbortController().signal),
    );
    expect(rejected.at(-1)).toMatchObject({ type: "error", code: "Unavailable" });
    expect(modelFactory).toHaveBeenCalledTimes(2);
    await ai.chatGptSignOut();
    expect((await ai.testProvider("chatgpt_oauth")).models).toBeUndefined();
  });

  it("uses chat-completions models for Ollama and compatible endpoints", async () => {
    const ollama = await createLanguageModel({ id: "ollama", model: "llama3.2" });
    const compat = await createLanguageModel({
      id: "openai_compat",
      model: "gpt-4.1-mini",
      apiKey: "k",
    });
    const chatgpt = await createLanguageModel({
      id: "chatgpt_oauth",
      model: "gpt-5-mini",
      apiKey: "k",
    });
    expect(ollama.constructor.name).toBe("OpenAIChatLanguageModel");
    expect(compat.constructor.name).toBe("OpenAIChatLanguageModel");
    expect(chatgpt.constructor.name).toBe("OpenAIResponsesLanguageModel");
  });

  it("never returns secrets — only hasKey", async () => {
    const secrets = memorySecrets();
    const { store } = fakeStore();
    const ai = createAiService({ store, secrets });

    const saved = await ai.saveProvider({
      id: "anthropic",
      apiKey: "sk-ant-SECRET123",
      model: "claude-x",
    });
    expect(saved.hasKey).toBe(true);
    expect(saved.enabled).toBe(true);
    expect(saved.isDefault).toBe(true);
    expect(saved.model).toBe("claude-x");
    expect(JSON.stringify(saved)).not.toContain("SECRET123");
    expect(secrets.data.get(providerKeySecret("anthropic"))).toBe("sk-ant-SECRET123");

    const list = await ai.listProviders();
    expect(list).toHaveLength(8);
    expect(JSON.stringify(list)).not.toContain("SECRET123");
    expect(list.find((p) => p.id === "gemini")?.hasKey).toBe(false);
    expect(list.find((p) => p.id === "ollama")?.hasKey).toBe(true);
    expect(list.find((p) => p.id === "ollama")?.requiresKey).toBe(false);
  });

  it("defaults a new Anthropic key to claude-sonnet-5-5", async () => {
    const { store } = fakeStore();
    const ai = createAiService({ store, secrets: memorySecrets() });
    // Anthropic retired claude-sonnet-4-5, the previous default, on 2026-11-30.
    const saved = await ai.saveProvider({ id: "anthropic", apiKey: "sk-ant-test" });
    expect(saved.model).toBe("claude-sonnet-5-5");
  });

  it("moves a key saved with the retired claude-sonnet-4-5 default onto the current default", async () => {
    const { store } = fakeStore();
    await store.saveProviderMeta("anthropic", {
      enabled: true,
      isDefault: true,
      model: "claude-sonnet-4-5",
    });
    const ai = createAiService({ store, secrets: memorySecrets() });
    const list = await ai.listProviders();
    expect(list.find((p) => p.id === "anthropic")?.model).toBe("claude-sonnet-5-5");
  });

  it("saves config, keeps key when omitted, and removes cleanly", async () => {
    const secrets = memorySecrets();
    const { store } = fakeStore();
    const ai = createAiService({ store, secrets });

    await ai.saveProvider({
      id: "openai_compat",
      apiKey: "sk-abc",
      baseUrl: "https://openrouter.ai/api/v1",
    });
    const updated = await ai.saveProvider({ id: "openai_compat", model: "gpt-4.1" });
    expect(updated.hasKey).toBe(true);
    expect(updated.model).toBe("gpt-4.1");
    expect(updated.baseUrl).toBe("https://openrouter.ai/api/v1");

    // Only one default at a time.
    await ai.saveProvider({ id: "ollama", enabled: true, isDefault: true });
    const list = await ai.listProviders();
    expect(list.filter((p) => p.isDefault).map((p) => p.id)).toEqual(["ollama"]);

    const removed = await ai.removeProvider("openai_compat");
    expect(removed.hasKey).toBe(false);
    expect(removed.enabled).toBe(false);
    expect(secrets.data.has(providerKeySecret("openai_compat"))).toBe(false);

    await expect(ai.saveProvider({ id: "chatgpt_oauth", apiKey: "nope" })).rejects.toThrow();
  });

  it("chatGPT status reads only from SecretStore and sign-out deletes it", async () => {
    const secrets = memorySecrets();
    const { store } = fakeStore();
    const ai = createAiService({ store, secrets });
    expect((await ai.chatGptStatus()).signedIn).toBe(false);

    secrets.data.set(
      CHATGPT_SECRET_KEY,
      JSON.stringify({
        clientId: "oaiapp_x",
        accessToken: "at-SECRET",
        refreshToken: "rt-SECRET",
        expiresAt: Date.now() + 3_600_000,
        email: "student@example.com",
        scopes: [],
      }),
    );
    const status = await ai.chatGptStatus();
    expect(status.signedIn).toBe(true);
    expect(status.email).toBe("student@example.com");
    const chatgpt = (await ai.listProviders()).find((p) => p.id === "chatgpt_oauth");
    expect(chatgpt?.hasKey).toBe(true);
    expect(JSON.stringify(chatgpt)).not.toContain("SECRET");

    await ai.chatGptSignOut();
    expect(secrets.data.has(CHATGPT_SECRET_KEY)).toBe(false);
    expect((await ai.chatGptStatus()).signedIn).toBe(false);
  });
});

describe("AiService chat", () => {
  it("yields a helpful error when no provider is configured", async () => {
    const { store, threads } = fakeStore();
    const ai = createAiService({ store, secrets: memorySecrets() });
    const events = await collect(
      ai.streamChat({ prompt: "When is my midterm?" }, new AbortController().signal),
    );
    expect(events).toHaveLength(1);
    const [e] = events;
    expect(e?.type).toBe("error");
    if (e?.type === "error") {
      expect(e.code).toBe("NoProvider");
      expect(e.message).toMatch(/Settings/);
      expect(e.message).toMatch(/ChatGPT/);
      expect(e.message).toMatch(/Ollama/);
    }
    expect(threads.size).toBe(0);
  });

  it("emits citations only for source IDs returned by tools this turn", async () => {
    const { store, threads, sources } = fakeStore();
    sources.set("src_real", { id: "src_real", title: "Syllabus" } as unknown as Source);
    const secrets = memorySecrets();
    const ai = createAiService({ store, secrets, modelFactory: scriptedModel() });
    await ai.saveProvider({ id: "anthropic", apiKey: "sk-test" });

    const events = await collect(
      ai.streamChat({ prompt: "Tell me about COMP 3005" }, new AbortController().signal),
    );
    const types = events.map((e) => e.type);
    expect(types).toContain("tool-call");
    expect(types).toContain("tool-result");
    expect(types).toContain("text-delta");

    const citations = events.flatMap((e) => (e.type === "citation" ? [e.sourceId] : []));
    expect(citations).toEqual(["src_real"]);

    const done = events.at(-1);
    expect(done?.type).toBe("done");
    if (done?.type === "done") {
      expect(done.message.verifiedSourceIds).toEqual(["src_real"]);
      expect(done.message.unverifiedClaims).toBe(true);
      expect(done.message.content).toContain("[S:src_real]");
      expect(done.message.content).not.toContain("src_fake");
      expect(done.message.toolCalls[0]?.name).toBe("get_source");
      expect(done.message.providerId).toBe("anthropic");
      expect(done.message.model).toBe("claude-opus-5-5");
      expect(done.message.usage).toMatchObject({ input: 2, output: 2, images: 0, toolErrors: 0 });
    }

    const [thread] = [...threads.values()];
    expect(thread?.messages.map((m) => m.role)).toEqual(["user", "assistant"]);
  });

  it("retains a tool-only course and the beginning of a long mock exam across conversational follow-ups", async () => {
    const { store } = fakeStore();
    const semester = createDemoSemester();
    semester.courses = semester.courses.filter((c) => c.code === "SYSC 2310");
    Object.assign(store, { getSemester: async () => semester });
    const prompts: string[] = [];
    const exam =
      "First concept: sequential circuits. " +
      "Practice question. ".repeat(160) +
      "Last: counters.";
    const model = new MockLanguageModelV2({
      doStream: async ({ prompt, tools }) => {
        prompts.push(JSON.stringify({ prompt, tools }));
        const chunks: StreamPart[] =
          prompts.length === 1
            ? [
                {
                  type: "tool-call",
                  toolCallId: "course",
                  toolName: "get_course",
                  input: '{"courseCode":"SYSC 2310"}',
                },
                { type: "finish", finishReason: "tool-calls", usage },
              ]
            : [
                { type: "text-start", id: "reply" },
                {
                  type: "text-delta",
                  id: "reply",
                  delta: prompts.length === 2 ? exam : "Which course?",
                },
                { type: "text-end", id: "reply" },
                { type: "finish", finishReason: "stop", usage },
              ];
        return { stream: simulateReadableStream({ chunks }) };
      },
    });
    const ai = createAiService({
      store,
      secrets: memorySecrets(),
      modelFactory: async () => model as unknown as LanguageModel,
    });
    await ai.saveProvider({ id: "ollama", enabled: true });
    const { signal } = new AbortController();
    const first = await collect(
      ai.streamChat({ prompt: "Make a sample final based on the lecture notes." }, signal),
    );
    expect(first.at(-1)).toMatchObject({ type: "done", message: { content: exam } });
    expect(prompts[1]).toContain("SYSC 2310");
    expect(prompts[1]).not.toContain("gradeSummary");
    const threadId = first.at(-1)!.threadId;
    for (const prompt of [
      "find me a youtube video to learn the first concepts",
      "the course we were just talking about ifiot",
    ]) {
      const events = await collect(ai.streamChat({ threadId, prompt }, signal));
      expect(events.at(-1)?.type).toBe("done");
      const sent = prompts.at(-1)!;
      expect(sent).toContain("SYSC 2310");
      expect(sent).toContain(exam);
      expect(sent).not.toContain("COMP 3005");
      expect(sent).not.toContain("For course questions call get_course first");
      expect(sent).not.toContain("Begin a session with one plan");
      expect(sent.split(prompt)).toHaveLength(2);
    }
    await collect(ai.streamChat({ prompt: "New chat" }, signal));
    expect(prompts.at(-1)).not.toContain("SYSC 2310");
    expect(prompts.at(-1)).not.toContain(exam);
  });

  it("turns a streamed study exercise into saved native content without a provider grading call", async () => {
    const { store, threads } = fakeStore();
    const modelFactory = vi.fn(
      textModel([
        "Find the midpoint.\n```stu",
        'dy\n{"type":"quiz","title":"Bisection","questions":[{"prompt":"Midpoint of 1 and 5?","answer":3,"skill":"Bisection"}]}',
        "\n```",
      ]),
    );
    const ai = createAiService({ store, secrets: memorySecrets(), modelFactory });
    await ai.saveProvider({ id: "ollama", model: "local", enabled: true });
    const events = await collect(
      ai.streamChat({ prompt: "Quiz me on bisection" }, new AbortController().signal),
    );
    const done = events.at(-1)!;
    expect(done.type).toBe("done");
    const message = threads.get(done.threadId)?.messages.at(-1);
    expect(message?.study?.blocks[0]).toMatchObject({ type: "quiz", title: "Bisection" });
    expect(message?.content).not.toContain('"answer"');
    expect(modelFactory).toHaveBeenCalledTimes(1);
  });

  it("reports a readable message when a provider rejects with a plain object", async () => {
    const { store } = fakeStore();
    const ai = createAiService({
      store,
      secrets: memorySecrets(),
      modelFactory: () => {
        throw { error: { message: "Quota exceeded for this key." } };
      },
    });
    await ai.saveProvider({ id: "anthropic", apiKey: "sk-test" });
    const events = await collect(ai.streamChat({ prompt: "hello" }, new AbortController().signal));
    expect(events.at(-1)).toMatchObject({ type: "error", message: "Quota exceeded for this key." });
  });

  it("regenerates or edits by replacing the last exchange instead of appending to it", async () => {
    const { store, threads } = fakeStore();
    const ai = createAiService({
      store,
      secrets: memorySecrets(),
      modelFactory: textModel(["Answer one."]),
    });
    await ai.saveProvider({ id: "anthropic", apiKey: "sk-test" });
    const first = await collect(
      ai.streamChat({ prompt: "Whn is my midterm?" }, new AbortController().signal),
    );
    const threadId = first.at(-1)!.threadId;
    const userMessage = threads.get(threadId)!.messages[0]!;

    const again = await collect(
      ai.streamChat(
        { threadId, prompt: "When is my midterm?", replaceFromMessageId: userMessage.id },
        new AbortController().signal,
      ),
    );
    expect(again.at(-1)?.type).toBe("done");
    const messages = threads.get(threadId)!.messages;
    expect(messages.map((m) => [m.role, m.content])).toEqual([
      ["user", "When is my midterm?"],
      ["assistant", "Answer one."],
    ]);
  });

  it("shows a circled area's picture to the model for that turn without storing it in the thread", async () => {
    const { store, threads } = fakeStore();
    const prompts: unknown[] = [];
    const seeing: ModelFactory = async () =>
      new MockLanguageModelV2({
        doStream: async (options) => {
          prompts.push(options.prompt);
          return {
            stream: simulateReadableStream({
              chunks: [
                { type: "text-start", id: "t1" },
                { type: "text-delta", id: "t1", delta: "That says Mealy." },
                { type: "text-end", id: "t1" },
                { type: "finish", finishReason: "stop", usage },
              ] as StreamPart[],
            }),
          };
        },
      }) as unknown as LanguageModel;
    const ai = createAiService({ store, secrets: memorySecrets(), modelFactory: seeing });
    await ai.saveProvider({ id: "anthropic", apiKey: "sk-test" });
    const image = `data:image/jpeg;base64,${Buffer.from("fake-jpeg").toString("base64")}`;
    const events = await collect(
      ai.streamChat(
        {
          prompt: "What did I write here?",
          contextItems: [
            {
              kind: "selection",
              id: "sel_1",
              label: "Week 5 notes",
              pageNumber: 2,
              excerpt: "Moore vs",
              image,
            },
          ],
        },
        new AbortController().signal,
      ),
    );
    expect(events.at(-1)?.type).toBe("done");
    const sent = JSON.stringify(prompts[0]);
    expect(sent).toContain('"mediaType":"image/jpeg"');
    expect(sent).toContain("Area the student circled on Week 5 notes");
    expect(sent).toContain('Printed text inside it: \\"Moore vs\\"');
    const stored = threads.get(events.at(-1)!.threadId)!.messages[0]!;
    expect(stored.contextItems).toEqual([
      { kind: "selection", id: "sel_1", label: "Week 5 notes", pageNumber: 2, excerpt: "Moore vs" },
    ]);
  });

  it("refuses to replace a message that isn't a user message in this thread", async () => {
    const { store, threads } = fakeStore();
    const ai = createAiService({
      store,
      secrets: memorySecrets(),
      modelFactory: textModel(["Hi."]),
    });
    await ai.saveProvider({ id: "anthropic", apiKey: "sk-test" });
    const first = await collect(ai.streamChat({ prompt: "Hello" }, new AbortController().signal));
    const threadId = first.at(-1)!.threadId;
    const assistant = threads.get(threadId)!.messages[1]!;

    const events = await collect(
      ai.streamChat(
        { threadId, prompt: "Hello", replaceFromMessageId: assistant.id },
        new AbortController().signal,
      ),
    );
    expect(events.map((e) => e.type)).toEqual(["error"]);
    expect(threads.get(threadId)!.messages).toHaveLength(2);
  });

  it("keeps the part of an answer that arrived before the student stopped it", async () => {
    const { store, threads } = fakeStore();
    const ai = createAiService({
      store,
      secrets: memorySecrets(),
      modelFactory: textModel(["Start by ", "reviewing", " chapter 3."]),
    });
    await ai.saveProvider({ id: "anthropic", apiKey: "sk-test" });
    const controller = new AbortController();
    const events: ChatEvent[] = [];
    for await (const e of ai.streamChat({ prompt: "How do I study?" }, controller.signal)) {
      events.push(e);
      if (e.type === "text-delta") controller.abort();
    }
    const done = events.at(-1);
    expect(done?.type).toBe("done");
    if (done?.type === "done") {
      expect(done.message.stopped).toBe(true);
      expect(done.message.content).toBe("Start by ");
    }
    expect(threads.get(done!.threadId)!.messages.map((m) => m.role)).toEqual(["user", "assistant"]);
  });
});

/** Streams the given text chunks as one plain answer, with no tool calls. */
function textModel(chunks: ReadonlyArray<string>): ModelFactory {
  return async () =>
    new MockLanguageModelV2({
      doStream: async () => ({
        stream: simulateReadableStream({
          chunks: [
            { type: "text-start", id: "t1" },
            ...chunks.map((delta): StreamPart => ({ type: "text-delta", id: "t1", delta })),
            { type: "text-end", id: "t1" },
            { type: "finish", finishReason: "stop", usage } as StreamPart,
          ],
        }),
      }),
    }) as unknown as LanguageModel;
}

describe("local CLI reasoning effort", () => {
  it("passes --effort to Claude Code and model_reasoning_effort to Codex", () => {
    expect(effortArgs("claude_cli", "high")).toEqual(["--effort", "high"]);
    expect(effortArgs("codex_cli", "low")).toEqual(["-c", "model_reasoning_effort=low"]);
  });
  it("caps Codex at xhigh and leaves the flag off when no effort is chosen", () => {
    expect(effortArgs("codex_cli", "max")).toEqual(["-c", "model_reasoning_effort=xhigh"]);
    expect(effortArgs("claude_cli", undefined)).toEqual([]);
    expect(effortArgs("agy_cli", "high")).toEqual([]);
  });
});

it("accepts only standalone structured local tool requests", () => {
  const request = 'HAYZEN_TOOL {"name":"get_course","args":{"courseCode":"TEST"}}';
  expect(parseCliToolCall(request)?.name).toBe("get_course");
  expect(parseCliToolCall("Example: " + request)).toBeNull();
  expect(parseCliToolCall(request + " trailing text")).toBeNull();
});

describe("local CLI streaming", () => {
  it.skipIf(process.platform === "win32")(
    "ends the turn promptly when cancelled even if the CLI ignores SIGTERM",
    async () => {
      const home = mkdtempSync(join(tmpdir(), "hayzen-cli-home-"));
      const bin = join(home, ".local", "bin");
      mkdirSync(bin, { recursive: true });
      const script = join(bin, "codex");
      writeFileSync(
        script,
        `#!${process.execPath}\nprocess.on("SIGTERM", () => {});\nsetInterval(() => {}, 1000);\n`,
      );
      chmodSync(script, 0o755);
      vi.stubEnv("HOME", home);
      const ac = new AbortController();
      try {
        const stream = streamLocalCliChat({
          id: "codex_cli",
          model: "default",
          systemPrompt: "",
          contextText: "",
          history: [],
          prompt: "hi",
          signal: ac.signal,
        });
        const finished = (async () => {
          for await (const _ of stream) {
            // no output expected
          }
          return "ended";
        })();
        setTimeout(() => ac.abort(), 200);
        const outcome = await Promise.race([
          finished,
          new Promise((r) => setTimeout(() => r("hung"), 2_000)),
        ]);
        expect(outcome).toBe("ended");
      } finally {
        vi.unstubAllEnvs();
        await new Promise((r) => setTimeout(r, 3_200));
        rmSync(home, { recursive: true, force: true });
      }
    },
    10_000,
  );
});
