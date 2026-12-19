import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import type { CourseId } from "@hayzen/contracts";
import type { SemesterStore } from "../interfaces.js";
import { importLocalMaterial } from "../materials/service.js";
import { createSqliteSemesterStore } from "../store/sqlite-store.js";
import { cleanupTempDirs, makeTempDir } from "../test-support.js";
import {
  compactToolSchema,
  EAGER_TOOL_NAMES,
  MAX_SEARCH_RESULTS,
  MAX_SEARCH_SCHEMA_BYTES,
  searchToolCatalog,
} from "./exposure.js";
import {
  EAGER_HAYZEN_TOOLS,
  getMcpToolDescriptors,
  HAYZEN_TOOLS,
  type ToolExecutionResult,
} from "./registry.js";
import { compactJsonSchema } from "./schema-compact.js";

afterEach(() => cleanupTempDirs());

describe("compactJsonSchema", () => {
  it("strips Zod JSON Schema verbosity models don't need", () => {
    const raw = {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      additionalProperties: true,
      properties: {
        count: {
          type: "integer",
          minimum: Number.MIN_SAFE_INTEGER,
          maximum: Number.MAX_SAFE_INTEGER,
        },
        bounded: { type: "integer", minimum: 1, maximum: 20 },
        level: { type: "number", enum: [1, 2, 3] },
        color: { type: "string", enum: ["red", "blue"] },
        optionalNote: { anyOf: [{ type: "string" }, { type: "null" }] },
        optionalArrayNull: { type: ["string", "null"] },
        requiredArrayNull: { type: ["string", "null"] },
        requiredNote: { anyOf: [{ type: "string" }, { type: "null" }] },
        strict: { type: "object", additionalProperties: false, properties: {} },
      },
      required: ["requiredNote", "requiredArrayNull"],
    };
    const out = compactJsonSchema(raw);

    expect(out).not.toHaveProperty("$schema");
    expect(out).not.toHaveProperty("additionalProperties");
    const props = out.properties as Record<string, Record<string, unknown>>;
    expect(props.count).toEqual({ type: "integer" });
    expect(props.bounded).toEqual({ type: "integer", minimum: 1, maximum: 20 });
    expect(props.level).toEqual({ type: "number" }); // Gemini rejects non-string enums
    expect(props.color).toEqual({ type: "string", enum: ["red", "blue"] });
    // Optional nullable wrapper collapses; a required nullable field keeps its null branch.
    expect(props.optionalNote).toEqual({ type: "string" });
    expect(props.requiredNote).toEqual({ anyOf: [{ type: "string" }, { type: "null" }] });
    expect(props.strict).toEqual({ type: "object", additionalProperties: false, properties: {} });
    expect(props.optionalArrayNull).toEqual({ type: "string" });
    expect(props.requiredArrayNull).toEqual({ type: ["string", "null"] });
    expect(out.required).toEqual(["requiredNote", "requiredArrayNull"]);
    // Input is not mutated.
    expect(raw).toHaveProperty("$schema");
  });

  it("flattens a tagged union of objects into one object with a single tag enum", () => {
    const out = compactJsonSchema({
      type: "object",
      properties: {
        action: {
          anyOf: [
            {
              type: "object",
              properties: {
                kind: { type: "string", enum: ["move"] },
                to: { type: "string" },
                note: { type: "string" },
              },
              required: ["kind", "to", "note"],
            },
            {
              type: "object",
              properties: {
                kind: { type: "string", enum: ["delete"] },
                force: { type: "boolean" },
                note: { type: "string" },
              },
              required: ["kind", "note"],
            },
          ],
        },
      },
      required: ["action"],
    });
    const action = (out.properties as Record<string, unknown>).action;
    expect(action).toEqual({
      type: "object",
      properties: {
        kind: { type: "string", enum: ["move", "delete"] },
        to: { type: "string" },
        note: { type: "string" },
        force: { type: "boolean" },
      },
      required: ["kind", "note"],
    });
  });

  it("leaves untagged unions alone and compacts real Zod schemas", () => {
    const untagged = compactJsonSchema({ anyOf: [{ type: "string" }, { type: "number" }] });
    expect(untagged).toEqual({ anyOf: [{ type: "string" }, { type: "number" }] });

    const compact = compactToolSchema(
      z.object({
        id: z.string(),
        limit: z.number().int().default(8),
        mode: z.enum(["fast", "slow"]).optional(),
        note: z.string().nullable().optional(),
      }),
    );
    const serialized = JSON.stringify(compact);
    expect(serialized).not.toContain("$schema");
    expect(serialized).not.toContain(String(Number.MAX_SAFE_INTEGER));
    expect((compact.properties as Record<string, unknown>).note).toEqual({ type: "string" });
    expect(compact.required).toContain("id");
  });
});

