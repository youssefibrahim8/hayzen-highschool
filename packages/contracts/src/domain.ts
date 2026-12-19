import { z } from "zod";

// ── Validation Helpers ───────────────────────────────────────────────────────

export function isValidIsoDate(value: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

const ianaTzCache = new Map<string, boolean>();

export function isValidIanaTimezone(tz: string): boolean {
  if (!tz || tz.length > 100) return false;
  const cached = ianaTzCache.get(tz);
  if (cached !== undefined) return cached;
  let ok = false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    ok = true;
  } catch {
    ok = false;
  }
  if (ianaTzCache.size < 128) ianaTzCache.set(tz, ok);
  return ok;
}

export function isValidHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

export const HttpUrlSchema = z
  .string()
  .max(2000)
  .refine(isValidHttpUrl, "Expected a valid http:// or https:// URL");

export const IanaTimezoneSchema = z
  .string()
  .min(1)
  .max(100)
  .refine(isValidIanaTimezone, "Expected a valid IANA timezone identifier");

// ── Branded IDs ──────────────────────────────────────────────────────────────

export const CourseIdSchema = z.string().min(1).max(200).brand<"CourseId">();
export type CourseId = z.infer<typeof CourseIdSchema>;

export const AssessmentIdSchema = z.string().min(1).max(200).brand<"AssessmentId">();
export type AssessmentId = z.infer<typeof AssessmentIdSchema>;

export const MeetingIdSchema = z.string().min(1).max(200).brand<"MeetingId">();
export type MeetingId = z.infer<typeof MeetingIdSchema>;

export const TaskIdSchema = z.string().min(1).max(200).brand<"TaskId">();
export type TaskId = z.infer<typeof TaskIdSchema>;

export const SourceIdSchema = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z0-9_.:-]+$/, "Expected valid source identifier")
  .brand<"SourceId">();
export type SourceId = z.infer<typeof SourceIdSchema>;

export const ChangeIdSchema = z.string().min(1).max(200).brand<"ChangeId">();
export type ChangeId = z.infer<typeof ChangeIdSchema>;

export const ReceiptIdSchema = z.string().min(1).max(200).brand<"ReceiptId">();
export type ReceiptId = z.infer<typeof ReceiptIdSchema>;

export const ThreadIdSchema = z.string().min(1).max(200).brand<"ThreadId">();
export type ThreadId = z.infer<typeof ThreadIdSchema>;

export const MessageIdSchema = z.string().min(1).max(200).brand<"MessageId">();
export type MessageId = z.infer<typeof MessageIdSchema>;

export const CategoryIdSchema = z.string().min(1).max(200).brand<"CategoryId">();
export type CategoryId = z.infer<typeof CategoryIdSchema>;

export const ExamIdSchema = z.string().min(1).max(200).brand<"ExamId">();
export type ExamId = z.infer<typeof ExamIdSchema>;

export const AnnouncementIdSchema = z.string().min(1).max(200).brand<"AnnouncementId">();
export type AnnouncementId = z.infer<typeof AnnouncementIdSchema>;

// ── Time & DueAt (never a bare Date) ─────────────────────────────────────────

export const IsoDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Expected YYYY-MM-DD")
  .refine(isValidIsoDate, "Expected a valid calendar date");
export type IsoDate = z.infer<typeof IsoDateSchema>;

export const ClockTimeSchema = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Expected HH:MM (00:00-23:59)");
export type ClockTime = z.infer<typeof ClockTimeSchema>;

export const DueAtSchema = z
  .object({
    /** Full ISO-8601 instant (UTC or offset) when a specific time is known. */
    instant: z.string().datetime({ offset: true }).optional(),
    /** Local calendar date YYYY-MM-DD in `tz`. Always present for a known due date. */
    date: IsoDateSchema.optional(),
    /** IANA timezone identifier, e.g. "America/Toronto". */
    tz: IanaTimezoneSchema.default("America/Toronto"),
    /** True when only a date is known (no clock time). */
    dateOnly: z.boolean(),
  })
  .refine((v) => v.instant !== undefined || v.date !== undefined, {
    message: "DueAt requires either instant or date",
  });
export type DueAt = z.infer<typeof DueAtSchema>;

// ── Universities & Course Colors ─────────────────────────────────────────────

export const UniversityIdSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9-]+$/, "Expected lowercase slug (e.g. carleton, uottawa, waterloo)");
export type UniversityId = z.infer<typeof UniversityIdSchema>;

