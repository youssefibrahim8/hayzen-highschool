import type {
  Announcement,
  AnnouncementId,
  Assessment,
  AssessmentId,
  CategoryId,
  Course,
  CourseColor,
  CourseGradingRules,
  CourseId,
  DueAt,
  GradeCategory,
  Source,
  SourceId,
  UniversityId,
} from "@hayzen/contracts";
import { cleanAssessmentTitle, inferAssessmentKind } from "./clean.js";
import { DEFAULT_TIMEZONE, getLocalParts } from "./time.js";
import { isAssessmentMissed } from "./today.js";

/**
 * Pure, deterministic mapping of Google Classroom API v1 responses (student view) into Hayzen's
 * courses, assessments, announcements and citation sources. No network, no DOM, no clock reads:
 * the caller passes `now`. Only the student's own submissions are ever read; rosters, classmates
 * and author ids are ignored.
 *
 * Traps worth knowing (see docs/internals/02_university-connectors.md):
 * - `dueDate` / `dueTime` are in UTC. A teacher's "due 11:59 PM" in Toronto arrives as the next
 *   day at 04:59 UTC, so the local date must come from the instant, not from `dueDate`.
 * - proto3 JSON drops zero fields: `dueTime: {}` is midnight UTC, `{ hours: 4 }` is 04:00 UTC.
 * - `gradeCategory.weight` is a percentage × 10,000 (100% = 1,000,000).
 * - `assignedGrade` is only visible to the student once the teacher returns the work.
 */

// ── Raw API shapes (only the fields Hayzen reads) ────────────────────────────

export interface ClassroomDate {
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

export interface ClassroomTimeOfDay {
  readonly hours: number;
  readonly minutes: number;
}

export interface ClassroomGradeCategory {
  readonly id: string;
  readonly name: string;
  /** Percent of the overall grade (already divided down from the API's ×10,000 form). */
  readonly weightPercent: number | null;
}

export interface ClassroomCourse {
  readonly id: string;
  readonly name: string;
  readonly section?: string;
  readonly room?: string;
  readonly alternateLink?: string;
  readonly creationTime?: string;
  readonly updateTime?: string;
  readonly calculationType: "TOTAL_POINTS" | "WEIGHTED_CATEGORIES" | "NONE";
  readonly gradeCategories: ReadonlyArray<ClassroomGradeCategory>;
}

export interface ClassroomCourseWork {
  readonly id: string;
  readonly courseId: string;
  readonly title: string;
  readonly description?: string;
  readonly alternateLink?: string;
  readonly creationTime?: string;
  readonly updateTime?: string;
  readonly dueDate?: ClassroomDate;
  readonly dueTime?: ClassroomTimeOfDay;
  readonly maxPoints: number | null;
  readonly workType?: string;
  readonly gradeCategoryId?: string;
}

export type ClassroomSubmissionState =
  | "NEW"
  | "CREATED"
  | "TURNED_IN"
  | "RETURNED"
  | "RECLAIMED_BY_STUDENT"
  | "UNKNOWN";

export interface ClassroomSubmission {
  readonly courseWorkId: string;
  readonly state: ClassroomSubmissionState;
  readonly late: boolean;
  readonly assignedGrade: number | null;
  readonly turnedInAt?: string;
  readonly updateTime?: string;
}

export interface ClassroomAnnouncement {
  readonly id: string;
  readonly text: string;
  readonly alternateLink?: string;
  readonly creationTime: string;
  readonly updateTime?: string;
}

export interface ClassroomPage<T> {
  readonly items: T[];
  readonly nextPageToken?: string;
}

// ── Small guards ─────────────────────────────────────────────────────────────

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v : undefined);
const num = (v: unknown): number | null => {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  // int64/double fields sometimes arrive as strings.
  if (typeof v === "string" && /^-?\d+(?:\.\d+)?$/.test(v.trim())) return Number(v);
  return null;
};
const isoTime = (v: unknown): string | undefined => {
  const s = str(v);
  return s && Number.isFinite(Date.parse(s)) ? new Date(Date.parse(s)).toISOString() : undefined;
};
const httpsUrl = (v: unknown): string | undefined => {
  const s = str(v);
  if (!s || s.length > 600) return undefined;
  try {
    return new URL(s).protocol === "https:" ? s : undefined;
  } catch {
    return undefined;
  }
};
/** Classroom ids are numeric or URL-safe strings; anything else is dropped so ids stay valid SourceIds. */
const safeId = (v: unknown): string | undefined => {
  const s = typeof v === "number" && Number.isInteger(v) ? String(v) : str(v);
  return s && /^[A-Za-z0-9_-]{1,80}$/.test(s) ? s : undefined;
};

