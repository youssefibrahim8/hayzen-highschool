import { z } from "zod";
import {
  AssessmentIdSchema,
  CourseIdSchema,
  CourseSyllabusSchema,
  DegreeRuleGraphSchema,
  GraduationPlanSchema,
  GradePlanSchema,
  LateWorkScenarioSchema,
  MaterialIdSchema,
  DueAtSchema,
  SourceIdSchema,
  type Assessment,
  type GradePlan,
  type Source,
  type SourceId,
} from "@hayzen/contracts";
import {
  auditCreditGaps,
  checkGraduationPlan,
  degreeFacts,
  evaluateDegreeRules,
  computeCgpaSummary,
  describeAvailabilityWindow,
  evaluateCourseGrades,
  evaluateGradePlan,
  InvalidGradeScenario,
  findFreeStudySlots,
  formatDueLabel,
  getLocalParts,
  selectRecentAnnouncements,
  selectToday,
  simulateCgpa,
  universityLetterGrade,
} from "@hayzen/core";
import type { SemesterStore } from "../interfaces.js";
import { compactToolSchema, EAGER_TOOL_NAMES, searchToolCatalog } from "./exposure.js";
import { STUDY_TOOLS } from "./study-tools.js";

export interface ToolExecutionResult {
  readonly data: unknown;
  readonly sourceIds: ReadonlyArray<SourceId>;
  readonly summary: string;
  readonly proposedChangeId?: string;
}

export interface HayzenToolDef<
  Schema extends z.ZodObject<z.ZodRawShape> = z.ZodObject<z.ZodRawShape>,
> {
  readonly name: string;
  readonly description: string;
  readonly readOnly: boolean;
  readonly inputSchema: Schema;
  readonly execute: (input: z.infer<Schema>, store: SemesterStore) => Promise<ToolExecutionResult>;
}

function defineTool<Schema extends z.ZodObject<z.ZodRawShape>>(
  def: HayzenToolDef<Schema>,
): HayzenToolDef<Schema> {
  return def;
}

const MAX_SOURCE_QUOTE_SUMMARY_CHARS = 600;
const MAX_SOURCE_QUOTE_FULL_CHARS = 2_000;
const DEFAULT_SOURCE_FULLTEXT_CHARS = 12_000;
const MAX_SOURCE_FULLTEXT_CHARS = 24_000;
const MAX_COURSE_SOURCES = 25;
const MAX_ASSESSMENT_SOURCES = 20;

function truncateChars(text: string | undefined, maxChars: number): string {
  if (!text) return "";
  if (text.length <= maxChars) return text;
  return `${text.slice(0, Math.max(0, maxChars - 1))}…`;
}

const ARCHIVE_OMIT_KEYS = new Set([
  "id",
  "courseId",
  "materialId",
  "sourceId",
  "sourceIds",
  "assessmentId",
  "assessmentIds",
  "categoryId",
  "categoryIds",
  "droppedAssessmentIds",
  "effectiveWeights",
]);

const ArchiveTermIdSchema = z
  .string()
  .uuid()
  .optional()
  .describe("Explicit read-only archive ID from list_terms; omitted reads the live term");

/** Strip archived LMS IDs so a reused ID is never passed to live mutations or citation resolvers. */
function scopedToolData(termId: string | undefined, data: Record<string, unknown>): unknown {
  if (!termId) return data;
  const strip = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(strip)
      : v && typeof v === "object"
        ? Object.fromEntries(
            Object.entries(v)
              .filter(([key]) => !ARCHIVE_OMIT_KEYS.has(key))
              .map(([k, x]) => [k, strip(x)]),
          )
        : v;
  return strip(data);
}

function compactSourceSummary(s: Source) {
  return {
    id: s.id,
    title: s.title,
    kind: s.kind,
    quote: truncateChars(s.quote, MAX_SOURCE_QUOTE_SUMMARY_CHARS),
    location: s.location,
    authority: s.authority,
    observedAt: s.observedAt,
    ...(s.fullText ? { hasFullText: true } : {}),
  };
}

/** Resolve only exact identities. A plan title can differ from the LMS title.
 * Mirror evaluateGradePlan's explicit-ID/unique-title linking, including reserved IDs. */
function gradeItems(plan: GradePlan | undefined, assessments: readonly Assessment[]) {
  if (!plan) return assessments.map((a) => ({ title: a.title, record: a }));
  const items = plan.components.flatMap((c) => c.items);
  const reserved = new Set(items.map((i) => i.assessmentId));
  const byId = new Map(assessments.map((a) => [a.id, a]));
  const byTitle = new Map<string, Assessment | undefined>();
  for (const a of assessments) {
    const key = a.title.trim().toLowerCase();
    byTitle.set(key, byTitle.has(key) ? undefined : a);
  }
  return items.map(({ title, assessmentId }) => {
    const match = byTitle.get(title.toLowerCase());
    const record = assessmentId
      ? byId.get(assessmentId)
      : match && !reserved.has(match.id)
        ? match
        : undefined;
    return { title, record };
  });
}

/**
 * Single shared tool registry consumed by BOTH Ask Hayzen (AI chat loop) and the local MCP server.
 * All academic query tools are strictly read-only. Suggested edits go through `propose_change`,
 * creating a pending Inbox Change for explicit student approval.
 */
