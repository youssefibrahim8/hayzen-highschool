import { afterEach, expect, it, vi } from "vitest";
import type { CourseId, CourseMaterial, MaterialId } from "@hayzen/contracts";
import { createSqliteSemesterStore } from "../store/sqlite-store.js";
import { cleanupTempDirs, makeTempDir } from "../test-support.js";
import { parseEmbeddings, searchMaterialsByMeaning, type LocalEmbedder } from "./meaning-search.js";
import { breakIntoPassages, reciprocalRankFusion, samplePassages } from "./search-ranking.js";

afterEach(cleanupTempDirs);

const courseId = "algorithms" as CourseId;
const study = "reading" as MaterialId;
function material(id = study, course = courseId): CourseMaterial {
  const date = "2026-12-17T01:00:00.000Z";
  return {
    id,
    courseId: course,
    sourceKind: "local_import",
    modulePath: "",
    title: "Class handout",
    fileName: "handout.md",
    mimeType: "text/markdown",
    byteSize: 90,
    pageCount: 3,
    downloadState: "indexed",
    createdAt: date,
    updatedAt: date,
  };
}
const pages = [
  { pageNumber: 1, heading: "Reference", textContent: "Our sources are listed in the catalogue." },
  { pageNumber: 2, heading: "Schedule", textContent: "Read chapter ten." },
  {
    pageNumber: 3,
    heading: "Operating notes",
    textContent:
      "# Railway signalling\n\nOccupancy sensors isolate track segments. Signals prevent the next vehicle from entering an occupied block.",
  },
];
async function openStore() {
  const store = createSqliteSemesterStore({ dataDir: makeTempDir() });
  await store.clearDemo();
  return store;
}

it("ranks the matching section, keeps one hit per page, and still finds terms past the passage budget", async () => {
  const store = await openStore();
  try {
    await store.upsertMaterial(material(), [
      {
        pageNumber: 1,
        heading: "Study pack",
        textContent:
          "# Discrete mathematics\n\nReview set notation.\n\n# Rail networks\n\nA signal stops trains from entering a busy block.\n\nUse a second signal when needed.",
      },
      { pageNumber: 2, heading: "Signal handbook", textContent: "Talk to your instructor." },
      { pageNumber: 3, textContent: `${"inert ".repeat(2500)} semaphore at the tail.` },
    ]);
    const lexical = await store.searchMaterials({ query: "signal busy block" });
    expect(lexical[0]).toMatchObject({
      pageNumber: 1,
      heading: "Rail networks",
      snippet: expect.stringContaining("[signal]"),
    });
    expect(new Set(lexical.map((hit) => hit.pageNumber)).size).toBe(lexical.length);
    expect(await store.searchMaterials({ query: "semaphore" })).toMatchObject([
      { pageNumber: 3, snippet: expect.stringContaining("[semaphore]") },
    ]);
  } finally {
    await store.close();
  }
});

it("finds a conceptual match in scope and only ever embeds through loopback Ollama", async () => {
  const embed = vi.fn<LocalEmbedder>(async (input) =>
    parseEmbeddings(
      { embeddings: input.map((t) => (/search_query:|Occupancy/.test(t) ? [1, 0] : [0, 1])) },
      input.length,
    ),
  );
  const store = await openStore();
  try {
    await store.upsertMaterial(material(), pages);
    await store.upsertMaterial(material("foreign" as MaterialId, "other" as CourseId), [
      { pageNumber: 1, textContent: "FOREIGN COURSE text" },
    ]);
    const meta = { enabled: true, isDefault: false, model: "llama3" };
    await store.saveProviderMeta("ollama", { ...meta, baseUrl: "https://ollama.example.com/v1" });
    const input = { query: "How do trains avoid crashing?", courseId };
    expect(await store.searchMaterials(input)).toEqual([]);
    expect(await searchMaterialsByMeaning(store, input, embed)).toMatchObject({
      mode: "hybrid",
      limited: false,
      hits: [{ materialId: study, pageNumber: 3, heading: "Railway signalling" }],
    });
    expect(embed.mock.calls[0]![0].join(" ")).not.toContain("FOREIGN COURSE");
    expect(embed.mock.calls[0]![1]).toBe("http://127.0.0.1:11434/api/embed");
    await store.saveProviderMeta("ollama", { ...meta, baseUrl: "http://localhost:11500/v1" });
    await searchMaterialsByMeaning(store, input, embed);
    expect(embed.mock.calls[1]![1]).toBe("http://localhost:11500/api/embed");
  } finally {
    await store.close();
  }
});