export const PlatformDriverKindSchema = z.enum([
  "brightspace_d2l",
  "ellucian_banner_ssb",
  "peoplesoft_cs",
  "uachieve_audit",
  "canvas_lms",
  "moodle_lms",
  "google_classroom",
]);
export type PlatformDriverKind = z.infer<typeof PlatformDriverKindSchema>;

/** University/college vs. high school. Decides which features and wording a school gets. */
export const SchoolLevelSchema = z.enum(["university", "secondary"]);
export type SchoolLevel = z.infer<typeof SchoolLevelSchema>;

/** Who runs the school's sign-in page. Google sign-in is often refused inside embedded browsers. */
export const SchoolSignInProviderSchema = z.enum(["microsoft", "google", "other"]);
export type SchoolSignInProvider = z.infer<typeof SchoolSignInProviderSchema>;

export const UniversityManifestSummarySchema = z.object({
  id: UniversityIdSchema,
  name: z.string(),
  shortName: z.string(),
  domain: z.string(),
  portalName: z.string(),
  gpaMaximum: z.number(),
  level: SchoolLevelSchema.default("university"),
  /** Grouping label for pickers, e.g. "Ontario". */
  region: z.string().max(80).optional(),
  signInProvider: SchoolSignInProviderSchema.optional(),
  drivers: z.array(PlatformDriverKindSchema),
  capabilities: z.object({
    lms: z.boolean(),
    timetable: z.boolean(),
    exams: z.boolean(),
    officialGrades: z.boolean(),
    degreeAudit: z.boolean(),
    singleSso: z.boolean(),
    /** Google Classroom can be connected next to (or instead of) the school's LMS. */
    googleClassroom: z.boolean().default(false),
  }),
});
export type UniversityManifestSummary = z.infer<typeof UniversityManifestSummarySchema>;

export const CourseColorSchema = z.enum(["moss", "plum", "denim", "ochre", "rose"]);
export type CourseColor = z.infer<typeof CourseColorSchema>;

// ── Grading Rules ────────────────────────────────────────────────────────────

export const GradeCategorySchema = z.object({
  id: CategoryIdSchema,
  name: z.string().min(1).max(120),
  weight: z.number().min(0).max(100),
  dropLowest: z.number().int().min(0).default(0),
  expectedItems: z.number().int().positive().optional(),
  itemWeighting: z.enum(["equal", "weighted"]).default("equal"),
});
export type GradeCategory = z.infer<typeof GradeCategorySchema>;

export const MinimumExamRuleSchema = z.object({
  assessmentId: AssessmentIdSchema,
  score: z.number().min(0).max(100),
});
export type MinimumExamRule = z.infer<typeof MinimumExamRuleSchema>;

export const CourseGradingRulesSchema = z.object({
  categories: z.array(GradeCategorySchema).max(50).default([]),
  minimumExam: MinimumExamRuleSchema.optional(),
  bonusPoints: z.number().min(0).max(50).optional(),
});
export type CourseGradingRules = z.infer<typeof CourseGradingRulesSchema>;

// ── Core Academic Entities ───────────────────────────────────────────────────

const planPercent = z.number().min(0).max(100);
const planName = z.string().trim().min(1).max(100);
const planTitle = z.string().trim().min(1).max(240);
const days = z.number().int().min(0).max(365);

