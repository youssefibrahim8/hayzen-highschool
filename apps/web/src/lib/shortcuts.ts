/** Ctrl/⌘ + digit jumps straight to a page, in sidebar order. */
export const NAV_SHORTCUTS: ReadonlyArray<{
  readonly key: string;
  readonly to: string;
  readonly label: string;
}> = [
  { key: "1", to: "/", label: "Today" },
  { key: "2", to: "/study", label: "Study" },
  { key: "3", to: "/ask", label: "Ask" },
  { key: "4", to: "/calendar", label: "Calendar" },
  { key: "5", to: "/courses", label: "Courses & Grades" },
  { key: "6", to: "/degree", label: "Degree & Transcript" },
  { key: "7", to: "/inbox", label: "Inbox" },
];