function page<T>(raw: unknown, key: string, item: (r: Rec) => T | null): ClassroomPage<T> {
  if (!isRec(raw)) return { items: [] };
  const list = Array.isArray(raw[key]) ? (raw[key] as unknown[]) : [];
  const items: T[] = [];
  for (const r of list) {
    if (!isRec(r)) continue;
    const parsed = item(r);
    if (parsed) items.push(parsed);
  }
  const next = str(raw.nextPageToken);
  return next ? { items, nextPageToken: next } : { items };
}

function parseDate(v: unknown): ClassroomDate | undefined {
  if (!isRec(v)) return undefined;
  const year = num(v.year);
  const month = num(v.month);
  const day = num(v.day);
  if (!year || !month || !day) return undefined;
  if (month < 1 || month > 12 || day < 1 || day > 31) return undefined;
  return { year, month, day };
}

function parseTime(v: unknown): ClassroomTimeOfDay | undefined {
  if (!isRec(v)) return undefined;
  const hours = num(v.hours) ?? 0;
  const minutes = num(v.minutes) ?? 0;
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return undefined;
  return { hours, minutes };
}

// ── Page parsers ─────────────────────────────────────────────────────────────

export function parseClassroomCourses(raw: unknown): ClassroomPage<ClassroomCourse> {
  return page(raw, "courses", (r) => {
    const id = safeId(r.id);
    const name = str(r.name)?.trim();
    if (!id || !name) return null;
    const state = str(r.courseState);
    if (state && state !== "ACTIVE") return null;
    const gb = isRec(r.gradebookSettings) ? r.gradebookSettings : {};
    const calc = str(gb.calculationType);
    const gradeCategories: ClassroomGradeCategory[] = [];
    if (Array.isArray(gb.gradeCategories)) {
      for (const c of gb.gradeCategories) {
        if (!isRec(c)) continue;
        const cid = safeId(c.id);
        const cname = str(c.name)?.trim();
        if (!cid || !cname) continue;
        const w = num(c.weight);
        gradeCategories.push({
          id: cid,
          name: cname.slice(0, 120),
          weightPercent: w !== null && w >= 0 ? Math.min(100, w / 10_000) : null,
        });
      }
    }
    const section = str(r.section)?.trim();
    const room = str(r.room)?.trim();
    const alternateLink = httpsUrl(r.alternateLink);
    const creationTime = isoTime(r.creationTime);
    const updateTime = isoTime(r.updateTime);
    return {
      id,
      name,
      ...(section ? { section } : {}),
      ...(room ? { room } : {}),
      ...(alternateLink ? { alternateLink } : {}),
      ...(creationTime ? { creationTime } : {}),
      ...(updateTime ? { updateTime } : {}),
      calculationType:
        calc === "TOTAL_POINTS"
          ? "TOTAL_POINTS"
          : calc === "WEIGHTED_CATEGORIES"
            ? "WEIGHTED_CATEGORIES"
            : "NONE",
      gradeCategories,
    };
  });
}

export function parseClassroomCourseWork(raw: unknown): ClassroomPage<ClassroomCourseWork> {
  return page(raw, "courseWork", (r) => {
    const id = safeId(r.id);
    const courseId = safeId(r.courseId);
    const title = str(r.title)?.trim();
    if (!id || !courseId || !title) return null;
    const state = str(r.state);
    if (state && state !== "PUBLISHED") return null;
    const dueDate = parseDate(r.dueDate);
    // A time without a date means nothing; the API requires dueDate whenever dueTime is set.
    const dueTime = dueDate && r.dueTime !== undefined ? parseTime(r.dueTime) : undefined;
    const maxPoints = num(r.maxPoints);
    const description = str(r.description);
    const alternateLink = httpsUrl(r.alternateLink);
    const creationTime = isoTime(r.creationTime);
    const updateTime = isoTime(r.updateTime);
    const workType = str(r.workType);
    const gradeCategoryId = isRec(r.gradeCategory) ? safeId(r.gradeCategory.id) : undefined;
    return {
      id,
      courseId,
      title,
      ...(description ? { description } : {}),
      ...(alternateLink ? { alternateLink } : {}),
      ...(creationTime ? { creationTime } : {}),
      ...(updateTime ? { updateTime } : {}),
      ...(dueDate ? { dueDate } : {}),
      ...(dueTime ? { dueTime } : {}),
      maxPoints: maxPoints !== null && maxPoints > 0 ? maxPoints : null,
      ...(workType ? { workType } : {}),
      ...(gradeCategoryId ? { gradeCategoryId } : {}),
    };
  });
}