export const GradePlanSchema = z
  .strictObject({
    components: z
      .array(
        z.strictObject({
          name: planName,
          weight: z
            .number()
            .positive()
            .max(100)
            .describe("Course percentage points before bonuses"),
          keepBest: z.number().int().positive().optional(),
          capPoints: planPercent
            .optional()
            .describe("Base point cap including bonuses, before reweighting."),
          passCount: z
            .strictObject({
              atLeast: z.number().int().positive().max(200),
              score: planPercent,
            })
            .optional()
            .describe("Count non-excused items meeting this percent before drops."),
          items: z
            .array(
              z.strictObject({
                title: planTitle.describe(
                  "Unique assessment name, even for work missing from the LMS",
                ),
                assessmentId: AssessmentIdSchema.optional(),
                points: z
                  .number()
                  .positive()
                  .max(100)
                  .optional()
                  .describe("Absolute course points for unequal items including bonuses"),
              }),
            )
            .min(1)
            .max(200),
        }),
      )
      .min(1)
      .max(50),
    alternatives: z
      .array(
        z.strictObject({
          name: planName,
          weights: z
            .array(z.strictObject({ component: planName, weight: planPercent }))
            .min(1)
            .max(50),
        }),
      )
      .max(8)
      .optional()
      .describe(
        "Highest total wins. Weight every component once, totaling 100%. Ties favor base, then list order.",
      ),
    latePolicy: z
      .strictObject({
        components: z.array(planName).min(1).max(50),
        graceDays: days,
        penaltyPerDay: z.number().positive().max(100),
      })
      .optional()
      .describe("Shared grace days and percentage points lost per uncovered day."),
    minimums: z
      .array(
        z.strictObject({
          components: z.array(z.string().min(1)).min(1).max(50),
          points: planPercent.describe(
            "Minimum sum of base course points, e.g. 40 for exams worth 80",
          ),
        }),
      )
      .max(50)
      .default([]),
  })
  .superRefine(({ components, minimums, alternatives = [], latePolicy }, ctx) => {
    const names = new Set(components.map((c) => c.name));
    const titles = components.flatMap((c) => c.items.map((i) => i.title.toLowerCase()));
    const ids = components.flatMap((c) =>
      c.items.flatMap((i) => (i.assessmentId ? [i.assessmentId] : [])),
    );
    const issue = (message: string) => ctx.addIssue({ code: "custom", message });
    if (
      names.size !== components.length ||
      new Set(titles).size !== titles.length ||
      new Set(ids).size !== ids.length
    )
      issue("Use distinct components, item titles and assessment IDs.");
    if (Math.abs(components.reduce((s, c) => s + c.weight, 0) - 100) > 0.001)
      issue("Component weights must total 100.");
    const validNames = (refs: string[]) =>
      new Set(refs).size === refs.length && refs.every((n) => names.has(n));
    const schemes = new Set(["base"]);
    for (const { name, weights } of alternatives) {
      const key = name.toLowerCase();
      if (schemes.has(key)) issue("Use distinct alternative names other than Base.");
      schemes.add(key);
      if (
        weights.length !== names.size ||
        !validNames(weights.map((w) => w.component)) ||
        Math.abs(weights.reduce((sum, w) => sum + w.weight, 0) - 100) > 1e-9
      )
        issue("Each alternative must weight every component exactly once and total 100.");
    }
    if (latePolicy && !validNames(latePolicy.components))
      issue("Late policy must reference distinct existing components.");
    for (const c of components) {
      if (c.passCount && c.passCount.atLeast > c.items.length)
        issue("Pass count exceeds listed items.");
      if ((c.keepBest ?? 0) > c.items.length) issue("Cannot keep more items than listed.");
      if (
        c.items.some((i) => i.points !== undefined) &&
        !c.items.every((i) => i.points !== undefined)
      )
        issue("Specify points for every item in an unequal category.");
    }
    for (const rule of minimums) {
      if (!validNames(rule.components))
        issue("Every minimum must reference distinct existing component names.");
    }
  });
export type GradePlan = z.infer<typeof GradePlanSchema>;
export const LateWorkScenarioSchema = z
  .array(z.strictObject({ title: planTitle, daysLate: days, graceDays: days }))
  .max(200);
export type LateWorkScenario = z.infer<typeof LateWorkScenarioSchema>;

export const CourseSyllabusSchema = z.object({
  materialId: z.string().min(1).max(200),
  contentHash: z.string().regex(/^[a-f0-9]{64}$/),
  consolidatedAt: z.string().datetime(),
  /** Term captured when the deterministic draft was made; legacy/manual drafts may omit it. */
  sourceTerm: z.string().min(1).max(60).optional(),
  schemaVersion: z.literal(1),
  plan: GradePlanSchema.optional(),
  facts: z
    .array(
      z.object({
        topic: z.string().min(1).max(100),
        detail: z.string().min(1).max(1200),
        page: z.number().int().positive(),
      }),
    )
    .max(60),
});
export type CourseSyllabus = z.infer<typeof CourseSyllabusSchema>;

