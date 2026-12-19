import { describe, expect, it } from "vitest";
import type { SemesterStore } from "../interfaces.js";
import { HAYZEN_TOOLS } from "./registry.js";

const tool = HAYZEN_TOOLS.find((t) => t.name === "simulate_grade")!;
const courseId = "example";
const midterm = {
  courseId,
  id: "mid",
  title: "Test 1",
  weight: 60,
  score: 60,
  state: "graded",
  sourceIds: ["mark"],
};
const final = {
  courseId,
  id: "exam",
  title: "Final",
  weight: 40,
  score: null,
  state: "upcoming",
  sourceIds: [],
};
const plan = {
  components: [
    { name: "Midterm", weight: 60, items: [{ title: "Midterm", assessmentId: "mid" }] },
    { name: "Final", weight: 40, items: [{ title: "Final" }] },
  ],
  minimums: [],
};

function simulate(
  input: object,
  options: {
    assessments?: object[];
    saved?: boolean;
    changed?: boolean;
    pending?: boolean;
  } = {},
) {
  const syllabus = options.saved
    ? { plan, materialId: "outline", contentHash: "original" }
    : undefined;
  const store = {
    getSemester: async () => ({
      courses: [{ id: courseId, code: "TEST", universityId: "carleton", syllabus }],
      assessments: options.assessments ?? [midterm, final],
      sources: [
        {
          id: "mark",
          courseId,
          kind: "brightspace_grade",
          title: "Test 1",
          observedAt: "2025-05-01T00:00:00Z",
        },
        { id: "old", courseId, kind: "syllabus" },
      ],
      changes: options.pending ? [{ courseId, status: "pending", field: "syllabus" }] : [],
    }),
    getMaterial: async () => ({ courseId, sha256: options.changed ? "revised" : "original" }),
  } as unknown as SemesterStore;
  return tool.execute(tool.inputSchema.parse({ courseId, targetPercent: 75, ...input }), store);
}

describe("simulate_grade", () => {
  it("isolates a hypothetical regrade from recorded marks and restores the ordinary target on the next call", async () => {
    const result = await simulate(
      { scenarioScores: { Midterm: 90 }, solveFor: "exam" },
      { saved: true },
    );
    expect(result.data).toMatchObject({
      estimate: true,
      summary: { currentPercent: 60, requiredForTarget: 97.5 },
      sources: [{ id: "mark", observedAt: "2025-05-01T00:00:00Z" }],
      hypotheticalRegrades: [{ title: "Midterm", recorded: 60, hypothetical: 90 }],
      simulation: { requiredOnOpen: 52.5 },
      openItems: ["Final"],
    });
    expect(result.sourceIds).toEqual(["mark"]);
    expect(midterm.score).toBe(60);
    const next = await simulate({}, { saved: true });
    expect(next.data).toMatchObject({ estimate: false, simulation: { requiredOnOpen: 97.5 } });
  });

  it("returns item bounds with no outline and resolves scenario titles to gradebook IDs", async () => {
    const assessments = [{ ...midterm, score: null, state: "submitted" }, final];
    const range = await simulate({ solveFor: "final" }, { assessments });
    expect(range.data).toMatchObject({
      estimate: true,
      bounds: {
        solveFor: "Final",
        other: ["Test 1"],
        otherAtZero: { achievable: false, needed: null },
        otherAtFull: { achievable: true, needed: 37.5 },
      },
    });
    const scenario = await simulate(
      { scenarioScores: { "Test 1": 90 }, solveFor: "exam" },
      { assessments },
    );
    expect(scenario.data).toMatchObject({
      openItems: ["Final"],
      simulation: { requiredOnOpen: 52.5 },
    });
  });

  it("rejects unknown, duplicate, ambiguous and already supplied target inputs rather than guessing", async () => {
    for (const input of [
      { solveFor: "Final 2" },
      { scenarioScores: { missing: 74 } },
      { scenarioScores: { mid: 75, "Test 1": 74 } },
      { solveFor: "Final", scenarioScores: { exam: 75 } },
    ]) {
      expect((await simulate(input)).data).toHaveProperty("error");
    }
    expect(
      (await simulate({ solveFor: "Final" }, { assessments: [final, { ...final, id: "resit" }] }))
        .data,
    ).toHaveProperty("error");
    expect(
      (await simulate({ solveFor: "Final" }, { assessments: [{ ...final, weight: null }] })).data,
    ).toMatchObject({ error: expect.stringContaining("weight") });
  });

  it("keeps the exam minimum in force even if an assumed score would be enough on average", async () => {
    const temporary = { ...plan, minimums: [{ components: ["Final"], points: 20 }] };
    const result = await simulate({
      plan: temporary,
      targetPercent: 50,
      scenarioScores: { mid: 100 },
      solveFor: "Final",
    });
    expect(result.data).toMatchObject({
      basis: "temporary plan",
      simulation: { requiredOnOpen: 50 },
    });
  });

  it("labels stale or pending rules as estimates without silently adopting the new rules", async () => {
    const changed = await simulate({}, { saved: true, changed: true, pending: true });
    expect(changed.data).toMatchObject({
      estimate: true,
      basis: "saved outline",
      notes: expect.arrayContaining([
        expect.stringContaining("saved outline"),
        expect.stringContaining("pending"),
      ]),
    });
    const incomplete = await simulate({ solveFor: "Final" }, { assessments: [final] });
    expect(incomplete.data).toMatchObject({
      estimate: true,
      simulation: { complete: false, requiredOnOpen: null },
    });
    expect(incomplete.data).not.toHaveProperty("bounds");
  });
});
