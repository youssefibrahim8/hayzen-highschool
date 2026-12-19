import type { Assessment, Course, ExamEvent, IsoDate, SemesterView } from "@hayzen/contracts";
import { evaluateCourseGrades } from "./grades.js";
import {
  addCalendarDays,
  clockToMinutes,
  DEFAULT_TIMEZONE,
  diffCalendarDays,
  dueCalendarDate,
  getLocalParts,
} from "./time.js";
import { classifyUrgency } from "./today.js";

export interface StudyRoiItem {
  readonly assessmentId: string;
  readonly courseId: string;
  readonly courseCode: string;
  readonly courseName: string;
  readonly title: string;
  readonly kind: Assessment["kind"];
  readonly effectiveWeight: number;
  readonly daysUntil: number | null;
  readonly urgency: string;
  /** Higher = higher return on study time (combines effective weight, urgency, and current course standing risk). */
  readonly priorityScore: number;
  readonly rationale: string;
  readonly sourceIds: ReadonlyArray<string>;
}

/**
 * Deterministically ranks open, actionable assessments across all courses by actual grade leverage
 * and deadline urgency. Never includes already-graded, excused, or past missed assessments.
 */
export function rankStudyRoi(
  semester: SemesterView,
  now = new Date(),
  tz = DEFAULT_TIMEZONE,
): StudyRoiItem[] {
  const courseById = new Map<string, Course>(semester.courses.map((c) => [c.id, c]));
  const itemsByCourse = new Map<string, Assessment[]>();
  for (const a of semester.assessments) {
    const list = itemsByCourse.get(a.courseId) ?? [];
    list.push(a);
    itemsByCourse.set(a.courseId, list);
  }

  const ranked: StudyRoiItem[] = [];
  for (const [courseId, items] of itemsByCourse) {
    const course = courseById.get(courseId);
    if (!course) continue;
    const grades = evaluateCourseGrades(course, items);
    const standing = grades.summary.currentPercent;
    // Courses below 75% get a mild risk multiplier so struggling courses surface sooner.
    const riskMultiplier =
      standing !== null && standing < 75 ? 1.25 : standing !== null && standing < 85 ? 1.1 : 1.0;

    for (const a of items) {
      if (
        a.score !== null ||
        a.state === "excused" ||
        a.state === "submitted" ||
        a.state === "graded" ||
        a.state === "missed"
      ) {
        continue;
      }
      const u = classifyUrgency(a, now, tz);
      if (u.missed) continue;

      const marginal = grades.marginalPoints?.[a.id];
      const rawEffective = grades.effectiveWeights[a.id];
      let weight = rawEffective !== undefined && rawEffective > 0 ? rawEffective : (a.weight ?? 0);
      // In drop-lowest categories where K items are already graded, an open item can still replace
      // a lower score — credit it with its marginal per-item category share rather than 0.
      if (weight === 0 && a.categoryId && course.grading?.categories?.length) {
        const cat = course.grading.categories.find((c) => c.id === a.categoryId);
        if (cat && cat.weight > 0) {
          const catItems = items.filter((x) => x.categoryId === cat.id && x.state !== "excused");
          const kept = Math.max(1, (cat.expectedItems ?? catItems.length) - (cat.dropLowest ?? 0));
          weight = cat.weight / kept;
        }
      }
      if (weight === 0 && a.weight === null) {
        weight = 5;
      }
      if (marginal !== undefined) weight = marginal;
      const days = u.daysUntil;
      const urgencyFactor =
        u.status === "overdue" || u.status === "due_today"
          ? 3.0
          : u.status === "due_soon"
            ? 2.2
            : days !== null && days <= 7
              ? 1.6
              : days !== null && days <= 14
                ? 1.15
                : 0.7;

      const examBoost = a.kind === "Exam" || a.kind === "Project" ? 1.15 : 1.0;
      const priorityScore =
        Math.round(weight * urgencyFactor * riskMultiplier * examBoost * 10) / 10;

      const parts: string[] = [];
      parts.push(
        marginal === undefined
          ? `${Math.round(weight * 10) / 10}% course weight`
          : `${Math.round(weight * 10) / 10} course-point swing with other open scores at zero`,
      );
      if (days === 0) parts.push("due today");
      else if (days !== null && days < 0) parts.push(`${Math.abs(days)}d overdue`);
      else if (days !== null) parts.push(`due in ${days}d`);
      if (standing !== null && standing < 75) parts.push(`course standing ${standing.toFixed(1)}%`);

      ranked.push({
        assessmentId: a.id,
        courseId: course.id,
        courseCode: course.code,
        courseName: course.name,
        title: a.title,
        kind: a.kind,
        effectiveWeight: Math.round(weight * 100) / 100,
        daysUntil: days,
        urgency: u.status,
        priorityScore,
        rationale: parts.join(" · "),
        sourceIds: a.sourceIds,
      });
    }
  }

  return ranked.sort(
    (a, b) => b.priorityScore - a.priorityScore || (a.daysUntil ?? 999) - (b.daysUntil ?? 999),
  );
}

