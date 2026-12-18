/**
 * Hayzen has three modes, switched in the title bar: Plan (the semester at a glance), Study
 * (materials and notes on a desk) and Ask (jobs for the assistant). Every route belongs to one.
 */
export type Mode = "plan" | "study" | "ask";

export const MODES: ReadonlyArray<{
  readonly id: Mode;
  readonly label: string;
  readonly to: "/" | "/study" | "/ask";
}> = [
  { id: "plan", label: "Plan", to: "/" },
  { id: "study", label: "Study", to: "/study" },
  { id: "ask", label: "Ask", to: "/ask" },
];

export function modeOf(pathname: string): Mode {
  if (pathname === "/ask" || pathname.startsWith("/ask/")) return "ask";
  if (pathname === "/study" || pathname.startsWith("/study/")) return "study";
  return "plan";
}
