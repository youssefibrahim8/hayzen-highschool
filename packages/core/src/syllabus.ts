import type {
  Assessment,
  AssessmentKind,
  CategoryId,
  Course,
  CourseGradingRules,
  GradeCategory,
} from "@hayzen/contracts";

export interface ParsedDropRule {
  readonly kind: AssessmentKind;
  readonly categoryName: string;
  readonly dropLowest: number;
  readonly expectedItems?: number;
  readonly weight?: number;
  readonly matchedText: string;
}

const NUMBER_WORDS: Readonly<Record<string, number>> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
};

function parseSmallInt(raw: string | undefined): number | null {
  if (!raw) return null;
  const trimmed = raw.trim().toLowerCase();
  if (trimmed in NUMBER_WORDS) return NUMBER_WORDS[trimmed]!;
  if (/^\d{1,2}$/.test(trimmed)) {
    const n = Number.parseInt(trimmed, 10);
    return Number.isFinite(n) && n > 0 && n <= 30 ? n : null;
  }
  return null;
}

const NUM_TOKEN = "(?:\\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)";

const KIND_SPECS: ReadonlyArray<{
  readonly kind: AssessmentKind;
  readonly categoryName: string;
  readonly pattern: RegExp;
}> = [
  {
    kind: "Lab",
    categoryName: "Labs",
    pattern:
      /\b(?:lab(?:oratory)?(?:\s+(?:report|exercise|assignment|submission|mark|grade|score))?s?|pre-?labs?|laboratoires?)\b/i,
  },
  {
    kind: "Quiz",
    categoryName: "Quizzes",
    pattern:
      /\b(?:quiz(?:zes)?|mini-?quiz(?:zes)?|in-?class\s+quiz(?:zes)?|weekly\s+quiz(?:zes)?|clicker\s+quiz(?:zes)?)\b/i,
  },
  {
    kind: "Assignment",
    categoryName: "Assignments",
    pattern:
      /\b(?:assignments?|homeworks?|hw|problem\s+sets?|psets?|tutorials?(?:\s+(?:exercise|quiz|sheet|problem)s?)?|exercises?|worksheets?|devoirs?)\b/i,
  },
  {
    kind: "Exam",
    categoryName: "Tests",
    pattern: /\b(?:tests?|midterms?|mid-?terms?|term\s+tests?|exams?)\b/i,
  },
  {
    kind: "Project",
    categoryName: "Projects",
    pattern: /\b(?:projects?|deliverables?|milestones?|reports?)\b/i,
  },
];

/** Infer an AssessmentKind + canonical plural category label from a category name or clause. */
export function inferCategoryKind(
  text: string,
): { readonly kind: AssessmentKind; readonly categoryName: string } | null {
  for (const spec of KIND_SPECS) {
    if (spec.pattern.test(text)) {
      return { kind: spec.kind, categoryName: spec.categoryName };
    }
  }
  return null;
}

function extractClauseWeight(clause: string): number | undefined {
  // Prefer explicit weight percentages like "(20%)", "20% total", "worth 25%", ": 15%"
  const matches = [...clause.matchAll(/(\d{1,2}(?:\.\d{1,2})?|100)\s*%/g)];
  for (const m of matches) {
    const val = Number.parseFloat(m[1]!);
    if (!Number.isFinite(val) || val <= 0 || val > 100) continue;
    // Skip late penalty or passing threshold percentages ("10% per day", "at least 50%")
    const idx = m.index ?? 0;
    const around = clause.slice(
      Math.max(0, idx - 18),
      Math.min(clause.length, idx + m[0].length + 18),
    );
    if (/per\s+day|penalty|late|at\s+least|minimum|pass/i.test(around)) continue;
    return val;
  }
  return undefined;
}

function extractClauseItemCount(
  clause: string,
  kindSpec: (typeof KIND_SPECS)[number],
): number | undefined {
  // Match "<count> <kind>" e.g. "5 Labs", "4 Assignments", "10 weekly quizzes"
  const re = new RegExp(
    `\\b(${NUM_TOKEN})\\s+(?:weekly\\s+|online\\s+|in-?class\\s+|graded\\s+)?(?:lab(?:oratory)?s?|lab\\s+reports?|quiz(?:zes)?|assignments?|homeworks?|problem\\s+sets?|tutorials?|tests?|midterms?|projects?)\\b`,
    "i",
  );
  const m = clause.match(re);
  if (!m) return undefined;
  // Make sure the matched item word belongs to the same kind
  if (!kindSpec.pattern.test(m[0])) return undefined;
  return parseSmallInt(m[1]) ?? undefined;
}