const BASE_TOOLS = [
  defineTool({
    name: "list_terms",
    description:
      "List the live semester and read-only past terms. Use an archive ID with search_semester or get_course only when the student asks about a past term.",
    readOnly: true,
    inputSchema: z.object({}),
    async execute(_input, store) {
      const [live, archived] = await Promise.all([store.getSemester(), store.listArchivedTerms()]);
      return {
        data: { live: live.termLabel, archived },
        sourceIds: [],
        summary: `${archived.length} archived terms`,
      };
    },
  }),
  defineTool({
    name: "get_today",
    description:
      "Get today's classes, next class, urgent/due-soon assessments, pending Inbox changes, and open tasks.",
    readOnly: true,
    inputSchema: z.object({}),
    async execute(_input, store) {
      const semester = await store.getSemester();
      const settings = await store.getSettings();
      const now = new Date();
      const today = selectToday(semester, now, settings.timezone);
      const courseMap = new Map(semester.courses.map((c) => [c.id, c]));
      const recentAnnouncements = selectRecentAnnouncements(
        semester.announcements ?? [],
        now,
      ).slice(0, 8);
      const sourceIds = new Set<SourceId>();
      for (const item of [...today.urgentAssessments, ...today.missedAssessments]) {
        for (const sid of item.assessment.sourceIds) sourceIds.add(sid);
      }
      for (const chg of today.pendingChanges) {
        for (const sid of chg.sourceIds) sourceIds.add(sid);
      }
      for (const ann of recentAnnouncements) {
        if (ann.sourceId) sourceIds.add(ann.sourceId);
      }
      return {
        data: {
          origin: semester.origin,
          localDate: today.localDate,
          weekday: today.weekday,
          nextClass: today.nextClass,
          todayMeetings: today.todayMeetings,
          urgentAssessments: today.urgentAssessments.map((u) => {
            const avail = describeAvailabilityWindow(u.assessment, now, settings.timezone);
            return {
              id: u.assessment.id,
              courseCode: u.course?.code,
              title: u.assessment.title,
              kind: u.assessment.kind,
              dueLabel: formatDueLabel(u.assessment.due, now, settings.timezone),
              ...(avail ? { availability: avail.label } : {}),
              weight: u.assessment.weight,
              urgency: u.urgency,
              status: u.status,
              // True when Brightspace reports hand-ins: "not submitted" is then a fact, not a guess.
              ...(u.assessment.submissionTracked ? { submissionTracked: true } : {}),
              sourceIds: u.assessment.sourceIds,
            };
          }),
          missedAssessments: today.missedAssessments.map((m) => ({
            id: m.assessment.id,
            courseCode: m.course?.code,
            title: m.assessment.title,
            kind: m.assessment.kind,
            dueLabel: formatDueLabel(m.assessment.due, now, settings.timezone),
            weight: m.assessment.weight,
            status: m.status,
            sourceIds: m.assessment.sourceIds,
          })),
          recentAnnouncements: recentAnnouncements.map((ann) => ({
            id: ann.id,
            courseCode: courseMap.get(ann.courseId)?.code,
            title: ann.title,
            body: truncateChars(ann.body, 400),
            postedAt: ann.postedAt,
            ...(ann.sourceId ? { sourceId: ann.sourceId } : {}),
          })),
          pendingChanges: today.pendingChanges.map((c) => ({
            id: c.id,
            entityTitle: c.entityTitle,
            oldDisplay: c.oldDisplay,
            newDisplay: c.newDisplay,
            reason: c.reason,
            sourceIds: c.sourceIds,
          })),
          openTasksCount: today.openTasks.length,
        },
        sourceIds: [...sourceIds],
        summary: `${today.urgentAssessments.length} urgent items, ${today.pendingChanges.length} pending changes`,
      };
    },
  }),

  defineTool({
    name: "search_semester",
    description:
      "Search across courses, assessments, tasks, pending changes, and archived Brightspace/syllabus sources by keyword.",
    readOnly: true,
    inputSchema: z.object({
      query: z.string().min(1).max(200).describe("Keyword, course code, assessment name, or topic"),
      termId: ArchiveTermIdSchema,
    }),
    async execute({ query, termId }, store) {
      const semester = termId ? await store.getArchivedSemester(termId) : await store.getSemester();
      const q = query.toLowerCase().trim();
      const terms = q.split(/\s+/).filter(Boolean);
      const matches = (hay: string) => {
        const lower = hay.toLowerCase();
        return terms.every((t) => lower.includes(t));
      };

      const courses = semester.courses.filter((c) =>
        matches(`${c.code} ${c.name} ${c.instructor ?? ""}`),
      );
      const courseMap = new Map(semester.courses.map((c) => [c.id, c]));
      const assessments = semester.assessments
        .filter((a) => {
          const c = courseMap.get(a.courseId);
          return matches(`${c?.code ?? ""} ${c?.name ?? ""} ${a.title} ${a.kind} ${a.notes ?? ""}`);
        })
        .slice(0, 15);
      const sources = semester.sources
        .filter((s) => {
          const c = s.courseId ? courseMap.get(s.courseId) : undefined;
          return matches(`${c?.code ?? ""} ${s.title} ${s.quote} ${s.fullText ?? ""}`);
        })
        .slice(0, 10);
      const announcements = (semester.announcements ?? [])
        .filter((ann) => {
          const c = courseMap.get(ann.courseId);
          return matches(`${c?.code ?? ""} ${c?.name ?? ""} ${ann.title} ${ann.body}`);
        })
        .slice(0, 10);
      const exams = (semester.exams ?? []).filter((e) =>
        matches(`${e.courseCode} ${e.title} ${e.location ?? ""} ${e.date} ${e.examType}`),
      );
      const transcript = (semester.transcript ?? [])
        .filter((t) => matches(`${t.courseCode} ${t.title} ${t.termLabel} ${t.finalGrade}`))
        .slice(0, 12);

      const sourceIds = new Set<SourceId>();
      for (const a of assessments) a.sourceIds.forEach((id) => sourceIds.add(id));
      for (const e of exams) e.sourceIds.forEach((id) => sourceIds.add(id));
      for (const s of sources) sourceIds.add(s.id);
      for (const ann of announcements) {
        if (ann.sourceId) sourceIds.add(ann.sourceId);
      }

      return {
        data: scopedToolData(termId, {
          ...(termId ? { archive: semester.termLabel, readOnly: true } : {}),
          courses: courses.map((c) => ({
            id: c.id,
            code: c.code,
            name: c.name,
            instructor: c.instructor,
          })),
          assessments: assessments.map((a) => ({
            id: a.id,
            courseCode: courseMap.get(a.courseId)?.code,
            title: a.title,
            kind: a.kind,
            due: a.due,
            ...(a.availableFrom ? { availableFrom: a.availableFrom } : {}),
            ...(a.closesAt ? { closesAt: a.closesAt } : {}),
            weight: a.weight,
            score: a.score,
            state: a.state,
            ...(a.submittedAt ? { submittedAt: a.submittedAt } : {}),
            ...(a.feedback ? { feedback: truncateChars(a.feedback, 600) } : {}),
            sourceIds: a.sourceIds,
          })),
          announcements: announcements.map((ann) => ({
            id: ann.id,
            courseCode: courseMap.get(ann.courseId)?.code,
            title: ann.title,
            body: truncateChars(ann.body, 400),
            postedAt: ann.postedAt,
            ...(ann.sourceId ? { sourceId: ann.sourceId } : {}),
          })),
          exams,
          transcript,
          sources: sources.map(compactSourceSummary),
        }),
        sourceIds: termId ? [] : [...sourceIds],
        summary: `${termId ? semester.termLabel + " archive: " : ""}Found ${courses.length} courses, ${assessments.length} assessments, ${announcements.length} announcements, ${exams.length} exams, ${sources.length} sources`,
      };
    },
  }),

  defineTool({
    name: "get_course",
    description:
      "Set view='overview' for a quick course ID lookup or 'full' for assessments, standing, meetings and sources. Only use codes or IDs from the student, attachments or results.",
    readOnly: true,
    inputSchema: z.object({
      courseId: CourseIdSchema.optional(),
      courseCode: z.string().min(2).max(40).optional(),
      view: z.enum(["overview", "full"]).optional(),
      termId: ArchiveTermIdSchema,
    }),
    async execute({ courseId, courseCode, view, termId }, store) {
      const semester = termId ? await store.getArchivedSemester(termId) : await store.getSemester();
      const course = courseId
        ? semester.courses.find((c) => c.id === courseId)
        : courseCode
          ? semester.courses.find(
              (c) =>
                c.code.replace(/\s+/g, "").toLowerCase() ===
                courseCode.replace(/\s+/g, "").toLowerCase(),
            )
          : undefined;
      if (!course) {
        return { data: { error: "Course not found" }, sourceIds: [], summary: "Course not found" };
      }
      if (view === "overview") {
        const { id, code, name } = course;
        return {
          data: scopedToolData(termId, {
            course: { id, code, name },
            ...(termId ? { archive: semester.termLabel, readOnly: true } : {}),
          }),
          sourceIds: [],
          summary: code,
        };
      }
      const assessments = semester.assessments.filter((a) => a.courseId === course.id);
      const meetings = semester.meetings.filter((m) => m.courseId === course.id);
      const announcements = (semester.announcements ?? [])
        .filter((ann) => ann.courseId === course.id)
        .slice(0, 10);
      const allSources = semester.sources.filter((s) => s.courseId === course.id);
      const sources = allSources.slice(0, MAX_COURSE_SOURCES);
      const grades = evaluateCourseGrades(course, assessments, 85);
      const outlines = (
        termId
          ? (await store.getArchivedStudy(termId)).materials.filter((m) => m.courseId === course.id)
          : ((await store.listMaterials?.(course.id)) ?? [])
      )
        .filter(
          (m) =>
            m.sha256 &&
            m.downloadState === "indexed" &&
            (/syllabus|course[ _-]*(outline|information|overview)|evaluation|grading/i.test(
              m.title + " " + m.fileName,
            ) ||
              course.syllabus?.materialId === m.id),
        )
        .map((m) => {
          const prior = semester.changes?.find(
            (c) =>
              c.entityId === course.id &&
              c.field === "syllabus" &&
              (c.newValue as { contentHash?: string })?.contentHash === m.sha256,
          );
          const current = course.syllabus?.contentHash === m.sha256;
          return {
            id: m.id,
            title: m.title,
            pages: m.pageCount,
            status: current ? "consolidated" : (prior?.status ?? "unread"),
            ...(prior?.status === "pending" ? { proposed: prior.newValue } : {}),
          };
        });
      const unread = outlines.find((m) => m.status === "unread");
      const outlinePages =
        unread && !termId
          ? (await store.readMaterialPages(unread.id, 1, 5)).map((p) => ({
              page: p.pageNumber,
              text: p.textContent.slice(0, 3000),
              truncated: p.textContent.length > 3000,
            }))
          : [];
      const sourceIdSet = new Set<SourceId>(sources.map((s) => s.id));
      const courseSourceIds = new Set(allSources.map((s) => s.id));
      for (const a of assessments) {
        for (const id of a.sourceIds) if (courseSourceIds.has(id)) sourceIdSet.add(id);
      }
      for (const ann of announcements) {
        if (ann.sourceId) sourceIdSet.add(ann.sourceId);
      }

      return {
        data: scopedToolData(termId, {
          course,
          ...(termId ? { archive: semester.termLabel, readOnly: true } : {}),
          outlines,
          ...(unread && !termId
            ? { firstRead: { materialId: unread.id, pages: outlinePages } }
            : {}),
          meetings,
          assessments: assessments.map((a) => ({
            id: a.id,
            title: a.title,
            kind: a.kind,
            ...(a.categoryId ? { categoryId: a.categoryId } : {}),
            ...(a.due ? { due: a.due } : {}),
            ...(a.availableFrom ? { availableFrom: a.availableFrom } : {}),
            ...(a.closesAt ? { closesAt: a.closesAt } : {}),
            weight: a.weight,
            score: a.score,
            state: a.state,
            ...(a.submittedAt ? { submittedAt: a.submittedAt } : {}),
            ...(a.notes ? { notes: truncateChars(a.notes, 400) } : {}),
            ...(a.feedback ? { feedback: truncateChars(a.feedback, 400) } : {}),
            ...(a.sourceIds.length > 0 ? { sourceIds: a.sourceIds } : {}),
          })),
          announcements: announcements.map((ann) => ({
            id: ann.id,
            title: ann.title,
            body: truncateChars(ann.body, 500),
            postedAt: ann.postedAt,
            ...(ann.sourceId ? { sourceId: ann.sourceId } : {}),
          })),
          gradeSummary: {
            ...grades.summary,
            currentLetter: universityLetterGrade(
              grades.summary.currentPercent,
              course.universityId,
            ),
            droppedAssessmentIds: grades.droppedAssessmentIds,
            effectiveWeights: grades.effectiveWeights,
            notes: grades.notes,
          },
          sources: sources.map(compactSourceSummary),
          ...(allSources.length > sources.length ? { totalSources: allSources.length } : {}),
        }),
        sourceIds: termId ? [] : [...sourceIdSet],
        summary: `${course.code} (${assessments.length} assessments, ${announcements.length} announcements, ${allSources.length} sources)`,
      };
    },
  }),

  defineTool({
    name: "get_assessment",
    description: "Get full details and evidence sources for a specific assessment.",
    readOnly: true,
    inputSchema: z.object({
      assessmentId: AssessmentIdSchema,
    }),
    async execute({ assessmentId }, store) {
      const semester = await store.getSemester();
      const assessment = semester.assessments.find((a) => a.id === assessmentId);
      if (!assessment) {
        return {
          data: { error: "Assessment not found" },
          sourceIds: [],
          summary: "Assessment not found",
        };
      }
      const course = semester.courses.find((c) => c.id === assessment.courseId);
      const allSources = semester.sources.filter((s) => assessment.sourceIds.includes(s.id));
      const sources = allSources.slice(0, MAX_ASSESSMENT_SOURCES);
      return {
        data: {
          course: course ? { id: course.id, code: course.code, name: course.name } : null,
          assessment,
          sources: sources.map(compactSourceSummary),
          ...(allSources.length > sources.length ? { totalSources: allSources.length } : {}),
        },
        sourceIds: sources.map((s) => s.id),
        summary: `${assessment.title} (${allSources.length} sources)`,
      };
    },
  }),

  defineTool({
    name: "get_source",
    description:
      "Read the archived text, quote, location, and authority of a source by ID. Large fullText payloads are capped (use offset/maxChars to read further).",
    readOnly: true,
    inputSchema: z.object({
      sourceId: SourceIdSchema,
      offset: z.number().int().min(0).optional(),
      maxChars: z.number().int().min(500).max(MAX_SOURCE_FULLTEXT_CHARS).optional(),
    }),
    async execute({ sourceId, offset = 0, maxChars = DEFAULT_SOURCE_FULLTEXT_CHARS }, store) {
      const source = await store.getSource(sourceId);
      if (!source) {
        return { data: { error: "Source not found" }, sourceIds: [], summary: "Source not found" };
      }
      const fullText = source.fullText;
      const slicedFullText =
        fullText !== undefined ? fullText.slice(offset, offset + maxChars) : undefined;
      const fullTextTruncated = fullText !== undefined && offset + maxChars < fullText.length;
      return {
        data: {
          id: source.id,
          ...(source.courseId ? { courseId: source.courseId } : {}),
          kind: source.kind,
          title: source.title,
          quote: truncateChars(source.quote, MAX_SOURCE_QUOTE_FULL_CHARS),
          ...(slicedFullText !== undefined ? { fullText: slicedFullText } : {}),
          ...(fullTextTruncated
            ? {
                fullTextTruncated: true,
                fullTextOffset: offset,
                fullTextTotalChars: fullText.length,
              }
            : {}),
          location: source.location,
          ...(source.url ? { url: source.url } : {}),
          observedAt: source.observedAt,
          authority: source.authority,
        },
        sourceIds: [source.id],
        summary: source.title,
      };
    },
  }),

  defineTool({
    name: "consolidate_course",
    description:
      "After reading the full outline, propose one course update. Include a complete grade plan when known, plus sourced policy, contact and study facts. No hypothetical scores. Cite a grading page among facts.",
    readOnly: false,
    inputSchema: z.object({
      courseId: CourseIdSchema,
      materialId: MaterialIdSchema,
      plan: GradePlanSchema.optional(),
      facts: CourseSyllabusSchema.shape.facts.min(1),
    }),
    async execute({ courseId, materialId, plan, facts }, store) {
      const semester = await store.getSemester();
      const course = semester.courses.find((c) => c.id === courseId);
      const mat = await store.getMaterial(materialId);
      const failure = (error: string) => ({ data: { error }, sourceIds: [], summary: error });
      if (!course || mat?.courseId !== courseId || !mat.sha256 || mat.downloadState !== "indexed")
        return failure("Choose an indexed outline belonging to this course.");
      if (course.syllabus?.contentHash === mat.sha256)
        return failure("This outline is already consolidated.");
      if (course.syllabus?.plan && !plan) return failure("Include the revised grading plan.");
      const ids = new Set(
        semester.assessments.filter((a) => a.courseId === courseId).map((a) => a.id),
      );
      if (
        plan?.components.some((c) =>
          c.items.some((i) => i.assessmentId && !ids.has(i.assessmentId)),
        )
      )
        return failure("Use assessment IDs from this course only.");
      const uniquePages = [...new Set(facts.map((f) => f.page))];
      if (uniquePages.some((p) => p > mat.pageCount))
        return failure("Reference existing readable outline pages.");
      const checkedPages = await Promise.all(
        uniquePages.map((page) => store.readMaterialPages(materialId, page, page)),
      );
      if (checkedPages.some((rows) => !rows[0]?.textContent.trim()))
        return failure("Reference existing readable outline pages.");
      const syllabus = CourseSyllabusSchema.parse({
        materialId,
        contentHash: mat.sha256,
        consolidatedAt: new Date().toISOString(),
        schemaVersion: 1,
        plan,
        facts,
      });
      const change = await store.proposeChange({
        courseId,
        entityType: "course",
        entityId: courseId,
        entityTitle: course.code + " course outline",
        field: "syllabus",
        oldValue: course.syllabus ?? null,
        newValue: syllabus,
        oldDisplay: course.syllabus ? "Previous outline" : "Synced grading setup",
        newDisplay: (
          plan?.components.map((c) => c.name + " " + c.weight + "%").join(", ") ?? "Course policies"
        ).slice(0, 300),
        reason: (
          "Based on " +
          mat.title +
          ". Review the rules and course notes before applying."
        ).slice(0, 1000),
        proposedBy: "ai_assistant",
        sourceIds: [],
      });
      return {
        data: { status: change.status, changeId: change.id },
        sourceIds: [],
        ...(change.status === "pending" ? { proposedChangeId: change.id } : {}),
        summary: course.code + " outline: " + change.status,
      };
    },
  }),

  defineTool({
    name: "simulate_grade",
    description:
      "Run Hayzen's deterministic grade calculator for a course. Always use this tool instead of doing grade arithmetic yourself.",
    readOnly: true,
    inputSchema: z.object({
      courseId: CourseIdSchema,
      targetPercent: z.number().min(0).max(100).default(85),
      plan: GradePlanSchema.optional().describe(
        "Temporary full syllabus or hypothetical plan, including exams absent from the LMS",
      ),
      lateWork: LateWorkScenarioSchema.optional().describe(
        "Optional explicit late-day and shared grace-day allocation for ungraded hypothetical plan items.",
      ),
      solveFor: z
        .string()
        .trim()
        .min(1)
        .max(240)
        .optional()
        .describe(
          "Open item title or ID. Report bounds, not the equal-score average, if others remain.",
        ),
      scenarioScores: z
        .record(z.string(), z.number().min(0).max(100))
        .optional()
        .describe(
          "Map of assessment ID or item title to hypothetical percent. Regrades are temporary. Leave the item to solve for unset.",
        ),
    }),
    async execute({ courseId, targetPercent, scenarioScores, plan, solveFor, lateWork }, store) {
      const semester = await store.getSemester();
      const course = semester.courses.find((c) => c.id === courseId);
      if (!course) {
        return { data: { error: "Course not found" }, sourceIds: [], summary: "Course not found" };
      }
      const assessments = semester.assessments.filter((a) => a.courseId === course.id);
      const selected = plan ?? course.syllabus?.plan;
      if (!selected && lateWork?.length) {
        return {
          data: { error: "Late work requires a confirmed or hypothetical syllabus plan." },
          sourceIds: [],
          summary: "Invalid grade scenario",
        };
      }
      const items = gradeItems(selected, assessments).filter((i) => i.record?.state !== "excused");
      const key = (item: (typeof items)[number]) => item.record?.id ?? item.title;
      const resolve = (name: string) => {
        const matches = items.filter(
          (i) => key(i) === name || i.title.trim().toLowerCase() === name.trim().toLowerCase(),
        );
        return matches.length === 1 ? matches[0] : undefined;
      };
      const invalid = (error: string) => ({
        data: {
          error,
          items: items.map((i) => ({
            title: i.title,
            id: i.record?.id,
            recorded: i.record?.score,
          })),
        },
        sourceIds: [],
        summary: "Check the grade scenario",
      });
      const assumed = new Map<string, number>();
      const regrades = [];
      for (const [name, score] of Object.entries(scenarioScores ?? {})) {
        const item = resolve(name);
        if (!item || assumed.has(key(item)))
          return invalid("Use a distinct, unambiguous ID or title for each score: " + name);
        assumed.set(key(item), score);
        if (item.record?.score != null && item.record.score !== score) {
          regrades.push({ title: item.title, recorded: item.record.score, hypothetical: score });
        }
      }
      // The core deliberately prioritizes recorded marks. Only the what-if copy can change.
      const rows = regrades.length
        ? assessments.map((a) =>
            a.score !== null && assumed.has(a.id) ? { ...a, score: assumed.get(a.id)! } : a,
          )
        : assessments;
      const scores = Object.fromEntries(assumed);
      const target = solveFor ? resolve(solveFor) : undefined;
      if (solveFor && !target) {
        return invalid(
          "Choose one ungraded item by ID or exact title, without assuming its score" +
            (selected ? "" : ", or provide a syllabus plan") +
            ": " +
            solveFor,
        );
      }
      let projection: ReturnType<typeof evaluateGradePlan> | undefined;
      try {
        if (selected) {
          projection = evaluateGradePlan(selected, rows, targetPercent, scores, {
            lateWork,
            solveFor: target?.title,
          });
        }
      } catch (error) {
        if (!(error instanceof InvalidGradeScenario)) throw error;
        return { data: { error: error.message }, sourceIds: [], summary: "Invalid grade scenario" };
      }
      const result = projection ?? evaluateCourseGrades(course, rows, targetPercent, scores);
      const openTitles = projection && new Set(projection.openItems);
      const open = items.filter((i) =>
        openTitles
          ? openTitles.has(i.title)
          : i.record?.score === null &&
            i.record.state !== "missed" &&
            !assumed.has(key(i)) &&
            (result.categoryMode || (i.record.weight ?? 0) > 0),
      );
      if (target && !result.categoryMode && !target.record?.weight) {
        return invalid(
          "The requested item has no positive weight. Confirm the grading rules before calculating its target.",
        );
      }
      if (solveFor && (!target || !open.includes(target))) {
        return invalid(
          "Choose one ungraded item by ID or exact title, without assuming its score: " + solveFor,
        );
      }
      const other = open.filter((i) => i !== target);
      const bound = (score: number) => {
        const scenario = { ...scores, ...Object.fromEntries(other.map((i) => [key(i), score])) };
        const run = evaluateCourseGrades(course, rows, targetPercent, scenario);
        const required = run.simulation.requiredOnOpen;
        const achievable = required !== null && required <= 100 && !run.examBlocked;
        return { achievable, needed: achievable ? required : null };
      };
      const bounds = projection
        ? projection.bounds
        : target && other.length && result.simulation.complete
          ? {
              solveFor: target.title,
              other: other.map((i) => i.title),
              otherAtZero: bound(0),
              otherAtFull: bound(100),
            }
          : undefined;
      const warnings: string[] = [];
      if (!result.simulation.complete)
        warnings.push("Grading rules are incomplete. Do not give a required score.");
      if (result.summary.unweightedGradedCount) {
        warnings.push(
          "Some recorded marks are not included in these rules. Verify the item links and weights.",
        );
      }
      if (!plan && course.syllabus?.plan) {
        const outline = await store.getMaterial?.(
          MaterialIdSchema.parse(course.syllabus.materialId),
        );
        if (
          !outline ||
          outline.courseId !== course.id ||
          outline.sha256 !== course.syllabus.contentHash
        ) {
          warnings.push(
            "The saved outline no longer matches an available file. Verify its rules before relying on this estimate.",
          );
        }
      }
      if (
        semester.changes?.some(
          (c) =>
            c.status === "pending" &&
            c.courseId === course.id &&
            (c.field === "syllabus" || c.field === "score" || c.field === "weight"),
        )
      ) {
        warnings.push("An Inbox grading change is pending and has not been applied.");
      }
      const linked = new Set(items.flatMap((i) => i.record?.sourceIds ?? []));
      const sources = semester.sources
        .filter(
          (s) =>
            s.courseId === course.id &&
            linked.has(s.id) &&
            (s.kind === "brightspace_grade" || s.kind === "syllabus" || s.kind === "manual"),
        )
        .slice(0, MAX_COURSE_SOURCES)
        .map(({ id, kind, title, observedAt }) => ({ id, kind, title, observedAt }));
      return {
        data: {
          courseCode: course.code,
          universityId: course.universityId,
          targetPercent,
          targetLetter: universityLetterGrade(targetPercent, course.universityId),
          estimate: Boolean(bounds || plan || lateWork?.length || assumed.size || warnings.length),
          basis: plan ? "temporary plan" : selected ? "saved outline" : "course gradebook",
          ...(sources.length ? { sources } : {}),
          ...(regrades.length ? { hypotheticalRegrades: regrades } : {}),
          ...(bounds ? { bounds } : {}),
          openItems: projection?.openItems ?? open.map((i) => i.title),
          ...(projection
            ? {
                attainable: projection.attainable,
                atRequiredScore: projection.atRequiredScore,
                componentPoints: projection.componentPoints,
                failedMinimumsAtBest: projection.failedMinimumsAtBest,
                failedPassCountsAtBest: projection.failedPassCountsAtBest,
                winningSchemes: projection.winningSchemes,
                marginalPoints: projection.marginalPoints,
              }
            : {}),
          summary: assumed.size
            ? (selected
                ? evaluateGradePlan(selected, assessments, targetPercent)
                : evaluateCourseGrades(course, assessments, targetPercent)
              ).summary
            : result.summary,
          simulation: result.simulation,
          droppedAssessmentIds: result.droppedAssessmentIds,
          effectiveWeights: result.effectiveWeights,
          examBlocked: result.examBlocked,
          notes: [
            ...warnings,
            ...result.notes,
            ...(regrades.length
              ? [
                  "Summary uses recorded marks. Simulation uses hypothetical regrades only; no grades changed.",
                ]
              : []),
            ...(bounds
              ? [
                  "Use bounds for the requested item. requiredOnOpen is the equal score across all open items.",
                ]
              : []),
          ],
        },
        sourceIds: sources.map((s) => s.id),
        summary: `Simulated ${course.code} for target ${targetPercent}%`,
      };
    },
  }),

  defineTool({
    name: "propose_change",
    description:
      "Propose an update to an assessment (due date, weight, score, or notes) for the student to approve in their Inbox. Never mutates directly.",
    readOnly: false,
    inputSchema: z.object({
      assessmentId: AssessmentIdSchema,
      field: z.enum(["due", "weight", "score", "notes"]),
      newDue: DueAtSchema.optional(),
      newNumber: z.number().min(0).max(150).optional(),
      newNotes: z.string().max(4000).optional(),
      newDisplay: z.string().min(1).max(300).optional(),
      reason: z.string().min(1).max(1000),
      sourceIds: z.array(SourceIdSchema).default([]),
    }),
    async execute(input, store) {
      const semester = await store.getSemester();
      const assessment = semester.assessments.find((a) => a.id === input.assessmentId);
      if (!assessment) {
        return {
          data: { error: "Assessment not found" },
          sourceIds: [],
          summary: "Assessment not found",
        };
      }
      if (input.field === "due" && input.newDue === undefined) {
        return {
          data: { error: "newDue is required when field is 'due'" },
          sourceIds: [],
          summary: "Invalid proposal",
        };
      }
      if (input.field === "weight") {
        if (input.newNumber === undefined || input.newNumber > 100) {
          return {
            data: { error: "newNumber between 0 and 100 is required when field is 'weight'" },
            sourceIds: [],
            summary: "Invalid proposal",
          };
        }
      }
      if (input.field === "score" && input.newNumber === undefined) {
        return {
          data: { error: "newNumber is required when field is 'score'" },
          sourceIds: [],
          summary: "Invalid proposal",
        };
      }
      if (input.field === "notes" && input.newNotes === undefined) {
        return {
          data: { error: "newNotes is required when field is 'notes'" },
          sourceIds: [],
          summary: "Invalid proposal",
        };
      }

      const oldValue = assessment[input.field];
      const newValue =
        input.field === "due"
          ? input.newDue
          : input.field === "notes"
            ? input.newNotes
            : input.newNumber;
      const oldDisplay =
        oldValue === null || oldValue === undefined
          ? "Not set"
          : typeof oldValue === "number"
            ? `${oldValue}%`
            : typeof oldValue === "string"
              ? oldValue.slice(0, 300)
              : (oldValue.date ?? oldValue.instant ?? "Not set");

      // Compute newDisplay deterministically from the actual newValue so the Inbox diff can never be spoofed.
      const computedNewDisplay =
        input.field === "due"
          ? (input.newDue!.date ?? input.newDue!.instant ?? "Not set")
          : input.field === "notes"
            ? (input.newNotes!.trim() || "Cleared").slice(0, 300)
            : `${input.newNumber!}%`;

      // Only persist sourceIds that actually exist in the current store; never mint citation IDs from a write tool.
      const knownSourceIds = new Set<SourceId>(semester.sources.map((s) => s.id));
      const verifiedSourceIds = input.sourceIds.filter((id) => knownSourceIds.has(id));

      const change = await store.proposeChange({
        courseId: assessment.courseId,
        entityType: "assessment",
        entityId: assessment.id,
        entityTitle: assessment.title,
        field: input.field,
        oldValue,
        newValue,
        oldDisplay,
        newDisplay: computedNewDisplay,
        reason: input.reason,
        proposedBy: "ai_assistant",
        sourceIds: verifiedSourceIds,
      });

      return {
        data: {
          changeId: change.id,
          status: change.status,
          summary: `${assessment.title}: ${oldDisplay} -> ${computedNewDisplay}`,
        },
        sourceIds: [],
        summary: `Proposed ${input.field} change for ${assessment.title} (pending Inbox approval)`,
        proposedChangeId: change.id,
      };
    },
  }),

  defineTool({
    name: "get_class_schedule",
    description:
      "Get the student's weekly class timetable (lectures, labs, tutorials, buildings, rooms, instructors, CRNs). Optionally filter by weekday or course code.",
    readOnly: true,
    inputSchema: z.object({
      day: z.enum(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]).optional(),
      courseCode: z.string().min(2).max(40).optional(),
    }),
    async execute({ day, courseCode }, store) {
      const semester = await store.getSemester();
      const courseMap = new Map(semester.courses.map((c) => [c.id, c]));
      const norm = (s: string) => s.replace(/\s+/g, "").toLowerCase();
      const filtered = semester.meetings
        .filter((m) => (!day ? true : m.day === day))
        .filter((m) => {
          if (!courseCode) return true;
          const code = m.courseCode ?? courseMap.get(m.courseId)?.code ?? "";
          return norm(code) === norm(courseCode);
        })
        .sort((a, b) => a.startTime.localeCompare(b.startTime));
      const sources = semester.sources.filter((s) => s.kind === "banner_schedule");
      return {
        data: {
          termLabel: semester.termLabel,
          meetings: filtered.map((m) => ({
            ...m,
            courseCode: m.courseCode ?? courseMap.get(m.courseId)?.code,
            courseName: courseMap.get(m.courseId)?.name,
          })),
        },
        sourceIds: sources.map((s) => s.id),
        summary: `${filtered.length} class meetings${day ? ` on ${day}` : ""}`,
      };
    },
  }),

  defineTool({
    name: "get_exam_schedule",
    description:
      "Get the student's official exam schedule (dates, start/end times, duration, building/room, seat rows, delivery mode) and detect tight/back-to-back exam days.",
    readOnly: true,
    inputSchema: z.object({}),
    async execute(_input, store) {
      const [semester, settings] = await Promise.all([store.getSemester(), store.getSettings()]);
      const exams = [...(semester.exams ?? [])].sort((a, b) =>
        `${a.date}T${a.startTime}`.localeCompare(`${b.date}T${b.startTime}`),
      );
      const todayIso = getLocalParts(new Date(), settings.timezone).date;
      const daysBetween = (a: string, b: string) =>
        Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
      const tightPairs: Array<{ first: string; second: string; daysApart: number }> = [];
      for (let i = 1; i < exams.length; i++) {
        const diff = daysBetween(exams[i - 1]!.date, exams[i]!.date);
        if (diff <= 1) {
          tightPairs.push({
            first: `${exams[i - 1]!.courseCode} (${exams[i - 1]!.date})`,
            second: `${exams[i]!.courseCode} (${exams[i]!.date})`,
            daysApart: diff,
          });
        }
      }
      const sourceIds = new Set<SourceId>();
      for (const e of exams) e.sourceIds.forEach((id) => sourceIds.add(id));
      for (const s of semester.sources) {
        if (s.kind === "banner_exam") sourceIds.add(s.id);
      }
      return {
        data: {
          exams: exams.map((e) => ({
            ...e,
            ...(e.deferral?.timeTba ? { startTime: null, endTime: null } : {}),
            daysFromToday: daysBetween(todayIso, e.date),
          })),
          tightPairs,
        },
        sourceIds: [...sourceIds],
        summary: `${exams.length} scheduled exams${tightPairs.length ? ` (${tightPairs.length} tight/back-to-back)` : ""}`,
      };
    },
  }),

  defineTool({
    name: "get_transcript_and_cgpa",
    description:
      "Get official past final grades by term, deterministic CGPA summary, student program/major/standing, and any administrative holds.",
    readOnly: true,
    inputSchema: z.object({}),
    async execute(_input, store) {
      const semester = await store.getSemester();
      const cgpa = computeCgpaSummary(semester.transcript ?? [], semester.universityId);
      const sourceIds = semester.sources
        .filter(
          (s) =>
            s.kind === "banner_grades" || s.kind === "banner_holds" || s.kind === "banner_status",
        )
        .map((s) => s.id);
      return {
        data: {
          profile: semester.profile ?? null,
          holds: semester.holds ?? [],
          cgpa,
          transcript: semester.transcript ?? [],
        },
        sourceIds,
        summary:
          cgpa.cumulativeGpa !== null
            ? `CGPA ${cgpa.cumulativeGpa}/${cgpa.gpaScale} across ${semester.transcript?.length ?? 0} courses`
            : `${semester.transcript?.length ?? 0} transcript courses`,
      };
    },
  }),

  defineTool({
    name: "simulate_cgpa",
    description:
      "Run Hayzen's deterministic CGPA projection calculator given hypothetical future/current course letter grades (e.g. 'A+', 'A', 'B+'). Never calculate CGPA manually.",
    readOnly: true,
    inputSchema: z.object({
      plannedCourses: z
        .array(
          z.object({
            courseCode: z.string().optional(),
            credits: z.number().positive().default(0.5),
            expectedGrade: z.string().min(1).max(4),
          }),
        )
        .min(1)
        .max(12),
    }),
    async execute({ plannedCourses }, store) {
      const semester = await store.getSemester();
      const sim = simulateCgpa(semester.transcript ?? [], plannedCourses, semester.universityId);
      const sourceIds = semester.sources.filter((s) => s.kind === "banner_grades").map((s) => s.id);
      return {
        data: sim,
        sourceIds,
        summary: `Projected CGPA: ${sim.projectedGpa ?? "N/A"}/${sim.gpaScale}`,
      };
    },
  }),

  defineTool({
    name: "prereq_chain_check",
    description:
      "Check prerequisite chains across drafted future terms against the local transcript. Supply only rules from the student or the official calendar; never infer them from a flat course list. Omit a course's rule when unknown; `rule: null` means the calendar lists none. A draft, not an enrollment check.",
    readOnly: true,
    inputSchema: z.object({ plan: GraduationPlanSchema }),
    async execute({ plan }, store) {
      const semester = await store.getSemester();
      const { issues, terms } = checkGraduationPlan(
        plan,
        degreeFacts(semester.transcript, semester.degreeAudit),
        semester.termLabel,
      );
      return {
        data: { mode: "what_if", issues, terms },
        sourceIds: [],
        summary: issues.length
          ? "Prerequisite draft needs review"
          : "Checked drafted course sequence against recorded credits and supplied rules",
      };
    },
  }),
  defineTool({
    name: "elective_gap_analyze",
    description:
      "Show numeric credit gaps published by the local degree audit. Optionally evaluate a student- or catalog-supplied requirement tree and draft plan. Never infer rules, credit values, course eligibility, or GPA scope from an audit title or guess graduation clearance.",
    readOnly: true,
    inputSchema: z.object({
      rule: DegreeRuleGraphSchema.optional(),
      plan: GraduationPlanSchema.optional(),
    }),
    async execute({ rule, plan }, store) {
      const semester = await store.getSemester();
      const recorded = degreeFacts(semester.transcript, semester.degreeAudit);
      const draft = plan ? checkGraduationPlan(plan, recorded, semester.termLabel) : undefined;
      return {
        data: {
          audit: semester.degreeAudit ? "synced" : "unavailable",
          gaps: auditCreditGaps(semester.degreeAudit),
          ...(rule
            ? {
                scenario: evaluateDegreeRules(rule, draft?.facts ?? recorded),
                note: "Scenario counts only explicitly eligible credits. It is not a university audit or a graduation decision.",
              }
            : {}),
          ...(draft ? { issues: draft.issues } : {}),
        },
        sourceIds: semester.degreeAudit?.sourceId ? [semester.degreeAudit.sourceId] : [],
        summary: semester.degreeAudit
          ? "Read published degree-audit credit gaps"
          : "No degree audit is synced",
      };
    },
  }),
  defineTool({
    name: "get_degree_audit",
    description:
      "Get the student's official degree audit (e.g. Carleton myAudit or uOttawa Academic Requirements): overall & major GPA, earned vs required credits, completed vs remaining graduation requirements, and candidate electives/courses.",
    readOnly: true,
    inputSchema: z.object({}),
    async execute(_input, store) {
      const semester = await store.getSemester();
      const audit = semester.degreeAudit ?? null;
      const sourceIds = audit?.sourceId ? [audit.sourceId] : [];
      return {
        data: { degreeAudit: audit },
        sourceIds,
        summary: audit
          ? `${audit.requirements.filter((r) => r.status !== "complete").length} open degree requirements`
          : "No degree audit synced yet",
      };
    },
  }),

  defineTool({
    name: "find_study_slots",
    description:
      "Deterministically find open study blocks in the student's real weekly class timetable (with buffer around lectures, labs, and tutorials).",
    readOnly: true,
    inputSchema: z.object({
      days: z.array(z.enum(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"])).optional(),
      minDurationMinutes: z.number().int().min(30).max(360).default(60),
    }),
    async execute({ days, minDurationMinutes }, store) {
      const semester = await store.getSemester();
      const slots = findFreeStudySlots(semester.meetings, {
        ...(days ? { days } : {}),
        minDurationMinutes,
      });
      return {
        data: { slots, totalFreeMinutes: slots.reduce((s, x) => s + x.durationMinutes, 0) },
        sourceIds: [],
        summary: `Found ${slots.length} open study blocks`,
      };
    },
  }),
] as const;

const ALL_CONCRETE_TOOLS: ReadonlyArray<HayzenToolDef> = [
  ...(BASE_TOOLS as unknown as ReadonlyArray<HayzenToolDef>),
  ...(STUDY_TOOLS as unknown as ReadonlyArray<HayzenToolDef>),
];

const META_TOOLS: ReadonlyArray<HayzenToolDef> = [
  defineTool({
    name: "tool_search",
    description:
      "Find specialized Hayzen tools not listed upfront (materials, PDFs, highlights/iPad notes, FSRS flashcards, study ROI, workload heatmap, exam conflicts, CGPA/degree audit, cheat sheets, professor email). Returns compact schemas.",
    readOnly: true,
    inputSchema: z.object({
      query: z
        .string()
        .min(1)
        .max(120)
        .describe(
          "Domain or keyword, e.g. pdf, highlights, flashcards, cgpa, exam conflict, study roi",
        ),
    }),
    async execute({ query }) {
      const tools = searchToolCatalog(ALL_CONCRETE_TOOLS, query);
      return {
        data: { tools },
        sourceIds: [],
        summary: `Found ${tools.length} matching tool(s) for "${query}"`,
      };
    },
  }) as unknown as HayzenToolDef,
  defineTool({
    name: "tool_call",
    description:
      "Invoke any Hayzen tool returned by tool_search by exact name and arguments object.",
    readOnly: false,
    inputSchema: z.object({
      name: z.string().min(1).max(80),
      arguments: z.record(z.string(), z.unknown()).default({}),
    }),
    async execute({ name, arguments: rawArgs }, store) {
      const target = ALL_CONCRETE_TOOLS.find((t) => t.name === name);
      if (!target) {
        return {
          data: { error: `Unknown tool "${name}". Call tool_search first.` },
          sourceIds: [],
          summary: `Unknown tool: ${name}`,
        };
      }
      const parsed = target.inputSchema.safeParse(rawArgs ?? {});
      if (!parsed.success) {
        return {
          data: { error: "Invalid arguments", issues: parsed.error.issues.slice(0, 5) },
          sourceIds: [],
          summary: `Invalid args for ${name}`,
        };
      }
      return target.execute(parsed.data, store);
    },
  }) as unknown as HayzenToolDef,
];

/** Full catalog of all Hayzen tools (academic + materials + annotations + flashcards + strategy + meta). */
export const HAYZEN_TOOLS: ReadonlyArray<HayzenToolDef> = [...ALL_CONCRETE_TOOLS, ...META_TOOLS];

/** Compact eager core exposed upfront per chat turn (T3 Code deferred-tool optimization). */
export const EAGER_HAYZEN_TOOLS: ReadonlyArray<HayzenToolDef> = HAYZEN_TOOLS.filter((t) =>
  EAGER_TOOL_NAMES.has(t.name),
);

export function getMcpToolDescriptors() {
  return HAYZEN_TOOLS.filter((t) => t.readOnly).map((t) => ({
    name: t.name,
    description: t.description,
    inputSchema: compactToolSchema(t.inputSchema),
  }));
}