const SUBMISSION_STATES = new Set([
  "NEW",
  "CREATED",
  "TURNED_IN",
  "RETURNED",
  "RECLAIMED_BY_STUDENT",
]);

export function parseClassroomSubmissions(raw: unknown): ClassroomPage<ClassroomSubmission> {
  return page(raw, "studentSubmissions", (r) => {
    const courseWorkId = safeId(r.courseWorkId);
    if (!courseWorkId) return null;
    const rawState = str(r.state) ?? "UNKNOWN";
    const state = (
      SUBMISSION_STATES.has(rawState) ? rawState : "UNKNOWN"
    ) as ClassroomSubmissionState;
    // Latest TURNED_IN transition in the history is when the student handed it in.
    let turnedInAt: string | undefined;
    if (Array.isArray(r.submissionHistory)) {
      for (const h of r.submissionHistory) {
        if (!isRec(h) || !isRec(h.stateHistory)) continue;
        if (h.stateHistory.state !== "TURNED_IN") continue;
        const at = isoTime(h.stateHistory.stateTimestamp);
        if (at && (!turnedInAt || at > turnedInAt)) turnedInAt = at;
      }
    }
    const updateTime = isoTime(r.updateTime);
    return {
      courseWorkId,
      state,
      late: r.late === true,
      assignedGrade: num(r.assignedGrade),
      ...(turnedInAt ? { turnedInAt } : {}),
      ...(updateTime ? { updateTime } : {}),
    };
  });
}

export function parseClassroomAnnouncements(raw: unknown): ClassroomPage<ClassroomAnnouncement> {
  return page(raw, "announcements", (r) => {
    const id = safeId(r.id);
    const text = str(r.text)?.trim();
    const creationTime = isoTime(r.creationTime);
    if (!id || !text || !creationTime) return null;
    const state = str(r.state);
    if (state && state !== "PUBLISHED") return null;
    const alternateLink = httpsUrl(r.alternateLink);
    const updateTime = isoTime(r.updateTime);
    return {
      id,
      text,
      creationTime,
      ...(alternateLink ? { alternateLink } : {}),
      ...(updateTime ? { updateTime } : {}),
    };
  });
}

// ── Dates, codes, terms ──────────────────────────────────────────────────────

const pad = (n: number) => String(n).padStart(2, "0");

/** Converts Classroom's UTC due date/time into a DueAt in the student's timezone. */
export function classroomDueAt(
  dueDate: ClassroomDate | undefined,
  dueTime: ClassroomTimeOfDay | undefined,
  tz = DEFAULT_TIMEZONE,
): DueAt | undefined {
  if (!dueDate) return undefined;
  const date = `${dueDate.year}-${pad(dueDate.month)}-${pad(dueDate.day)}`;
  if (!dueTime) return { date, tz, dateOnly: true };
  const ms = Date.UTC(dueDate.year, dueDate.month - 1, dueDate.day, dueTime.hours, dueTime.minutes);
  if (!Number.isFinite(ms)) return { date, tz, dateOnly: true };
  const instant = new Date(ms);
  return {
    instant: instant.toISOString(),
    date: getLocalParts(instant, tz).date,
    tz,
    dateOnly: false,
  };
}

/**
 * Ontario secondary course codes: three letters, grade 1–4, course type (U, M, C, E, D, P, O, L, W…)
 * and an optional school-specific sixth character, e.g. "MCR3U", "ENG4U1", "SNC1W".
 */
const ONTARIO_CODE = /(?<![A-Za-z0-9])([A-Z]{3}[1-4][A-Z])([0-9A-Z])?(?![a-z])/;

