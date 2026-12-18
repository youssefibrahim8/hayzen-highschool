import type { Assessment, AssessmentId, DueAt } from "@hayzen/contracts";
import { dueSortKeyMs } from "./time.js";

/**
 * Courses often post one piece of work twice on Brightspace: a multiple-choice quiz and a dropbox
 * for the "show your work" PDF, or a gradebook entry whose name differs from its dropbox. Listed
 * apart, the half that is not graded looks forgotten. These are folded into one item when their
 * names agree once hand-in wording is set aside, they are due together, and they are not marked
 * as two separate gradebook entries.
 */
export type SyncedActivity = "dropbox" | "quiz" | "grade";

export interface ActivityCandidate {
  readonly assessment: Assessment;
  readonly activity: SyncedActivity;
  /** Brightspace grade items this entry is linked to (its own `GradeItemId`, or the grade it took). */
  readonly gradeItemIds: ReadonlyArray<string>;
}

/** Due dates further apart than this belong to different work, even under one name. */
const SAME_WORK_WINDOW_MS = 36 * 60 * 60 * 1000;

/** Words that describe how work is handed in or answered, not which work it is. */
const HAND_IN_WORDS = new Set([
  "submit",
  "submission",
  "submissions",
  "upload",
  "uploads",
  "place",
  "here",
  "dropbox",
  "drop",
  "box",
  "hand",
  "in",
  "pdf",
  "pdfs",
  "file",
  "files",
  "show",
  "your",
  "you",
  "work",
  "working",
  "workings",
  "solution",
  "solutions",
  "complete",
  "completed",
  "multiple",
  "choice",
  "mc",
  "mcq",
  "online",
  "answer",
  "answers",
  "written",
  "question",
  "questions",
  "portion",
  "component",
  "the",
  "to",
  "for",
  "of",
  "and",
  "on",
  "with",
  "d2l",
  "brightspace",
  "dépôt",
  "remise",
  "deposit",
]);
const FORMAT_WORDS = new Set(["quiz", "quizzes"]);
const WORD_ALIASES: Readonly<Record<string, string>> = {
  a: "assignment",
  asg: "assignment",
  asn: "assignment",
  assn: "assignment",
  asst: "assignment",
  assignments: "assignment",
  hw: "homework",
  laboratory: "lab",
  pset: "problem set",
  ps: "problem set",
};
const COURSE_CODE = /^[a-z]{3,4}\s?\d{4}[a-z]?\s*[-–:]\s*/;
const TERM_TOKEN = /^(?:[fws][23]\d|20[23]\d|fall|winter|summer|spring|automne|hiver|été)$/;

/**
 * What a title names once course codes, term tags and hand-in wording are removed:
 * "SYSC 2310 - A1 Quiz F26", "Assignment 1 - Submit your work (PDF)" and "Assignment 1" all
 * name "assignment 1", while "Lab 1 Prelab" and "Lab 1 Report" stay apart. Null when nothing is left.
 */
export function activityIdentity(rawTitle: string): string | null {
  const text = rawTitle.normalize("NFKC").toLowerCase().trim().replace(COURSE_CODE, "");
  const tokens: string[] = [];
  for (const piece of text.split(/[^\p{L}\p{N}]+/u)) {
    if (!piece || TERM_TOKEN.test(piece)) continue;
    // "A1", "hw03", "Lab2" read as a word and a number.
    const glued = /^(\p{L}+?)(\d+[a-z]?)$/u.exec(piece);
    const parts = glued && glued[1] && glued[2] ? [glued[1], glued[2]] : [piece];
    for (const part of parts)
      tokens.push(/^\d+[a-z]?$/.test(part) ? part.replace(/^0+(?=\d)/, "") : part);
  }
  const named = tokens.map((t, i) => {
    // A lone "a" names an assignment only when a number follows it.
    if (t === "a" && !/^\d/.test(tokens[i + 1] ?? "")) return "";
    return WORD_ALIASES[t] ?? t;
  });
  const meaningful = named.filter((t) => t && !HAND_IN_WORDS.has(t));
  const withoutFormat = meaningful.filter((t) => !FORMAT_WORDS.has(t));
  // "Quiz 1" is the work's name; "Assignment 1 Quiz" is the quiz half of Assignment 1.
  const kept = withoutFormat.some((t) => /\p{L}/u.test(t)) ? withoutFormat : meaningful;
  return kept.length > 0 ? kept.join(" ") : null;
}

const ACTIVITY_RANK: Readonly<Record<SyncedActivity, number>> = { dropbox: 0, quiz: 1, grade: 2 };

interface Group {
  readonly identity: string;
  readonly members: ActivityCandidate[];
  readonly memberDueMs: number[];
  readonly gradeItems: Set<string>;
}

function fits(group: Group, item: ActivityCandidate, itemDueMs: number): boolean {
  if (group.members.some((m) => m.activity === item.activity)) return false;
  // Count distinct grade items without allocating a temporary Set
  let distinctCount = group.gradeItems.size;
  if (distinctCount > 1) return false;
  let firstExtra: string | undefined;
  for (const id of item.gradeItemIds) {
    if (!group.gradeItems.has(id) && id !== firstExtra) {
      distinctCount++;
      if (distinctCount > 1) return false;
      firstExtra = id;
    }
  }
  if (itemDueMs === Number.MAX_SAFE_INTEGER) return true;
  for (const other of group.memberDueMs) {
    if (other !== Number.MAX_SAFE_INTEGER && Math.abs(other - itemDueMs) > SAME_WORK_WINDOW_MS) {
      return false;
    }
  }
  return true;
}

