import type {
  Announcement,
  AnnouncementId,
  Assessment,
  AssessmentId,
  Course,
  CourseId,
  Source,
  SourceId,
  UniversityId,
} from "@hayzen/contracts";
import { stripHtml, validateIsoDate } from "./html-text.js";
import { isSupportedTimezone, parseDueAt } from "./time.js";

const ID_RE = /^[1-9]\d{0,19}$/;
const ISO_INSTANT_RE =
  /^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;
const PAGINATION_PARAMS = new Set(["page", "per_page", "bookmark", "cursor"]);
const OFFLINE_TYPES = new Set(["none", "not_graded", "on_paper"]);
const COLORS: ReadonlyArray<Course["color"]> = ["moss", "plum", "denim", "ochre", "rose"];

type JsonObj = Record<string, unknown>;
function bad(msg: string): never {
  throw new Error(msg);
}
const isObj = (v: unknown): v is JsonObj =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const asPage = (data: unknown): JsonObj[] =>
  Array.isArray(data) && data.length <= 200 && data.every(isObj)
    ? data
    : bad("Invalid Canvas page.");
const reqId = (v: unknown): string => {
  const s = typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? String(v) : v;
  return typeof s === "string" && ID_RE.test(s) ? s : bad("Invalid Canvas ID.");
};
const optId = (v: unknown) => (v == null ? undefined : reqId(v));
const optBool = (v: unknown) =>
  v == null ? undefined : typeof v === "boolean" ? v : bad("Invalid Canvas boolean.");
const optNum = (v: unknown, nonNeg = false) =>
  v == null
    ? undefined
    : typeof v === "number" && Number.isFinite(v) && (!nonNeg || v >= 0)
      ? v
      : bad("Invalid Canvas number.");
const optStr = (v: unknown, max: number) => {
  if (v == null) return undefined;
  if (typeof v !== "string") bad("Invalid Canvas string.");
  const s = v.trim();
  return s.length <= max ? s : bad("Oversized Canvas string.");
};
const reqStr = (v: unknown, max: number) => optStr(v, max) || bad("Missing Canvas string.");
const optInstant = (v: unknown) => {
  if (v == null) return undefined;
  const m = typeof v === "string" ? ISO_INSTANT_RE.exec(v) : null;
  if (!m || !validateIsoDate(m[1]!, m[2]!, m[3]!)) bad("Invalid Canvas timestamp.");
  const ms = Date.parse(v as string);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : bad("Invalid Canvas timestamp.");
};
const optObj = (v: unknown) =>
  v == null ? undefined : isObj(v) ? v : bad("Invalid Canvas object.");
const optArr = (v: unknown, max: number) =>
  v == null ? undefined : Array.isArray(v) && v.length <= max ? v : bad("Invalid Canvas array.");

export const canvasCoursesPath =
  "/api/v1/courses?enrollment_type=student&enrollment_state=active&state%5B%5D=available&include%5B%5D=term&include%5B%5D=concluded&per_page=50";

export function canvasAssignmentsPath(courseId: string): string {
  if (!ID_RE.test(courseId)) bad("Invalid Canvas course identifier.");
  return `/api/v1/courses/${courseId}/assignments?include%5B%5D=submission&override_assignment_dates=true&per_page=50`;
}

export function canvasAnnouncementsPath(courseId: string): string {
  if (!ID_RE.test(courseId)) bad("Invalid Canvas course identifier.");
  return `/api/v1/announcements?context_codes%5B%5D=course_${courseId}&active_only=true&per_page=50`;
}

function canonicalCanvasPath(path: string): string | null {
  const bare = path.replace(/\.json$/, "");
  if (bare === "/api/v1/courses" || bare === "/api/v1/announcements") return bare;
  return /^\/api\/v1\/courses\/[1-9]\d{0,19}\/assignments$/.test(bare) ? bare : null;
}

const compareParam = (a: [string, string], b: [string, string]) =>
  `${a[0]}=${a[1]}` < `${b[0]}=${b[1]}` ? -1 : `${a[0]}=${a[1]}` > `${b[0]}=${b[1]}` ? 1 : 0;

function hasExpectedCanvasParams(url: URL): boolean {
  const path = canonicalCanvasPath(url.pathname);
  if (!path) return false;
  let firstPath: string;
  if (path === "/api/v1/courses") firstPath = canvasCoursesPath;
  else if (path === "/api/v1/announcements") {
    const context = url.searchParams.get("context_codes[]")?.match(/^course_([1-9]\d{0,19})$/);
    if (!context?.[1]) return false;
    firstPath = canvasAnnouncementsPath(context[1]);
  } else firstPath = canvasAssignmentsPath(path.split("/")[4]!);

  const expected = new URL(firstPath, url.origin).searchParams;
  expected.delete("per_page");
  const actual = new URLSearchParams(url.searchParams);
  for (const key of PAGINATION_PARAMS) {
    const values = actual.getAll(key);
    if (values.length > 1 || values.some((v) => v.length > 512)) return false;
    if (key === "per_page" && values.some((v) => !/^(?:[1-9]|[1-4]\d|50)$/.test(v))) return false;
    actual.delete(key);
  }
  // Query filters are fixed; pagination must not add observers, move contexts, or switch roles.
  return (
    JSON.stringify([...actual].sort(compareParam)) ===
    JSON.stringify([...expected].sort(compareParam))
  );
}