export function extractSecondaryCourseCode(
  ...texts: ReadonlyArray<string | undefined>
): string | null {
  for (const t of texts) {
    if (!t) continue;
    const m = ONTARIO_CODE.exec(t);
    if (m?.[1]) return m[1];
  }
  return null;
}

/** "2026–27" for any date from September 2026 through August 2027. */
export function schoolYearLabel(now: Date, tz = DEFAULT_TIMEZONE): string {
  const [y, m] = getLocalParts(now, tz).date.split("-").map(Number) as [number, number];
  const start = m >= 9 ? y : y - 1;
  return `${start}–${String((start + 1) % 100).padStart(2, "0")}`;
}

function shortCode(course: ClassroomCourse): string {
  const code = extractSecondaryCourseCode(course.name, course.section);
  if (code) return code;
  const words = course.name
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter(Boolean);
  let out = "";
  for (const w of words) {
    const next = out ? `${out} ${w}` : w;
    if (next.length > 16) break;
    out = next;
  }
  return (out || course.name.slice(0, 16)).trim() || "Class";
}

function displayName(course: ClassroomCourse, code: string): string {
  // "MCR3U1-01 Functions" → "Functions"; keep the full name when the code was the whole title.
  const stripped = course.name
    .replace(
      new RegExp(`(?<![A-Za-z0-9])${code}[0-9A-Z]?(?:[-–\\s]*\\d{1,3}[A-Z]?)?(?![A-Za-z0-9])`),
      "",
    )
    .replace(/^[\s\-–:|·]+|[\s\-–:|·]+$/g, "")
    .trim();
  return (stripped.length >= 2 ? stripped : course.name).slice(0, 180);
}

// ── Course selection ─────────────────────────────────────────────────────────

export interface ClassroomSelectionOptions {
  readonly now: Date;
  /** Courses with no coursework or update newer than this are treated as last year's leftovers. */
  readonly staleAfterDays?: number;
  readonly maxCourses?: number;
}

/**
 * Teachers rarely archive old classes, so `courseStates=ACTIVE` often returns several school
 * years of courses. Keep a course when it, or any of its coursework, changed recently, or when it
 * has work due in the future; newest activity first, capped.
 */
export function selectActiveClassroomCourses(
  courses: ReadonlyArray<ClassroomCourse>,
  workByCourse: ReadonlyMap<string, ReadonlyArray<ClassroomCourseWork>>,
  opts: ClassroomSelectionOptions,
): ClassroomCourse[] {
  const nowMs = opts.now.getTime();
  const cutoff = nowMs - (opts.staleAfterDays ?? 120) * 86_400_000;
  const scored: Array<{ course: ClassroomCourse; latest: number }> = [];
  for (const c of courses) {
    const stamps = [c.creationTime, c.updateTime].map((t) => (t ? Date.parse(t) : NaN));
    for (const w of workByCourse.get(c.id) ?? []) {
      stamps.push(
        w.creationTime ? Date.parse(w.creationTime) : NaN,
        w.updateTime ? Date.parse(w.updateTime) : NaN,
      );
      if (w.dueDate) stamps.push(Date.UTC(w.dueDate.year, w.dueDate.month - 1, w.dueDate.day));
    }
    const latest = Math.max(...stamps.filter(Number.isFinite), Number.NEGATIVE_INFINITY);
    if (latest >= cutoff) scored.push({ course: c, latest });
  }
  scored.sort((a, b) => b.latest - a.latest || a.course.name.localeCompare(b.course.name));
  return scored.slice(0, opts.maxCourses ?? 15).map((s) => s.course);
}

// ── Assembly ─────────────────────────────────────────────────────────────────

const COURSE_COLORS: readonly CourseColor[] = ["denim", "moss", "ochre", "plum", "rose"];
const MAX_ANNOUNCEMENTS = 25;
const MAX_ANNOUNCEMENT_BODY = 1200;
const round4 = (n: number) => Math.round(n * 10_000) / 10_000;

export const classroomCourseId = (id: string) => `course_gc_${id}` as CourseId;

