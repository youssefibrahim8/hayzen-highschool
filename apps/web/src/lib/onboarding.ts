import type { AppSettings, SemesterView } from "@hayzen/contracts";

/**
 * First-run setup decision, adapted from t3code's FirstRunGate (MIT) for a single local student.
 *
 * - `pending`: settings haven't loaded yet, so nothing can be decided.
 * - `welcome`: a fresh install; the home route opens setup.
 * - `app`: setup was finished or skipped, or this workspace was clearly already in use.
 *
 * `persistCompletion` marks setup as seen for someone who used Hayzen before setup existed,
 * so they never get it later. Setup can still be reopened from Settings.
 */
export type FirstRunDecision = "pending" | "welcome" | "app";

export interface FirstRunInput {
  readonly mode: "live" | "offline";
  readonly settings: Pick<AppSettings, "onboardingCompletedAt"> | null;
  readonly semester: Pick<SemesterView, "origin" | "courses" | "connections"> | null;
}

export function resolveFirstRun(input: FirstRunInput): {
  readonly decision: FirstRunDecision;
  readonly persistCompletion: boolean;
} {
  // The offline preview has no server to connect or save to.
  if (input.mode === "offline") return { decision: "app", persistCompletion: false };
  if (input.settings === null || input.semester === null)
    return { decision: "pending", persistCompletion: false };
  if (input.settings.onboardingCompletedAt !== null)
    return { decision: "app", persistCompletion: false };
  if (!isFreshWorkspace(input.semester)) return { decision: "app", persistCompletion: true };
  return { decision: "welcome", persistCompletion: false };
}

/**
 * Fresh means no university connection was ever tried and no real semester exists.
 * Demo data and chats alone don't count: they say nothing about the student's own semester.
 * After "Wipe all data" the workspace is fresh again, and settings are reset with it.
 */
export function isFreshWorkspace(
  semester: Pick<SemesterView, "origin" | "courses" | "connections">,
): boolean {
  const triedToConnect = semester.connections.some(
    (c) =>
      c.state !== "disconnected" || c.lastAttemptAt !== undefined || c.lastSuccessAt !== undefined,
  );
  if (triedToConnect) return false;
  return !(semester.origin === "real" && semester.courses.length > 0);
}

/** True once the student's own semester has data in it, which is what setup needs to finish. */
export function hasOwnSemester(
  semester: Pick<SemesterView, "origin" | "courses" | "connections">,
): boolean {
  if (semester.origin !== "real") return false;
  return semester.courses.length > 0 || semester.connections.some((c) => c.state === "connected");
}
