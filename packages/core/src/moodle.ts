import type {
  Assessment,
  AssessmentId,
  Course,
  CourseId,
  Source,
  SourceId,
  UniversityId,
} from "@hayzen/contracts";
import { stripHtml } from "./html-text.js";
import { parseDueAt } from "./time.js";
import type { MoodleDriverConfig } from "./universities.js";

const COURSES = "core_course_get_enrolled_courses_by_timeline_classification";
const EVENTS = "core_calendar_get_action_events_by_timesort";
/** Moodle rejects an action-event page larger than 50. */
export const MOODLE_EVENTS_PAGE = 50;
const SIGNED_OUT = new Set(["servicerequireslogin", "requireloginerror", "invalidsesskey"]);
const DEADLINE_TYPES = new Set(["due", "close"]);
const COLORS: ReadonlyArray<Course["color"]> = ["moss", "plum", "denim", "ochre", "rose"];

type JsonObj = Record<string, unknown>;
function bad(msg: string): never {
  throw new Error(msg);
}
const isObj = (v: unknown): v is JsonObj =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const reqId = (v: unknown): string =>
  typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? String(v) : bad("Invalid Moodle ID.");
const optStr = (v: unknown, max: number): string | undefined => {
  if (v == null) return undefined;
  if (typeof v !== "string" || v.length > max) bad("Invalid Moodle string.");
  return stripHtml(v).trim() || undefined;
};

type MoodleContext = MoodleDriverConfig & { readonly universityId: UniversityId };
const moodleUrl = (config: MoodleDriverConfig, path: string) =>
  `${config.origin}${config.basePath ?? ""}${path}`;

/** A `lib/ajax/service.php` call, serialized so the desktop transport can match it exactly. */
export const moodleCoursesCall = JSON.stringify({
  methodname: COURSES,
  args: { classification: "inprogress", limit: 0, offset: 0 },
});

export function moodleEventsCall(timesortfrom: number, aftereventid: number): string {
  return JSON.stringify({
    methodname: EVENTS,
    args: {
      timesortfrom,
      aftereventid,
      limitnum: MOODLE_EVENTS_PAGE,
      limittononsuspendedevents: true,
    },
  });
}

/** Transport-side allowlist: only the two read calls above, with non-negative integer cursors. */
export function isMoodleCall(call: string): boolean {
  if (call === moodleCoursesCall) return true;
  try {
    const args: unknown = (JSON.parse(call) as JsonObj | null)?.args;
    if (!isObj(args)) return false;
    const { timesortfrom: from, aftereventid: after } = args;
    return (
      typeof from === "number" &&
      typeof after === "number" &&
      Number.isSafeInteger(from) &&
      Number.isSafeInteger(after) &&
      from >= 0 &&
      after >= 0 &&
      call === moodleEventsCall(from, after)
    );
  } catch {
    return false;
  }
}

/** Unwrap one service.php response without passing Moodle's error text along. */
export function moodleResponseData(raw: unknown): { data: unknown } | { signedOut: boolean } {
  const first = Array.isArray(raw) && raw.length === 1 && isObj(raw[0]) ? raw[0] : undefined;
  if (first?.error === false) return { data: first.data };
  const code = isObj(first?.exception) ? first.exception.errorcode : undefined;
  return { signedOut: typeof code === "string" && SIGNED_OUT.has(code) };
}

export interface MoodleCourse {
  readonly moodleId: string;
  readonly course: Course;
}

export function parseMoodleCourses(data: unknown, context: MoodleContext): MoodleCourse[] {
  const rows =
    isObj(data) && Array.isArray(data.courses) && data.courses.length <= 200
      ? data.courses
      : bad("Invalid Moodle course list.");
  return rows.flatMap((row): MoodleCourse[] => {
    if (!isObj(row)) bad("Invalid Moodle course.");
    const id = reqId(row.id);
    const name = optStr(row.fullname, 2000);
    if (row.visible === false || !name) return [];
    return [
      {
        moodleId: id,
        course: {
          id: `course_moodle_${context.universityId}_${id}` as CourseId,
          universityId: context.universityId,
          code: optStr(row.shortname, 500)?.slice(0, 40) || `Moodle ${id}`,
          name: name.slice(0, 180),
          color: COLORS[Number(id.slice(-4)) % COLORS.length]!,
          term: "Current Semester",
          lmsUrl: moodleUrl(context, `/course/view.php?id=${id}`),
        },
      },
    ];
  });
}

/**
 * Deadlines from the student's own action events, the list behind Moodle's Timeline block.
 * Moodle applies the student's overrides and drops work they already submitted.
 */
export function parseMoodleEvents(
  data: unknown,
  courses: ReadonlyMap<string, Course>,
  context: MoodleContext,
  observedAt: string,
): { rows: Array<{ assessment: Assessment; source: Source }>; next: number | null } {
  const events =
    isObj(data) && Array.isArray(data.events) && data.events.length <= MOODLE_EVENTS_PAGE
      ? data.events
      : bad("Invalid Moodle event page.");
  const rows = events.flatMap((row) => {
    if (!isObj(row)) bad("Invalid Moodle event.");
    reqId(row.id);
    const course = isObj(row.course) ? courses.get(reqId(row.course.id)) : undefined;
    const module = row.modulename;
    if (
      !course ||
      typeof module !== "string" ||
      !/^[a-z][a-z0-9_]{0,39}$/.test(module) ||
      typeof row.eventtype !== "string" ||
      !DEADLINE_TYPES.has(row.eventtype)
    ) {
      return [];
    }
    const cmid = reqId(row.instance);
    const title = (optStr(row.activityname, 2000) ?? optStr(row.name, 2000))?.slice(0, 240);
    const timesort = row.timesort;
    if (!title || typeof timesort !== "number" || !Number.isSafeInteger(timesort) || timesort <= 0)
      return [];
    const due = parseDueAt(new Date(timesort * 1000).toISOString(), context.timeZone);
    const suffix = `${context.universityId}_${cmid}`;
    const sourceId = `src_moodle_activity_${suffix}` as SourceId;
    const url = moodleUrl(context, `/mod/${module}/view.php?id=${cmid}`);
    const actionable = isObj(row.action) ? row.action.actionable : undefined;
    return [
      {
        assessment: {
          id: `asmt_moodle_${suffix}` as AssessmentId,
          courseId: course.id,
          title,
          kind: module === "quiz" ? "Quiz" : "Assignment",
          ...(due ? { due } : {}),
          ...(actionable === false ? { submittable: false } : {}),
          url,
          weight: null,
          score: null,
          state: "upcoming",
          sourceIds: [sourceId],
        } satisfies Assessment,
        source: {
          id: sourceId,
          courseId: course.id,
          kind: "moodle_activity",
          title,
          quote: due?.instant ? `Due: ${due.instant}` : "",
          url,
          location: `Moodle · ${course.code}`,
          observedAt,
          authority: "official",
        } satisfies Source,
      },
    ];
  });
  const next =
    events.length === MOODLE_EVENTS_PAGE ? Number(reqId((data as JsonObj).lastid)) : null;
  return { rows, next };
}