export const CourseSchema = z.object({
  syllabus: CourseSyllabusSchema.optional(),
  id: CourseIdSchema,
  code: z.string().min(1).max(40),
  name: z.string().min(1).max(180),
  color: CourseColorSchema,
  term: z.string().min(1).max(60),
  universityId: UniversityIdSchema.default("carleton"),
  instructor: z.string().max(120).optional(),
  email: z.string().max(160).optional(),
  brightspaceOrgId: z.string().max(64).optional(),
  /** Student-facing course link generated by a non-Brightspace LMS driver. */
  lmsUrl: HttpUrlSchema.optional(),
  grading: CourseGradingRulesSchema.optional(),
  /** Unread counts the LMS reports for this course at the last sync (feedback, discussion posts, unattempted quizzes). */
  lmsUpdates: z
    .object({
      unreadFeedback: z.number().int().min(0).max(10_000),
      unreadDiscussions: z.number().int().min(0).max(100_000),
      unattemptedQuizzes: z.number().int().min(0).max(10_000).optional(),
      observedAt: z.string().datetime({ offset: true }),
    })
    .optional(),
});
export type Course = z.infer<typeof CourseSchema>;

export const AssessmentKindSchema = z.enum(["Assignment", "Quiz", "Lab", "Project", "Exam"]);
export type AssessmentKind = z.infer<typeof AssessmentKindSchema>;

export const AssessmentStateSchema = z.enum([
  "upcoming",
  "submitted",
  "graded",
  "missing",
  "missed",
  "excused",
]);
export type AssessmentState = z.infer<typeof AssessmentStateSchema>;

export const AssessmentSchema = z.object({
  id: AssessmentIdSchema,
  courseId: CourseIdSchema,
  title: z.string().min(1).max(240),
  rawTitle: z.string().max(300).optional(),
  kind: AssessmentKindSchema,
  due: DueAtSchema.optional(),
  /** Optional availability start time (e.g. Brightspace Dropbox/Quiz StartDate). */
  availableFrom: DueAtSchema.optional(),
  /** Optional hard submission close time (e.g. Brightspace Dropbox/Quiz EndDate). */
  closesAt: DueAtSchema.optional(),
  /** Explicitly false when the LMS reports the dropbox/quiz is closed and no longer accepts submissions. */
  submittable: z.boolean().optional(),
  /**
   * True when the LMS reports this student's completion for the item (Brightspace "Work To Do"),
   * so Hayzen knows on its own whether it was handed in. Manual "mark submitted" is hidden then.
   */
  submissionTracked: z.boolean().optional(),
  /** When the LMS recorded the student's submission or completed attempt. */
  submittedAt: z.string().datetime({ offset: true }).optional(),
  /** Instructor feedback released with the grade (plain text). */
  feedback: z.string().max(4000).optional(),
  /** Direct link to the item on the LMS (submit page, quiz summary). */
  url: z.string().url().max(600).optional(),
  weight: z.number().min(0).max(100).nullable(),
  categoryId: CategoryIdSchema.optional(),
  categoryWeight: z.number().min(0).max(100).optional(),
  score: z.number().min(0).max(150).nullable(),
  displayedGrade: z.string().max(120).optional(),
  state: AssessmentStateSchema,
  notes: z.string().max(4000).optional(),
  sourceIds: z.array(SourceIdSchema),
  brightspaceKey: z.string().max(200).optional(),
});
export type Assessment = z.infer<typeof AssessmentSchema>;

export const WeekdaySchema = z.enum(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]);
export type Weekday = z.infer<typeof WeekdaySchema>;

export const ClassMeetingSchema = z.object({
  id: MeetingIdSchema,
  courseId: CourseIdSchema,
  courseCode: z.string().max(40).optional(),
  section: z.string().max(24).optional(),
  crn: z.string().max(24).optional(),
  instructor: z.string().max(120).optional(),
  kind: z.enum(["Lecture", "Lab", "Tutorial", "Seminar", "OfficeHours"]),
  day: WeekdaySchema,
  startTime: ClockTimeSchema,
  endTime: ClockTimeSchema,
  location: z.string().max(180).optional(),
  startDate: IsoDateSchema.optional(),
  endDate: IsoDateSchema.optional(),
});
export type ClassMeeting = z.infer<typeof ClassMeetingSchema>;

