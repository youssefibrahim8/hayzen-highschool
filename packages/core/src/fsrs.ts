import type { Flashcard, FlashcardState, FsrsRating } from "@hayzen/contracts";

/**
 * Pure, deterministic FSRS-4.5 spaced-repetition scheduler.
 * Zero external dependencies — runs identically on Desktop, Server, and iPad.
 * Ratings: 1 = Again, 2 = Hard, 3 = Good, 4 = Easy.
 */

const W = [
  0.40255, 1.18385, 3.173, 15.69105, 7.1949, 0.5345, 1.4604, 0.0046, 1.54575, 0.1192, 1.01925,
  1.9395, 0.11, 0.29605, 2.2698, 0.2315, 2.9898, 0.51655, 0.6621,
] as const;

const REQUEST_RETENTION = 0.9;
const MAX_INTERVAL_DAYS = 365;
const FACTOR = 19 / 81;
const DECAY = -0.5;

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function initialStability(rating: FsrsRating): number {
  return Math.max(0.1, W[rating - 1]!);
}

function initialDifficulty(rating: FsrsRating): number {
  return clamp(W[4]! - Math.exp(W[5]! * (rating - 1)) + 1, 1, 10);
}

function retrievability(elapsedDays: number, stability: number): number {
  if (stability <= 0) return 0;
  return Math.pow(1 + (FACTOR * Math.max(0, elapsedDays)) / stability, DECAY);
}

function nextIntervalDays(stability: number): number {
  const raw = (stability / FACTOR) * (Math.pow(REQUEST_RETENTION, 1 / DECAY) - 1);
  return clamp(Math.round(raw), 1, MAX_INTERVAL_DAYS);
}

function nextDifficulty(d: number, rating: FsrsRating): number {
  const safeD = clamp(Number.isFinite(d) ? d : 5, 1, 10);
  const delta = -W[6]! * (rating - 3);
  const damped = safeD + delta * ((10 - safeD) / 9);
  const reverted = W[7]! * initialDifficulty(4) + (1 - W[7]!) * damped;
  return clamp(reverted, 1, 10);
}

function nextShortTermStability(s: number, rating: FsrsRating): number {
  return Math.max(0.1, s * Math.exp(W[17]! * (rating - 3 + W[18]!)));
}

function nextRecallStability(d: number, s: number, r: number, rating: FsrsRating): number {
  const hardPenalty = rating === 2 ? W[15]! : 1;
  const easyBonus = rating === 4 ? W[16]! : 1;
  const gain =
    Math.exp(W[8]!) *
    (11 - d) *
    Math.pow(s, -W[9]!) *
    (Math.exp((1 - r) * W[10]!) - 1) *
    hardPenalty *
    easyBonus;
  return Math.max(0.1, s * (1 + gain));
}

function nextForgetStability(d: number, s: number, r: number): number {
  const raw =
    W[11]! * Math.pow(d, -W[12]!) * (Math.pow(s + 1, W[13]!) - 1) * Math.exp((1 - r) * W[14]!);
  // Post-lapse stability must never exceed prior stability (FSRS invariant).
  return Math.max(0.1, Math.min(s, raw));
}

export interface FsrsScheduleResult {
  readonly state: FlashcardState;
  readonly stability: number;
  readonly difficulty: number;
  readonly reps: number;
  readonly lapses: number;
  readonly intervalDays: number;
  readonly dueAt: string;
  readonly lastReviewedAt: string;
}

export function isFlashcardDue(card: Pick<Flashcard, "dueAt">, now = new Date()): boolean {
  return Date.parse(card.dueAt) <= now.getTime();
}

export function scheduleFlashcardReview(
  card: Pick<
    Flashcard,
    "state" | "stability" | "difficulty" | "reps" | "lapses" | "lastReviewedAt"
  >,
  rating: FsrsRating,
  now = new Date(),
): FsrsScheduleResult {
  const nowIso = now.toISOString();
  const parsedLast = card.lastReviewedAt ? Date.parse(card.lastReviewedAt) : NaN;
  const elapsedDays = Number.isFinite(parsedLast)
    ? Math.max(0, (now.getTime() - parsedLast) / 86_400_000)
    : 0;
  const prevStability = Math.max(0.1, Number.isFinite(card.stability) ? card.stability : 0.1);
  const prevDifficulty = clamp(Number.isFinite(card.difficulty) ? card.difficulty : 5, 1, 10);

  let stability: number;
  let difficulty: number;
  let state: FlashcardState;
  let lapses = card.lapses;
  let intervalMs: number;
  let intervalDays: number;

  if (card.state === "new" || card.reps === 0) {
    stability = initialStability(rating);
    difficulty = initialDifficulty(rating);
    if (rating === 1) {
      state = "learning";
      intervalMs = 5 * 60_000; // 5 minutes
      intervalDays = 0;
    } else if (rating === 2) {
      state = "learning";
      intervalMs = 15 * 60_000; // 15 minutes
      intervalDays = 0;
    } else {
      state = "review";
      intervalDays = nextIntervalDays(stability);
      intervalMs = intervalDays * 86_400_000;
    }
  } else {
    const r = retrievability(elapsedDays, prevStability);
    difficulty = nextDifficulty(prevDifficulty, rating);
    const isSameDay = elapsedDays < 1 || card.state === "learning" || card.state === "relearning";
    if (rating === 1) {
      if (card.state === "review") lapses += 1;
      stability = isSameDay
        ? Math.min(prevStability, nextShortTermStability(prevStability, 1))
        : nextForgetStability(difficulty, prevStability, r);
      state = card.state === "learning" ? "learning" : "relearning";
      intervalMs = 10 * 60_000; // 10 minutes
      intervalDays = 0;
    } else {
      stability = isSameDay
        ? nextShortTermStability(prevStability, rating)
        : nextRecallStability(difficulty, prevStability, r, rating);
      state = "review";
      intervalDays = nextIntervalDays(stability);
      intervalMs = intervalDays * 86_400_000;
    }
  }

  return {
    state,
    stability: Math.round(stability * 1000) / 1000,
    difficulty: Math.round(difficulty * 1000) / 1000,
    reps: card.reps + 1,
    lapses,
    intervalDays,
    dueAt: new Date(now.getTime() + intervalMs).toISOString(),
    lastReviewedAt: nowIso,
  };
}