describe("tool_search catalog", () => {
  const namesFor = (query: string) => searchToolCatalog(HAYZEN_TOOLS, query).map((t) => t.name);

  it("boosts domain synonyms students actually type", () => {
    expect(namesFor("pdf").slice(0, 4).sort()).toEqual(
      ["material_list", "material_outline", "material_read_pages", "material_search"].sort(),
    );
    expect(namesFor("ipad")).toEqual(
      expect.arrayContaining(["annotations_list", "annotation_add_ai_note"]),
    );
    expect(namesFor("anki").slice(0, 3).sort()).toEqual([
      "flashcard_create_batch",
      "flashcard_due_list",
      "flashcard_review_record",
    ]);
    expect(namesFor("crunch")[0]).toBe("workload_heatmap");
    expect(namesFor("prerequisites")[0]).toBe("prereq_chain_check");
    expect(namesFor("electives")[0]).toBe("elective_gap_analyze");
    expect(namesFor("gpa").slice(0, 2).sort()).toEqual([
      "get_transcript_and_cgpa",
      "simulate_cgpa",
    ]);
  });

  it("scores an exact tool name above everything else", () => {
    for (const name of ["workload_heatmap", "exam_conflict_check", "draft_professor_email"]) {
      expect(namesFor(name)[0]).toBe(name);
    }
    expect(namesFor("zzzzqx")).toEqual([]);
  });

  it("never returns meta tools and keeps advertised schemas within the 8 KB budget", () => {
    for (const query of [
      "",
      "pdf",
      "study exam conflict gpa schedule",
      "material annotation flashcard course",
    ]) {
      const results = searchToolCatalog(HAYZEN_TOOLS, query);
      expect(results.length).toBeLessThanOrEqual(MAX_SEARCH_RESULTS);
      expect(results.some((r) => r.name === "tool_search" || r.name === "tool_call")).toBe(false);
      const schemaBytes = results
        .filter((r) => r.inputSchema)
        .reduce((sum, r) => sum + Buffer.byteLength(JSON.stringify(r), "utf8"), 0);
      expect(schemaBytes).toBeLessThanOrEqual(MAX_SEARCH_SCHEMA_BYTES);
      expect(Buffer.byteLength(JSON.stringify(results), "utf8")).toBeLessThan(
        MAX_SEARCH_SCHEMA_BYTES + 4_000,
      );
      for (const r of results) {
        if (r.inputSchema) expect(JSON.stringify(r.inputSchema)).not.toContain("$schema");
      }
    }
  });

  it("is reachable through the tool_search meta tool", async () => {
    const toolSearch = HAYZEN_TOOLS.find((t) => t.name === "tool_search")!;
    const res = (await toolSearch.execute(
      { query: "flashcards anki" },
      {} as SemesterStore,
    )) as ToolExecutionResult & {
      data: { tools: Array<{ name: string }> };
    };
    expect(res.data.tools[0]!.name.startsWith("flashcard_")).toBe(true);
    expect(res.summary).toContain("flashcards anki");
  });
});

