import type {
  DegreeAuditSummary,
  DegreeRule,
  DegreeRuleGraph,
  GraduationPlan,
  TranscriptCourse,
} from "@hayzen/contracts";
import { parseAcademicTerm } from "./courses.js";

export type RuleState = "met" | "planned" | "unmet" | "unknown";
export interface DegreeRuleResult {
  readonly state: RuleState;
  readonly label: string;
  readonly detail: string;
  readonly remainingCredits?: number;
  readonly children?: readonly DegreeRuleResult[];
}
export interface PlannedCourseResult {
  readonly code: string;
  readonly state: RuleState | "cycle" | "already_earned";
  readonly detail: string;
  readonly evidence?: DegreeRuleResult;
}
export interface DegreeFactSet {
  readonly earned: ReadonlyMap<string, number>;
  /** Drafted in an earlier term with prerequisites met; `undefined` when credits were not entered. */
  readonly projected: ReadonlyMap<string, number | undefined>;
  /** Drafted in an earlier term, but its own prerequisites are unverified. */
  readonly pending: ReadonlySet<string>;
  readonly overall?: number | undefined;
  readonly major?: number | undefined;
}

const rounded = (value: number) => Math.round(value * 1000) / 1000;
const deficit = (minimum: number, count: number) => rounded(Math.max(0, minimum - count));
const sum = (values: readonly number[]) => rounded(values.reduce((a, b) => a + b, 0));
export const plannerCourseCode = (code: string) => code.trim().toUpperCase().replace(/[ -]+/g, "");
export function plannerTerm(label: string): { order: number; label: string } | null {
  const term = parseAcademicTerm(label);
  const season = term ? ["winter", "spring", "summer", "fall"].indexOf(term.season) : -1;
  return term && season >= 0 ? { label: term.label, order: term.year * 4 + season } : null;
}

/** Only earned credit counts (no in-progress or failed attempts); a retake keeps its best credit once. */
export function degreeFacts(
  transcript: readonly TranscriptCourse[],
  audit?: DegreeAuditSummary,
): DegreeFactSet {
  const earned = new Map<string, number>();
  for (const attempt of transcript) {
    const code = plannerCourseCode(attempt.courseCode);
    if (attempt.earnedCredits > 0)
      earned.set(code, Math.max(earned.get(code) ?? 0, attempt.earnedCredits));
  }
  return {
    earned,
    projected: new Map(),
    pending: new Set(),
    overall: audit?.overallGpa,
    major: audit?.majorGpa,
  };
}

const unknown = (label: string, detail: string): DegreeRuleResult => ({
  state: "unknown",
  label,
  detail,
});

/** Validate the connected tree first; a malformed branch never silently becomes satisfied. */
function inspectGraph(graph: DegreeRuleGraph) {
  const nodes = new Map(graph.rules.map((rule) => [rule.id, rule]));
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const courses = new Set<string>();
  const leaves = new Set<string>();
  function walk(id: string): string | undefined {
    if (visiting.has(id)) return "A requirement path loops back to itself.";
    if (visited.has(id)) return "A requirement appears more than once; it cannot count twice.";
    const rule = nodes.get(id);
    if (!rule) return "A rule points to a missing requirement.";
    visiting.add(id);
    if (rule.kind === "all_of" || rule.kind === "n_of") {
      if (rule.kind === "n_of" && rule.count > rule.children.length)
        return "The required count is greater than the number of choices.";
      for (const child of rule.children) {
        const error = walk(child);
        if (error) return error;
      }
    } else if (rule.kind === "course") {
      const code = plannerCourseCode(rule.code);
      if (leaves.has(code)) return "The same course is listed twice as a separate requirement.";
      leaves.add(code);
      courses.add(code);
    } else if (rule.kind === "credits") {
      for (const code of rule.eligible) courses.add(plannerCourseCode(code));
    }
    visiting.delete(id);
    visited.add(id);
    return undefined;
  }
  const error =
    nodes.size !== graph.rules.length
      ? "Duplicate requirement identifier."
      : (walk(graph.root) ??
        (visited.size !== nodes.size
          ? "The graph includes disconnected requirements."
          : undefined));
  return { error, nodes, courses };
}