it("falls back to keywords when Ollama fails or is busy, and drops materials deleted mid-embed", async () => {
  let started = () => {};
  const running = new Promise<void>((resolve) => (started = resolve));
  let finish = () => {};
  const gate = new Promise<void>((resolve) => (finish = resolve));
  const embed = vi
    .fn<LocalEmbedder>()
    .mockRejectedValueOnce(new Error("offline"))
    .mockImplementation(async (input) => {
      started();
      await gate;
      return parseEmbeddings({ embeddings: input.map(() => [1, 0]) }, input.length);
    });
  const store = await openStore();
  try {
    await store.upsertMaterial(material(), pages);
    const input = { query: "occupancy", materialId: study };
    expect(await searchMaterialsByMeaning(store, input, embed)).toEqual({
      mode: "lexical",
      reason: "unavailable",
      hits: await store.searchMaterials(input),
    });
    const inFlight = searchMaterialsByMeaning(store, input, embed);
    await running;
    expect(await searchMaterialsByMeaning(store, input, embed)).toMatchObject({ reason: "busy" });
    await store.deleteMaterial(study);
    finish();
    expect(await inFlight).toEqual({ mode: "hybrid", hits: [], limited: false });
  } finally {
    finish();
    await store.close();
  }
});

it("keeps bounded, Unicode-safe passages on their page and spreads the sample across pages", () => {
  const page = {
    materialId: study,
    title: "Book",
    pageNumber: 7,
    text: `# Notes\n\n${"🌻".repeat(1000)}`,
  };
  const chunks = breakIntoPassages(page);
  expect(chunks.length).toBeGreaterThan(1);
  for (const c of chunks) {
    expect(c).toMatchObject({ heading: "Notes", pageNumber: 7 });
    expect(c.text.length).toBeLessThanOrEqual(720);
    expect([...c.text].every((rune) => rune === "🌻")).toBe(true);
  }
  const sample = samplePassages(
    Array.from({ length: 36 }, (_, i) => ({ ...page, pageNumber: i + 1 })),
  );
  expect(sample).toHaveLength(48);
  expect(new Set(sample.map((p) => p.pageNumber)).size).toBe(36);
});

it("rejects malformed embeddings and fuses rankings by page deterministically", () => {
  for (const bad of [
    null,
    { embeddings: [] },
    { embeddings: [[0, 0]] },
    { embeddings: [[Infinity]] },
    { embeddings: [["x"]] },
    { embeddings: [Array(1025).fill(1)] },
  ])
    expect(() => parseEmbeddings(bad, 1)).toThrow();
  expect([...parseEmbeddings({ embeddings: [[3, 4]] }, 1)[0]!]).toEqual([
    Math.fround(0.6),
    Math.fround(0.8),
  ]);
  const hit = (pageNumber: number, snippet: string) => ({
    materialId: study,
    pageNumber,
    title: "T",
    snippet,
    score: 1,
  });
  const fused = reciprocalRankFusion(
    [
      [hit(1, "lexical"), hit(3, "keyword")],
      [hit(2, "semantic"), hit(3, "duplicate"), hit(2, "duplicate")],
    ],
    4,
  );
  expect(fused.map((h) => [h.pageNumber, h.snippet])).toEqual([
    [3, "keyword"],
    [1, "lexical"],
    [2, "semantic"],
  ]);
});
