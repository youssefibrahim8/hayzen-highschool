import { z } from "zod";
import { ClockTimeSchema } from "./domain.js";

/**
 * Desktop notification preferences (Settings → Notifications). The master switch is the older
 * `AppSettings.reminders` flag so students who opted in before keep getting reminders.
 * Scheduling is deterministic: `planNotifications()` in `@hayzen/core`.
 */
export const NotificationPrefsSchema = z.object({
  /** Unsubmitted assessments and the student's own dated tasks. */
  deadlines: z.boolean().default(true),
  /**
   * Minutes before a timed deadline, e.g. [1440, 120] = a day before and 2 h before. Date-only work
   * gets the same number of whole days at 9:00 instead.
   */
  deadlineLeads: z
    .array(
      z
        .number()
        .int()
        .min(15)
        .max(7 * 1440),
    )
    .max(3)
    .default([1440, 120]),
  /** The evening before an exam, and an hour before it starts. */
  exams: z.boolean().default(true),
  classes: z.boolean().default(true),
  classLeadMin: z.number().int().min(5).max(60).default(10),
  /** After a sync: a grade appeared on work in a course Hayzen already knew. */
  grades: z.boolean().default(true),
  /** After a sync: an instructor released new feedback. */
  feedback: z.boolean().default(true),
  /** One morning line: what's due, which exams and how many classes today. */
  summary: z.boolean().default(false),
  summaryTime: ClockTimeSchema.default("08:00"),
  /** Nothing shows between these local times; still-relevant reminders show once they end. */
  quietHours: z.boolean().default(true),
  quietStart: ClockTimeSchema.default("22:00"),
  quietEnd: ClockTimeSchema.default("08:00"),
  /**
   * Notification text reaches the lock screen. Off: course code + title only. On: the score too.
   */
  showGrades: z.boolean().default(false),
});
export type NotificationPrefs = z.infer<typeof NotificationPrefsSchema>;

export type NotificationKind =
  | "deadline"
  | "exam"
  | "class"
  | "grade"
  | "feedback"
  | "summary"
  | "test";

/** One notification the desktop shows. Text is lock-screen safe unless `showGrades` is on. */
export interface DesktopNotice {
  /** Stable per occurrence; persisted so a restart never repeats it. */
  readonly key: string;
  readonly kind: NotificationKind;
  readonly title: string;
  readonly body: string;
  /** In-app route opened on click: `/today`, `/calendar`, `/inbox` or `/courses/<id>`. */
  readonly route: string;
}

/**
 * Routes a notification may open. The desktop main process, preload and renderer each check this,
 * since a route crosses the IPC boundary.
 */
export const NOTIFICATION_ROUTE_PATTERN =
  /^\/(?:today|calendar|inbox|settings|courses(?:\/[A-Za-z0-9_.:%-]{1,200})?)$/;
