import { describe, expect, it } from "vitest";
import { GradePlanSchema } from "@hayzen/contracts";
import { evaluateGradePlan } from "./grade-plan.js";

const category = (name: string, weight: number, count = 1, keepBest = count) => ({
  name, weight, keepBest, items: Array.from({length: count}, (_, i) => ({
    title: count === 1 ? name : name + " " + (i+1),
    ...(name === "Labs" ? { points: i < 10 ? 1 : 1.5 } : {}),
  })),
});
const plan = GradePlanSchema.parse({
  components: [category("Labs",10,13,10), category("Quizzes",10,6,4), category("Midterm",20), category("Final",60)],
  minimums: [{components:["Midterm","Final"],points:40},{components:["Labs"],points:4},{components:["Quizzes"],points:4}],
});
const scores = Object.fromEntries(plan.components.slice(0,2).flatMap(c =>
  c.items.map((item,i) => [item.title, c.name === "Labs" && i < 4 ? 0 : 100])));
describe("syllabus scenarios", () => {
  it("applies unequal best-of, bonus points and the combined exam threshold without a synced final", () => {
    const r = evaluateGradePlan(plan, [], 50, {...scores, Midterm: 75});
    expect(r.simulation.requiredOnOpen).toBe(41.67);
    expect(r.componentPoints.Labs).toBe(10.5);
    expect(r.openItems).toEqual(["Final"]);
    expect(r.atRequiredScore?.total).toBeCloseTo(60.502);
    expect(evaluateGradePlan(plan, [], 50, {...scores, Midterm:75, Final:41.66}).attainable).toBe(false);
  });
  it("blocks a failed category even when overall would pass", () => {
    const r = evaluateGradePlan(plan, [], 50, {...scores, Midterm:100, ...Object.fromEntries(plan.components[1]!.items.map(i=>[i.title,0]))});
    expect(r.attainable).toBe(false);
    expect(r.failedMinimumsAtBest[0]?.components).toEqual(["Quizzes"]);
  });
  it("rejects incomplete and duplicate rules", () => {
    expect(GradePlanSchema.safeParse({components:[category("Labs",10)]}).success).toBe(false);
    expect(GradePlanSchema.safeParse({components:[category("Exam",50),category("Exam",50)]}).success).toBe(false);
  });
});