export interface ClassroomSyncInput {
  readonly courses: ReadonlyArray<ClassroomCourse>;
  readonly workByCourse: ReadonlyMap<string, ReadonlyArray<ClassroomCourseWork>>;
  readonly submissionsByCourse: ReadonlyMap<string, ReadonlyArray<ClassroomSubmission>>;
  readonly announcementsByCourse: ReadonlyMap<string, ReadonlyArray<ClassroomAnnouncement>>;
  readonly universityId: UniversityId;
  readonly timezone: string;
  readonly now: Date;
  /** Optional content hash (the server passes SHA-256) so unchanged sources are recognisable. */
  readonly hash?: (text: string) => string;
}

export interface ClassroomSyncOutput {
  readonly courses: Course[];
  readonly assessments: Assessment[];
  readonly announcements: Announcement[];
  readonly sources: Source[];
}

function gradingFor(
  course: ClassroomCourse,
  work: ReadonlyArray<ClassroomCourseWork>,
): {
  grading?: CourseGradingRules;
  weightOf: (
    w: ClassroomCourseWork,
  ) => Pick<Assessment, "weight" | "categoryId" | "categoryWeight">;
} {
  const none = () => ({ weight: null });
  if (course.calculationType === "TOTAL_POINTS") {
    // Classroom's total-points grade is Σ earned / Σ possible over returned work. Weighting each
    // item by its share of all points gives the same number from Hayzen's weighted average.
    const total = work.reduce((sum, w) => sum + (w.maxPoints ?? 0), 0);
    if (total <= 0) return { weightOf: none };
    return {
      weightOf: (w) => ({ weight: w.maxPoints ? round4((w.maxPoints / total) * 100) : null }),
    };
  }
  if (course.calculationType === "WEIGHTED_CATEGORIES" && course.gradeCategories.length > 0) {
    const catId = (id: string) => `cat_gc_${course.id}_${id}` as CategoryId;
    const pointsByCat = new Map<string, number>();
    for (const w of work) {
      if (!w.gradeCategoryId || !w.maxPoints) continue;
      pointsByCat.set(w.gradeCategoryId, (pointsByCat.get(w.gradeCategoryId) ?? 0) + w.maxPoints);
    }
    const categories: GradeCategory[] = course.gradeCategories
      .filter((c) => c.weightPercent !== null)
      .map((c) => ({
        id: catId(c.id),
        name: c.name,
        weight: round4(c.weightPercent ?? 0),
        dropLowest: 0,
        itemWeighting: "weighted" as const,
      }));
    const known = new Set(
      course.gradeCategories.filter((c) => c.weightPercent !== null).map((c) => c.id),
    );
    return {
      ...(categories.length > 0 ? { grading: { categories } } : {}),
      weightOf: (w) => {
        const pts = w.gradeCategoryId ? pointsByCat.get(w.gradeCategoryId) : undefined;
        if (!w.gradeCategoryId || !known.has(w.gradeCategoryId) || !w.maxPoints || !pts)
          return { weight: null };
        return {
          weight: null,
          categoryId: catId(w.gradeCategoryId),
          categoryWeight: round4((w.maxPoints / pts) * 100),
        };
      },
    };
  }
  return { weightOf: none };
}

function assessmentState(
  draft: Assessment,
  sub: ClassroomSubmission | undefined,
  now: Date,
  tz: string,
): Assessment["state"] {
  if (draft.score !== null) return "graded";
  if (sub && (sub.state === "TURNED_IN" || sub.state === "RETURNED")) return "submitted";
  return isAssessmentMissed(draft, now, tz) ? "missed" : "upcoming";
}