export interface WorkloadWeekBucket {
  readonly weekStart: IsoDate;
  readonly weekEnd: IsoDate;
  readonly deliverableCount: number;
  readonly examCount: number;
  readonly totalWeight: number;
  readonly level: "light" | "moderate" | "heavy" | "crunch";
  readonly items: ReadonlyArray<{
    readonly kind: "assessment" | "exam";
    readonly courseCode: string;
    readonly title: string;
    readonly date: IsoDate;
    readonly weight: number | null;
  }>;
}

/** Groups upcoming actionable assessments and official exams into weekly workload buckets to flag crunch weeks. */
export function computeWorkloadHeatmap(
  semester: SemesterView,
  now = new Date(),
  tz = DEFAULT_TIMEZONE,
  weeks = 4,
): WorkloadWeekBucket[] {
  const today = getLocalParts(now, tz).date;
  const courseById = new Map<string, Course>(semester.courses.map((c) => [c.id, c]));
  const courseCodeById = new Map<string, string>(semester.courses.map((c) => [c.id, c.code]));
  const effectiveWeightByAssessment = new Map<string, number>();
  const byCourse = new Map<string, Assessment[]>();
  for (const a of semester.assessments) {
    const list = byCourse.get(a.courseId) ?? [];
    list.push(a);
    byCourse.set(a.courseId, list);
  }
  for (const [cid, list] of byCourse) {
    const course = courseById.get(cid);
    if (!course) continue;
    const g = evaluateCourseGrades(course, list);
    for (const [aid, w] of Object.entries(g.effectiveWeights)) {
      effectiveWeightByAssessment.set(aid, w);
    }
  }
  const weekCount = Math.max(1, Math.min(12, weeks));
  const weekBuilders = Array.from({ length: weekCount }, (_, w) => {
    const start = addCalendarDays(today, w * 7);
    const end = addCalendarDays(start, 6);
    return {
      start,
      end,
      items: [] as Array<{
        kind: "assessment" | "exam";
        courseCode: string;
        title: string;
        date: IsoDate;
        weight: number | null;
      }>,
      examKeys: new Set<string>(),
      examCount: 0,
    };
  });

  // Single O(N) pass over assessments instead of O(weeks * N)
  for (const a of semester.assessments) {
    if (
      !a.due ||
      a.score !== null ||
      a.state === "excused" ||
      a.state === "missed" ||
      a.state === "submitted" ||
      a.state === "graded"
    ) {
      continue;
    }
    const instantMs = !a.due.dateOnly && a.due.instant ? Date.parse(a.due.instant) : NaN;
    const d = Number.isFinite(instantMs)
      ? getLocalParts(new Date(instantMs), tz).date
      : dueCalendarDate(a.due);
    const diff = diffCalendarDays(today, d);
    const w = Math.floor(diff / 7);
    if (!(w >= 0 && w < weekCount)) continue;
    if (classifyUrgency(a, now, tz).missed) continue;

    const bucket = weekBuilders[w]!;
    const code = courseCodeById.get(a.courseId) ?? "COURSE";
    const eff = effectiveWeightByAssessment.get(a.id);
    const weight = eff !== undefined && eff > 0 ? Math.round(eff * 10) / 10 : a.weight;
    if (a.kind === "Exam") {
      bucket.examKeys.add(`${code.toUpperCase()}@${d}`);
    }
    bucket.items.push({
      kind: "assessment",
      courseCode: code,
      title: a.title,
      date: d,
      weight,
    });
  }

  for (const e of semester.exams ?? []) {
    const diff = diffCalendarDays(today, e.date);
    const w = Math.floor(diff / 7);
    if (!(w >= 0 && w < weekCount)) continue;
    const bucket = weekBuilders[w]!;
    bucket.examCount += 1;
    if (bucket.examKeys.has(`${e.courseCode.toUpperCase()}@${e.date}`)) {
      continue;
    }
    bucket.items.push({
      kind: "exam",
      courseCode: e.courseCode,
      title: `${e.examType} exam`,
      date: e.date,
      weight: null,
    });
  }

  const buckets: WorkloadWeekBucket[] = weekBuilders.map(({ start, end, items, examCount }) => {
    items.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    const totalWeight = Math.round(items.reduce((sum, i) => sum + (i.weight ?? 0), 0) * 10) / 10;
    const deliverableCount = items.length;
    const level: WorkloadWeekBucket["level"] =
      examCount >= 2 || totalWeight >= 40 || deliverableCount >= 6
        ? "crunch"
        : examCount === 1 || totalWeight >= 20 || deliverableCount >= 4
          ? "heavy"
          : deliverableCount >= 2
            ? "moderate"
            : "light";

    return {
      weekStart: start,
      weekEnd: end,
      deliverableCount,
      examCount,
      totalWeight,
      level,
      items,
    };
  });

  return buckets;
}