export const ExamEventSchema = z.object({
  id: ExamIdSchema,
  courseId: CourseIdSchema.optional(),
  courseCode: z.string().min(1).max(40),
  section: z.string().max(24).optional(),
  title: z.string().min(1).max(240),
  crn: z.string().max(24).optional(),
  termCode: z.string().max(24).optional(),
  deferral: z
    .object({
      originalDate: IsoDateSchema,
      status: z.enum(["submitted", "confirmed"]),
      timeTba: z.boolean(),
    })
    .optional(),
  examType: z.enum(["Final", "Midterm", "Deferred", "Other"]).default("Final"),
  date: IsoDateSchema,
  startTime: ClockTimeSchema,
  endTime: ClockTimeSchema,
  durationMinutes: z.number().int().positive().optional(),
  availability: z.string().max(120).optional(),
  location: z.string().max(180).optional(),
  rows: z.string().max(80).optional(),
  delivery: z.enum(["in_person", "online", "tba"]).default("in_person"),
  alternate: z.boolean().default(false),
  sourceIds: z.array(SourceIdSchema).default([]),
});
export type ExamEvent = z.infer<typeof ExamEventSchema>;

export const TranscriptCourseSchema = z.object({
  termCode: z.string().min(1).max(24),
  termLabel: z.string().min(1).max(80),
  crn: z.string().max(24).optional(),
  courseCode: z.string().min(1).max(40),
  section: z.string().max(24).optional(),
  title: z.string().min(1).max(240),
  finalGrade: z.string().min(1).max(24),
  attemptedCredits: z.number().min(0),
  earnedCredits: z.number().min(0),
  gpaHours: z.number().min(0),
  qualityPoints: z.number().min(0),
});
export type TranscriptCourse = z.infer<typeof TranscriptCourseSchema>;

export const StudentHoldSchema = z.object({
  id: z.string().min(1).max(120),
  holdType: z.string().min(1).max(180),
  reason: z.string().max(500),
  fromDate: z.string().max(40).optional(),
  toDate: z.string().max(40).optional(),
  originator: z.string().max(160).optional(),
  blocksRegistration: z.boolean().default(true),
});
export type StudentHold = z.infer<typeof StudentHoldSchema>;

export const StudentProfileSchema = z.object({
  program: z.string().max(240).optional(),
  level: z.string().max(80).optional(),
  major: z.string().max(180).optional(),
  concentration: z.string().max(180).optional(),
  college: z.string().max(180).optional(),
  campus: z.string().max(120).optional(),
  admitTerm: z.string().max(80).optional(),
  catalogTerm: z.string().max(80).optional(),
  academicStanding: z.string().max(120).optional(),
  cumulativeGpa: z.number().min(0).max(12).optional(),
  gpaScale: z.number().positive().optional(),
  totalEarnedCredits: z.number().min(0).optional(),
  registrationWindows: z.array(z.object({ from: z.string(), beginTime: z.string() })).default([]),
});
export type StudentProfile = z.infer<typeof StudentProfileSchema>;

export const DegreeAuditRequirementSchema = z.object({
  title: z.string().min(1).max(240),
  status: z.enum(["complete", "in_progress", "incomplete"]),
  earnedCredits: z.number().min(0).optional(),
  requiredCredits: z.number().min(0).optional(),
  gpa: z.number().min(0).max(12).optional(),
  summary: z.string().max(500).optional(),
  remainingCourses: z.array(z.string().max(80)).default([]),
});
export type DegreeAuditRequirement = z.infer<typeof DegreeAuditRequirementSchema>;

export const DegreeAuditSummarySchema = z.object({
  program: z.string().max(240).optional(),
  catalogYear: z.string().max(40).optional(),
  runDate: z.string().max(60).optional(),
  overallGpa: z.number().min(0).max(12).optional(),
  majorGpa: z.number().min(0).max(12).optional(),
  earnedCredits: z.number().min(0).optional(),
  inProgressCredits: z.number().min(0).optional(),
  requiredCredits: z.number().min(0).optional(),
  requirements: z.array(DegreeAuditRequirementSchema).default([]),
  sourceId: SourceIdSchema.optional(),
});
export type DegreeAuditSummary = z.infer<typeof DegreeAuditSummarySchema>;

export const TaskSchema = z.object({
  id: TaskIdSchema,
  title: z.string().min(1).max(240),
  courseId: CourseIdSchema.optional(),
  assessmentId: AssessmentIdSchema.optional(),
  due: DueAtSchema.optional(),
  done: z.boolean(),
  createdAt: z.string().datetime({ offset: true }),
  completedAt: z.string().datetime({ offset: true }).optional(),
});
export type Task = z.infer<typeof TaskSchema>;