export function evaluateDegreeRules(
  graph: DegreeRuleGraph,
  facts: DegreeFactSet,
): DegreeRuleResult {
  const { error, nodes } = inspectGraph(graph);
  if (error) return unknown("Rules need review", error);
  function evaluate(rule: DegreeRule): DegreeRuleResult {
    switch (rule.kind) {
      case "course": {
        const code = plannerCourseCode(rule.code);
        const label = rule.label ?? rule.code;
        if (facts.earned.has(code))
          return { label, state: "met", detail: "Earned credit is on the transcript." };
        if (facts.projected.has(code))
          return {
            label,
            state: "planned",
            detail: "Drafted in an earlier term, assuming you pass it.",
          };
        if (facts.pending.has(code))
          return unknown(
            label,
            "Drafted in an earlier term, but its own prerequisites are unverified.",
          );
        return { label, state: "unmet", detail: "No earned credit or qualified earlier draft." };
      }
      case "gpa": {
        const value = facts[rule.scope];
        const label = rule.label ?? (rule.scope === "major" ? "Major GPA" : "Overall GPA");
        if (value === undefined)
          return unknown(label, "This GPA is not available in the synced degree audit.");
        return {
          label,
          state: value >= rule.minimum ? "met" : "unmet",
          detail: `${value} recorded; ${rule.minimum} minimum. No future GPA assumed.`,
        };
      }
      case "credits": {
        const codes = [...new Set(rule.eligible.map(plannerCourseCode))];
        const open = codes.filter((code) => !facts.earned.has(code));
        const known = sum(codes.map((code) => facts.earned.get(code) ?? 0));
        const drafted = sum(open.map((code) => facts.projected.get(code) ?? 0));
        const uncertain = open.some(
          (code) =>
            facts.pending.has(code) ||
            (facts.projected.has(code) && facts.projected.get(code) === undefined),
        );
        const remaining = deficit(rule.minimum, known);
        return {
          label: rule.label ?? "Eligible credits",
          remainingCredits: remaining,
          state: !remaining
            ? "met"
            : !deficit(rule.minimum, known + drafted)
              ? "planned"
              : uncertain
                ? "unknown"
                : "unmet",
          detail: `${known} of ${rule.minimum} earned${drafted ? `; up to +${drafted} drafted` : ""}${uncertain ? "; some drafted credits are unknown" : ""}.`,
        };
      }
      case "all_of":
      case "n_of": {
        const children = rule.children.map((id) => evaluate(nodes.get(id)!));
        const required = rule.kind === "all_of" ? children.length : rule.count;
        const count = (state: RuleState) => children.filter((c) => c.state === state).length;
        const [met, planned, unknowns] = [count("met"), count("planned"), count("unknown")];
        return {
          state:
            met >= required
              ? "met"
              : met + planned >= required
                ? "planned"
                : met + planned + unknowns >= required
                  ? "unknown"
                  : "unmet",
          label:
            rule.label ??
            (rule.kind === "all_of"
              ? "All requirements"
              : `Choose ${required} of ${children.length}`),
          detail: `${met} of ${required} met${planned ? `; ${planned} drafted` : ""}${unknowns ? `; ${unknowns} unknown` : ""}.`,
          children,
        };
      }
    }
  }
  return evaluate(nodes.get(graph.root)!);
}

/** Exact published credit gaps only; flat audit course lists are hints, never a Boolean tree. */
export function auditCreditGaps(audit?: DegreeAuditSummary) {
  return (audit?.requirements ?? [])
    .filter((r) => r.status !== "complete")
    .map((r) => ({
      title: r.title,
      remainingCredits:
        r.requiredCredits === undefined || r.earnedCredits === undefined
          ? null
          : deficit(r.requiredCredits, r.earnedCredits),
      possibleCourses: [...new Set(r.remainingCourses)],
      ...(r.summary ? { portalSummary: r.summary } : {}),
    }));
}