export interface ExamConflictFinding {
  readonly kind: "direct_overlap" | "three_in_24h" | "back_to_back";
  readonly severity: "high" | "medium";
  readonly exams: ReadonlyArray<{
    readonly id: string;
    readonly courseCode: string;
    readonly date: IsoDate;
    readonly startTime: string;
    readonly endTime: string;
  }>;
  readonly message: string;
}

/** Detects direct time overlaps, back-to-back exams (< 60 min gap), and 3-exams-in-24h university overload conflicts. */
export function checkExamConflicts(exams: ReadonlyArray<ExamEvent>): ExamConflictFinding[] {
  const sorted = exams
    .filter((e) => !e.deferral?.timeTba)
    .sort(
      (a, b) =>
        a.date.localeCompare(b.date) || clockToMinutes(a.startTime) - clockToMinutes(b.startTime),
    );
  const findings: ExamConflictFinding[] = [];
  const toRef = (e: ExamEvent) => ({
    id: e.id,
    courseCode: e.courseCode,
    date: e.date,
    startTime: e.startTime,
    endTime: e.endTime,
  });

  if (sorted.length === 0) return findings;
  const baseDate = sorted[0]!.date;
  const spans = sorted.map((e) => {
    const rawStart = clockToMinutes(e.startTime);
    const rawEnd = clockToMinutes(e.endTime);
    const start = diffCalendarDays(baseDate, e.date) * 1440 + rawStart;
    const duration =
      e.durationMinutes && e.durationMinutes > 0
        ? e.durationMinutes
        : rawEnd <= rawStart
          ? rawEnd + 1440 - rawStart
          : rawEnd - rawStart;
    return { start, end: start + duration };
  });

  // Pairwise overlap & tight back-to-back checks (across midnight and multi-day spans too)
  for (let i = 0; i < sorted.length; i++) {
    const a = sorted[i]!;
    const aSpan = spans[i]!;
    for (let j = i + 1; j < sorted.length; j++) {
      const b = sorted[j]!;
      const bSpan = spans[j]!;
      if (bSpan.start - aSpan.end >= 60) break;
      if (bSpan.start < aSpan.end && aSpan.start < bSpan.end) {
        findings.push({
          kind: "direct_overlap",
          severity: "high",
          exams: [toRef(a), toRef(b)],
          message: `Direct overlap on ${a.date}: ${a.courseCode} (${a.startTime}–${a.endTime}) overlaps ${b.courseCode} (${b.startTime}–${b.endTime}).`,
        });
      } else if (bSpan.start - aSpan.end >= 0 && bSpan.start - aSpan.end < 60) {
        findings.push({
          kind: "back_to_back",
          severity: "medium",
          exams: [toRef(a), toRef(b)],
          message: `Tight turnaround on ${a.date}: only ${bSpan.start - aSpan.end} min between ${a.courseCode} and ${b.courseCode}.`,
        });
      }
    }
  }

  // 3-exams-in-24h overload check (standard Canadian university exam conflict policy)
  if (sorted.length >= 3) {
    for (let i = 0; i <= sorted.length - 3; i++) {
      if (spans[i + 2]!.start - spans[i]!.start <= 1440) {
        const trio = [sorted[i]!, sorted[i + 1]!, sorted[i + 2]!];
        findings.push({
          kind: "three_in_24h",
          severity: "high",
          exams: trio.map(toRef),
          message: `3 exams within 24 hours (${trio.map((x) => `${x.courseCode} on ${x.date}`).join(", ")}) — typically eligible for an official exam deferral.`,
        });
      }
    }
  }

  return findings;
}
