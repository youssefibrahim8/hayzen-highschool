/**
 * ↑ / ↓ prompt recall in the composer, shell-style. Pattern from t3code
 * apps/web/src/components/chat/composerPromptHistory.ts (MIT), reduced to plain text.
 *
 * `index` is how far back the composer currently is: null = the student's own draft.
 */
export interface PromptHistoryState {
  readonly index: number | null;
  /** The draft the student had before recalling, restored when they come back down. */
  readonly stash: string;
}

export const PROMPT_HISTORY_IDLE: PromptHistoryState = { index: null, stash: "" };

/** Oldest first, consecutive duplicates collapsed. */
export function promptHistory(prompts: ReadonlyArray<string>): string[] {
  const out: string[] = [];
  for (const p of prompts) {
    const t = p.trim();
    if (t && out.at(-1) !== t) out.push(t);
  }
  return out;
}

export function stepPromptHistory(
  entries: ReadonlyArray<string>,
  state: PromptHistoryState,
  draft: string,
  direction: "older" | "newer",
): { readonly state: PromptHistoryState; readonly draft: string } | null {
  if (entries.length === 0) return null;
  if (direction === "older") {
    if (state.index === null) {
      return {
        state: { index: entries.length - 1, stash: draft },
        draft: entries[entries.length - 1]!,
      };
    }
    if (state.index === 0) return null;
    return { state: { ...state, index: state.index - 1 }, draft: entries[state.index - 1]! };
  }
  if (state.index === null) return null;
  if (state.index >= entries.length - 1) return { state: PROMPT_HISTORY_IDLE, draft: state.stash };
  return { state: { ...state, index: state.index + 1 }, draft: entries[state.index + 1]! };
}

/** Recall only starts from an empty composer, or keeps going while the text is still a recalled entry. */
export function canRecall(
  entries: ReadonlyArray<string>,
  state: PromptHistoryState,
  draft: string,
): boolean {
  if (state.index === null) return draft.trim() === "";
  return entries[state.index] === draft;
}
