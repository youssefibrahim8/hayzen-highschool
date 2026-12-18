import type { Assessment, AssessmentId, GradePlan } from "@hayzen/contracts";
import type { CourseGradesResult } from "./grades.js";

export function evaluateGradePlan(
  plan: GradePlan,
  assessments: readonly Assessment[],
  target: number,
  scenario: Readonly<Record<string, number | null | undefined>> = {},
) {
  const byId = new Map(assessments.map((a) => [a.id, a]));
  const byTitle = new Map<string, Assessment[]>();
  for (const a of assessments) {
    const key = a.title.trim().toLowerCase();
    byTitle.set(key, [...(byTitle.get(key) ?? []), a]);
  }
  const reserved = new Set(plan.components.flatMap((c) => c.items.map((i) => i.assessmentId)));
  const linked = new Set<string>();
  const effectiveWeights: Record<string, number> = {};
  const notes: string[] = [];
  const groups = plan.components.map((c) => {
    const items = c.items
      .map((item) => {
        const matches = byTitle.get(item.title.toLowerCase());
        const a = item.assessmentId
          ? byId.get(item.assessmentId)
          : matches?.length === 1 && !reserved.has(matches[0]!.id)
            ? matches[0]
            : undefined;
        if (a) linked.add(a.id);
        const assumed =
          (a && Object.hasOwn(scenario, a.id) ? scenario[a.id] : undefined) ??
          (Object.hasOwn(scenario, item.title) ? scenario[item.title] : undefined);
        const actual = a?.score ?? (a?.state === "missed" ? 0 : null);
        const graded = a?.score ?? null;
        if (graded === null && assumed != null)
          notes.push(item.title + " assumed " + assumed + "%");
        // A what-if score replaces a missed zero, like the flat and category engine; it never replaces a real grade.
        return {
          a,
          title: item.title,
          points: item.points,
          actual,
          value: graded ?? assumed ?? actual,
        };
      })
      .filter((i) => i.a?.state !== "excused");
    const keep = Math.min(c.keepBest ?? items.length, items.length);
    const rows = items.map((i) => {
      const weight = i.points ?? c.weight / keep;
      if (i.a) effectiveWeights[i.a.id] = weight;
      return { ...i, weight };
    });
    return { name: c.name, rows, keep };
  });
  const planInputs = groups.flatMap((g) =>
    g.rows
      .filter((i) => i.actual === null)
      .map((i) => ({
        id: i.a?.id ?? i.title,
        title: i.title,
        weight: i.weight,
      })),
  );
  for (const c of plan.components) {
    if (c.keepBest && c.keepBest < c.items.length)
      notes.push(c.name + ": best " + c.keepBest + " of " + c.items.length);
  }
  for (const rule of plan.minimums)
    notes.push(rule.components.join(" + ") + ": minimum " + rule.points + " points");
  const open = groups
    .flatMap((g) => g.rows)
    .filter((i) => i.value === null)
    .sort((x, y) => y.weight - x.weight);
  function calculate(score: number, actualOnly = false) {
    let total = 0,
      counted = 0;
    const dropped: AssessmentId[] = [];
    const points = new Map<string, number>();
    for (const g of groups) {
      const ranked = g.rows
        .map((i) => {
          const value = actualOnly ? i.actual : i.value;
          return { ...i, value, earned: ((value ?? score) * i.weight) / 100 };
        })
        .sort((x, y) => y.earned - x.earned || Number(y.value !== null) - Number(x.value !== null));
      let earned = 0;
      for (const [index, item] of ranked.entries()) {
        if (index < g.keep) {
          earned += item.earned;
          if (item.value !== null) counted += item.weight;
        } else if (item.a) dropped.push(item.a.id);
      }
      points.set(g.name, earned);
      total += earned;
    }
    const failed = plan.minimums.filter(
      (rule) => rule.components.reduce((s, n) => s + (points.get(n) ?? 0), 0) + 1e-9 < rule.points,
    );
    return {
      total: Math.min(100, total),
      counted,
      dropped,
      failed,
      points: Object.fromEntries(points),
    };
  }
  const actual = calculate(0, true);
  const low = calculate(0),
    high = calculate(100);
  const meets = (x: number) => {
    const r = calculate(x);
    return !r.failed.length && r.total + 1e-9 >= target;
  };
  let left = 0,
    right = 10001;
  while (left < right) {
    const mid = Math.floor((left + right) / 2);
    if (meets(mid / 100)) right = mid;
    else left = mid + 1;
  }
  const required = open.length ? (left > 10000 ? 101 : left / 100) : null;
  for (const item of planInputs) effectiveWeights[item.id] = item.weight;
  const openWeight = high.total - low.total;
  const result: CourseGradesResult = {
    planInputs,
    summary: {
      totalWeight: 100,
      gradedWeight: actual.counted,
      earned: actual.total,
      currentPercent: actual.counted ? (actual.total / actual.counted) * 100 : null,
      complete: true,
      remainingWeight: Math.max(0, 100 - actual.counted),
      requiredForTarget: required,
      maximumPossible: high.total,
      unweightedGradedCount: assessments.filter((a) => a.score !== null && !linked.has(a.id))
        .length,
    },
    simulation: {
      complete: true,
      target,
      earnedMinimum: low.total,
      openWeight,
      requiredOnOpen: required,
      projectedFinal: open.length ? null : low.total,
      maximumPossible: high.total,
      minimumPossible: low.total,
      heaviestOpen: open[0]?.a ?? null,
    },
    categoryMode: true,
    examBlocked: high.failed.length > 0,
    effectiveWeights,
    droppedAssessmentIds: actual.dropped,
    notes,
  };
  return {
    ...result,
    openItems: open.map((i) => i.title),
    attainable: left <= 10000,
    failedMinimumsAtBest: high.failed,
    atRequiredScore: left <= 10000 ? calculate(left / 100) : null,
    componentPoints: low.points,
  };
}
