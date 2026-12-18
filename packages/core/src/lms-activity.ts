import type {
  Announcement,
  AnnouncementId,
  Assessment,
  CourseId,
  DueAt,
  SourceId,
} from "@hayzen/contracts";
import { htmlToPlainText } from "./clean.js";
import {
  DEFAULT_TIMEZONE,
  diffCalendarDays,
  dueCalendarDate,
  dueSortKeyMs,
  formatDueLabel,
  getLocalParts,
} from "./time.js";
import { isDueAtInPast } from "./today.js";

/**
 * Brightspace "Work To Do" (`/d2l/api/le/{v}/content/myItems/`) reports, per student, whether each
 * dropbox and quiz was completed (`DateCompleted`). Its `ItemId` is not the folder or quiz id, so
 * items are matched back by org unit, activity type and name (the due date breaks ties).
 */
export type LmsActivityKind = "dropbox" | "quiz";

export interface LmsCompletion {
  readonly orgId: string;
  readonly activity: LmsActivityKind;
  readonly name: string;
  readonly due?: string;
  readonly completedAt?: string;
  readonly exempt: boolean;
}

const ACTIVITY_BY_TYPE: Readonly<Record<number, LmsActivityKind>> = { 3: "dropbox", 4: "quiz" };

const isoOrUndefined = (v: unknown): string | undefined => {
  if (typeof v !== "string" || !v) return undefined;
  const ms = Date.parse(v);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
};

export function normalizeActivityName(name: string): string {
  return name.normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();
}

/** Parse one page of `content/myItems/`. `next` is the raw `Next` link (absolute URL or path) or null. */
export function parseBrightspaceMyItems(raw: unknown): {
  readonly items: LmsCompletion[];
  readonly next: string | null;
} {
  const page = raw as { Objects?: unknown; Next?: unknown } | null;
  const rows = Array.isArray(page?.Objects) ? (page.Objects as unknown[]).slice(0, 2000) : [];
  const items: LmsCompletion[] = [];
  for (const r of rows) {
    if (!r || typeof r !== "object") continue;
    const row = r as Record<string, unknown>;
    const activity =
      typeof row.ActivityType === "number" ? ACTIVITY_BY_TYPE[row.ActivityType] : undefined;
    if (!activity || typeof row.ItemName !== "string" || !row.ItemName.trim()) continue;
    if (row.OrgUnitId == null) continue;
    const due = isoOrUndefined(row.DueDate);
    const completedAt = isoOrUndefined(row.DateCompleted);
    items.push({
      orgId: String(row.OrgUnitId),
      activity,
      name: row.ItemName.slice(0, 300),
      ...(due ? { due } : {}),
      ...(completedAt ? { completedAt } : {}),
      exempt: row.IsExempt === true,
    });
  }
  const next = typeof page?.Next === "string" && page.Next ? page.Next : null;
  return { items, next };
}

export interface CompletionLookup {
  /**
   * `ambiguous` is true when the caller has several folders (or quizzes) with this name in the org
   * unit. Work To Do may list only one of them, so a lone item must then match the due date too, or
   * every same-named folder would inherit its "submitted".
   */
  readonly find: (
    orgId: string,
    activity: LmsActivityKind,
    name: string,
    due?: string,
    ambiguous?: boolean,
  ) => LmsCompletion | undefined;
  readonly size: number;
}

export function createCompletionLookup(items: ReadonlyArray<LmsCompletion>): CompletionLookup {
  const byKey = new Map<string, LmsCompletion[]>();
  for (const item of items) {
    const key = `${item.orgId}|${item.activity}|${normalizeActivityName(item.name)}`;
    const list = byKey.get(key);
    if (list) list.push(item);
    else byKey.set(key, [item]);
  }
  return {
    size: items.length,
    find(orgId, activity, name, due, ambiguous = false) {
      const list = byKey.get(`${orgId}|${activity}|${normalizeActivityName(name)}`);
      if (!list || list.length === 0) return undefined;
      if (list.length === 1 && !ambiguous) return list[0];
      const dueIso = isoOrUndefined(due);
      // Two items with one name: only trust an exact due-date match.
      return dueIso ? list.find((i) => i.due === dueIso) : undefined;
    },
  };
}