describe("eager vs deferred exposure", () => {
  it("keeps the eager set compact while the full catalog exposes every tool", () => {
    expect(EAGER_HAYZEN_TOOLS.length).toBeLessThanOrEqual(10);
    expect(EAGER_HAYZEN_TOOLS.map((t) => t.name)).toEqual(
      expect.arrayContaining(["tool_search", "tool_call", "get_today"]),
    );
    expect(EAGER_HAYZEN_TOOLS.every((t) => EAGER_TOOL_NAMES.has(t.name))).toBe(true);
    expect(EAGER_TOOL_NAMES.size).toBe(EAGER_HAYZEN_TOOLS.length);

    expect(HAYZEN_TOOLS.length).toBeGreaterThanOrEqual(27);
    const names = HAYZEN_TOOLS.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    for (const t of HAYZEN_TOOLS) expect(t.name).toMatch(/^[a-z][a-z0-9_]{2,63}$/);

    // MCP only advertises read-only tools.
    const mcpNames = getMcpToolDescriptors().map((d) => d.name);
    expect(mcpNames).not.toContain("propose_change");
    expect(mcpNames).not.toContain("annotation_add_ai_note");
    expect(mcpNames).toContain("material_search");
    expect(mcpNames).toEqual(
      expect.arrayContaining(["prereq_chain_check", "elective_gap_analyze"]),
    );
  });
});