const pickDue = (dues: ReadonlyArray<DueAt | undefined>, latest: boolean): DueAt | undefined => {
  let best: DueAt | undefined;
  let bestMs = 0;
  for (const d of dues) {
    if (!d) continue;
    const ms = dueSortKeyMs(d);
    if (!best || (latest ? ms > bestMs : ms < bestMs)) {
      best = d;
      bestMs = ms;
    }
  }
  return best;
};

function combine(members: ReadonlyArray<ActivityCandidate>): Assessment {
  const ordered = [...members].sort(
    (a, b) => ACTIVITY_RANK[a.activity] - ACTIVITY_RANK[b.activity],
  );
  const all = ordered.map((m) => m.assessment);
  const lead = all[0]!;
  const named = all.reduce((best, a) => (a.title.length < best.title.length ? a : best), lead);
  const graded = all.find((a) => a.score !== null) ?? all.find((a) => a.state === "graded");
  const handIns = ordered.filter((m) => m.activity !== "grade").map((m) => m.assessment);
  const work = handIns.length > 0 ? handIns : all;

  let state: Assessment["state"];
  if (graded) state = "graded";
  else if (work.some((a) => a.state === "upcoming")) state = "upcoming";
  else if (work.some((a) => a.state === "missed")) state = "missed";
  else if (work.every((a) => a.state === "excused")) state = "excused";
  else state = "submitted";

  const submittedAt =
    state === "submitted" || state === "graded"
      ? work
          .map((a) => a.submittedAt)
          .filter((s): s is string => Boolean(s))
          .sort()
          .at(-1)
      : undefined;
  const tracked = work.every((a) => a.submissionTracked === true);
  const submittable = work.some((a) => a.submittable === true)
    ? true
    : work.some((a) => a.submittable === false)
      ? false
      : undefined;
  const due = pickDue(
    all.map((a) => a.due),
    false,
  );
  const availableFrom = pickDue(
    all.map((a) => a.availableFrom),
    false,
  );
  const closesAt = pickDue(
    all.map((a) => a.closesAt),
    true,
  );
  const categorized = all.find((a) => a.categoryId !== undefined);
  const feedback = graded?.feedback ?? all.find((a) => a.feedback)?.feedback;
  const displayedGrade =
    graded?.displayedGrade ?? all.find((a) => a.displayedGrade)?.displayedGrade;
  const {
    due: _due,
    availableFrom: _from,
    closesAt: _closes,
    submittable: _submittable,
    submissionTracked: _tracked,
    submittedAt: _submittedAt,
    categoryId: _category,
    categoryWeight: _categoryWeight,
    feedback: _feedback,
    displayedGrade: _displayed,
    ...base
  } = lead;

  return {
    ...base,
    title: named.title,
    kind: named.kind,
    ...(due ? { due } : {}),
    ...(availableFrom ? { availableFrom } : {}),
    ...(closesAt ? { closesAt } : {}),
    ...(submittable !== undefined ? { submittable } : {}),
    ...(tracked ? { submissionTracked: true } : {}),
    ...(submittedAt ? { submittedAt } : {}),
    weight: all.find((a) => a.weight !== null)?.weight ?? null,
    ...(categorized?.categoryId !== undefined ? { categoryId: categorized.categoryId } : {}),
    ...(categorized?.categoryWeight !== undefined
      ? { categoryWeight: categorized.categoryWeight }
      : {}),
    score: graded?.score ?? null,
    ...(displayedGrade ? { displayedGrade } : {}),
    ...(feedback ? { feedback } : {}),
    state,
    sourceIds: [...new Set(all.flatMap((a) => a.sourceIds))],
  };
}

/**
 * Fold the dropbox, quiz and gradebook entries that are one piece of work into a single item.
 * The dropbox keeps its id (then the quiz, then the grade), so a student's notes stay put;
 * `absorbed` names the ids that were folded in, for the store to retire.
 */
export function mergeActivityDuplicates(items: ReadonlyArray<ActivityCandidate>): {
  readonly assessments: Assessment[];
  readonly absorbed: ReadonlyArray<{ readonly id: AssessmentId; readonly into: AssessmentId }>;
} {
  const groupsByIdentity = new Map<string, Group[]>();
  const groupOf = new Map<ActivityCandidate, Group>();
  const ordered = [...items].sort((a, b) => ACTIVITY_RANK[a.activity] - ACTIVITY_RANK[b.activity]);
  for (const item of ordered) {
    const identity = activityIdentity(item.assessment.rawTitle ?? item.assessment.title);
    const dueMs = dueSortKeyMs(item.assessment.due);
    const bucket = identity ? groupsByIdentity.get(identity) : undefined;
    const group = bucket?.find((g) => fits(g, item, dueMs));
    if (group) {
      group.members.push(item);
      group.memberDueMs.push(dueMs);
      for (const id of item.gradeItemIds) group.gradeItems.add(id);
      groupOf.set(item, group);
    } else {
      const fresh: Group = {
        identity: identity ?? "",
        members: [item],
        memberDueMs: [dueMs],
        gradeItems: new Set(item.gradeItemIds),
      };
      if (identity) {
        if (bucket) bucket.push(fresh);
        else groupsByIdentity.set(identity, [fresh]);
      }
      groupOf.set(item, fresh);
    }
  }

  const assessments: Assessment[] = [];
  const absorbed: Array<{ id: AssessmentId; into: AssessmentId }> = [];
  const emitted = new Set<Group>();
  for (const item of items) {
    const group = groupOf.get(item)!;
    if (group.members.length === 1) {
      assessments.push(item.assessment);
      continue;
    }
    if (emitted.has(group)) continue;
    emitted.add(group);
    const merged = combine(group.members);
    assessments.push(merged);
    for (const m of group.members) {
      if (m.assessment.id !== merged.id) absorbed.push({ id: m.assessment.id, into: merged.id });
    }
  }
  return { assessments, absorbed };
}