export const AnnouncementSchema = z.object({
  id: AnnouncementIdSchema,
  courseId: CourseIdSchema,
  title: z.string().min(1).max(240),
  /** Plain-text, HTML-stripped snippet of the course announcement body (bounded). */
  body: z.string().max(1600),
  /** ISO-8601 instant when the LMS published or started the announcement. */
  postedAt: z.string().datetime({ offset: true }),
  /** Stable LMS key (e.g. `${orgId}:news:${newsId}`) for idempotent sync upserts. */
  externalId: z.string().min(1).max(200),
  /** Direct link to the course announcements page on the LMS. */
  url: HttpUrlSchema.optional(),
  /** Archived official Source ID backing this announcement for citations and Evidence drawer. */
  sourceId: SourceIdSchema.optional(),
  /** Preserved across resyncs when the student dismisses/reads an announcement. */
  dismissed: z.boolean().optional(),
});
export type Announcement = z.infer<typeof AnnouncementSchema>;

// ── Evidence & Sources ───────────────────────────────────────────────────────

export const SourceKindSchema = z.enum([
  "brightspace_announcement",
  "brightspace_assignment",
  "brightspace_quiz",
  "brightspace_grade",
  "brightspace_calendar",
  "brightspace_file",
  "classroom_coursework",
  "classroom_announcement",
  "moodle_activity",
  "canvas_assignment",
  "canvas_announcement",
  "banner_schedule",
  "banner_exam",
  "banner_grades",
  "banner_status",
  "banner_holds",
  "uachieve_audit",
  "syllabus",
  "manual",
]);
export type SourceKind = z.infer<typeof SourceKindSchema>;

export const SourceAuthoritySchema = z.enum(["official", "historical", "community"]);
export type SourceAuthority = z.infer<typeof SourceAuthoritySchema>;

/** Quote anchor inspired by t3code AssistantCitation: UTF-16 offsets + surrounding context. */
export const QuoteAnchorSchema = z
  .object({
    text: z.string().min(1).max(4000),
    start: z.number().int().min(0),
    end: z.number().int().min(1),
    prefix: z.string().max(64),
    suffix: z.string().max(64),
  })
  .refine((v) => v.end > v.start, { message: "QuoteAnchor end must be greater than start" });
export type QuoteAnchor = z.infer<typeof QuoteAnchorSchema>;

export const SourceSchema = z.object({
  id: SourceIdSchema,
  courseId: CourseIdSchema.optional(),
  kind: SourceKindSchema,
  title: z.string().min(1).max(300),
  quote: z.string().max(8000),
  fullText: z.string().max(60000).optional(),
  anchor: QuoteAnchorSchema.optional(),
  location: z.string().max(300),
  url: HttpUrlSchema.optional(),
  observedAt: z.string().datetime({ offset: true }),
  authority: SourceAuthoritySchema,
  contentHash: z.string().max(128).optional(),
});
export type Source = z.infer<typeof SourceSchema>;

// ── Changes & Transactional Receipts (Approve / Dismiss / Undo) ──────────────

export const ChangeEntityTypeSchema = z.enum(["assessment", "course", "task", "exam"]);
export type ChangeEntityType = z.infer<typeof ChangeEntityTypeSchema>;

export const ChangeFieldSchema = z.enum([
  "due",
  "weight",
  "score",
  "title",
  "state",
  "notes",
  "syllabus",
  "new_assessment",
  "new_task",
  "deferral",
]);
export type ChangeField = z.infer<typeof ChangeFieldSchema>;

export const ChangeStatusSchema = z.enum(["pending", "approved", "dismissed", "undone"]);
export type ChangeStatus = z.infer<typeof ChangeStatusSchema>;

export const ChangeSchema = z.object({
  id: ChangeIdSchema,
  courseId: CourseIdSchema.optional(),
  entityType: ChangeEntityTypeSchema,
  entityId: z.string().min(1),
  entityTitle: z.string().min(1).max(240),
  field: ChangeFieldSchema,
  oldValue: z.unknown(),
  newValue: z.unknown(),
  oldDisplay: z.string().max(300),
  newDisplay: z.string().max(300),
  reason: z.string().min(1).max(1000),
  proposedBy: z.enum([
    "brightspace_sync",
    "canvas_sync",
    "moodle_sync",
    "ai_assistant",
    "reconciler",
  ]),
  sourceIds: z.array(SourceIdSchema),
  status: ChangeStatusSchema,
  receiptId: ReceiptIdSchema.optional(),
  createdAt: z.string().datetime({ offset: true }),
  resolvedAt: z.string().datetime({ offset: true }).optional(),
});
export type Change = z.infer<typeof ChangeSchema>;