describe("tool_call executes deferred tools against a real SQLite store", () => {
  it("runs every study tool end-to-end", async () => {
    const dir = makeTempDir();
    const store = createSqliteSemesterStore({ dataDir: dir });
    const toolCall = HAYZEN_TOOLS.find((t) => t.name === "tool_call")!;
    const call = async <T = Record<string, unknown>>(
      name: string,
      args: Record<string, unknown> = {},
    ) =>
      (await toolCall.execute({ name, arguments: args }, store)) as ToolExecutionResult & {
        data: T;
      };

    try {
      const semester = await store.getSemester();
      const comp = semester.courses[0]!;
      const courseId = comp.id as CourseId;

      const list = await call<{ materials: Array<{ id: string; courseCode?: string }> }>(
        "material_list",
      );
      expect(list.data.materials.map((m) => m.id)).toEqual(
        expect.arrayContaining(["mat_demo_bplustree", "mat_demo_fsm"]),
      );
      expect(list.data.materials.find((m) => m.id === "mat_demo_bplustree")!.courseCode).toBe(
        comp.code,
      );

      const outline = await call<{
        outline: Array<{ pageNumber: number; annotationCount: number; tags: string[] }>;
      }>("material_outline", { materialId: "mat_demo_bplustree" });
      expect(outline.data.outline[0]!.annotationCount).toBeGreaterThanOrEqual(1);
      expect(outline.data.outline[0]!.tags).toContain("confused");

      const read = await call<{
        pages: Array<{ textContent: string }>;
        annotations: Array<{ tag: string }>;
      }>("material_read_pages", { materialId: "mat_demo_bplustree", startPage: 1 });
      expect(read.data.pages[0]!.textContent).toContain("B+");
      expect(read.data.annotations.map((a) => a.tag)).toContain("confused");

      const missing = await call<{ error: string }>("material_read_pages", {
        materialId: "mat_nope",
      });
      expect(missing.data.error).toBe("Material not found.");

      const examNotes = await call<{ annotations: Array<{ materialId: string }> }>(
        "annotations_list",
        { tag: "exam" },
      );
      expect(examNotes.data.annotations).toHaveLength(1);
      expect(examNotes.data.annotations[0]!.materialId).toBe("mat_demo_fsm");

      const aiNote = await call<{
        annotation: { id: string; layer: string; kind: string; color: string };
      }>("annotation_add_ai_note", {
        materialId: "mat_demo_bplustree",
        pageNumber: 1,
        comment: "Mnemonic: leaves copy, internals push.",
      });
      expect(aiNote.data.annotation).toMatchObject({
        layer: "ai",
        kind: "ai_note",
        color: "purple",
      });
      const ops = await store.listAnnotationOps(0, "mat_demo_bplustree" as never);
      expect(ops.at(-1)!.deviceId).toBe("hayzen-ai");
      const aiLayer = await call<{ annotations: Array<{ id: string }> }>("annotations_list", {
        layer: "ai",
      });
      expect(aiLayer.data.annotations.map((a) => a.id)).toContain(aiNote.data.annotation.id);

      const created = await call<{ createdCount: number; cards: Array<{ id: string }> }>(
        "flashcard_create_batch",
        {
          cards: [
            {
              courseId,
              materialId: "mat_demo_bplustree",
              pageNumber: 1,
              front: "Leaf split?",
              back: "Copy up",
            },
            { courseId, front: "Internal split?", back: "Push up", tags: ["btree"] },
          ],
        },
      );
      expect(created.data.createdCount).toBe(2);

      const due = await call<{ count: number; cards: Array<{ id: string }> }>(
        "flashcard_due_list",
        {},
      );
      expect(due.data.count).toBe(5);
      const courseDue = await call<{ count: number }>("flashcard_due_list", {
        courseId,
        dueOnly: false,
      });
      expect(courseDue.data.count).toBe(4);

      const reviewed = await call<{ card: { id: string; reps: number; dueAt: string } }>(
        "flashcard_review_record",
        {
          id: created.data.cards[0]!.id,
          rating: 4,
        },
      );
      expect(reviewed.data.card.reps).toBe(1);
      expect(Date.parse(reviewed.data.card.dueAt)).toBeGreaterThan(Date.now());
      const badRating = await call<{ error: string }>("flashcard_review_record", {
        id: created.data.cards[0]!.id,
        rating: 7,
      });
      expect(badRating.data.error).toBe("Invalid arguments");

      const roi = await call<{ ranked: unknown[] }>("optimize_study_roi", { limit: 3 });
      expect(Array.isArray(roi.data.ranked)).toBe(true);
      expect(roi.data.ranked.length).toBeLessThanOrEqual(3);

      const heatmap = await call<{ weeks: Array<{ level: string }> }>("workload_heatmap", {
        weeks: 3,
      });
      expect(heatmap.data.weeks).toHaveLength(3);
      expect(heatmap.summary).toMatch(/^3-week heatmap/);

      const conflicts = await call<{
        examCount: number;
        conflictCount: number;
        findings: unknown[];
      }>("exam_conflict_check");
      expect(conflicts.data.examCount).toBe(semester.exams.length);
      expect(conflicts.data.conflictCount).toBe(conflicts.data.findings.length);

      const sheet = await call<{
        course: { code: string };
        excerpts: Array<{ materialId: string }>;
        existingFlashcardCount: number;
      }>("compile_study_sheet", { courseId });
      expect(sheet.data.course.code).toBe(comp.code);
      expect(sheet.data.excerpts.some((e) => e.materialId === "mat_demo_bplustree")).toBe(true);
      expect(sheet.data.existingFlashcardCount).toBe(4);

      const email = await call<{
        topic: string;
        course: { code: string; instructor: string | null };
      }>("draft_professor_email", {
        courseId,
        topic: "Midterm accommodation",
      });
      expect(email.data.topic).toBe("Midterm accommodation");
      expect(email.data.course.code).toBe(comp.code);
      expect(email.data.course.instructor).toBe(comp.instructor ?? null);

      const unknown = await call<{ error: string }>("definitely_not_a_tool");
      expect(unknown.data.error).toContain("Call tool_search first");
    } finally {
      await store.close();
    }
  });

  it("lets get_today citations cover the sources of missed assessments it returns", async () => {
    const dir = makeTempDir();
    const store = createSqliteSemesterStore({ dataDir: dir });
    const getToday = HAYZEN_TOOLS.find((t) => t.name === "get_today")!;
    try {
      const semester = await store.getSemester();
      const target = semester.assessments.find((a) => a.sourceIds.length > 0 && a.score === null)!;
      const pastDay = new Date(Date.now() - 3 * 86_400_000).toISOString().slice(0, 10);
      await store.updateAssessment({
        id: target.id,
        state: "missed",
        due: { date: pastDay, tz: "America/Toronto", dateOnly: true },
      });
      const res = (await getToday.execute({}, store)) as ToolExecutionResult & {
        data: { missedAssessments: Array<{ id: string; sourceIds: string[] }> };
      };
      const missed = res.data.missedAssessments.find((m) => m.id === target.id);
      expect(missed?.sourceIds.length).toBeGreaterThan(0);
      for (const sid of missed!.sourceIds) expect(res.sourceIds).toContain(sid);
    } finally {
      await store.close();
    }
  });

  it("caps source fullText, long quotes, ink strokes, and oversized material pages in tool outputs", async () => {
    const dir = makeTempDir();
    const store = createSqliteSemesterStore({ dataDir: dir });
    const getAssessment = HAYZEN_TOOLS.find((t) => t.name === "get_assessment")!;
    const getCourse = HAYZEN_TOOLS.find((t) => t.name === "get_course")!;
    const getSource = HAYZEN_TOOLS.find((t) => t.name === "get_source")!;
    const compileSheet = HAYZEN_TOOLS.find((t) => t.name === "compile_study_sheet")!;
    const readPages = HAYZEN_TOOLS.find((t) => t.name === "material_read_pages")!;

    try {
      const semester = await store.getSemester();
      const course = semester.courses[0]!;
      const hugeFullText = "SYLLABUS_BODY ".repeat(4_000); // ~56k chars
      const hugeQuote = "QUOTE_TEXT ".repeat(600); // ~6.6k chars

      const bigSources = Array.from({ length: 4 }, (_, i) => ({
        id: `src_huge_${i}` as never,
        courseId: course.id,
        kind: "syllabus" as const,
        title: `Huge Syllabus ${i}`,
        quote: hugeQuote,
        fullText: hugeFullText,
        location: `Section ${i}`,
        observedAt: new Date().toISOString(),
        authority: "official" as const,
      }));
      const bigSourceIds = bigSources.map((s) => s.id);
      const assessmentId = "asmt_huge_project" as never;
      await store.applyBrightspaceSync({
        universityId: semester.universityId,
        courses: [course],
        assessments: [
          {
            id: assessmentId,
            courseId: course.id,
            title: "Final Project",
            kind: "Project",
            weight: 30,
            score: null,
            state: "upcoming",
            sourceIds: bigSourceIds,
          },
        ],
        sources: bigSources,
        proposedChanges: [],
        syncedAt: new Date().toISOString(),
      });

      const asmtRes = (await getAssessment.execute(
        { assessmentId },
        store,
      )) as ToolExecutionResult & {
        data: { sources: Array<{ id: string; quote: string; fullText?: string }> };
      };
      expect(asmtRes.data.sources).toHaveLength(4);
      for (const s of asmtRes.data.sources) {
        expect(s).not.toHaveProperty("fullText");
        expect(s.quote.length).toBeLessThanOrEqual(700);
      }
      expect(JSON.stringify(asmtRes.data).length).toBeLessThan(12_000);

      const courseRes = (await getCourse.execute(
        { courseId: course.id },
        store,
      )) as ToolExecutionResult & {
        data: { sources: Array<{ quote: string; fullText?: string }> };
      };
      for (const s of courseRes.data.sources) {
        expect(s).not.toHaveProperty("fullText");
        expect(s.quote.length).toBeLessThanOrEqual(700);
      }

      const srcRes = (await getSource.execute(
        { sourceId: bigSourceIds[0]! },
        store,
      )) as ToolExecutionResult & {
        data: { fullText?: string; fullTextTruncated?: boolean; fullTextTotalChars?: number };
      };
      expect(srcRes.data.fullText!.length).toBeLessThanOrEqual(12_000);
      expect(srcRes.data.fullTextTruncated).toBe(true);
      expect(srcRes.data.fullTextTotalChars).toBe(hugeFullText.length);

      // Ink annotation with thousands of points must not dump strokes into compile_study_sheet
      const nowIso = new Date().toISOString();
      const denseMat = await store.upsertMaterial(
        {
          id: "mat_dense_test" as never,
          courseId: course.id,
          sourceKind: "local_import",
          modulePath: "Lectures",
          title: "Dense Lecture Slides",
          fileName: "dense.pdf",
          mimeType: "application/pdf",
          byteSize: 1024,
          pageCount: 1,
          downloadState: "indexed",
          createdAt: nowIso,
          updatedAt: nowIso,
        },
        [{ pageNumber: 1, heading: "Dense page", textContent: "X".repeat(30_000) }],
      );
      const bigStrokePoints: Array<[number, number]> = Array.from({ length: 1_500 }, (_, i) => [
        i / 1500,
        0.5,
      ]);
      await store.upsertAnnotation({
        materialId: denseMat.id,
        courseId: course.id,
        pageNumber: 1,
        kind: "ink",
        layer: "student",
        color: "blue",
        tag: "formula",
        comment: "Tree height formula",
        strokes: [{ width: 2, color: "#00f", points: bigStrokePoints }],
        deviceId: "ipad-test",
      });

      const sheetRes = (await compileSheet.execute(
        { courseId: course.id },
        store,
      )) as ToolExecutionResult & {
        data: { annotations: Array<Record<string, unknown>> };
      };
      for (const ann of sheetRes.data.annotations) {
        expect(ann).not.toHaveProperty("strokes");
        expect(ann).not.toHaveProperty("rects");
      }
      expect(JSON.stringify(sheetRes.data).length).toBeLessThan(32_000);

      // Oversized material pages must be capped in material_read_pages
      const pagesRes = (await readPages.execute(
        { materialId: denseMat.id, startPage: 1, endPage: 1 },
        store,
      )) as ToolExecutionResult & {
        data: { pages: Array<{ textContent: string; truncated?: boolean }> };
      };
      expect(pagesRes.data.pages[0]!.textContent.length).toBeLessThanOrEqual(6_000);
      expect(pagesRes.data.pages[0]!.truncated).toBe(true);

      // Long margin notes are capped in every annotation-returning tool, not only compile_study_sheet.
      for (let i = 0; i < 10; i++) {
        await store.upsertAnnotation({
          materialId: denseMat.id,
          courseId: course.id,
          pageNumber: 1,
          kind: "highlight",
          quote: "Q".repeat(4_000),
          comment: "C".repeat(8_000),
        });
      }
      const listAnns = HAYZEN_TOOLS.find((t) => t.name === "annotations_list")!;
      const listed = (await listAnns.execute(
        { materialId: denseMat.id },
        store,
      )) as ToolExecutionResult;
      expect(JSON.stringify(listed.data).length).toBeLessThan(20_000);
      const reread = (await readPages.execute(
        { materialId: denseMat.id, startPage: 1, endPage: 1 },
        store,
      )) as ToolExecutionResult;
      expect(JSON.stringify(reread.data).length).toBeLessThan(26_000);
    } finally {
      await store.close();
    }
  });
});