/**
 * Deterministically parse drop-lowest and "best N of M" grading rules from syllabus or course-outline text.
 *
 * Supported patterns (case-insensitive, works across universities):
 * - "worst lab dropped", "lowest lab dropped", "lowest 2 quizzes are dropped", "two lowest quiz grades will be dropped"
 * - "drop lowest lab", "drop the lowest 2 assignments", "drop your worst lab mark"
 * - "best 4 of 5 labs", "best 8 out of 10 quizzes", "top 3 of 4 assignments", "highest 5 of 6 homework scores"
 * - "5 labs (20%, best 4 count)"
 */
export function parseSyllabusDropRules(text: string): ParsedDropRule[] {
  if (!text || !text.trim()) return [];

  // Split into logical clauses by newline, pipe, or sentence boundary (keep semicolons inside parentheticals)
  const clauses = text
    .split(/\r?\n|\||(?<=[.!?])\s+(?=[A-Z0-9-])/)
    .map((c) => c.trim())
    .filter((c) => c.length >= 6);

  const byKind = new Map<AssessmentKind, ParsedDropRule>();

  const consider = (candidate: ParsedDropRule) => {
    const prev = byKind.get(candidate.kind);
    if (!prev) {
      byKind.set(candidate.kind, candidate);
      return;
    }
    const prevScore =
      (prev.weight !== undefined ? 2 : 0) + (prev.expectedItems !== undefined ? 1 : 0);
    const nextScore =
      (candidate.weight !== undefined ? 2 : 0) + (candidate.expectedItems !== undefined ? 1 : 0);
    if (nextScore > prevScore) {
      byKind.set(candidate.kind, candidate);
    }
  };

  const bestOfRe = new RegExp(
    `\\b(?:best|top|highest)\\s+(${NUM_TOKEN})\\s+(?:out\\s+of|of|\\/)\\s*(${NUM_TOKEN})\\b`,
    "i",
  );
  const bestCountRe = new RegExp(
    `\\b(?:best|top|highest)\\s+(${NUM_TOKEN})\\s+(?:will\\s+)?(?:count|counted|scores?\\s+count|grades?\\s+count|marks?\\s+count|used)\\b`,
    "i",
  );
  const dropVerbRe = new RegExp(
    `\\bdrop(?:ping|s)?\\s+(?:the\\s+|your\\s+)?(?:(${NUM_TOKEN})\\s+)?(?:lowest|worst)\\s*(?:(${NUM_TOKEN})\\s+)?`,
    "i",
  );
  const lowestDroppedRe = new RegExp(
    `\\b(?:(${NUM_TOKEN})\\s+)?(?:lowest|worst)\\s+(?:(${NUM_TOKEN})\\s+)?(?:[a-z-]+\\s+){0,4}?(?:(?:is|are|will\\s+be|shall\\s+be)\\s+)?dropped\\b`,
    "i",
  );
  const dropLowestSimpleRe = new RegExp(
    `\\b(?:drop[-\\s]+lowest|drop[-\\s]+worst)(?:\\s*[:=]?\\s*(${NUM_TOKEN}))?\\b`,
    "i",
  );

  const inferClosestCategoryKind = (
    clause: string,
    anchorIndex: number,
  ): { readonly kind: AssessmentKind; readonly categoryName: string } | null => {
    let best: { kind: AssessmentKind; categoryName: string; dist: number } | null = null;
    for (const spec of KIND_SPECS) {
      const re = new RegExp(spec.pattern.source, "gi");
      let m: RegExpExecArray | null;
      while ((m = re.exec(clause)) !== null) {
        const dist = Math.abs(m.index - anchorIndex);
        if (!best || dist < best.dist) {
          best = { kind: spec.kind, categoryName: spec.categoryName, dist };
        }
      }
    }
    return best ? { kind: best.kind, categoryName: best.categoryName } : inferCategoryKind(clause);
  };

  const NEGATION_BEFORE_RE =
    /\b(?:no|not|never|without|cannot|can't|won't|don't|doesn't|isn't|aren't)\s+(?:a\s+|an\s+|any\s+|be\s+)?$/i;
  const NEGATION_INSIDE_RE = /\b(?:not|never|no|cannot|can't|won't|isn't|aren't)\b/i;

  const isNegatedDropMatch = (clause: string, matchIndex: number, matchedText: string): boolean => {
    if (NEGATION_INSIDE_RE.test(matchedText)) return true;
    const prefix = clause.slice(Math.max(0, matchIndex - 32), matchIndex);
    const segment = prefix.split(/[,;:()—–]/).pop() ?? prefix;
    return NEGATION_BEFORE_RE.test(segment);
  };

  for (const clause of clauses) {
    // 1. "best N of M" / "top N out of M"
    const bestOf = clause.match(bestOfRe);
    if (bestOf) {
      const kindInfo = inferClosestCategoryKind(clause, bestOf.index ?? 0);
      if (kindInfo) {
        const weight = extractClauseWeight(clause);
        const keep = parseSmallInt(bestOf[1]);
        const total = parseSmallInt(bestOf[2]);
        if (keep !== null && total !== null && total > keep) {
          consider({
            kind: kindInfo.kind,
            categoryName: kindInfo.categoryName,
            dropLowest: total - keep,
            expectedItems: total,
            ...(weight !== undefined ? { weight } : {}),
            matchedText: clause.slice(0, 220),
          });
          continue;
        }
      }
    }

    // 2. "5 Labs (20%, best 4 count)"
    const bestCount = clause.match(bestCountRe);
    if (bestCount) {
      const kindInfo = inferClosestCategoryKind(clause, bestCount.index ?? 0);
      if (kindInfo) {
        const kindSpec = KIND_SPECS.find((s) => s.kind === kindInfo.kind)!;
        const weight = extractClauseWeight(clause);
        const clauseCount = extractClauseItemCount(clause, kindSpec);
        if (clauseCount !== undefined) {
          const keep = parseSmallInt(bestCount[1]);
          if (keep !== null && clauseCount > keep) {
            consider({
              kind: kindInfo.kind,
              categoryName: kindInfo.categoryName,
              dropLowest: clauseCount - keep,
              expectedItems: clauseCount,
              ...(weight !== undefined ? { weight } : {}),
              matchedText: clause.slice(0, 220),
            });
            continue;
          }
        }
      }
    }

    // 3. "lowest/worst [N] ... dropped" or "drop [the|your] [lowest|worst] [N] ..."
    const mDropVerb = clause.match(dropVerbRe);
    const mLowestDropped = clause.match(lowestDroppedRe);
    const mSimple = clause.match(dropLowestSimpleRe);
    const match = mDropVerb ?? mLowestDropped ?? mSimple;
    if (match && !isNegatedDropMatch(clause, match.index ?? 0, match[0])) {
      const kindInfo = inferClosestCategoryKind(clause, match.index ?? 0);
      if (kindInfo) {
        const kindSpec = KIND_SPECS.find((s) => s.kind === kindInfo.kind)!;
        const weight = extractClauseWeight(clause);
        const clauseCount = extractClauseItemCount(clause, kindSpec);
        const n = parseSmallInt(match[1]) ?? parseSmallInt(match[2]) ?? 1;
        if (n >= 1 && (clauseCount === undefined || clauseCount > n)) {
          consider({
            kind: kindInfo.kind,
            categoryName: kindInfo.categoryName,
            dropLowest: n,
            ...(clauseCount !== undefined ? { expectedItems: clauseCount } : {}),
            ...(weight !== undefined ? { weight } : {}),
            matchedText: clause.slice(0, 220),
          });
        }
      }
    }
  }

  return [...byKind.values()];
}

