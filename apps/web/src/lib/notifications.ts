import type { ClockTime, NotificationPrefs } from "@hayzen/contracts";

/**
 * Same allowlist as `NOTIFICATION_ROUTE_PATTERN` in `@hayzen/contracts`, inlined here so the
 * browser bundle stays free of Zod. Checked in main, preload and renderer across the IPC boundary.
 */
const NOTIFICATION_ROUTE =
  /^\/(?:today|calendar|inbox|settings|courses(?:\/[A-Za-z0-9_.:%-]{1,200})?)$/;

export type NotificationRouteTarget =
  | { readonly to: "/today" | "/calendar" | "/inbox" | "/settings" | "/courses" }
  | { readonly to: "/courses/$courseId"; readonly params: { readonly courseId: string } };

/**
 * Validates an in-app route received from `window.hayzen.onNavigate` (after a desktop notification
 * click) and converts it into a typed TanStack Router target.
 */
export function parseNotificationRoute(route: string): NotificationRouteTarget | null {
  if (!NOTIFICATION_ROUTE.test(route)) return null;
  if (
    route === "/today" ||
    route === "/calendar" ||
    route === "/inbox" ||
    route === "/settings" ||
    route === "/courses"
  ) {
    return { to: route };
  }
  if (route.startsWith("/courses/")) {
    try {
      const courseId = decodeURIComponent(route.slice("/courses/".length));
      if (!courseId || courseId.includes("/")) return null;
      return { to: "/courses/$courseId", params: { courseId } };
    } catch {
      return null;
    }
  }
  return null;
}

/** Matches `NotificationPrefsSchema` defaults in `@hayzen/contracts` (zero-Zod for the renderer). */
export const DEFAULT_NOTIFICATION_PREFS: NotificationPrefs = {
  deadlines: true,
  deadlineLeads: [1440, 120],
  exams: true,
  classes: true,
  classLeadMin: 10,
  grades: true,
  feedback: true,
  summary: false,
  summaryTime: "08:00",
  quietHours: true,
  quietStart: "22:00",
  quietEnd: "08:00",
  showGrades: false,
};

export const MAX_DEADLINE_LEADS = 3;

export const DEADLINE_LEAD_OPTIONS: ReadonlyArray<{
  readonly minutes: number;
  readonly label: string;
}> = [
  { minutes: 30, label: "30 min" },
  { minutes: 120, label: "2 hours" },
  { minutes: 1440, label: "1 day" },
  { minutes: 2880, label: "2 days" },
  { minutes: 10080, label: "1 week" },
];

export const CLASS_LEAD_OPTIONS: ReadonlyArray<number> = [5, 10, 15, 30, 60];

export const HOUR_CLOCK_OPTIONS: ReadonlyArray<ClockTime> = Array.from(
  { length: 24 },
  (_, h) => `${String(h).padStart(2, "0")}:00` as ClockTime,
);

export const SUMMARY_CLOCK_OPTIONS: ReadonlyArray<ClockTime> = [
  "06:00",
  "06:30",
  "07:00",
  "07:30",
  "08:00",
  "08:30",
  "09:00",
  "09:30",
  "10:00",
  "11:00",
];

/** Ensures a saved custom clock time (e.g. `07:45`) remains selectable in the menu. */
export function clockOptionsWith(base: ReadonlyArray<ClockTime>, current: ClockTime): ClockTime[] {
  if (base.includes(current)) return [...base];
  return [...base, current].sort();
}

/**
 * Toggles one deadline lead time (up to `MAX_DEADLINE_LEADS`, keeping at least one active so
 * Deadlines doesn't silently stop firing — the student flips the Deadlines switch to disable it).
 */
export function toggleDeadlineLead(leads: ReadonlyArray<number>, minutes: number): number[] {
  const unique = [...new Set(leads)];
  if (unique.includes(minutes)) {
    if (unique.length <= 1) return unique.sort((a, b) => b - a);
    return unique.filter((m) => m !== minutes).sort((a, b) => b - a);
  }
  if (unique.length >= MAX_DEADLINE_LEADS) return unique.sort((a, b) => b - a);
  return [...unique, minutes].sort((a, b) => b - a);
}