it("accepts referenced course evidence beyond the summary cap and excludes unrelated IDs", async () => {
  const sources = Array.from({ length: 43 }, (_, i) => ({ id: "src_" + i, courseId: "test" }));
  const store = {
    getSemester: async () => ({
      courses: [{ id: "test", code: "TEST", universityId: "carleton" }],
      sources,
      meetings: [],
      assessments: [
        {
          courseId: "test",
          id: "item",
          weight: null,
          score: null,
          sourceIds: ["src_31", "missing"],
        },
      ],
    }),
  } as unknown as SemesterStore;
  const result = await HAYZEN_TOOLS.find((t) => t.name === "get_course")!.execute(
    { courseId: "test" },
    store,
  );
  expect(result.sourceIds).toContain("src_31");
  expect(result.sourceIds).not.toContain("missing");
  expect(result.sourceIds).not.toContain("src_42");
});

it("consolidates a course only once per outline and restores the previous rules on undo", async () => {
  const dataDir = makeTempDir();
  const store = createSqliteSemesterStore({ dataDir });
  try {
    const courseId = (await store.getSemester()).courses[0]!.id;
    const m = await importLocalMaterial(dataDir, store, {
      courseId,
      fileName: "syllabus.html",
      mimeType: "text/html",
      isBase64: false,
      content: "<h1>Evaluation</h1><p>Project 30%, Exam 70%</p>",
    });
    const propose = HAYZEN_TOOLS.find((t) => t.name === "consolidate_course")!;
    const input = propose.inputSchema.parse({
      courseId,
      materialId: m.id,
      facts: [{ topic: "Evaluation", detail: "Project and exam", page: 1 }],
      plan: {
        components: [
          { name: "Project", weight: 30, items: [{ title: "Project A" }] },
          { name: "Exam", weight: 70, items: [{ title: "Exam A" }] },
        ],
      },
    });
    const details = await HAYZEN_TOOLS.find((t) => t.name === "get_course")!.execute(
      { courseId },
      store,
    );
    expect(details.data).toMatchObject({ firstRead: { materialId: m.id, pages: [{ page: 1 }] } });
    const r = await propose.execute(input, store);
    const read = async () => (await store.getSemester()).courses.find((c) => c.id === courseId)!;
    expect((await read()).syllabus).toBeUndefined();
    expect((await propose.execute(input, store)).proposedChangeId).toBe(r.proposedChangeId);
    const change = (await store.getSemester()).changes.find((c) => c.id === r.proposedChangeId)!;
    await store.approveChange(change.id);
    expect((await read()).syllabus?.contentHash).toBe(m.sha256);
    const confirmed = await HAYZEN_TOOLS.find((t) => t.name === "get_course")!.execute(
      { courseId },
      store,
    );
    expect(confirmed.data).not.toHaveProperty("firstRead");
    const range = await HAYZEN_TOOLS.find((t) => t.name === "simulate_grade")!.execute(
      {
        courseId,
        targetPercent: 50,
        solveFor: "Exam A",
      },
      store,
    );
    expect(range.data).toMatchObject({
      bounds: { otherAtZero: { needed: 71.43 }, otherAtFull: { needed: 28.58 } },
    });
    const sim = await HAYZEN_TOOLS.find((t) => t.name === "simulate_grade")!.execute(
      {
        courseId,
        targetPercent: 50,
        scenarioScores: { "Project A": 50 },
      },
      store,
    );
    expect(sim.data).toMatchObject({ estimate: true, simulation: { requiredOnOpen: 50 } });
    await store.undoChange(change.id);
    expect((await read()).syllabus).toBeUndefined();
    expect((await propose.execute(input, store)).proposedChangeId).toBeUndefined();
  } finally {
    await store.close();
  }
});

