import { evaluateGradePlan } from "./grade-plan.js";
import type { Assessment, AssessmentId, Course, GradeCategory } from "@hayzen/contracts";

export interface GradeSummary {
  readonly totalWeight: number;
  readonly gradedWeight: number;
  readonly earned: number;
  readonly currentPercent: number | null;
  readonly complete: boolean;
  readonly remainingWeight: number;
  readonly requiredForTarget: number | null;
  readonly maximumPossible: number | null;
  readonly unweightedGradedCount: number;
}

export interface GradeSimulation {
  readonly complete: boolean;
  readonly target: number;
  readonly earnedMinimum: number;
  readonly openWeight: number;
  readonly requiredOnOpen: number | null;
  readonly projectedFinal: number | null;
  readonly maximumPossible: number | null;
  readonly minimumPossible: number | null;
  readonly heaviestOpen: Assessment | null;
}

export interface CourseGradesResult {
  readonly summary: GradeSummary;
  readonly simulation: GradeSimulation;
  readonly notes: ReadonlyArray<string>;
  readonly categoryMode: boolean;
  readonly planInputs?: ReadonlyArray<{ id: string; title: string; weight: number }>;
  readonly examBlocked: boolean;
  readonly effectiveWeights: Readonly<Record<string, number>>;
  /** Confirmed plan: attainable course-point gain from one open score moving 0→100, others held at their low bound. */
  readonly marginalPoints?: Readonly<Record<string, number>>;
  /** IDs of assessments currently dropped under category drop-lowest rules (unattempted/missed work drops first). */
  readonly droppedAssessmentIds: ReadonlyArray<AssessmentId>;
}

function isResolvedScore(a: Assessment): boolean {
  return a.score !== null || a.state === "missed";
}

function resolvedScoreOf(a: Assessment): number {
  return a.score ?? 0;
}

function isOpenAssessment(
  a: Assessment,
  scenario: Readonly<Record<string, number | null | undefined>>,
): boolean {
  return (
    a.score === null && a.state !== "missed" && a.state !== "excused" && scenario[a.id] == null
  );
}

function flatGradeSummary(assessments: ReadonlyArray<Assessment>, target: number): GradeSummary {
  const active = assessments.filter((a) => a.state !== "excused");
  const totalWeight = active.reduce((sum, a) => sum + (a.weight ?? 0), 0);
  const resolved = active.filter((a) => isResolvedScore(a) && a.weight !== null && a.weight > 0);
  const gradedWeight = resolved.reduce((sum, a) => sum + (a.weight ?? 0), 0);
  const earned = resolved.reduce((sum, a) => sum + ((a.weight ?? 0) * resolvedScoreOf(a)) / 100, 0);
  const currentPercent = gradedWeight > 0 ? (earned / gradedWeight) * 100 : null;
  const complete = Math.abs(totalWeight - 100) < 0.0001 && active.length > 0;
  const remainingWeight = Math.max(0, 100 - gradedWeight);
  const maximumPossible = complete ? Math.min(100, earned + remainingWeight) : null;
  let requiredForTarget: number | null = null;
  if (complete && remainingWeight > 0.0001) {
    const needed = ((target - earned) / remainingWeight) * 100;
    requiredForTarget = needed <= 0 ? 0 : needed > 100 ? 101 : needed;
  }
  const unweightedGradedCount = active.filter((a) => a.score !== null && a.weight === null).length;
  return {
    totalWeight,
    gradedWeight,
    earned,
    currentPercent,
    complete,
    remainingWeight,
    requiredForTarget,
    maximumPossible,
    unweightedGradedCount,
  };
}

