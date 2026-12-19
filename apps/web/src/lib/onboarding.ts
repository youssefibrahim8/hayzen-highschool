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
 * Closing the first SSO window leaves a disconnected row with only lastAttemptAt.
 * That is not a completed setup. Keep returning students out of setup if there is
 * actual course data, a prior successful connection, or an established session state.
 */
export function isFreshWorkspace(
  semester: Pick<SemesterView, "origin" | "courses" | "connections">,
): boolean {
  const established = semester.connections.some(
    (c) => c.state !== "disconnected" || c.lastSuccessAt !== undefined || c.courseCount > 0,
  );
  if (established) return false;
  return !(semester.origin === "real" && semester.courses.length > 0);
}

/** True once the student's own semester has data in it, which is what setup needs to finish. */
export function hasOwnSemester(
  semester: Pick<SemesterView, "origin" | "courses" | "connections">,
): boolean {
  if (semester.origin !== "real") return false;
  return semester.courses.length > 0 || semester.connections.some((c) => c.state === "connected");
}

interface Size {
  readonly width: number;
  readonly height: number;
}

/** Place the coach card beside, below or above its target. Fall back to a readable centered card. */
export function tourPosition(
  target: (Size & { left: number; top: number }) | null,
  card: Size,
  viewport: Size,
) {
  const margin = 16;
  const maxLeft = viewport.width - card.width - margin;
  const maxTop = viewport.height - card.height - margin;
  const clamp = (n: number, max: number) => Math.max(margin, Math.min(n, max));
  const centered = {
    panel: {
      left: clamp((viewport.width - card.width) / 2, maxLeft),
      top: clamp((viewport.height - card.height) / 2, maxTop),
    },
    focus: null,
  };
  if (!target) return centered;
  const { left, top, width, height } = target;
  const right = left + width;
  const bottom = top + height;
  if (left < 0 || top < 0 || right > viewport.width || bottom > viewport.height) return centered;

  const focus = { left: left - 4, top: top - 4, width: width + 8, height: height + 8 };
  const side = { left: right + margin, top: clamp(top + (height - card.height) / 2, maxTop) };
  const x = clamp(left + (width - card.width) / 2, maxLeft);
  if (left < margin * 2 && side.left <= maxLeft) return { focus, panel: side };
  if (bottom + margin <= maxTop) return { focus, panel: { left: x, top: bottom + margin } };
  if (top - margin - card.height >= margin)
    return { focus, panel: { left: x, top: top - margin - card.height } };
  if (side.left <= maxLeft) return { focus, panel: side };
  return centered;
}
