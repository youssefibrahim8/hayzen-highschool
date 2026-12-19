import type { Assessment, AssessmentId, GradePlan, LateWorkScenario } from "@hayzen/contracts";
import type { CourseGradesResult } from "./grades.js";

const EPSILON = 1e-12;

export class InvalidGradeScenario extends Error {}

export function evaluateGradePlan(
  plan: GradePlan,
  assessments: readonly Assessment[],
  target: number,
  scenario: Readonly<Record<string, number | null | undefined>> = {},
  {
    lateWork = [],
    solveFor,
  }: { lateWork?: LateWorkScenario | undefined; solveFor?: string | undefined } = {},
) {
  const byId = new Map(assessments.map((a) => [a.id, a]));
  const byTitle = new Map<string, Assessment[]>();
  for (const a of assessments) {
    const key = a.title.trim().toLowerCase();
    byTitle.set(key, [...(byTitle.get(key) ?? []), a]);
  }
  const reserved = new Set(plan.components.flatMap((c) => c.items.map((i) => i.assessmentId)));
  const linked = new Set<string>();
  const effectiveWeights: Record<string, number> = Object.create(null);
  const notes: string[] = [];
  const { latePolicy, alternatives = [] } = plan;
  const penalties = new Map<string, number>();
  let used = 0;
  for (const { title, daysLate, graceDays } of lateWork) {
    if (
      !latePolicy ||
      penalties.has(title) ||
      graceDays > daysLate ||
      !Number.isInteger(daysLate) ||
      !Number.isInteger(graceDays) ||
      graceDays < 0 ||
      daysLate > 365
    )
      throw new InvalidGradeScenario(
        "Late work needs distinct items, valid whole days and a late policy.",
      );
    used += graceDays;
    if (used > latePolicy.graceDays)
      throw new InvalidGradeScenario("The requested grace days exceed the shared syllabus budget.");
    penalties.set(title, (daysLate - graceDays) * latePolicy.penaltyPerDay);
  }
  if (lateWork.length) notes.push(`Used ${used}/${latePolicy!.graceDays} grace days.`);
  const schemes = ["Base", ...alternatives.map((a) => a.name)];
  if (alternatives.length) notes.push("Highest course total wins. Minimums use base points.");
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
        const penalty = penalties.get(item.title) ?? 0;
        if (penalties.delete(item.title)) {
          if (
            graded !== null ||
            a?.state === "excused" ||
            a?.state === "graded" ||
            !latePolicy?.components.includes(c.name)
          )
            throw new InvalidGradeScenario(
              "Apply late-work scenarios only to ungraded, eligible plan items.",
            );
          notes.push(`${item.title} late deduction: ${penalty} percentage points`);
        }
        if (graded === null && assumed != null)
          notes.push(item.title + " assumed " + assumed + "%");
        // A what-if score replaces a missed zero, like the flat and category engine; it never replaces a real grade.
        return {
          a,
          id: a?.id ?? item.title,
          title: item.title,
          points: item.points,
          penalty,
          actual,
          value: graded ?? assumed ?? actual,
        };
      })
      .filter((i) => i.a?.state !== "excused");
    const keep = Math.min(c.keepBest ?? items.length, items.length);
    const rows = items.map((i) => {
      const weight = i.points ?? c.weight / keep;
      effectiveWeights[i.id] = weight;
      return { ...i, weight };
    });
    if (keep < items.length) notes.push(`${c.name}: best ${keep} of ${items.length}`);
    if (c.passCount)
      notes.push(
        `${c.name}: at least ${c.passCount.atLeast} items at ${c.passCount.score}% or higher`,
      );
    if (c.capPoints != null) notes.push(`${c.name}: capped at ${c.capPoints} base course points`);
    const factors = [
      1,
      ...alternatives.map((a) => a.weights.find((w) => w.component === c.name)!.weight / c.weight),
    ];
    return { ...c, rows, keep, cap: c.capPoints ?? Infinity, factors };
  });
  if (penalties.size) throw new InvalidGradeScenario("Late work references an unknown plan item.");
  for (const rule of plan.minimums)
    notes.push(rule.components.join(" + ") + ": minimum " + rule.points + " points");
  const rows = groups.flatMap((g) => g.rows);
  const planInputs = rows
    .filter((i) => i.actual === null)
    .map(({ id, title, weight }) => ({ id, title, weight }));
  const open = rows.filter((i) => i.value === null);
  if (solveFor !== undefined && !open.some((i) => i.title === solveFor))
    throw new InvalidGradeScenario("Choose an open plan item and leave its scenario score unset.");

  function calculate(score: number | null, peers = score) {
    const dropped: AssessmentId[] = [];
    const failedCounts: { component: string; atLeast: number; score: number; passing: number }[] =
      [];
    const totals = schemes.map(() => 0);
    const counted = schemes.map(() => 0);
    const parts = groups.map((g) => {
      let passing = 0;
      const ranked = g.rows
        .map((i) => {
          const value = score === null ? i.actual : i.value;
          const assumed = i.title === solveFor ? score : peers;
          const adjusted = Math.max(0, (value ?? assumed ?? 0) - (score === null ? 0 : i.penalty));
          if (g.passCount && adjusted + EPSILON >= g.passCount.score) passing++;
          return { item: i, resolved: value !== null, earned: (adjusted * i.weight) / 100 };
        })
        .sort((a, b) => b.earned - a.earned || Number(b.resolved) - Number(a.resolved));
      if (g.passCount && passing < g.passCount.atLeast)
        failedCounts.push({ component: g.name, ...g.passCount, passing });
      let raw = 0,
        weight = 0;
      for (const [index, { item, earned, resolved }] of ranked.entries()) {
        if (index < g.keep) {
          raw += earned;
          if (resolved) weight += item.weight;
        } else if (item.a) dropped.push(item.a.id);
      }
      const points = Math.min(g.cap, raw);
      g.factors.forEach((factor, j) => {
        totals[j]! += factor * points;
        counted[j]! += factor * weight;
      });
      return { g, points, cutoff: ranked[g.keep - 1]?.earned ?? 0 };
    });
    const points = Object.fromEntries(parts.map(({ g, points }) => [g.name, points]));
    const failed = plan.minimums.filter(
      (rule) => rule.components.reduce((sum, n) => sum + points[n]!, 0) + EPSILON < rule.points,
    );
    const total = Math.min(100, Math.max(...totals));
    const best = totals.findIndex((t) => t + EPSILON >= total);
    return {
      parts,
      totals,
      standing: {
        total,
        counted: counted[best]!,
        dropped,
        failed,
        failedCounts,
        winningScheme: schemes[best]!,
        points,
      },
    };
  }
  const actual = calculate(null).standing;
  const { standing: low, parts, totals } = calculate(0);
  const high = calculate(100).standing;
  const blocked = (r: typeof low) => r.failed.length > 0 || r.failedCounts.length > 0;
  const meets = (r: typeof low) => !blocked(r) && r.total + EPSILON >= target;

  // Top-k sums, caps, nonnegative schemes and pass counts are monotone in each score.
  function solve(peers?: number) {
    let left = 0,
      right = 10001;
    while (left < right) {
      const mid = Math.floor((left + right) / 2);
      if (meets(calculate(mid / 100, peers).standing)) right = mid;
      else left = mid + 1;
    }
    return left > 10000 ? null : left / 100;
  }
  const needed = meets(low) ? 0 : meets(high) ? solve() : null;
  const required = open.length ? (needed ?? 101) : null;
  const bound = (score: number) => {
    const value = open.length === 1 ? needed : solve(score);
    return { achievable: value !== null, needed: value };
  };
  // A promoted open item replaces the weakest kept row, up to the remaining cap.
  const marginalPoints: Record<string, number> = Object.create(null);
  for (const { g, points, cutoff } of parts) {
    for (const row of g.rows) {
      if (row.value !== null) continue;
      const full = (Math.max(0, 100 - row.penalty) * row.weight) / 100;
      const gain = Math.min(g.cap - points, Math.max(0, full - cutoff));
      const best = Math.max(...totals.map((t, j) => t + g.factors[j]! * gain));
      marginalPoints[row.id] = Math.min(100, best) - low.total;
    }
  }
  open.sort((a, b) => marginalPoints[b.id]! - marginalPoints[a.id]!);
  const openItems = open.map((i) => i.title);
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
    examBlocked: blocked(high),
    marginalPoints,
    effectiveWeights,
    droppedAssessmentIds: actual.dropped,
    notes,
  };
  return {
    ...result,
    openItems,
    bounds: solveFor
      ? {
          solveFor,
          other: openItems.filter((t) => t !== solveFor),
          otherAtZero: bound(0),
          otherAtFull: bound(100),
        }
      : undefined,
    attainable: needed !== null,
    failedMinimumsAtBest: high.failed,
    failedPassCountsAtBest: high.failedCounts,
    winningSchemes: { atLow: low.winningScheme, atHigh: high.winningScheme },
    atRequiredScore: needed === null ? null : calculate(needed).standing,
    componentPoints: low.points,
  };
}
