import { openExternal } from "./external";
import { toast } from "./toast";

/**
 * Asks once for a GitHub star, adapted from t3code's GitHubStarPrompt (MIT).
 * It waits for real use (more than five answered questions) and then for the student to go idle,
 * so it never interrupts a turn. Showing it counts as the answer: it never comes back.
 * Starring stays the student's click on GitHub; Hayzen holds no GitHub account to star with.
 */
export const REPOSITORY_URL = "https://github.com/omaribrahim6/hayzen";
export const ANSWERS_BEFORE_ASKING = 5;
const SENT_KEY = "hayzen:star-prompt:answers";
const ASKED_KEY = "hayzen:star-prompt:asked";
const IDLE_MS = 30_000;
// User-driven actions (send, navigate, type, scroll) start with one of these; touch fires pointerdown.
const ACTIVITY_EVENTS = ["pointerdown", "keydown", "wheel", "focus"] as const;

type PromptStorage = Pick<Storage, "getItem" | "setItem">;

/** Counts one answer and says whether it is time to ask. Storage that can't be read or written never asks. */
export function countAnswer(storage: PromptStorage): boolean {
  try {
    if (storage.getItem(ASKED_KEY) === "1") return false;
    const answers = (Number(storage.getItem(SENT_KEY)) || 0) + 1;
    storage.setItem(SENT_KEY, String(answers));
    return answers > ANSWERS_BEFORE_ASKING;
  } catch {
    return false;
  }
}

/** Records the ask before it shows, so a storage failure skips it instead of asking every launch. */
export function markAsked(storage: PromptStorage): boolean {
  try {
    if (storage.getItem(ASKED_KEY) === "1") return false;
    storage.setItem(ASKED_KEY, "1");
    return true;
  } catch {
    return false;
  }
}

function localStore(): PromptStorage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

// Resolves after IDLE_MS without input while this window has focus.
function waitForIdle(): Promise<void> {
  return new Promise((resolve) => {
    let timer: number | undefined;
    const restart = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        // Input inside another app or an embedded frame never reaches us; the next focus restarts.
        if (!document.hasFocus() || document.activeElement?.matches("iframe, webview")) return;
        for (const type of ACTIVITY_EVENTS) window.removeEventListener(type, restart, true);
        resolve();
      }, IDLE_MS);
    };
    for (const type of ACTIVITY_EVENTS)
      window.addEventListener(type, restart, { capture: true, passive: true });
    restart();
  });
}

let waiting = false;

/** Call when an assistant answer finishes. */
export function recordAnswer(): void {
  const storage = localStore();
  if (waiting || !storage || !countAnswer(storage)) return;
  waiting = true;
  void waitForIdle().then(() => {
    if (!markAsked(storage)) return;
    toast({
      message: "Enjoying Hayzen? A star on GitHub helps other students find it.",
      action: { label: "Star on GitHub", run: () => openExternal(REPOSITORY_URL) },
      persistent: true,
    });
  });
}