/** Turn an LMS-provided `Next` link into a same-origin path, or null when it points anywhere else. */
export function sameOriginNextPath(next: string, origin: string): string | null {
  try {
    const url = new URL(next, origin);
    if (url.origin !== new URL(origin).origin) return null;
    return `${url.pathname}${url.search}`;
  } catch {
    return null;
  }
}

/** Unread feedback, discussion, and unattempted quiz counts from `/{orgUnitId}/updates/myUpdates`. */
export function parseBrightspaceUpdates(raw: unknown): {
  readonly unreadFeedback: number;
  readonly unreadDiscussions: number;
  readonly unattemptedQuizzes: number;
} | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const count = (v: unknown) =>
    typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.min(Math.floor(v), 10_000) : 0;
  if (
    r.UnreadAssignmentFeedback === undefined &&
    r.UnreadDiscussions === undefined &&
    r.UnattemptedQuizzes === undefined
  ) {
    return null;
  }
  return {
    unreadFeedback: count(r.UnreadAssignmentFeedback),
    unreadDiscussions: count(r.UnreadDiscussions),
    unattemptedQuizzes: count(r.UnattemptedQuizzes),
  };
}

/**
 * Instructor name and email from `classlist/paged/?roleId=…`. Rows whose role is not one of
 * `roleIds` are dropped here so classmates' names and emails never reach the database even if
 * Brightspace ignores the filter.
 */
export function parseBrightspaceInstructors(
  raw: unknown,
  roleIds: ReadonlyArray<number>,
): { readonly instructor?: string; readonly email?: string } {
  const page = raw as { Objects?: unknown } | unknown[] | null;
  const rows = Array.isArray(page)
    ? page
    : Array.isArray((page as { Objects?: unknown })?.Objects)
      ? (page as { Objects: unknown[] }).Objects
      : [];
  const allowed = new Set(roleIds);
  const names: string[] = [];
  let email: string | undefined;
  for (const r of rows.slice(0, 50)) {
    if (!r || typeof r !== "object") continue;
    const row = r as Record<string, unknown>;
    if (typeof row.RoleId !== "number" || !allowed.has(row.RoleId)) continue;
    const name =
      typeof row.DisplayName === "string" && row.DisplayName.trim()
        ? row.DisplayName.trim()
        : [row.FirstName, row.LastName]
            .filter((p): p is string => typeof p === "string" && p.trim() !== "")
            .join(" ");
    if (name && !names.includes(name)) names.push(name);
    if (
      !email &&
      typeof row.Email === "string" &&
      /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(row.Email.trim())
    ) {
      email = row.Email.trim().slice(0, 160);
    }
  }
  const instructor = names.slice(0, 3).join(", ").slice(0, 120);
  return { ...(instructor ? { instructor } : {}), ...(email ? { email } : {}) };
}

/** Deep link to a Brightspace dropbox: the submit page while it is open, the assignment list otherwise. */
export function brightspaceDropboxUrl(
  origin: string,
  orgId: string,
  folderId: string,
  open: boolean,
): string {
  return open
    ? `${origin}/d2l/lms/dropbox/user/folder_submit_files.d2l?db=${encodeURIComponent(folderId)}&ou=${encodeURIComponent(orgId)}`
    : `${origin}/d2l/lms/dropbox/user/folders_list.d2l?ou=${encodeURIComponent(orgId)}`;
}

export function brightspaceQuizUrl(origin: string, orgId: string, quizId: string): string {
  return `${origin}/d2l/lms/quizzing/user/quiz_summary.d2l?qi=${encodeURIComponent(quizId)}&ou=${encodeURIComponent(orgId)}`;
}