/** Transport-side allowlist even if the caller forgets to validate a Canvas pagination link. */
export function isCanvasApiPath(path: string, origin: string): boolean {
  if (!path.startsWith("/api/v1/") || path.length > 2000 || /[\\\s#\p{Cc}]/u.test(path))
    return false;
  try {
    const url = new URL(path, origin);
    return url.protocol === "https:" && url.origin === origin && hasExpectedCanvasParams(url);
  } catch {
    return false;
  }
}

/** Follow only the next Link on the same configured origin, endpoint, and course scope. */
export function canvasNextPath(
  header: string | null,
  previous: string,
  origin: string,
): string | null {
  if (!header) return null;
  if (header.length > 12_000) bad("Canvas sent an oversized pagination header.");
  const matches = Array.from(
    header.matchAll(/<([^<>]*)>\s*;\s*rel\s*=\s*(?:"([^"]+)"|([^\s,;]+))/gi),
  ).filter((m) => /(?:^|\s)next(?:\s|$)/i.test(m[2] ?? m[3] ?? ""));
  if (matches.length === 0) return null;
  if (matches.length !== 1) bad("Canvas returned conflicting pagination links.");
  const raw = matches[0]![1]!;
  try {
    if (/[\\\s\p{Cc}]/u.test(raw)) bad("Unsafe pagination link.");
    const here = new URL(previous, origin);
    const next = new URL(raw, here);
    const path = next.pathname + next.search;
    if (
      next.origin === origin &&
      canonicalCanvasPath(next.pathname) === canonicalCanvasPath(here.pathname) &&
      !next.username &&
      !next.password &&
      !next.hash &&
      isCanvasApiPath(path, origin) &&
      next.searchParams.get("context_codes[]") === here.searchParams.get("context_codes[]")
    ) {
      return path;
    }
  } catch {
    // Don't echo an untrusted URL in diagnostics.
  }
  throw new Error("Canvas returned an unsafe or out-of-scope pagination link.");
}

export interface CanvasCourse {
  readonly canvasId: string;
  readonly tz: string;
  readonly course: Course;
}

interface CanvasContext {
  readonly origin: string;
  readonly universityId: UniversityId;
  readonly timeZone: string;
}

function gradePercent(score: number | undefined, outOf: number | undefined): number | null {
  if (score == null || outOf == null || outOf <= 0) return null;
  const pct = Math.round((score / outOf) * 10_000) / 100;
  return pct >= 0 && pct <= 150 ? pct : null;
}

export function parseCanvasCourses(data: unknown, context: CanvasContext): CanvasCourse[] {
  return asPage(data).flatMap((row): CanvasCourse[] => {
    const id = reqId(row.id);
    const name = optStr(row.name, 2000);
    const courseCode = optStr(row.course_code, 500);
    const timeZone = optStr(row.time_zone, 100);
    const termName = optStr(optObj(row.term)?.name, 500);
    const roles = optArr(row.enrollments, 100)?.flatMap((item) => {
      const role = optStr((optObj(item) ?? bad("Invalid Canvas enrollment.")).type, 100);
      return role ? [role.toLowerCase()] : [];
    });
    if (
      optBool(row.concluded) ||
      optBool(row.access_restricted_by_date) ||
      !name ||
      (roles?.length && roles.some((r) => r !== "student" && r !== "studentenrollment"))
    ) {
      return [];
    }
    return [
      {
        canvasId: id,
        tz: timeZone && isSupportedTimezone(timeZone) ? timeZone : context.timeZone,
        course: {
          id: `course_canvas_${context.universityId}_${id}` as CourseId,
          universityId: context.universityId,
          code: courseCode?.slice(0, 40) || `Canvas ${id}`,
          name: name.slice(0, 180),
          color: COLORS[Number(id.slice(-4)) % COLORS.length]!,
          term: termName?.slice(0, 60) || "Current Semester",
          lmsUrl: `${context.origin}/courses/${id}`,
        },
      },
    ];
  });
}

export function parseCanvasAssignments(
  data: unknown,
  { canvasId: courseId, course, tz }: CanvasCourse,
  context: CanvasContext,
  observedAt: string,
): Array<{ assessment: Assessment; source: Source }> {
  const observedMs = Date.parse(observedAt);
  return asPage(data).flatMap((row) => {
    const id = reqId(row.id);
    const rowCourseId = optId(row.course_id);
    if (rowCourseId && rowCourseId !== courseId) {
      bad("Canvas returned an assignment outside the requested course.");
    }
    const title = reqStr(row.name, 2000).slice(0, 240);
    const sub = optObj(row.submission);
    if (optBool(sub?.assignment_visible) === false || optBool(row.published) === false) return [];

    const due = parseDueAt(optInstant(row.due_at), tz);
    const availableFrom = parseDueAt(optInstant(row.unlock_at), tz);
    const closesAt = parseDueAt(optInstant(row.lock_at), tz);
    const pointsPossible = optNum(row.points_possible, true);
    const locked = optBool(row.locked_for_user);
    const subTypes = optArr(row.submission_types, 50)?.map((t) => reqStr(t, 100));
    const isQuiz = Boolean(
      optId(row.quiz_id) || optBool(row.is_quiz_assignment) || subTypes?.includes("online_quiz"),
    );

    const excused = optBool(sub?.excused);
    const missing = optBool(sub?.missing);
    const subScore = optNum(sub?.score);
    const subGrade = optStr(sub?.grade, 120);
    const postedAt = optInstant(sub?.posted_at);
    const submittedAt = optInstant(sub?.submitted_at);
    const workflow = optStr(sub?.workflow_state, 60);

    const posted = Boolean(postedAt && Date.parse(postedAt) <= observedMs && !excused);
    const score = posted ? gradePercent(subScore, pointsPossible) : null;
    const grade = posted ? subGrade || undefined : undefined;
    const state: Assessment["state"] = excused
      ? "excused"
      : posted && (subScore != null || grade !== undefined)
        ? "graded"
        : missing
          ? "missing"
          : submittedAt || workflow === "submitted" || workflow === "pending_review"
            ? "submitted"
            : "upcoming";
    const submissionTracked =
      sub != null && (!subTypes?.length || subTypes.some((t) => !OFFLINE_TYPES.has(t)));
    const suffix = `${context.universityId}_${courseId}_${id}`;
    const sourceId = `src_canvas_assignment_${suffix}` as SourceId;
    const url = `${context.origin}/courses/${courseId}/assignments/${id}`;
    const facts = [
      due?.instant ? `Due: ${due.instant}` : null,
      posted && subScore != null
        ? `Posted score: ${subScore}${pointsPossible == null ? " points" : ` / ${pointsPossible} points`}`
        : null,
      grade === undefined ? null : `Posted grade: ${grade}`,
    ].filter(Boolean);

    return [
      {
        assessment: {
          id: `asmt_canvas_${suffix}` as AssessmentId,
          courseId: course.id,
          title,
          kind: isQuiz ? "Quiz" : "Assignment",
          ...(due ? { due } : {}),
          ...(availableFrom ? { availableFrom } : {}),
          ...(closesAt ? { closesAt } : {}),
          ...(submissionTracked ? { submissionTracked: true } : {}),
          ...(submittedAt ? { submittedAt } : {}),
          ...(locked ? { submittable: false } : {}),
          ...(grade ? { displayedGrade: grade } : {}),
          url,
          weight: null,
          score,
          state,
          sourceIds: [sourceId],
        },
        source: {
          id: sourceId,
          courseId: course.id,
          kind: "canvas_assignment",
          title,
          quote: facts.join(" · "),
          url,
          location: `Canvas · ${course.code}`,
          observedAt,
          authority: "official",
        },
      },
    ];
  });
}

export function parseCanvasAnnouncements(
  data: unknown,
  { canvasId: courseId, course }: CanvasCourse,
  context: CanvasContext,
  observedAt: string,
): Array<{ announcement: Announcement; source: Source }> {
  const observedMs = Date.parse(observedAt);
  return asPage(data).flatMap((row) => {
    const id = reqId(row.id);
    if (reqStr(row.context_code, 100) !== `course_${courseId}`) {
      bad("Canvas returned an announcement outside the requested course.");
    }
    const title = reqStr(row.title, 2000).slice(0, 240);
    const postedAt = optInstant(row.posted_at);
    if (row.message != null && typeof row.message !== "string") bad("Invalid Canvas message.");
    if (optBool(row.published) === false || !postedAt || Date.parse(postedAt) > observedMs) {
      return [];
    }

    const suffix = `${context.universityId}_${courseId}_${id}`;
    const sourceId = `src_canvas_announcement_${suffix}` as SourceId;
    const body = stripHtml(
      ((row.message as string | null | undefined) ?? "").slice(0, 32_000),
    ).slice(0, 1600);
    const url = `${context.origin}/courses/${courseId}/discussion_topics/${id}`;
    return [
      {
        announcement: {
          id: `ann_canvas_${suffix}` as AnnouncementId,
          externalId: `canvas:${suffix}`,
          courseId: course.id,
          title,
          body,
          postedAt,
          url,
          sourceId,
        },
        source: {
          id: sourceId,
          courseId: course.id,
          kind: "canvas_announcement",
          title,
          quote: body,
          location: `Canvas · ${course.code} · Announcements`,
          url,
          observedAt,
          authority: "official",
        },
      },
    ];
  });
}