it("looks up a course and finds files without sending the gradebook or the entire catalog", async () => {
  const course = { id: "course_a", code: "SYSC 2310", name: "Digital systems" };
  const files = Array.from({ length: 113 }, (_, index) => ({
    id: "mat_" + index,
    courseId: course.id,
    title: index === 100 ? "Sample FINAL exam" : "Lecture " + index,
    fileName: index + ".pdf",
    modulePath: "Notes",
  }));
  const store = {
    getSemester: async () => ({ courses: [course] }),
    listMaterials: async () => files,
  } as unknown as SemesterStore;
  const lookup = EAGER_HAYZEN_TOOLS.find((t) => t.name === "get_course")!;
  const list = EAGER_HAYZEN_TOOLS.find((t) => t.name === "material_list")!;
  expect(EAGER_HAYZEN_TOOLS.some((t) => t.name === "material_read_pages")).toBe(true);
  const result = await lookup.execute({ courseCode: "sysc2310", view: "overview" }, store);
  expect(result.data).toEqual({ course });
  expect(result.sourceIds).toEqual([]);
  const match = await list.execute({ courseId: course.id, query: "sysc2310 final notes" }, store);
  expect(match.data).toMatchObject({
    total: 1,
    materials: [{ id: "mat_100", courseCode: course.code }],
  });
  expect(match.summary).toContain(course.code);
  expect(JSON.stringify(match.data).length).toBeLessThan(500);
  const ids: string[] = [];
  let offset: number | undefined = 0;
  while (offset !== undefined) {
    const page = (await list.execute({ offset }, store)).data as {
      total: number;
      nextOffset?: number;
      materials: Array<{ id: string }>;
    };
    expect(page.total).toBe(113);
    expect(page.materials.length).toBeLessThanOrEqual(20);
    if (page.nextOffset !== undefined) expect(page.nextOffset).toBeGreaterThan(offset);
    ids.push(...page.materials.map((m) => m.id));
    offset = page.nextOffset;
  }
  expect(ids).toEqual(files.map((m) => m.id));
});