export function brightspaceQuizzesListUrl(origin: string, orgId: string): string {
  return `${origin}/d2l/lms/quizzing/user/quizzes_list.d2l?ou=${encodeURIComponent(orgId)}`;
}

export function brightspaceAnnouncementsUrl(origin: string, orgId: string): string | undefined {
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return undefined;
    return `${parsed.origin}/d2l/lms/news/main.d2l?ou=${encodeURIComponent(orgId)}`;
  } catch {
    return undefined;
  }
}

export const MAX_ANNOUNCEMENTS_PER_COURSE = 25;
export const MAX_ANNOUNCEMENT_BODY_CHARS = 1200;
export const MAX_ANNOUNCEMENT_FULL_BODY_CHARS = 20_000;
export const RECENT_ANNOUNCEMENT_DAYS = 7;

export interface ParsedBrightspaceAnnouncement {
  readonly announcement: Announcement;
  /** Bounded full plain-text body for archived official sources and syllabus rule extraction. */
  readonly fullBody: string;
}

const HTML_TAG_HINT =
  /<(?:p|div|br|span|a|ul|ol|li|strong|em|b|i|h[1-6]|table|tr|td|script|style)\b/i;

function stripHtmlForAnnouncement(html: string): string {
  return htmlToPlainText(html).replace(/ +([.,!?;:])/g, "$1");
}

function cleanRichTextValue(val: unknown, maxChars: number): string {
  if (typeof val === "string") {
    const text = HTML_TAG_HINT.test(val) ? stripHtmlForAnnouncement(val) : val;
    return normalizePlainWhitespace(text).slice(0, maxChars);
  }
  const obj = val as { Text?: unknown; Html?: unknown } | null;
  if (typeof obj?.Text === "string" && obj.Text.trim()) {
    const text = HTML_TAG_HINT.test(obj.Text) ? stripHtmlForAnnouncement(obj.Text) : obj.Text;
    return normalizePlainWhitespace(text).slice(0, maxChars);
  }
  if (typeof obj?.Html === "string" && obj.Html.trim()) {
    return stripHtmlForAnnouncement(obj.Html).slice(0, maxChars);
  }
  return "";
}