export const ReceiptSchema = z.object({
  id: ReceiptIdSchema,
  changeId: ChangeIdSchema,
  action: z.enum(["approve", "dismiss", "undo"]),
  /** Exact entity snapshot before this receipt was applied, used to reverse cleanly on undo. */
  previousSnapshot: z.unknown(),
  appliedAt: z.string().datetime({ offset: true }),
});
export type Receipt = z.infer<typeof ReceiptSchema>;

// ── Connections & Sync State ─────────────────────────────────────────────────

export const ConnectionStateSchema = z.enum([
  "disconnected",
  "waiting_for_signin",
  "connected",
  "syncing",
  "needs_reauth",
  "error",
]);
export type ConnectionState = z.infer<typeof ConnectionStateSchema>;

export const ConnectionProviderSchema = z.enum([
  "brightspace",
  "banner_sis",
  "uachieve_audit",
  "google_classroom",
]);
export type ConnectionProvider = z.infer<typeof ConnectionProviderSchema>;

export const ConnectionSchema = z.object({
  provider: ConnectionProviderSchema,
  universityId: UniversityIdSchema,
  state: ConnectionStateSchema,
  lastSuccessAt: z.string().datetime({ offset: true }).optional(),
  lastAttemptAt: z.string().datetime({ offset: true }).optional(),
  error: z.string().max(500).optional(),
  courseCount: z.number().int().min(0).default(0),
});
export type Connection = z.infer<typeof ConnectionSchema>;

/** Google Classroom link state. Tokens never leave the server; the client sees only this. */
export const ClassroomStatusSchema = z.object({
  connection: ConnectionSchema,
  /** False when this build ships without a Google OAuth client, so Classroom can't be connected. */
  configured: z.boolean(),
  /** Google account the student signed in with (shown so they can tell school and personal accounts apart). */
  email: z.string().max(320).optional(),
  inProgress: z.boolean().default(false),
});
export type ClassroomStatus = z.infer<typeof ClassroomStatusSchema>;

export const SyncProgressEventSchema = z.object({
  platform: ConnectionProviderSchema.optional(),
  phase: z.enum([
    "connecting",
    "discovering",
    "fetching",
    "reconciling",
    "done",
    "error",
    "needs_reauth",
  ]),
  message: z.string(),
  done: z.number().int().min(0),
  total: z.number().int().min(0),
});
export type SyncProgressEvent = z.infer<typeof SyncProgressEventSchema>;

// ── Single Organized Read Model ──────────────────────────────────────────────

export const SemesterOriginSchema = z.enum(["demo", "real"]);
export type SemesterOrigin = z.infer<typeof SemesterOriginSchema>;

export const ArchivedTermSchema = z.object({
  id: z.string().uuid(),
  label: z.string(),
  universityId: UniversityIdSchema,
  archivedAt: z.string().datetime({ offset: true }),
});
export type ArchivedTerm = z.infer<typeof ArchivedTermSchema>;

export const SemesterViewSchema = z.object({
  revision: z.number().int().min(0),
  origin: SemesterOriginSchema,
  universityId: UniversityIdSchema,
  termLabel: z.string(),
  /** Absent for the live desk; set on a read-only historical snapshot. */
  archivedTermId: z.string().uuid().optional(),
  courses: z.array(CourseSchema),
  assessments: z.array(AssessmentSchema),
  meetings: z.array(ClassMeetingSchema),
  exams: z.array(ExamEventSchema).default([]),
  transcript: z.array(TranscriptCourseSchema).default([]),
  holds: z.array(StudentHoldSchema).default([]),
  profile: StudentProfileSchema.optional(),
  degreeAudit: DegreeAuditSummarySchema.optional(),
  tasks: z.array(TaskSchema),
  announcements: z.array(AnnouncementSchema).default([]),
  changes: z.array(ChangeSchema),
  sources: z.array(SourceSchema),
  connections: z.array(ConnectionSchema),
  lastSyncedAt: z.string().datetime({ offset: true }).optional(),
});
export type SemesterView = z.infer<typeof SemesterViewSchema>;
