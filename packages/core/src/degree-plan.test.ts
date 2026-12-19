import { describe, expect, it } from "vitest";
import type { DegreeRuleGraph, GraduationPlan, TranscriptCourse } from "@hayzen/contracts";
import {
  auditCreditGaps,
  checkGraduationPlan,
  degreeFacts,
  evaluateDegreeRules,
} from "./degree-plan.js";

const record = (code: string, credits: number): TranscriptCourse => ({
  termCode: "202630",
  termLabel: "Fall 2026",
  courseCode: code,
  title: "Synthetic course",
  finalGrade: credits > 0 ? "P" : "F",
  attemptedCredits: 0.5,
  earnedCredits: credits,
  gpaHours: 0,
  qualityPoints: 0,
});
const requires = (code: string): DegreeRuleGraph => ({
  root: "root",
  rules: [{ id: "root", kind: "course", code }],
});

describe("degree planning", () => {
  it("requires one eligible option plus separate major/overall GPA and never substitutes one scope for the other", () => {
    const graph: DegreeRuleGraph = {
      root: "all",
      rules: [
        { id: "all", kind: "all_of", children: ["electives", "major", "overall"] },
        { id: "electives", kind: "n_of", count: 1, children: ["A", "B"] },
        { id: "A", kind: "course", code: "EXAM 101" },
        { id: "B", kind: "course", code: "EXAM 110" },
        { id: "major", kind: "gpa", scope: "major", minimum: 7 },
        { id: "overall", kind: "gpa", scope: "overall", minimum: 6 },
      ],
    };
    const facts = degreeFacts([record("exam101", 0.5), record("EXAM 110", 0)]);
    const implicit = evaluateDegreeRules(graph, { ...facts, overall: 8 });
    expect(implicit.state).toBe("unknown");
    expect(implicit.children?.map((c) => c.state)).toEqual(["met", "unknown", "met"]);
    expect(evaluateDegreeRules(graph, { ...facts, overall: 8, major: 6.8 }).state).toBe("unmet");
    expect(evaluateDegreeRules(graph, { ...facts, overall: 8, major: 7.1 }).state).toBe("met");
  });
  it("deduplicates repeated courses and allows only explicitly eligible drafted credits", () => {
    const graph: DegreeRuleGraph = {
      root: "credits",
      rules: [
        {
          id: "credits",
          kind: "credits",
          minimum: 1,
          eligible: ["EXAM 101", "exam101", "EXAM 120"],
        },
      ],
    };
    const facts = degreeFacts([
      record("EXAM 101", 0.5),
      record("exam101", 0.5),
      record("EXAM 120", 0),
      record("EXAM 180", 2),
    ]);
    expect(evaluateDegreeRules(graph, facts)).toMatchObject({
      state: "unmet",
      remainingCredits: 0.5,
    });
    expect(
      evaluateDegreeRules(graph, {
        ...facts,
        projected: new Map([
          ["EXAM120", undefined],
          ["EXAM180", 4],
        ]),
      }).state,
    ).toBe("unknown");
    expect(
      evaluateDegreeRules(graph, { ...facts, projected: new Map([["EXAM120", 0.5]]) }),
    ).toMatchObject({ state: "planned", remainingCredits: 0.5 });
  });
  it("handles missing, circular, duplicate, and disconnected requirement nodes conservatively", () => {
    const inputs: DegreeRuleGraph[] = [
      { root: "a", rules: [{ id: "a", kind: "all_of", children: ["missing"] }] },
      {
        root: "a",
        rules: [
          { id: "a", kind: "all_of", children: ["b"] },
          { id: "b", kind: "all_of", children: ["a"] },
        ],
      },
      {
        root: "a",
        rules: [
          { id: "a", kind: "n_of", count: 2, children: ["b", "b"] },
          { id: "b", kind: "course", code: "EXAM 101" },
        ],
      },
      {
        root: "a",
        rules: [
          { id: "a", kind: "course", code: "EXAM 101" },
          { id: "b", kind: "course", code: "EXAM 102" },
        ],
      },
      {
        root: "a",
        rules: [
          { id: "a", kind: "n_of", count: 3, children: ["b"] },
          { id: "b", kind: "course", code: "EXAM 101" },
        ],
      },
    ];
    for (const graph of inputs)
      expect(evaluateDegreeRules(graph, degreeFacts([record("EXAM 101", 1)])).state).toBe(
        "unknown",
      );
  });
  it("sorts terms, projects qualified earlier courses only, keeps unverified drafts unknown, and never forecasts same-term completion", () => {
    const plan: GraduationPlan = {
      terms: [
        { label: "Fall 2027", courses: [{ code: "EXAM 300" }, { code: "EXAM 350" }] },
        {
          label: "Winter 2027",
          courses: [{ code: "EXAM 100", credits: 0.5 }, { code: "EXAM 103" }, { code: "EXAM 150" }],
        },
      ],
      prerequisites: [
        { code: "EXAM100", rule: null },
        { code: "EXAM 103", rule: requires("EXAM100") },
        { code: "EXAM300", rule: requires("EXAM 100") },
        { code: "EXAM 350", rule: requires("EXAM 150") },
      ],
    };
    const result = checkGraduationPlan(plan, degreeFacts([]), "Fall 2026");
    expect(result.issues).toEqual([]);
    expect(result.terms.map((t) => [t.label, t.courses.map((c) => c.state)])).toEqual([
      ["Winter 2027", ["met", "unmet", "unknown"]],
      ["Fall 2027", ["planned", "unknown"]],
    ]);
    expect(result.facts.projected.get("EXAM100")).toBe(0.5);
    expect(result.facts.projected.has("EXAM150")).toBe(false);
    expect(result.facts.pending.has("EXAM150")).toBe(true);
  });
  it("detects circular dependencies across catalog entries, even if one is unscheduled", () => {
    const result = checkGraduationPlan(
      {
        terms: [{ label: "Fall 2027", courses: [{ code: "EXAM 210" }] }],
        prerequisites: [
          { code: "EXAM 210", rule: requires("EXAM 211") },
          { code: "EXAM 211", rule: requires("EXAM 210") },
        ],
      },
      degreeFacts([]),
    );
    expect(result.terms[0]?.courses[0]).toMatchObject({
      state: "cycle",
      detail: "Circular prerequisite data: EXAM210 → EXAM211 → EXAM210.",
    });
    expect(result.facts.projected.size).toBe(0);
  });
  it("rejects past terms, same term aliases, duplicate planned courses, and conflicting catalog rules", () => {
    const result = checkGraduationPlan(
      {
        terms: [
          { label: "Fall 2026", courses: [{ code: "EXAM 101" }] },
          { label: "Winter 2027", courses: [{ code: "exam101" }] },
          { label: "2027-Winter", courses: [] },
        ],
        prerequisites: [
          { code: "EXAM 101", rule: null },
          { code: "exam101", rule: requires("EXAM 099") },
        ],
      },
      degreeFacts([]),
      "Fall 2026",
    );
    expect(result.terms).toEqual([]);
    expect(result.issues).toHaveLength(4);
  });
  it("does not turn a flat audit hint into a required elective or guess missing credits", () => {
    const gaps = auditCreditGaps({
      requirements: [
        {
          title: "Electives",
          status: "incomplete",
          earnedCredits: 1.25,
          requiredCredits: 2,
          remainingCourses: ["EXAM 200", "EXAM 200"],
        },
        {
          title: "Major requirement",
          status: "in_progress",
          requiredCredits: 2,
          remainingCourses: ["EXAM 300"],
        },
        { title: "Complete", status: "complete", remainingCourses: [] },
      ],
    });
    expect(gaps).toEqual([
      { title: "Electives", remainingCredits: 0.75, possibleCourses: ["EXAM 200"] },
      { title: "Major requirement", remainingCredits: null, possibleCourses: ["EXAM 300"] },
    ]);
  });
});