function normalizePlainWhitespace(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

function truncateSnippet(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const slice = text.slice(0, maxChars - 1);
  const lastSpace = slice.lastIndexOf(" ");
  const cut = lastSpace > maxChars * 0.6 ? slice.slice(0, lastSpace) : slice;
  return `${cut.trimEnd()}…`;
}

/**
 * Parse course announcements from `/d2l/api/le/{v}/{orgId}/news/`.
 * Strips HTML deterministically, caps body length and announcement count per course, and stores
 * ONLY course announcement fields (never author/user IDs or classmate data).
 */
export function parseBrightspaceAnnouncements(
  raw: unknown,
  opts: {
    readonly courseId: CourseId;
    readonly orgId: string;
    readonly origin: string;
    readonly observedAt: string;
    readonly maxCount?: number;
    readonly maxBodyChars?: number;
  },
): ParsedBrightspaceAnnouncement[] {
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === "object" && Array.isArray((raw as { Objects?: unknown }).Objects)
      ? (raw as { Objects: unknown[] }).Objects
      : [];
  const maxCount = Math.max(1, Math.min(opts.maxCount ?? MAX_ANNOUNCEMENTS_PER_COURSE, 100));
  const maxBodyChars = Math.max(
    80,
    Math.min(opts.maxBodyChars ?? MAX_ANNOUNCEMENT_BODY_CHARS, 1600),
  );
  const fallbackPostedAt = isoOrUndefined(opts.observedAt) ?? new Date().toISOString();
  const url = brightspaceAnnouncementsUrl(opts.origin, opts.orgId);

  const parsed: ParsedBrightspaceAnnouncement[] = [];
  const seenExternalIds = new Set<string>();

  for (const item of list.slice(0, 500)) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    if (r.Id == null || r.IsHidden === true || r.IsPublished === false || r.IsDraft === true)
      continue;
    const idStr = String(r.Id).trim();
    if (!idStr || !/^[A-Za-z0-9_.-]+$/.test(idStr)) continue;
    const externalId = `${opts.orgId}:news:${idStr}`;
    if (seenExternalIds.has(externalId)) continue;
    seenExternalIds.add(externalId);

    const rawTitle = typeof r.Title === "string" ? cleanRichTextValue(r.Title, 240) : "";
    const title = rawTitle || "Announcement";
    const fullBody = cleanRichTextValue(r.Body, MAX_ANNOUNCEMENT_FULL_BODY_CHARS);
    const body = truncateSnippet(fullBody, maxBodyChars);
    const postedAt =
      isoOrUndefined(r.StartDate) ??
      isoOrUndefined(r.CreatedDate) ??
      isoOrUndefined(r.LastModifiedDate) ??
      fallbackPostedAt;

    const announcement: Announcement = {
      id: `ann_bs_${opts.orgId}_${idStr}` as AnnouncementId,
      courseId: opts.courseId,
      title,
      body,
      postedAt,
      externalId,
      ...(url ? { url } : {}),
      sourceId: `src_bs_${opts.orgId}_ann_${idStr}` as SourceId,
    };
    parsed.push({ announcement, fullBody });
  }

  parsed.sort((a, b) => {
    const diff = Date.parse(b.announcement.postedAt) - Date.parse(a.announcement.postedAt);
    return diff !== 0 ? diff : b.announcement.externalId.localeCompare(a.announcement.externalId);
  });

  return parsed.slice(0, maxCount);
}

/** Recent non-dismissed course announcements within the last `days` days, newest first. */
export function selectRecentAnnouncements(
  announcements: ReadonlyArray<Announcement>,
  now: Date = new Date(),
  days = RECENT_ANNOUNCEMENT_DAYS,
): Announcement[] {
  const nowMs = now.getTime();
  const maxAgeMs = days * 86_400_000;
  return announcements
    .filter((a) => {
      if (a.dismissed === true) return false;
      const ms = Date.parse(a.postedAt);
      if (!Number.isFinite(ms)) return false;
      const age = nowMs - ms;
      return age <= maxAgeMs && age >= -86_400_000;
    })
    .sort((a, b) => Date.parse(b.postedAt) - Date.parse(a.postedAt));
}

export type AvailabilityWindowKind = "not_open_yet" | "late_open" | "open_until" | "closed";

export interface AvailabilityWindowInfo {
  readonly kind: AvailabilityWindowKind;
  readonly label: string;
}

const AVAILABILITY_DIFF_THRESHOLD_MS = 5 * 60_000;

function isStartInFuture(start: DueAt, now: Date, tz: string): boolean {
  if (!start.dateOnly && start.instant) {
    const ms = Date.parse(start.instant);
    if (Number.isFinite(ms)) return ms > now.getTime();
  }
  const nowLocal = getLocalParts(now, start.tz || tz);
  return diffCalendarDays(nowLocal.date, dueCalendarDate(start)) > 0;
}

function differsFromDue(windowEdge: DueAt, due: DueAt): boolean {
  const edgeMs = dueSortKeyMs(windowEdge);
  const dueMs = dueSortKeyMs(due);
  if (edgeMs === Number.MAX_SAFE_INTEGER || dueMs === Number.MAX_SAFE_INTEGER) return true;
  return Math.abs(edgeMs - dueMs) > AVAILABILITY_DIFF_THRESHOLD_MS;
}

/**
 * Summarize an assessment's availability window ONLY when it adds information beyond `due`:
 * - Future `availableFrom` -> "Opens ..."
 * - Past due with future `closesAt` -> "Late submissions open until ..."
 * - Future `closesAt` meaningfully different from `due` (or no `due`) -> "Closes ..."
 * - Closed early or past `closesAt` -> "Closed" (omitted when redundant with Missed)
 */