function flatSimulate(
  assessments: ReadonlyArray<Assessment>,
  target: number,
  scenario: Readonly<Record<string, number | null | undefined>>,
): GradeSimulation {
  const active = assessments.filter((a) => a.state !== "excused");
  const base = flatGradeSummary(active, target);
  let earned = 0;
  let openWeight = 0;
  let heaviestOpen: Assessment | null = null;

  for (const a of active) {
    const w = a.weight ?? 0;
    const val = a.score ?? scenario[a.id] ?? (a.state === "missed" ? 0 : undefined);
    if (val != null) {
      earned += (w * val) / 100;
    } else {
      openWeight += w;
      if (!heaviestOpen || w > (heaviestOpen.weight ?? 0)) {
        heaviestOpen = a;
      }
    }
  }

  const complete = base.complete;
  const minimumPossible = complete ? Math.min(100, earned) : null;
  const maximumPossible = complete ? Math.min(100, earned + openWeight) : null;
  let requiredOnOpen: number | null = null;
  if (complete && openWeight > 0.0001) {
    const needed = ((target - earned) / openWeight) * 100;
    requiredOnOpen = needed <= 0 ? 0 : needed > 100 ? 101 : needed;
  }
  const projectedFinal = complete && openWeight <= 0.0001 ? Math.min(100, earned) : null;

  return {
    complete,
    target,
    earnedMinimum: earned,
    openWeight,
    requiredOnOpen,
    projectedFinal,
    maximumPossible,
    minimumPossible,
    heaviestOpen,
  };
}

/**
 * Evaluate current standing & dropped items for a single equal-weight category with optional drop-lowest.
 * Unattempted work (`missed` first, then uncompleted open items once K items are resolved) counts as 0
 * (the lowest score) when choosing which item(s) to drop.
 */
function evaluateEqualCategoryStanding(
  category: GradeCategory,
  items: ReadonlyArray<Assessment>,
): {
  readonly gradedWeight: number;
  readonly earned: number;
  readonly droppedIds: AssessmentId[];
} {
  const active = items.filter((a) => a.state !== "excused");
  const n = active.length;
  if (n === 0) return { gradedWeight: 0, earned: 0, droppedIds: [] };

  const dropCount = Math.min(category.dropLowest, Math.max(0, n - 1));
  const keptCount = Math.max(1, n - dropCount);

  const graded = active.filter((a) => a.score !== null);
  const missed = active.filter((a) => a.score === null && a.state === "missed");
  const resolved = [...graded, ...missed];

  if (dropCount === 0) {
    const gradedWeight = (category.weight * resolved.length) / n;
    const earned =
      (category.weight * resolved.reduce((sum, a) => sum + resolvedScoreOf(a), 0)) / n / 100;
    return { gradedWeight, earned, droppedIds: [] };
  }

  // Case 1: Enough items are resolved (graded + missed >= keptCount) to fill all K counted slots.
  // Any remaining unattempted item (missed first, then open) counts as 0 and drops before graded work.
  if (resolved.length >= keptCount) {
    const ranked = active
      .map((a) => {
        const isGraded = a.score !== null;
        const isMissed = !isGraded && a.state === "missed";
        return {
          assessment: a,
          score: isGraded ? a.score! : 0,
          // Drop priority: 0 = missed (unattempted & closed), 1 = open unattempted, 2 = graded
          priority: isMissed ? 0 : !isGraded ? 1 : 2,
        };
      })
      .sort(
        (x, y) =>
          x.score - y.score ||
          x.priority - y.priority ||
          x.assessment.id.localeCompare(y.assessment.id),
      );

    const droppedIds = ranked.slice(0, dropCount).map((r) => r.assessment.id);
    // A kept item that is still open has no score yet: it ranks as 0 for choosing drops, but the
    // current standing covers only the counted slots already resolved.
    const keptResolved = ranked.slice(dropCount).filter((r) => r.priority !== 1);
    return {
      gradedWeight: (category.weight * keptResolved.length) / keptCount,
      earned:
        (category.weight * keptResolved.reduce((sum, r) => sum + r.score, 0)) / keptCount / 100,
      droppedIds,
    };
  }

  // Case 2: Fewer than K items resolved so far.
  // Missed items (score = 0) are guaranteed to be dropped up to dropCount; any excess missed items count as 0.
  const sortedMissed = [...missed].sort((a, b) => a.id.localeCompare(b.id));
  const droppedMissedCount = Math.min(dropCount, sortedMissed.length);
  const droppedIds = sortedMissed.slice(0, droppedMissedCount).map((a) => a.id);
  const keptMissed = sortedMissed.slice(droppedMissedCount);
  const keptResolved = [...graded, ...keptMissed];

  const gradedWeight = (category.weight * keptResolved.length) / keptCount;
  const earned =
    (category.weight * keptResolved.reduce((sum, a) => sum + resolvedScoreOf(a), 0)) /
    keptCount /
    100;
  return { gradedWeight, earned, droppedIds };
}