/**
 * Apply parsed syllabus drop-lowest rules to a course and its assessments without clobbering
 * explicit Brightspace gradebook categories that already specify a drop count.
 */
export function applyDropRulesToCourse(
  course: Course,
  assessments: ReadonlyArray<Assessment>,
  rules: ReadonlyArray<ParsedDropRule>,
): { readonly course: Course; readonly assessments: Assessment[] } {
  if (rules.length === 0) {
    return { course, assessments: [...assessments] };
  }

  const nextCategories: GradeCategory[] = (course.grading?.categories ?? []).map((c) => ({ ...c }));
  const nextAssessments: Assessment[] = assessments.map((a) => ({ ...a }));
  let changed = false;

  for (const rule of rules) {
    // 1. Try matching an existing grading category on the course
    const existingIdx = nextCategories.findIndex(
      (c) => inferCategoryKind(c.name)?.kind === rule.kind,
    );
    if (existingIdx >= 0) {
      const existing = nextCategories[existingIdx]!;
      if (existing.dropLowest === 0 && rule.dropLowest > 0) {
        const catItems = nextAssessments.filter((a) => a.categoryId === existing.id);
        const hasWeightedItems =
          existing.itemWeighting === "weighted" &&
          catItems.some((a) => a.categoryWeight !== undefined);
        // Never silently overwrite unequal-weighted categories that have per-item shares.
        if (!hasWeightedItems && (catItems.length === 0 || catItems.length > rule.dropLowest)) {
          nextCategories[existingIdx] = {
            ...existing,
            dropLowest: rule.dropLowest,
            itemWeighting: "equal",
            ...(existing.expectedItems === undefined && rule.expectedItems !== undefined
              ? { expectedItems: rule.expectedItems }
              : {}),
          };
          changed = true;
        }
      }
      continue;
    }

    // 2. Otherwise synthesize a category from matching assessments of this kind
    const matchingIndices: number[] = [];
    for (let i = 0; i < nextAssessments.length; i++) {
      const a = nextAssessments[i]!;
      if (a.courseId === course.id && a.kind === rule.kind && !a.categoryId) {
        matchingIndices.push(i);
      }
    }
    if (matchingIndices.length <= rule.dropLowest) continue;

    // Resolve total category weight from syllabus rule OR matching flat assessment weights
    let categoryWeight: number | undefined = rule.weight;
    if (categoryWeight === undefined) {
      const matchingItems = matchingIndices.map((i) => nextAssessments[i]!);
      if (matchingItems.every((a) => a.weight !== null && a.weight > 0)) {
        const rawSum = matchingItems.reduce((s, a) => s + (a.weight ?? 0), 0);
        const totalAllFlat = nextAssessments
          .filter((a) => a.courseId === course.id && !a.categoryId)
          .reduce((s, a) => s + (a.weight ?? 0), 0);
        const existingCatWeight = nextCategories.reduce((s, c) => s + c.weight, 0);
        const firstW = matchingItems[0]!.weight!;
        const allEqual = matchingItems.every((a) => Math.abs((a.weight ?? 0) - firstW) < 0.05);
        // If each item already holds the per-counted-item weight (e.g. 5 labs x 5% + 80% = 105%),
        // then the category weight is (count - dropLowest) * firstW = 20%.
        if (
          allEqual &&
          Math.abs(existingCatWeight + totalAllFlat - rule.dropLowest * firstW - 100) < 0.5
        ) {
          categoryWeight =
            Math.round((matchingItems.length - rule.dropLowest) * firstW * 100) / 100;
        } else if (rawSum > 0 && rawSum <= 100) {
          categoryWeight = Math.round(rawSum * 100) / 100;
        }
      }
    }
    if (categoryWeight === undefined || categoryWeight <= 0) continue;

    const catId = `cat_syllabus_${course.id}_${rule.kind.toLowerCase()}` as CategoryId;
    nextCategories.push({
      id: catId,
      name: rule.categoryName,
      weight: categoryWeight,
      dropLowest: rule.dropLowest,
      ...(rule.expectedItems !== undefined ? { expectedItems: rule.expectedItems } : {}),
      itemWeighting: "equal",
    });

    const perCountedWeight =
      Math.round((categoryWeight / Math.max(1, matchingIndices.length - rule.dropLowest)) * 100) /
      100;
    for (const idx of matchingIndices) {
      const a = nextAssessments[idx]!;
      nextAssessments[idx] = {
        ...a,
        categoryId: catId,
        weight: a.weight ?? perCountedWeight,
      };
    }
    changed = true;
  }

  if (!changed) {
    return { course, assessments: nextAssessments };
  }

  const nextGrading: CourseGradingRules = {
    ...course.grading,
    categories: nextCategories,
  };
  return {
    course: { ...course, grading: nextGrading },
    assessments: nextAssessments,
  };
}
