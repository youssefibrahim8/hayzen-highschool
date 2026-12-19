import { describe, expect, it } from "vitest";
import { AssessmentSchema, GradePlanSchema } from "@hayzen/contracts";
import { evaluateGradePlan } from "./grade-plan.js";

const component = (name: string, weight: number) => ({ name, weight, items: [{ title: name }] });
const assessment = (title: string, state = "upcoming", score: number | null = null) =>
  AssessmentSchema.parse({
    id: title,
    courseId: "test",
    title,
    kind: "Exam",
    weight: null,
    state,
    score,
    sourceIds: [],
  });
const components = [component("Midterm", 40), component("Final", 60)];
const replacement = {
  name: "Final replaces midterm",
  weights: [
    { component: "Midterm", weight: 0 },
    { component: "Final", weight: 100 },
  ],
};
const plan = GradePlanSchema.parse({ components, alternatives: [replacement] });
describe("conditional syllabus plans", () => {
  it("chooses the best complete scheme, not the best weight for each assessment", () => {
    expect(evaluateGradePlan(plan, [], 85, { Midterm: 100, Final: 50 })).toMatchObject({
      winningSchemes: { atLow: "Base" },
      simulation: { projectedFinal: 70 },
    });
    expect(evaluateGradePlan(plan, [], 85, { Midterm: 20, Final: 90 })).toMatchObject({
      winningSchemes: { atHigh: replacement.name },
      simulation: { projectedFinal: 90 },
    });
    for (const score of [80, 56]) {
      const tie = evaluateGradePlan(plan, [], 85, { Midterm: score, Final: score });
      expect(tie.winningSchemes.atLow).toBe("Base");
    }
    expect(evaluateGradePlan(plan, [], 85.0000000005).simulation.requiredOnOpen).toBe(85.01);
  });
  it("identifies the biggest remaining swing after caps", () => {
    const capped = GradePlanSchema.parse({
      components: [components[0], { ...components[1], capPoints: 0 }],
    });
    const items = [assessment("Midterm"), assessment("Final")];
    expect(evaluateGradePlan(capped, items, 30).simulation.heaviestOpen?.title).toBe("Midterm");
  });
  it("bounds unknown peers and finds the first passing hundredth", () => {
    const projection = evaluateGradePlan(plan, [], 85, {}, { solveFor: "Final" });
    expect(projection.bounds).toEqual({
      solveFor: "Final",
      other: ["Midterm"],
      otherAtZero: { achievable: true, needed: 85 },
      otherAtFull: { achievable: true, needed: 75 },
    });
    expect(projection.simulation.projectedFinal).toBeNull();
    const known = evaluateGradePlan(plan, [], 85, { Midterm: 90 }, { solveFor: "Final" });
    expect(known.bounds?.otherAtZero.needed).toBe(81.67);
    expect(known.marginalPoints?.Final).toBe(64);
    expect(evaluateGradePlan(plan, [], 85, { Midterm: 90, Final: 81.66 }).attainable).toBe(false);
    expect(evaluateGradePlan(plan, [], 85, { Midterm: 90, Final: 81.67 }).attainable).toBe(true);
  });
  it("compares its hundredth-point answer against an exhaustive independent formula", () => {
    for (const midterm of [0, 37.5, 63, 100]) {
      for (const target of [0, 50, 67.25, 85, 100]) {
        let expected = 101;
        for (let bp = 0; bp <= 10000; bp++) {
          if (Math.max(40 * midterm * 100 + 60 * bp, 100 * bp) >= target * 10000) {
            expected = bp / 100;
            break;
          }
        }
        expect(
          evaluateGradePlan(plan, [], target, { Midterm: midterm }).simulation.requiredOnOpen,
        ).toBe(expected);
      }
    }
  });
  it("counts every eligible passing lab before best-of, separately from the points cap", () => {
    const p = GradePlanSchema.parse({
      components: [
        {
          name: "Labs",
          weight: 20,
          keepBest: 1,
          capPoints: 16,
          passCount: { atLeast: 2, score: 60 },
          items: ["L1", "L2", "L3"].map((title) => ({ title, points: 22 })),
        },
        component("Final", 80),
      ],
    });
    expect(evaluateGradePlan(p, [], 70, { L1: 100, L2: 50, Final: 100 })).toMatchObject({
      simulation: { requiredOnOpen: 60 },
      componentPoints: { Labs: 16 },
      marginalPoints: { L3: 0 },
    });
    const excused = evaluateGradePlan(p, [assessment("L3", "excused")], 70, {
      L1: 100,
      L2: 50,
      Final: 100,
    });
    expect(excused.failedPassCountsAtBest).toMatchObject([{ atLeast: 2, passing: 1 }]);
    expect(evaluateGradePlan(p, [], 70, { L1: 100, L2: 50, L3: 59.99, Final: 100 })).toMatchObject({
      attainable: false,
      examBlocked: true,
      failedPassCountsAtBest: [{ component: "Labs", passing: 1 }],
    });
  });
  it("preserves independent base-point minimums even when an alternative assigns zero weight", () => {
    const p = GradePlanSchema.parse({
      ...plan,
      minimums: [{ components: ["Midterm"], points: 20 }],
    });
    expect(evaluateGradePlan(p, [], 50, { Midterm: 45, Final: 100 })).toMatchObject({
      simulation: { projectedFinal: 100 },
      attainable: false,
      examBlocked: true,
    });
  });
  it("charges uncovered days only, clamps at zero and rejects double spending", () => {
    const p = GradePlanSchema.parse({
      components,
      latePolicy: { components: ["Midterm", "Final"], graceDays: 2, penaltyPerDay: 10 },
    });
    const mid = { title: "Midterm", daysLate: 4, graceDays: 1 };
    const final = { title: "Final", daysLate: 2, graceDays: 1 };
    const lateWork = [mid, final];
    const r = evaluateGradePlan(p, [], 60, { Midterm: 5 }, { lateWork });
    expect(r.simulation).toMatchObject({ maximumPossible: 54, requiredOnOpen: 101 });
    const bounds = evaluateGradePlan(p, [], 60, {}, { lateWork, solveFor: "Final" }).bounds;
    expect(bounds?.otherAtZero).toEqual({ achievable: false, needed: null });
    expect(bounds?.otherAtFull).toEqual({ achievable: true, needed: 63.34 });
    const run = (...entries: typeof lateWork) =>
      evaluateGradePlan(p, [], 50, {}, { lateWork: entries });
    expect(() => run(mid, final, mid)).toThrow(/distinct/);
    expect(() => run(mid, { ...final, graceDays: 2 })).toThrow(/shared/);
    expect(() => run({ ...final, title: "ghost" })).toThrow(/unknown/);
    const graded = assessment("Final", "graded", 80);
    expect(() => evaluateGradePlan(p, [graded], 50, {}, { lateWork })).toThrow(/ungraded/);
  });

  it("matches actual finite differences of the capped best-of course under every alternative", () => {
    const p = GradePlanSchema.parse({
      components: [
        {
          ...components[0],
          capPoints: 35,
          keepBest: 2,
          items: [21, 19, 16].map((points, i) => ({ title: "ABC"[i], points })),
        },
        components[1],
      ],
      alternatives: [replacement],
    });
    for (const score of [0, 25, 50, 75, 100]) {
      for (const scenario of [{ A: score }, { A: score, B: 75 }]) {
        const r = evaluateGradePlan(p, [], 50, scenario);
        for (const open of "B" in scenario ? ["C", "Final"] : ["B", "C", "Final"]) {
          const assumptions = { B: 0, C: 0, Final: 0, ...scenario, [open]: 100 };
          const hi = evaluateGradePlan(p, [], 50, assumptions);
          expect(r.marginalPoints?.[open]).toBeCloseTo(
            hi.simulation.projectedFinal! - r.simulation.earnedMinimum,
            9,
          );
        }
      }
    }
  });
  it("rejects incomplete or nonmonotone formulae instead of silently running a binary search", () => {
    for (const alt of [
      { ...replacement, weights: [replacement.weights[1]] },
      {
        ...replacement,
        weights: replacement.weights.map((w, i) => ({ ...w, weight: i ? 110 : -10 })),
      },
      { ...replacement, when: "final is below 80" },
      { ...replacement, name: "Base" },
    ])
      expect(GradePlanSchema.safeParse({ components, alternatives: [alt] }).success).toBe(false);
    expect(GradePlanSchema.safeParse({ components, when: "final below 80" }).success).toBe(false);
    expect(() => evaluateGradePlan(plan, [], 50, {}, { solveFor: "Not an assessment" })).toThrow(
      /open plan item/,
    );
  });
});