/**
 * Deterministic grade calculator and what-if simulator.
 * Evaluates flat weights or confirmed category, drop-lowest, weighted-item, minimum-exam, and bonus rules.
 * Never guesses missing weights or incomplete rules (DESIGN.md rule 7).
 */
export function evaluateCourseGrades(
  course: Course,
  assessments: ReadonlyArray<Assessment>,
  target = 85,
  scenario: Readonly<Record<string, number | null | undefined>> = {},
): CourseGradesResult {
  if (course.syllabus?.plan)
    return evaluateGradePlan(course.syllabus.plan, assessments, target, scenario);
  const rules = course.grading;
  const categories = rules?.categories ?? [];

  if (!rules || (categories.length === 0 && !rules.minimumExam && !rules.bonusPoints)) {
    return {
      summary: flatGradeSummary(assessments, target),
      simulation: flatSimulate(assessments, target, scenario),
      notes: [],
      categoryMode: false,
      examBlocked: false,
      effectiveWeights: Object.fromEntries(assessments.map((a) => [a.id, a.weight ?? 0])),
      droppedAssessmentIds: [],
    };
  }

  const notes: string[] = [];
  const categoryMode = categories.length > 0;
  const categoryIds = new Set(categories.map((c) => c.id));
  const activeAssessments = assessments.filter((a) => a.state !== "excused");
  const uncategorized = categoryMode
    ? activeAssessments.filter((a) => !a.categoryId || !categoryIds.has(a.categoryId))
    : [];
  const uncategorizedWeighted = uncategorized.filter((a) => a.weight !== null && a.weight > 0);
  const uncategorizedUnweighted = uncategorized.filter((a) => a.weight === null || a.weight <= 0);

  const flatBase = categoryMode ? null : flatGradeSummary(assessments, target);
  const totalWeight = categoryMode
    ? categories.reduce((sum, c) => sum + c.weight, 0) +
      uncategorizedWeighted.reduce((sum, a) => sum + (a.weight ?? 0), 0)
    : flatBase!.totalWeight;
  let complete = categoryMode
    ? Math.abs(totalWeight - 100) < 0.0001 && activeAssessments.length > 0
    : flatBase!.complete;

  const categoryById = new Map(categories.map((c) => [c.id, c]));
  const itemsByCategory = new Map<string, Assessment[]>();
  if (categoryMode) {
    for (const c of categories) itemsByCategory.set(c.id, []);
    for (const a of activeAssessments) {
      if (a.categoryId !== undefined) {
        itemsByCategory.get(a.categoryId)?.push(a);
      }
    }
    if (uncategorizedUnweighted.length > 0) {
      complete = false;
      notes.push("Assign every assessment to a grading category.");
    }
    for (const c of categories) {
      const items = itemsByCategory.get(c.id) ?? [];
      if (items.length <= c.dropLowest) {
        complete = false;
        notes.push(`${c.name} needs more items than its drop count.`);
      }
      if (c.expectedItems !== undefined && items.length !== c.expectedItems) {
        complete = false;
        notes.push(
          `${c.name} has ${items.length} recorded items; the outline expects ${c.expectedItems}.`,
        );
      }
      if (c.itemWeighting === "weighted") {
        const shareSum = items.reduce((sum, a) => sum + (a.categoryWeight ?? 0), 0);
        if (
          items.some((a) => a.categoryWeight === undefined) ||
          Math.abs(shareSum - 100) > 0.0001
        ) {
          complete = false;
          notes.push(`${c.name} item shares are incomplete or do not total 100%.`);
        }
        if (c.dropLowest > 0) {
          complete = false;
          notes.push(
            `${c.name} combines unequal item weights and drops; confirmation is needed before projection.`,
          );
        }
      } else if (items.some((a) => a.categoryWeight !== undefined)) {
        complete = false;
        notes.push(`${c.name} has item shares but its weighting rule is not set to weighted.`);
      }
    }
  }

  const rawExam = rules.minimumExam
    ? assessments.find((a) => a.id === rules.minimumExam?.assessmentId)
    : undefined;
  const examExcused = rawExam?.state === "excused";
  const exam = examExcused ? undefined : rawExam;
  const activeMinimumExam = rules.minimumExam && !examExcused ? rules.minimumExam : undefined;
  if (rules.minimumExam && !rawExam) {
    complete = false;
    notes.push("The minimum-exam rule refers to a missing assessment.");
  }
  if (Math.abs(totalWeight - 100) > 0.0001) {
    notes.push(`Grading weights total ${totalWeight.toFixed(1)}%, rather than 100%.`);
  }

  // Missed/unattempted work counts as 0 unless explicitly overridden in a what-if scenario.
  const valueOf = (a: Assessment, openScore: number): number => {
    if (a.score !== null) return a.score;
    if (scenario[a.id] != null) return scenario[a.id]!;
    if (a.state === "missed") return 0;
    return openScore;
  };

  const evaluateRawPoints = (openScore: number): number => {
    let points = 0;
    if (categoryMode) {
      for (const c of categories) {
        const items = itemsByCategory.get(c.id) ?? [];
        if (items.length === 0) continue;
        if (c.itemWeighting === "weighted") {
          let sum = 0;
          for (const a of items) {
            sum += (valueOf(a, openScore) * (a.categoryWeight ?? 0)) / 100;
          }
          points += (sum * c.weight) / 100;
        } else if (c.dropLowest === 0) {
          let sum = 0;
          for (const a of items) sum += valueOf(a, openScore);
          points += ((sum / items.length) * c.weight) / 100;
        } else {
          const scores: number[] = [];
          for (const a of items) scores.push(valueOf(a, openScore));
          scores.sort((a, b) => a - b);
          const kept = scores.length - c.dropLowest;
          if (kept > 0) {
            let sum = 0;
            for (let i = c.dropLowest; i < scores.length; i++) sum += scores[i]!;
            points += ((sum / kept) * c.weight) / 100;
          }
        }
      }
      for (const a of uncategorizedWeighted) {
        points += ((a.weight ?? 0) * valueOf(a, openScore)) / 100;
      }
    } else {
      for (const a of activeAssessments) {
        points += ((a.weight ?? 0) * valueOf(a, openScore)) / 100;
      }
    }
    return points;
  };

  const evaluate = (openScore: number): number =>
    Math.min(100, evaluateRawPoints(openScore) + (rules.bonusPoints ?? 0));

  let gradedWeight = 0;
  let earned = 0;
  const droppedAssessmentIds: AssessmentId[] = [];
  if (categoryMode) {
    for (const c of categories) {
      const all = itemsByCategory.get(c.id) ?? [];
      if (all.length > 0) {
        if (c.itemWeighting === "weighted") {
          const done = all.filter((a) => isResolvedScore(a));
          gradedWeight +=
            (c.weight * done.reduce((sum, a) => sum + (a.categoryWeight ?? 0), 0)) / 100;
          earned +=
            (c.weight *
              done.reduce(
                (sum, a) => sum + (resolvedScoreOf(a) * (a.categoryWeight ?? 0)) / 100,
                0,
              )) /
            100;
        } else {
          const standing = evaluateEqualCategoryStanding(c, all);
          gradedWeight += standing.gradedWeight;
          earned += standing.earned;
          if (standing.droppedIds.length > 0) {
            droppedAssessmentIds.push(...standing.droppedIds);
            const titles = standing.droppedIds
              .map((id) => all.find((a) => a.id === id)?.title ?? id)
              .join(", ");
            notes.push(
              `${c.name}: ${titles} ${standing.droppedIds.length === 1 ? "is" : "are"} currently dropped (lowest ${c.dropLowest} dropped).`,
            );
          }
        }
      }
    }
    for (const a of uncategorizedWeighted) {
      if (isResolvedScore(a)) {
        gradedWeight += a.weight ?? 0;
        earned += ((a.weight ?? 0) * resolvedScoreOf(a)) / 100;
      }
    }
  } else {
    gradedWeight = flatBase!.gradedWeight;
    earned = flatBase!.earned;
  }

  const droppedSet = new Set<string>(droppedAssessmentIds);
  const open = activeAssessments.filter((a) => {
    if (!isOpenAssessment(a, scenario)) return false;
    if (categoryMode) return true;
    return (a.weight ?? 0) > 0;
  });
  const minimumPossible = complete ? evaluate(0) : null;
  const maximumPossible = complete ? evaluate(100) : null;
  const examValue = exam
    ? (exam.score ?? scenario[exam.id] ?? (exam.state === "missed" ? 0 : null))
    : null;
  const examBlocked = Boolean(
    activeMinimumExam && examValue !== null && examValue < activeMinimumExam.score,
  );

  const meets = (openScore: number) =>
    evaluate(openScore) >= target - 1e-9 &&
    (!activeMinimumExam || (Boolean(exam) && valueOf(exam!, openScore) >= activeMinimumExam.score));

  let requiredOnOpen: number | null = null;
  if (complete && open.length > 0) {
    if (examBlocked || !meets(100)) {
      requiredOnOpen = 101;
    } else if (meets(0)) {
      requiredOnOpen = 0;
    } else {
      let low = 0;
      let high = 100;
      for (let i = 0; i < 45; i++) {
        const mid = (low + high) / 2;
        if (meets(mid)) high = mid;
        else low = mid;
      }
      requiredOnOpen = high;
    }
  }

  if (examBlocked && activeMinimumExam && exam) {
    notes.push(
      `The ${activeMinimumExam.score}% minimum on ${exam.title} is not met. Weighted totals alone do not satisfy the course rule.`,
    );
  } else if (activeMinimumExam) {
    notes.push(
      `At least ${activeMinimumExam.score}% on ${exam?.title ?? "the specified exam"} is required independently of the weighted total.`,
    );
  }
  if (rules.bonusPoints) {
    notes.push(
      `${rules.bonusPoints} confirmed bonus percentage points added to the final, capped at 100%.`,
    );
  }

  const effectiveWeight = (a: Assessment): number => {
    if (droppedSet.has(a.id) || a.state === "excused") return 0;
    const c = a.categoryId !== undefined ? categoryById.get(a.categoryId) : undefined;
    if (categoryMode && c?.itemWeighting === "weighted") {
      return (c.weight * (a.categoryWeight ?? 0)) / 100;
    }
    if (categoryMode && c) {
      const count = itemsByCategory.get(c.id)?.length ?? 0;
      return c.weight / Math.max(1, count - c.dropLowest);
    }
    return a.weight ?? 0;
  };

  let heaviestOpen: Assessment | null = null;
  let heaviestOpenWeight = -1;
  for (const a of open) {
    const w = effectiveWeight(a);
    if (!heaviestOpen || w > heaviestOpenWeight) {
      heaviestOpen = a;
      heaviestOpenWeight = w;
    }
  }

  const unweightedGradedCount = categoryMode
    ? activeAssessments.filter(
        (a) =>
          a.score !== null &&
          !categoryIds.has(a.categoryId as never) &&
          (a.weight === null || a.weight <= 0),
      ).length
    : activeAssessments.filter((a) => a.score !== null && a.weight === null).length;

  const baseEval =
    Object.keys(scenario).length === 0
      ? null
      : evaluateCourseGrades(course, assessments, target, {});
  const baseRequired = baseEval ? baseEval.simulation.requiredOnOpen : requiredOnOpen;
  const baseMaximumPossible = baseEval ? baseEval.summary.maximumPossible : maximumPossible;

  const summary: GradeSummary = {
    totalWeight,
    gradedWeight,
    earned,
    currentPercent: gradedWeight > 0 ? (earned / gradedWeight) * 100 : null,
    complete,
    remainingWeight: Math.max(0, 100 - gradedWeight),
    requiredForTarget: baseRequired,
    maximumPossible: baseMaximumPossible,
    unweightedGradedCount,
  };

  const uncappedOpenWeight = categoryMode
    ? Math.max(0, evaluateRawPoints(100) - evaluateRawPoints(0))
    : flatSimulate(assessments, target, scenario).openWeight;

  const simulation: GradeSimulation = {
    complete,
    target,
    earnedMinimum: minimumPossible ?? earned,
    openWeight: uncappedOpenWeight,
    requiredOnOpen,
    projectedFinal: complete && open.length === 0 ? evaluate(0) : null,
    maximumPossible,
    minimumPossible,
    heaviestOpen,
  };

  return {
    summary,
    simulation,
    notes,
    categoryMode,
    examBlocked,
    effectiveWeights: Object.fromEntries(assessments.map((a) => [a.id, effectiveWeight(a)])),
    droppedAssessmentIds,
  };
}
