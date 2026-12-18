/**
 * Quick study prompts triggered by typing `/` at the start of the composer.
 * Menu filtering and keyboard ergonomics follow t3code's ComposerCommandMenu (MIT),
 * tailored to Hayzen's deterministic student tools.
 */

export interface SlashCommand {
  readonly command: string;
  readonly description: string;
  readonly placeholder?: string;
  /**
   * - `action`: executes a local UI action (e.g. `/new`).
   * - `send`: Enter sends the prompt immediately (Tab fills the composer to edit first).
   * - `fill`: Enter or Tab fills the composer with the starter prompt so the student can
   *   name a course or topic; typing `/cmd <args>` and pressing Enter sends immediately.
   */
  readonly mode: "action" | "send" | "fill";
  readonly prompt: string;
  readonly withArgs?: (args: string) => string;
  readonly keywords?: ReadonlyArray<string>;
}

export const SLASH_COMMANDS: ReadonlyArray<SlashCommand> = [
  {
    command: "today",
    description: "Today's classes, urgent deadlines & Inbox",
    mode: "send",
    prompt:
      "What's on my schedule today, what's due soon, and are there any pending Inbox changes?",
    withArgs: (args) => `What's on today and due soon regarding ${args}?`,
    keywords: ["schedule", "due", "deadlines", "classes", "inbox"],
  },
  {
    command: "grades",
    description: "Current standing across all courses",
    placeholder: "[course]",
    mode: "send",
    prompt:
      "Summarize my current grade standing in every course, including graded weight and what's left.",
    withArgs: (args) => `Summarize my current grade standing and remaining weights in ${args}.`,
    keywords: ["standing", "marks", "gpa", "courses", "average"],
  },
  {
    command: "whatif",
    description: "Grade or CGPA what-if projection",
    placeholder: "[course & target]",
    mode: "fill",
    prompt: "What do I need on the rest of ",
    withArgs: (args) => `Run a grade or CGPA what-if calculation for: ${args}`,
    keywords: ["simulator", "cgpa", "gpa", "target", "final", "need"],
  },
  {
    command: "tutor",
    description: "Start a guided study session with quizzes",
    placeholder: "[course or topic]",
    mode: "fill",
    prompt: "Teach me step by step and quiz me on ",
    withArgs: (args) =>
      `Start a guided study session for ${args}. Use my course material, plan modules, teach the first section and quiz me.`,
    keywords: ["learn", "practice", "exam", "quiz"],
  },
  {
    command: "study",
    description: "Free study blocks & priority plan",
    placeholder: "[course or exam]",
    mode: "send",
    prompt:
      "Find my free study blocks this week around classes and rank what I should work on first.",
    withArgs: (args) =>
      `Build a realistic study plan for ${args} using my free study blocks around classes.`,
    keywords: ["plan", "blocks", "free", "time", "roi", "priorities"],
  },
  {
    command: "exams",
    description: "Upcoming exams, countdowns & conflicts",
    placeholder: "[course]",
    mode: "send",
    prompt:
      "List my upcoming exams with dates, locations, countdowns, and check for any exam conflicts.",
    withArgs: (args) => `Show my exam schedule details and prep timeline for ${args}.`,
    keywords: ["midterm", "final", "conflict", "schedule", "room"],
  },
  {
    command: "degree",
    description: "Degree audit & remaining requirements",
    placeholder: "[requirement]",
    mode: "send",
    prompt:
      "Using my degree audit and transcript, summarize my progress and which requirements are still incomplete.",
    withArgs: (args) => `Check my degree audit regarding: ${args}`,
    keywords: ["audit", "transcript", "cgpa", "credits", "graduation", "requirements"],
  },
  {
    command: "flashcards",
    description: "Review due cards or create new ones",
    placeholder: "[topic or course]",
    mode: "fill",
    prompt: "Create concise study flashcards from ",
    withArgs: (args) => `Create concise study flashcards for: ${args}`,
    keywords: ["cards", "quiz", "fsrs", "review", "memorize"],
  },
  {
    command: "email",
    description: "Draft a polite email to a professor",
    placeholder: "[course & reason]",
    mode: "fill",
    prompt: "Draft a concise, polite email to my professor about ",
    withArgs: (args) => `Draft a concise, polite email to my professor about: ${args}`,
    keywords: ["professor", "ta", "extension", "draft", "message"],
  },
  {
    command: "new",
    description: "Start a fresh chat",
    mode: "action",
    prompt: "",
    keywords: ["clear", "reset", "fresh", "thread"],
  },
];

/**
 * Returns the slash-command filter query when the composer holds a leading `/token`
 * (no whitespace or newlines yet), or `null` otherwise.
 */
export function parseSlashQuery(draft: string): string | null {
  if (!draft.startsWith("/")) return null;
  const rest = draft.slice(1);
  if (/[\s\r\n]/.test(rest)) return null;
  return rest.toLowerCase();
}

/** Filters and ranks slash commands by prefix, substring, then description/keyword match. */
export function filterSlashCommands(query: string): ReadonlyArray<SlashCommand> {
  const q = query.trim().toLowerCase().replace(/^\/+/, "");
  if (!q) return SLASH_COMMANDS;
  const scored: Array<{
    readonly cmd: SlashCommand;
    readonly rank: number;
    readonly order: number;
  }> = [];
  SLASH_COMMANDS.forEach((cmd, order) => {
    let rank = 0;
    if (cmd.command === q) rank = 4;
    else if (cmd.command.startsWith(q)) rank = 3;
    else if (cmd.command.includes(q)) rank = 2;
    else if (
      cmd.description.toLowerCase().includes(q) ||
      (cmd.keywords?.some((k) => k.includes(q)) ?? false)
    ) {
      rank = 1;
    }
    if (rank > 0) scored.push({ cmd, rank, order });
  });
  return scored.sort((a, b) => b.rank - a.rank || a.order - b.order).map((x) => x.cmd);
}

export type ExpandedSlashCommand =
  | { readonly kind: "action"; readonly command: SlashCommand }
  | { readonly kind: "prompt"; readonly prompt: string; readonly command: SlashCommand };

/**
 * Expands a submitted `/command` or `/command <args>` draft into either a local action
 * or a clear natural-language prompt for Hayzen. Returns `null` for plain text or unknown commands.
 */
export function expandSlashCommand(draft: string): ExpandedSlashCommand | null {
  const trimmed = draft.trim();
  const match = /^\/([a-z][a-z0-9-]*)(?:\s+([\s\S]+))?$/i.exec(trimmed);
  if (!match) return null;
  const name = (match[1] ?? "").toLowerCase();
  const args = (match[2] ?? "").trim();
  const cmd = SLASH_COMMANDS.find((c) => c.command === name);
  if (!cmd) return null;
  if (cmd.mode === "action") {
    return args ? null : { kind: "action", command: cmd };
  }
  if (args) {
    return {
      kind: "prompt",
      command: cmd,
      prompt: cmd.withArgs ? cmd.withArgs(args) : `${cmd.prompt} ${args}`.trim(),
    };
  }
  if (cmd.mode === "send") {
    return { kind: "prompt", command: cmd, prompt: cmd.prompt };
  }
  return null;
}