it("solves an alternative syllabus through the grade tool without recording what-if scores", async () => {
  const store = createSqliteSemesterStore({ dataDir: makeTempDir() });
  try {
    const { courses, assessments } = await store.getSemester();
    const courseId = courses[0]!.id;
    const tool = HAYZEN_TOOLS.find((t) => t.name === "simulate_grade")!;
    const input = tool.inputSchema.parse({
      courseId,
      targetPercent: 85,
      solveFor: "Final",
      plan: {
        components: [
          { name: "Midterm", weight: 40, items: [{ title: "Midterm" }] },
          { name: "Final", weight: 60, items: [{ title: "Final" }] },
        ],
        alternatives: [
          {
            name: "Final only",
            weights: [
              { component: "Midterm", weight: 0 },
              { component: "Final", weight: 100 },
            ],
          },
        ],
        latePolicy: { components: ["Final"], graceDays: 1, penaltyPerDay: 10 },
      },
      scenarioScores: { Midterm: 90 },
      lateWork: [{ title: "Final", daysLate: 2, graceDays: 1 }],
    });
    const result = await tool.execute(input, store);
    expect(result.data).toMatchObject({
      estimate: true,
      openItems: ["Final"],
      simulation: { projectedFinal: null, requiredOnOpen: 91.67 },
      bounds: { otherAtZero: { needed: 91.67 } },
    });
    const replacement = await tool.execute({ ...input, scenarioScores: { Midterm: 20 } }, store);
    expect(replacement.data).toMatchObject({
      simulation: { requiredOnOpen: 95 },
      winningSchemes: { atHigh: "Final only" },
    });
    const noPlan = await tool.execute({ courseId, targetPercent: 85, solveFor: "Final" }, store);
    expect(noPlan.data).toMatchObject({ error: expect.stringMatching(/plan/) });
    const invalid = await tool.execute(
      { ...input, lateWork: [{ title: "Final", daysLate: 2, graceDays: 2 }] },
      store,
    );
    expect(invalid.data).toEqual({
      error: "The requested grace days exceed the shared syllabus budget.",
    });
    const after = await store.getSemester();
    expect(after.assessments).toEqual(assessments);
    expect(after.courses).toEqual(courses);
  } finally {
    await store.close();
  }
});

it("checks a drafted degree plan and audit gaps through tool_call without changing the workspace", async () => {
  const store = createSqliteSemesterStore({ dataDir: makeTempDir() });
  const dispatch = HAYZEN_TOOLS.find((t) => t.name === "tool_call")!;
  try {
    const before = await store.getSemester();
    const plan = {
      terms: [{ label: "Fall 2030", courses: [{ code: "EXAM 234" }] }],
      prerequisites: [],
    };
    const prereq = await dispatch.execute(
      { name: "prereq_chain_check", arguments: { plan } },
      store,
    );
    expect(prereq.data).toMatchObject({
      mode: "what_if",
      terms: [{ courses: [{ state: "unknown" }] }],
    });
    const gaps = await dispatch.execute({ name: "elective_gap_analyze", arguments: {} }, store);
    expect(gaps.data).toMatchObject({ audit: "synced", gaps: expect.any(Array) });
    expect(await store.getSemester()).toEqual(before);
  } finally {
    await store.close();
  }
});
