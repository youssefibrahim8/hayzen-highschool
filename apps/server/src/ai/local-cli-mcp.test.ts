import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type ChatEvent, SourceSchema } from "@hayzen/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDevFileSecretStore } from "../secrets/file-secret-store.js";
import { createSqliteSemesterStore } from "../store/sqlite-store.js";
import { cleanupTempDirs, makeTempDir } from "../test-support.js";
import { codexImages, openCodexTurnTransport } from "./local-cli-mcp.js";
import { createAiService } from "./service.js";

const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgKN4NAAGlAS9lcKqSAAAAAElFTkSuQmCC";

afterEach(() => {
  vi.unstubAllEnvs();
  cleanupTempDirs();
});

describe("turn-scoped MCP", () => {
  it("enforces bearer auth, origin/method/size checks, allowlist, and call cap", async () => {
    const invoke = vi.fn(async () => ({ count: 4 }));
    const turn = await openCodexTurnTransport({
      images: [],
      tools: [
        {
          name: "count_tiles",
          description: "Count the tiles.",
          inputSchema: { type: "object" },
          annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
        },
      ],
      call: invoke,
      limit: 2,
      signal: new AbortController().signal,
    });
    const rpc = (method: string, params?: unknown, headers: Record<string, string> = {}) =>
      fetch(turn.url, {
        method: "POST",
        headers: { authorization: "Bearer " + turn.secret, ...headers },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      });
    try {
      expect((await rpc("ping", {}, { authorization: "" })).status).toBe(401);
      expect((await rpc("ping", {}, { origin: "https://example.test" })).status).toBe(403);
      expect(
        (
          await fetch(turn.url.replace("/mcp", "/other"), {
            method: "POST",
            headers: { authorization: "Bearer " + turn.secret },
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await fetch(turn.url, {
            method: "GET",
            headers: { authorization: "Bearer " + turn.secret },
          })
        ).status,
      ).toBe(405);
      expect(
        (
          await fetch(turn.url, {
            method: "POST",
            headers: { authorization: "Bearer " + turn.secret },
            body: "x".repeat(260 * 1024),
          })
        ).status,
      ).toBe(400);
      expect(
        await (await rpc("initialize", { protocolVersion: "2025-06-18" })).json(),
      ).toMatchObject({ result: { protocolVersion: "2025-06-18" } });
      expect(await (await rpc("tools/list")).json()).toMatchObject({
        result: { tools: [{ name: "count_tiles" }] },
      });
      expect(await (await rpc("tools/call", { name: "another_tool" })).json()).toMatchObject({
        result: { isError: true },
      });
      const calls = await Promise.all(
        Array.from({ length: 3 }, () => rpc("tools/call", { name: "count_tiles" })),
      );
      const replies = await Promise.all(calls.map((response) => response.json()));
      expect(replies).toContainEqual(
        expect.objectContaining({ result: expect.objectContaining({ isError: true }) }),
      );
      expect(invoke).toHaveBeenCalledTimes(2);
    } finally {
      await turn.dispose();
    }
    expect(existsSync(turn.cwd)).toBe(false);
    await expect(rpc("ping")).rejects.toThrow();
  });

  it("stages only recognized image bytes and removes them on dispose", async () => {
    const images = codexImages([
      { data: PNG, mediaType: "image/png" },
      { data: PNG, mediaType: "image/jpeg" },
    ]);
    const turn = await openCodexTurnTransport({
      images,
      tools: [],
      call: async () => ({}),
      limit: 2,
      signal: new AbortController().signal,
    });
    try {
      expect(turn.imagePaths).toHaveLength(1);
      expect(readFileSync(turn.imagePaths[0]!).toString("base64")).toBe(PNG);
    } finally {
      await turn.dispose();
    }
    expect(existsSync(turn.imagePaths[0]!)).toBe(false);
  });
});

const FIXTURE_CLI = String.raw`
const assert = require("node:assert/strict");
const fs = require("node:fs");
const args = process.argv.slice(2);
if (args.includes("--help")) {
  console.log(process.env.HAYZEN_TEST_LEGACY ? "legacy help" : "--ephemeral --ignore-user-config --image");
  return;
}
(async () => {
  let prompt = "";
  for await (const chunk of process.stdin) prompt += chunk;
  const reports = process.env.HAYZEN_TEST_REPORT;
  const emit = (event) => console.log(JSON.stringify(event));
  if (process.env.HAYZEN_TEST_LEGACY) {
    fs.appendFileSync(reports, JSON.stringify({ prompt, args }) + "\n");
    emit({ type: "item.completed", item: { type: "agent_message", text: "Text only." } });
    return;
  }
  const entry = args.find((arg) => arg.startsWith("mcp_servers.hayzen.url="));
  const url = JSON.parse(entry.slice(entry.indexOf("=") + 1));
  const secret = process.env.HAYZEN_TURN_MCP_CAPABILITY;
  const image = args.includes("--image") ? args[args.indexOf("--image") + 1] : null;
  assert(args.includes("--ignore-user-config"));
  assert(args.includes("--ephemeral"));
  assert(args.includes("shell_tool"));
  assert(!args.some((arg) => arg.includes(secret)));
  assert(!prompt.includes("HAYZEN_TOOL"));
  assert(!prompt.includes("DETERMINISTIC GRADE STANDING"));
  let id = 0;
  const rpc = async (method, params) => {
    const response = await fetch(url, {
      method: "POST",
      headers: { authorization: "Bearer " + secret },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }),
    });
    assert.equal(response.status, 200);
    return (await response.json()).result;
  };
  const version = await rpc("initialize", { protocolVersion: "2025-03-26" });
  assert.equal(version.protocolVersion, "2025-03-26");
  const list = await rpc("tools/list");
  assert(list.tools.some((tool) => tool.name === "get_source"));
  assert(list.tools.some((tool) => tool.name === "list_terms"));
  assert(list.tools.some((tool) => tool.name === "propose_change" && !tool.annotations.readOnlyHint));
  const forbidden = new Set([
    "tool_search",
    "tool_call",
    "browser",
    "annotation_add_ai_note",
    "flashcard_create_batch",
    "flashcard_review_record",
  ]);
  assert(!list.tools.some((tool) => forbidden.has(tool.name)));
  fs.appendFileSync(
    reports,
    JSON.stringify({
      prompt,
      url,
      cwd: process.cwd(),
      image,
      bytes: image && fs.readFileSync(image).toString("base64"),
    }) + "\n",
  );
  const first = await rpc("tools/call", { name: "get_source", arguments: { sourceId: "src_fixture_outline" } });
  assert.equal(first.isError, undefined);
  assert.equal(JSON.parse(first.content[0].text).title, "Synthetic outline");
  if (process.env.HAYZEN_TEST_PAUSE) {
    setInterval(() => {}, 1000);
    return;
  }
  const second = await rpc("tools/call", { name: "get_source", arguments: { sourceId: "src_fixture_weights" } });
  assert.equal(second.isError, undefined);
  assert.equal(JSON.parse(second.content[0].text).title, "Synthetic assignment table");
  const assessmentId = process.env.HAYZEN_TEST_PROPOSAL_ASSESSMENT;
  if (assessmentId) {
    const proposal = await rpc("tools/call", {
      name: "propose_change",
      arguments: {
        assessmentId,
        field: "notes",
        newNotes: "Synthetic draft",
        reason: "Student requested this draft",
      },
    });
    assert.equal(proposal.isError, undefined);
    assert.equal(JSON.parse(proposal.content[0].text).status, "pending");
  }
  emit({ type: "item.completed", item: { type: "agent_message", text: "Outline [S:src_fixture_outline] and table [S:src_fixture_weights]. [S:src_unverified]" } });
  emit({ type: "turn.completed", usage: { input_tokens: 20, output_tokens: 7 } });
})().catch((error) => { console.error(error); process.exitCode = 1; });
`;

function setupFixture() {
  const home = makeTempDir("hayzen-codex-fixture-");
  if (process.platform === "win32") {
    const npmDir = join(home, "npm");
    mkdirSync(npmDir, { recursive: true });
    writeFileSync(join(npmDir, "codex.js"), FIXTURE_CLI);
    writeFileSync(join(npmDir, "codex.cmd"), '@echo off\r\nnode "%~dp0\\codex.js" %*\r\n');
    vi.stubEnv("APPDATA", home);
  } else {
    const bin = join(home, ".local", "bin");
    mkdirSync(bin, { recursive: true });
    const cli = join(bin, "codex");
    writeFileSync(cli, "#!" + process.execPath + "\n" + FIXTURE_CLI);
    chmodSync(cli, 0o755);
    vi.stubEnv("HOME", home);
  }
  const report = join(home, "report.jsonl");
  vi.stubEnv("HAYZEN_TEST_REPORT", report);
  const dataDir = makeTempDir("hayzen-ask-fixture-");
  const store = createSqliteSemesterStore({ dataDir });
  const ai = createAiService({ store, secrets: createDevFileSecretStore(dataDir) });
  return {
    store,
    ai,
    reports: () =>
      readFileSync(report, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line)),
  };
}

async function seed(store: ReturnType<typeof setupFixture>["store"]) {
  const observedAt = new Date("2026-01-01").toISOString();
  await store.upsertSources([
    SourceSchema.parse({
      id: "src_fixture_outline",
      kind: "syllabus",
      title: "Synthetic outline",
      quote: "The paper is due on Tuesday.",
      location: "page 1",
      authority: "official",
      observedAt,
    }),
    SourceSchema.parse({
      id: "src_fixture_weights",
      kind: "syllabus",
      title: "Synthetic assignment table",
      quote: "Paper 25%; exam 75%.",
      location: "page 2",
      authority: "official",
      observedAt,
    }),
  ]);
}

async function gather(stream: AsyncIterable<ChatEvent>): Promise<ChatEvent[]> {
  const events: ChatEvent[] = [];
  for await (const event of stream) events.push(event);
  return events;
}

const SELECTION_ITEM = [
  {
    kind: "selection" as const,
    id: "synthetic-crop",
    label: "Test diagram",
    image: "data:image/png;base64," + PNG,
  },
];

describe("Ask through a scripted Codex executable", () => {
  it("runs two native tools in one process, keeps citation rules and replays only text next turn", async () => {
    const { ai, store, reports } = setupFixture();
    try {
      await seed(store);
      const signal = new AbortController().signal;
      const first = await gather(
        ai.streamChat(
          {
            providerId: "codex_cli",
            prompt: "Read this diagram and its outline.",
            contextItems: SELECTION_ITEM,
          },
          signal,
        ),
      );
      expect(first.map((e) => e.type)).toEqual([
        "tool-call",
        "tool-result",
        "tool-call",
        "tool-result",
        "text-delta",
        "citation",
        "citation",
        "done",
      ]);
      expect(first.at(-1)).toMatchObject({
        type: "done",
        message: {
          content: "Outline [S:src_fixture_outline] and table [S:src_fixture_weights].",
          unverifiedClaims: true,
          usage: { images: 1, input: 20, output: 7, toolErrors: 0 },
        },
      });
      expect(reports()).toHaveLength(1);
      expect(reports()[0]?.bytes).toBe(PNG);
      expect(existsSync(reports()[0]?.image)).toBe(false);
      expect(existsSync(reports()[0]?.cwd)).toBe(false);
      const threadId = first.at(-1)!.threadId;
      const detail = await store.getThread(threadId);
      expect(detail?.messages[0]?.contextItems?.[0]?.image).toBeUndefined();

      const second = await gather(
        ai.streamChat(
          { threadId, providerId: "codex_cli", prompt: "What about the table?" },
          signal,
        ),
      );
      expect(second.at(-1)).toMatchObject({ type: "done", message: { usage: { images: 0 } } });
      expect(reports()).toHaveLength(2);
      expect(reports()[1]?.image).toBeNull();
      expect(reports()[1]?.prompt).toContain("Read this diagram and its outline.");
      expect(reports()[1]?.prompt).not.toContain(PNG);
      expect(reports()[1]?.url).not.toBe(reports()[0]?.url);
    } finally {
      await store.close();
    }
  }, 15_000);

  it("queues a local Inbox proposal without editing the assessment", async () => {
    const { ai, store } = setupFixture();
    try {
      const semester = await store.loadDemo();
      const assessment = semester.assessments[0]!;
      await seed(store);
      vi.stubEnv("HAYZEN_TEST_PROPOSAL_ASSESSMENT", assessment.id);
      const events = await gather(
        ai.streamChat(
          { providerId: "codex_cli", prompt: "Propose adding a synthetic draft note." },
          new AbortController().signal,
        ),
      );
      const proposed = events.find((event) => event.type === "change-proposed");
      expect(proposed?.type).toBe("change-proposed");
      const after = await store.getSemester();
      expect(after.assessments.find(({ id }) => id === assessment.id)?.notes ?? null).toBe(
        assessment.notes ?? null,
      );
      expect(after.changes.find((change) => change.id === proposed?.changeId)).toMatchObject({
        entityId: assessment.id,
        field: "notes",
        status: "pending",
      });
    } finally {
      await store.close();
    }
  }, 15_000);

  it("stops the current turn and removes its bridge, cwd, and image on cancellation", async () => {
    const { ai, store, reports } = setupFixture();
    try {
      await seed(store);
      vi.stubEnv("HAYZEN_TEST_PAUSE", "1");
      const controller = new AbortController();
      const events: ChatEvent[] = [];
      for await (const event of ai.streamChat(
        { providerId: "codex_cli", prompt: "Read my diagram.", contextItems: SELECTION_ITEM },
        controller.signal,
      )) {
        events.push(event);
        if (event.type === "tool-result") controller.abort();
      }
      expect(events.at(-1)).toMatchObject({ type: "error", message: "Stopped." });
      expect(existsSync(reports()[0]?.image)).toBe(false);
      expect(existsSync(reports()[0]?.cwd)).toBe(false);
      await expect(fetch(reports()[0]?.url)).rejects.toThrow();
    } finally {
      await store.close();
    }
  }, 15_000);

  it("keeps the existing text-only path when Codex lacks isolation flags", async () => {
    const { ai, store, reports } = setupFixture();
    try {
      vi.stubEnv("HAYZEN_TEST_LEGACY", "1");
      const events = await gather(
        ai.streamChat(
          { providerId: "codex_cli", prompt: "Read my diagram.", contextItems: SELECTION_ITEM },
          new AbortController().signal,
        ),
      );
      expect(events.at(-1)).toMatchObject({
        type: "done",
        message: { content: "Text only.", usage: { images: 0 } },
      });
      expect(reports()[0]?.prompt).toContain("this model can't see pictures");
      expect(reports()[0]?.args).not.toContain("--image");
      expect(reports()[0]?.args).not.toContain("--ephemeral");
    } finally {
      await store.close();
    }
  }, 15_000);
});