export function checkGraduationPlan(
  plan: GraduationPlan,
  facts: DegreeFactSet,
  currentTerm?: string,
) {
  const issues: string[] = [];
  const current = currentTerm ? plannerTerm(currentTerm) : null;
  const termOrders = new Set<number>();
  const terms = plan.terms.flatMap((t) => {
    const term = plannerTerm(t.label);
    if (!term) issues.push(`Use a dated semester for “${t.label}” (for example, Fall 2027).`);
    else if (current && term.order <= current.order)
      issues.push(`“${term.label}” must be after the current semester (${current.label}).`);
    else if (termOrders.has(term.order)) issues.push(`“${term.label}” is listed twice.`);
    else {
      termOrders.add(term.order);
      return [{ ...term, courses: t.courses }];
    }
    return [];
  });
  const rules = new Map<string, DegreeRuleGraph | null>();
  for (const { code, rule } of plan.prerequisites) {
    const key = plannerCourseCode(code);
    if (rules.has(key)) issues.push(`Multiple prerequisite rules entered for ${key}.`);
    rules.set(key, rule);
  }
  const drafted = new Set<string>();
  for (const { code } of plan.terms.flatMap((t) => t.courses)) {
    const key = plannerCourseCode(code);
    if (drafted.has(key)) issues.push(`${key} is drafted more than once.`);
    drafted.add(key);
  }
  if (issues.length) return { issues, terms: [], facts };

  const graphs = new Map(
    [...rules].flatMap(([code, rule]) => (rule ? [[code, inspectGraph(rule)] as const] : [])),
  );
  function cycleFrom(
    code: string,
    path: readonly string[],
    clean: Set<string>,
  ): string[] | undefined {
    if (facts.earned.has(code) || clean.has(code)) return undefined;
    if (path.includes(code)) return [...path, code];
    const graph = graphs.get(code);
    if (!graph || graph.error) return undefined;
    for (const dep of graph.courses) {
      const loop = cycleFrom(dep, [...path, code], clean);
      if (loop) return loop;
    }
    clean.add(code);
    return undefined;
  }
  const projected = new Map(facts.projected);
  const pending = new Set(facts.pending);
  const checked = terms
    .sort((a, b) => a.order - b.order)
    .map((term) => {
      const courses = term.courses.map(({ code }): PlannedCourseResult => {
        const key = plannerCourseCode(code);
        const rule = rules.get(key);
        if (facts.earned.has(key))
          return {
            code,
            state: "already_earned",
            detail: "Already earned; a retake adds no credit here.",
          };
        if (rule === undefined)
          return {
            code,
            state: "unknown",
            detail: "No prerequisite rule entered. Check the academic calendar.",
          };
        if (rule === null)
          return { code, state: "met", detail: "Marked as having no prerequisites." };
        const loop = cycleFrom(key, [], new Set());
        if (loop)
          return {
            code,
            state: "cycle",
            detail: `Circular prerequisite data: ${loop.join(" → ")}.`,
          };
        const evidence = evaluateDegreeRules(rule, { ...facts, projected, pending });
        return { code, state: evidence.state, detail: evidence.detail, evidence };
      });
      // Projected only after the whole term is checked: a same-term course never satisfies another.
      term.courses.forEach(({ code, credits }, i) => {
        const { state } = courses[i]!;
        if (state === "met" || state === "planned") projected.set(plannerCourseCode(code), credits);
        else if (state === "unknown" || state === "cycle") pending.add(plannerCourseCode(code));
      });
      return { label: term.label, courses };
    });
  return { issues, terms: checked, facts: { ...facts, projected, pending } };
}