export function describeAvailabilityWindow(
  a: Pick<Assessment, "due" | "availableFrom" | "closesAt" | "submittable" | "state" | "score">,
  now: Date,
  tz = DEFAULT_TIMEZONE,
  opts: { readonly hour12?: boolean } = {},
): AvailabilityWindowInfo | null {
  if (
    a.score !== null ||
    a.state === "graded" ||
    a.state === "submitted" ||
    a.state === "excused"
  ) {
    return null;
  }

  const endPast = a.closesAt !== undefined && isDueAtInPast(a.closesAt, now, tz);
  const closed = a.submittable === false || endPast;
  const pastDue = a.due !== undefined && isDueAtInPast(a.due, now, tz);

  if (closed) {
    const alreadyMissed = a.state === "missed" || pastDue;
    const distinctClose = a.closesAt !== undefined && (!a.due || differsFromDue(a.closesAt, a.due));
    if (alreadyMissed) {
      return distinctClose && a.closesAt
        ? { kind: "closed", label: `Closed ${formatDueLabel(a.closesAt, now, tz, opts)}` }
        : null;
    }
    return {
      kind: "closed",
      label:
        distinctClose && a.closesAt
          ? `Closed ${formatDueLabel(a.closesAt, now, tz, opts)}`
          : "Closed",
    };
  }

  if (a.availableFrom && isStartInFuture(a.availableFrom, now, tz)) {
    return {
      kind: "not_open_yet",
      label: `Opens ${formatDueLabel(a.availableFrom, now, tz, opts)}`,
    };
  }

  if (pastDue && a.closesAt && !endPast) {
    return {
      kind: "late_open",
      label: `Late submissions open until ${formatDueLabel(a.closesAt, now, tz, opts)}`,
    };
  }

  if (a.closesAt && !endPast && (!a.due || differsFromDue(a.closesAt, a.due))) {
    return {
      kind: "open_until",
      label: `Closes ${formatDueLabel(a.closesAt, now, tz, opts)}`,
    };
  }

  return null;
}

/** Brightspace stamps a hand-in a few seconds after the click, so a minute past due still counts as on time. */
export const LATE_SUBMISSION_GRACE_MS = 60_000;

/**
 * True when the LMS recorded the hand-in after the due time (a date-only due ends at 23:59:59 in its
 * timezone); false when on time; null when there is no submission time or no due date to compare.
 */
export function isSubmittedLate(a: Pick<Assessment, "submittedAt" | "due">): boolean | null {
  if (!a.submittedAt || !a.due) return null;
  const at = Date.parse(a.submittedAt);
  const due = dueSortKeyMs(a.due);
  if (!Number.isFinite(at) || due === Number.MAX_SAFE_INTEGER) return null;
  return at > due + LATE_SUBMISSION_GRACE_MS;
}

/**
 * Merge a freshly synced assessment over the stored one. The LMS wins on everything it reports;
 * what only the student knows survives: their notes, an excusal, a hand-entered score or weight,
 * and a manual "submitted" on items the LMS does not track.
 */
export function mergeSyncedAssessment(prev: Assessment | undefined, fresh: Assessment): Assessment {
  if (!prev) return fresh;
  const lmsGraded = fresh.score !== null || fresh.state === "graded";
  const score = fresh.score ?? prev.score;
  let state = fresh.state;
  if (!lmsGraded) {
    if (prev.state === "excused") state = "excused";
    else if (score !== null) state = "graded";
    else if (!fresh.submissionTracked && prev.state === "submitted") state = "submitted";
  }
  return {
    ...fresh,
    score,
    state,
    weight: fresh.weight ?? prev.weight,
    ...(prev.notes !== undefined ? { notes: prev.notes } : {}),
  };
}