export function buildClassroomSync(input: ClassroomSyncInput): ClassroomSyncOutput {
  const tz = input.timezone || DEFAULT_TIMEZONE;
  const observedAt = input.now.toISOString();
  const term = schoolYearLabel(input.now, tz);
  const courses: Course[] = [];
  const assessments: Assessment[] = [];
  const announcements: Announcement[] = [];
  const sources: Source[] = [];
  const withHash = (text: string) => (input.hash ? { contentHash: input.hash(text) } : {});

  input.courses.forEach((gc, index) => {
    const courseId = classroomCourseId(gc.id);
    const code = shortCode(gc);
    const work = input.workByCourse.get(gc.id) ?? [];
    const { grading, weightOf } = gradingFor(gc, work);
    courses.push({
      id: courseId,
      code: code.slice(0, 40),
      name: displayName(gc, code),
      color: COURSE_COLORS[index % COURSE_COLORS.length] ?? "denim",
      term,
      universityId: input.universityId,
      ...(grading ? { grading } : {}),
    });

    const subs = new Map(
      (input.submissionsByCourse.get(gc.id) ?? []).map((s) => [s.courseWorkId, s]),
    );
    for (const w of work) {
      const sub = subs.get(w.id);
      const srcId = `src_gc_${gc.id}_work_${w.id}` as SourceId;
      const due = classroomDueAt(w.dueDate, w.dueTime, tz);
      const title = cleanAssessmentTitle(w.title).slice(0, 240) || w.title.slice(0, 240);
      const description = (w.description ?? "").slice(0, 6000);
      const fullText = `${w.title}\n${due?.date ? `Due: ${due.date}\n` : ""}${
        w.maxPoints ? `Points: ${w.maxPoints}\n` : ""
      }${description}`.trim();
      sources.push({
        id: srcId,
        courseId,
        kind: "classroom_coursework",
        title: w.title.slice(0, 300),
        quote: fullText.slice(0, 400),
        fullText,
        location: `Google Classroom · ${code} · Classwork`,
        ...(w.alternateLink ? { url: w.alternateLink } : {}),
        observedAt,
        authority: "official",
        ...withHash(fullText),
      });
      const isQuestion =
        w.workType === "SHORT_ANSWER_QUESTION" || w.workType === "MULTIPLE_CHOICE_QUESTION";
      const inferred = inferAssessmentKind(title);
      const score =
        sub?.assignedGrade !== null && sub?.assignedGrade !== undefined && w.maxPoints
          ? Math.max(0, Math.min(150, round4((sub.assignedGrade / w.maxPoints) * 100)))
          : null;
      const draft: Assessment = {
        id: `asmt_gc_${gc.id}_${w.id}` as AssessmentId,
        courseId,
        title,
        rawTitle: w.title.slice(0, 300),
        kind: inferred === "Assignment" && isQuestion ? "Quiz" : inferred,
        ...(due ? { due } : {}),
        ...(w.alternateLink ? { url: w.alternateLink } : {}),
        ...weightOf(w),
        score,
        ...(score !== null && sub?.assignedGrade !== null && sub?.assignedGrade !== undefined
          ? { displayedGrade: `${sub.assignedGrade}/${w.maxPoints}` }
          : {}),
        state: "upcoming",
        ...(sub ? { submissionTracked: true } : {}),
        ...(sub?.turnedInAt ? { submittedAt: sub.turnedInAt } : {}),
        sourceIds: [srcId],
        brightspaceKey: `gc:${gc.id}:work:${w.id}`,
      };
      assessments.push({ ...draft, state: assessmentState(draft, sub, input.now, tz) });
    }

    const anns = [...(input.announcementsByCourse.get(gc.id) ?? [])]
      .sort((a, b) => Date.parse(b.creationTime) - Date.parse(a.creationTime))
      .slice(0, MAX_ANNOUNCEMENTS);
    for (const a of anns) {
      const firstLine =
        a.text
          .split(/\r?\n/)
          .find((l) => l.trim())
          ?.trim() ?? "Announcement";
      const title = firstLine.length > 120 ? `${firstLine.slice(0, 117).trimEnd()}…` : firstLine;
      const srcId = `src_gc_${gc.id}_ann_${a.id}` as SourceId;
      const body = a.text.slice(0, MAX_ANNOUNCEMENT_BODY);
      sources.push({
        id: srcId,
        courseId,
        kind: "classroom_announcement",
        title: title.slice(0, 300),
        quote: body.slice(0, 420) || title,
        fullText: a.text.slice(0, 8000),
        location: `Google Classroom · ${code} · Stream`,
        ...(a.alternateLink ? { url: a.alternateLink } : {}),
        observedAt,
        authority: "official",
        ...withHash(a.text),
      });
      announcements.push({
        id: `ann_gc_${gc.id}_${a.id}` as AnnouncementId,
        courseId,
        title,
        body,
        postedAt: a.creationTime,
        externalId: `gc:${gc.id}:ann:${a.id}`,
        ...(a.alternateLink ? { url: a.alternateLink } : {}),
        sourceId: srcId,
      });
    }
  });

  return { courses, assessments, announcements, sources };
}
