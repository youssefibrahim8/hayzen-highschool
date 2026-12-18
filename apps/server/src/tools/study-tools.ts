import { z } from "zod";
import {
  AnnotationColorSchema,
  AnnotationIdSchema,
  AnnotationLayerSchema,
  AnnotationTagSchema,
  CourseIdSchema,
  ExamIdSchema,
  ExamEventSchema,
  ClockTimeSchema,
  IsoDateSchema,
  FlashcardIdSchema,
  FsrsRatingSchema,
  MaterialIdSchema,
} from "@hayzen/contracts";
import {
  deferralGuides,
  checkExamConflicts,
  computeWorkloadHeatmap,
  rankStudyRoi,
} from "@hayzen/core";
import type { HayzenToolDef } from "./registry.js";

const MAX_TOOL_ANNOTATIONS = 60;

/** Annotation text as tools return it: comments may hold 8000 chars and quotes 4000, so cap each like compile_study_sheet does. */
function clippedAnnotationText(a: {
  readonly quote?: string | undefined;
  readonly comment?: string | undefined;
  readonly ocrText?: string | undefined;
}) {
  return {
    ...(a.quote ? { quote: a.quote.slice(0, 500) } : {}),
    ...(a.comment ? { comment: a.comment.slice(0, 1000) } : {}),
    ...(a.ocrText ? { ocrText: a.ocrText.slice(0, 1000) } : {}),
  };
}

function defineStudyTool<Schema extends z.ZodObject<z.ZodRawShape>>(
  def: HayzenToolDef<Schema>,
): HayzenToolDef<Schema> {
  return def;
}

const MAX_MATERIAL_PAGE_CHARS = 6_000;
const MAX_MATERIAL_READ_TOTAL_CHARS = 24_000;

/**
 * Extended student tools covering course materials, live annotations (Desktop + iPad),
 * FSRS spaced-repetition flashcards, study ROI optimization, workload heatmaps, exam conflict
 * detection, cheat-sheet compilation, and grounded instructor email drafting.
 */
export const STUDY_TOOLS = [
  defineStudyTool({
    name: "university_guide",
    description:
      "Official university guide for exam deferral, absence and deadlines. Verify the live policy.",
    readOnly: true,
    inputSchema: z.object({}),
    async execute(_, store) {
      const { universityId } = await store.getSettings();
      const url = Object.hasOwn(deferralGuides, universityId) ? deferralGuides[universityId] : null;
      const guide =
        universityId === "carleton"
          ? "For finals and take-home exams use the Registrar's Online Deferral Application. Check the deadline of three business days after the original exam or take-home deadline. Do not email documents."
          : universityId === "uottawa"
            ? "See A-8.6 and the Declaration of Absence from an Examination. Check faculty-specific procedures and whether the situation is a scheduling conflict."
            : null;
      return {
        data: {
          universityId,
          url,
          guide,
          checked: "2026-12-12",
          instructions:
            "Check eligibility, evidence, fees, deadlines and faculty exceptions at the official source. Submission is not approval. Never submit on behalf of students.",
        },
        sourceIds: [],
        summary: "University deferral guidance",
      };
    },
  }) as unknown as HayzenToolDef,
  defineStudyTool({
    name: "propose_exam_deferral",
    description:
      "After reported submission or approval, propose a local move to an exact new date. Omit unknown times. Never guess from a date range.",
    readOnly: false,
    inputSchema: z.object({
      examId: ExamIdSchema,
      date: IsoDateSchema,
      status: z.enum(["submitted", "confirmed"]),
      startTime: ClockTimeSchema.optional(),
      endTime: ClockTimeSchema.optional(),
    }),
    async execute({ examId, date, status, startTime, endTime }, store) {
      const semester = await store.getSemester();
      const exam = semester.exams.find((e) => e.id === examId);
      const error = (message: string) => ({
        data: { error: message },
        summary: message,
        sourceIds: [],
      });
      if (!exam) return error("Exam not found.");
      const originalDate = exam.deferral?.originalDate ?? exam.date;
      if (
        date <= originalDate ||
        !!startTime !== !!endTime ||
        (startTime && endTime && startTime >= endTime)
      )
        return error("Provide a later date and either both valid times or neither.");
      if (
        semester.changes.some(
          (c) => c.entityType === "exam" && c.entityId === examId && c.status === "pending",
        )
      )
        return error("Review the existing proposal first.");
      const next = ExamEventSchema.parse({
        ...exam,
        date,
        examType: "Deferred",
        delivery: "tba",
        location: undefined,
        rows: undefined,
        durationMinutes: undefined,
        availability: undefined,
        sourceIds: [],
        startTime: startTime ?? "00:00",
        endTime: endTime ?? "00:00",
        deferral: { originalDate, status, timeTba: !startTime },
      });
      const display = (e: typeof next) =>
        [
          e.date,
          e.deferral?.timeTba ? "time TBA" : e.startTime + "–" + e.endTime,
          e.deferral?.status === "submitted" ? "tentative" : e.examType,
        ].join(" · ");
      const change = await store.proposeChange({
        courseId: exam.courseId,
        entityType: "exam",
        entityId: exam.id,
        entityTitle: exam.courseCode + " exam",
        field: "deferral",
        oldValue: exam,
        newValue: next,
        oldDisplay: display(exam),
        newDisplay: display(next),
        proposedBy: "ai_assistant",
        sourceIds: [],
        reason:
          status === "submitted"
            ? "Tentative local move only. University approval is pending. Check the original exam obligations."
            : "Local move based on reported university confirmation. Verify time and room separately.",
      });
      return {
        data: { changeId: change.id },
        sourceIds: [],
        proposedChangeId: change.id,
        summary: "Review the deferred exam in Inbox",
      };
    },
  }) as unknown as HayzenToolDef,
  defineStudyTool({
    name: "material_list",
    description:
      "Find files by course code, title, filename or module keywords. Prefer a short query. Use nextOffset as offset for more matches.",
    readOnly: true,
    inputSchema: z.object({
      courseId: CourseIdSchema.optional(),
      query: z.string().trim().min(1).max(160).optional(),
      offset: z.number().int().min(0).optional(),
    }),
    async execute({ courseId, query, offset = 0 }, store) {
      const semester = await store.getSemester();
      const courseMap = new Map(semester.courses.map((c) => [c.id, c.code]));
      const terms = query?.toLowerCase().split(/\s+/);
      const materials = (await store.listMaterials(courseId)).filter((m) => {
        if (!terms) return true;
        const code = m.courseId && courseMap.get(m.courseId);
        const name = [code, code?.replace(/\s/g, ""), m.title, m.fileName, m.modulePath]
          .join(" ")
          .toLowerCase();
        return terms.every((term) => name.includes(term));
      });
      const page = materials.slice(offset, offset + 20);
      const nextOffset = offset + page.length;
      const codes = new Set(page.map((m) => m.courseId && courseMap.get(m.courseId)));
      const code = codes.size === 1 ? codes.values().next().value : undefined;
      return {
        data: {
          total: materials.length,
          ...(nextOffset < materials.length ? { nextOffset } : {}),
          materials: page.map((m) => ({
            id: m.id,
            courseId: m.courseId,
            courseCode: m.courseId ? courseMap.get(m.courseId) : undefined,
            title: m.title,
            fileName: m.fileName,
            modulePath: m.modulePath,
            mimeType: m.mimeType,
            pageCount: m.pageCount,
            downloadState: m.downloadState,
          })),
        },
        sourceIds: [],
        summary: `${code ? code + ": " : ""}${page.length} of ${materials.length} matching files`,
      };
    },
  }),

  defineStudyTool({
    name: "material_outline",
    description:
      "Progressive disclosure: get a material's headings per page and where the student has highlights, notes, or ink.",
    readOnly: true,
    inputSchema: z.object({
      materialId: MaterialIdSchema,
    }),
    async execute({ materialId }, store) {
      const [mat, anns] = await Promise.all([
        store.getMaterial(materialId),
        store.listAnnotations({ materialId }),
      ]);
      if (!mat)
        return {
          data: { error: "Material not found." },
          sourceIds: [],
          summary: "Material not found",
        };
      const pages = await store.readMaterialPages(
        materialId,
        1,
        Math.max(1, Math.min(200, mat.pageCount || 60)),
      );
      const annByPage = new Map<number, { count: number; tags: Set<string> }>();
      for (const a of anns) {
        const entry = annByPage.get(a.pageNumber) ?? { count: 0, tags: new Set<string>() };
        entry.count += 1;
        entry.tags.add(a.tag);
        annByPage.set(a.pageNumber, entry);
      }
      return {
        data: {
          material: {
            id: mat.id,
            title: mat.title,
            fileName: mat.fileName,
            pageCount: mat.pageCount,
            downloadState: mat.downloadState,
          },
          outline: pages.map((p) => {
            const info = annByPage.get(p.pageNumber);
            return {
              pageNumber: p.pageNumber,
              heading: p.heading ?? `Page ${p.pageNumber}`,
              chars: p.textContent.length,
              annotationCount: info?.count ?? 0,
              tags: info ? [...info.tags] : [],
            };
          }),
        },
        sourceIds: [],
        summary: `${mat.title}: ${pages.length} indexed page(s), ${anns.length} annotation(s)`,
      };
    },
  }),

  defineStudyTool({
    name: "material_search",
    description:
      "Full-text BM25 search across all indexed PDFs, lecture slides, and notes. Returns exact materialId and page numbers.",
    readOnly: true,
    inputSchema: z.object({
      query: z.string().min(1).max(240),
      courseId: CourseIdSchema.optional(),
      materialId: MaterialIdSchema.optional(),
      limit: z.number().int().min(1).max(20).default(8),
    }),
    async execute({ query, courseId, materialId, limit }, store) {
      const hits = await store.searchMaterials({ query, courseId, materialId, limit });
      return {
        data: { query, hits },
        sourceIds: [],
        summary: `${hits.length} passage match${hits.length === 1 ? "" : "es"} for "${query}"`,
      };
    },
  }),

  defineStudyTool({
    name: "material_read_pages",
    description:
      "Read exact text of 1-5 pages from a course material along with every student highlight, margin note, OCR'd ink, and AI note on those pages.",
    readOnly: true,
    inputSchema: z.object({
      materialId: MaterialIdSchema,
      startPage: z.number().int().min(1).default(1),
      endPage: z.number().int().min(1).optional(),
    }),
    async execute({ materialId, startPage, endPage }, store) {
      const mat = await store.getMaterial(materialId);
      if (!mat)
        return {
          data: { error: "Material not found." },
          sourceIds: [],
          summary: "Material not found",
        };
      const cappedEnd = Math.max(startPage, Math.min(startPage + 4, endPage ?? startPage + 2));
      const rawPages = await store.readMaterialPages(materialId, startPage, cappedEnd);
      let remainingChars = MAX_MATERIAL_READ_TOTAL_CHARS;
      const pages = rawPages.map((p) => {
        const budget = Math.min(MAX_MATERIAL_PAGE_CHARS, Math.max(0, remainingChars));
        const truncated = p.textContent.length > budget;
        const textContent = truncated ? p.textContent.slice(0, budget) : p.textContent;
        remainingChars -= textContent.length;
        return {
          pageNumber: p.pageNumber,
          ...(p.heading ? { heading: p.heading } : {}),
          textContent,
          ...(truncated ? { truncated: true, totalChars: p.textContent.length } : {}),
        };
      });
      const anns = (await store.listAnnotations({ materialId })).filter(
        (a) => a.pageNumber >= startPage && a.pageNumber <= cappedEnd,
      );
      return {
        data: {
          material: {
            id: mat.id,
            title: mat.title,
            fileName: mat.fileName,
            pageCount: mat.pageCount,
          },
          pages,
          annotations: anns.slice(0, MAX_TOOL_ANNOTATIONS).map((a) => ({
            id: a.id,
            pageNumber: a.pageNumber,
            kind: a.kind,
            layer: a.layer,
            color: a.color,
            tag: a.tag,
            ...clippedAnnotationText(a),
          })),
        },
        sourceIds: [],
        summary: `Read ${mat.title} p.${startPage}-${cappedEnd} (${anns.length} annotations)`,
      };
    },
  }),

  defineStudyTool({
    name: "annotations_list",
    description:
      "Query the student's highlights, margin notes, and iPad handwriting OCR filtered by course, material, or semantic tag (confused, exam, formula, key).",
    readOnly: true,
    inputSchema: z.object({
      materialId: MaterialIdSchema.optional(),
      courseId: CourseIdSchema.optional(),
      tag: AnnotationTagSchema.optional(),
      layer: AnnotationLayerSchema.optional(),
    }),
    async execute(filter, store) {
      const anns = await store.listAnnotations(filter);
      const mats = new Map((await store.listMaterials()).map((m) => [m.id, m.title]));
      return {
        data: {
          annotations: anns.slice(0, MAX_TOOL_ANNOTATIONS).map((a) => ({
            id: a.id,
            materialId: a.materialId,
            materialTitle: mats.get(a.materialId),
            pageNumber: a.pageNumber,
            kind: a.kind,
            layer: a.layer,
            color: a.color,
            tag: a.tag,
            ...clippedAnnotationText(a),
          })),
        },
        sourceIds: [],
        summary: `${anns.length} annotation${anns.length === 1 ? "" : "s"}`,
      };
    },
  }),

  defineStudyTool({
    name: "annotation_add_ai_note",
    description:
      "Add a non-destructive AI margin note on the toggleable AI layer of a course material page (syncs live to Desktop Side View & iPad).",
    readOnly: false,
    inputSchema: z.object({
      materialId: MaterialIdSchema,
      pageNumber: z.number().int().min(1),
      quote: z.string().max(1000).optional(),
      comment: z.string().min(1).max(2000),
      tag: AnnotationTagSchema.default("note"),
      color: AnnotationColorSchema.default("purple"),
    }),
    async execute({ materialId, pageNumber, quote, comment, tag, color }, store) {
      const { annotation } = await store.upsertAnnotation({
        materialId,
        pageNumber,
        kind: "ai_note",
        layer: "ai",
        color,
        tag,
        ...(quote ? { quote } : {}),
        comment,
        deviceId: "hayzen-ai",
      });
      return {
        data: { annotation },
        sourceIds: [],
        summary: `Added AI margin note on p.${pageNumber}`,
      };
    },
  }),

  defineStudyTool({
    name: "flashcard_create_batch",
    description:
      "Create FSRS spaced-repetition flashcards anchored to course materials or annotations so the student can review them immediately.",
    readOnly: false,
    inputSchema: z.object({
      cards: z
        .array(
          z.object({
            courseId: CourseIdSchema.optional(),
            materialId: MaterialIdSchema.optional(),
            pageNumber: z.number().int().min(1).optional(),
            annotationId: AnnotationIdSchema.optional(),
            front: z.string().min(1).max(1500),
            back: z.string().min(1).max(3000),
            tags: z.array(z.string().max(40)).optional(),
          }),
        )
        .min(1)
        .max(25),
    }),
    async execute({ cards }, store) {
      const created = await store.createFlashcards(cards);
      return {
        data: {
          createdCount: created.length,
          cards: created.map((c) => ({ id: c.id, front: c.front, dueAt: c.dueAt })),
        },
        sourceIds: [],
        summary: `Created ${created.length} flashcard${created.length === 1 ? "" : "s"}`,
      };
    },
  }),

  defineStudyTool({
    name: "flashcard_due_list",
    description:
      "List due (or all) FSRS flashcards across courses with memory stability and due dates.",
    readOnly: true,
    inputSchema: z.object({
      courseId: CourseIdSchema.optional(),
      materialId: MaterialIdSchema.optional(),
      dueOnly: z.boolean().default(true),
    }),
    async execute(filter, store) {
      const cards = await store.listFlashcards(filter);
      return {
        data: {
          count: cards.length,
          cards: cards
            .slice(0, 40)
            .map((c) => ({ ...c, front: c.front.slice(0, 600), back: c.back.slice(0, 1200) })),
        },
        sourceIds: [],
        summary: `${cards.length} ${filter.dueOnly ? "due " : ""}flashcard${cards.length === 1 ? "" : "s"}`,
      };
    },
  }),

  defineStudyTool({
    name: "flashcard_review_record",
    description:
      "Record an FSRS flashcard review rating (1=Again, 2=Hard, 3=Good, 4=Easy) and return the next due date.",
    readOnly: false,
    inputSchema: z.object({
      id: FlashcardIdSchema,
      rating: FsrsRatingSchema,
    }),
    async execute({ id, rating }, store) {
      const updated = await store.reviewFlashcard(id, rating);
      return {
        data: { card: updated },
        sourceIds: [],
        summary: `Next review due ${updated.dueAt.slice(0, 10)}`,
      };
    },
  }),

  defineStudyTool({
    name: "optimize_study_roi",
    description:
      "Deterministically rank all open deliverables across every course by actual weighted grade leverage, urgency, and standing risk.",
    readOnly: true,
    inputSchema: z.object({
      limit: z.number().int().min(1).max(20).default(8),
    }),
    async execute({ limit }, store) {
      const semester = await store.getSemester();
      const settings = await store.getSettings();
      const ranked = rankStudyRoi(semester, new Date(), settings.timezone).slice(0, limit);
      const sourceIds = ranked.flatMap((r) => r.sourceIds) as never[];
      return {
        data: { ranked },
        sourceIds,
        summary: `Ranked top ${ranked.length} study priorities by grade ROI`,
      };
    },
  }),

  defineStudyTool({
    name: "workload_heatmap",
    description:
      "Deterministically group upcoming assessments and official exams into weekly buckets to detect crunch weeks ahead.",
    readOnly: true,
    inputSchema: z.object({
      weeks: z.number().int().min(1).max(12).default(4),
    }),
    async execute({ weeks }, store) {
      const semester = await store.getSemester();
      const settings = await store.getSettings();
      const buckets = computeWorkloadHeatmap(semester, new Date(), settings.timezone, weeks);
      const crunchCount = buckets.filter((b) => b.level === "crunch" || b.level === "heavy").length;
      return {
        data: { weeks: buckets },
        sourceIds: [],
        summary: `${buckets.length}-week heatmap (${crunchCount} heavy/crunch week${crunchCount === 1 ? "" : "s"})`,
      };
    },
  }),

  defineStudyTool({
    name: "exam_conflict_check",
    description:
      "Deterministically check official exams for direct overlaps, tight back-to-back gaps, and 3-exams-in-24h deferral rules.",
    readOnly: true,
    inputSchema: z.object({}),
    async execute(_input, store) {
      const semester = await store.getSemester();
      const findings = checkExamConflicts(semester.exams ?? []);
      const sourceIds = (semester.exams ?? []).flatMap((e) => e.sourceIds);
      return {
        data: {
          examCount: (semester.exams ?? []).length,
          conflictCount: findings.length,
          findings,
        },
        sourceIds,
        summary:
          findings.length === 0
            ? "No exam conflicts detected"
            : `${findings.length} exam conflict(s) found`,
      };
    },
  }),

  defineStudyTool({
    name: "compile_study_sheet",
    description:
      "Gather a course's highlighted formulas, exam-likely notes, confused passages, and top material headings to compile a cheat sheet or study guide.",
    readOnly: true,
    inputSchema: z.object({
      courseId: CourseIdSchema,
    }),
    async execute({ courseId }, store) {
      const [semester, materials, annotations, cards] = await Promise.all([
        store.getSemester(),
        store.listMaterials(courseId),
        store.listAnnotations({ courseId }),
        store.listFlashcards({ courseId }),
      ]);
      const course = semester.courses.find((c) => c.id === courseId);
      const topMaterials = materials.slice(0, 6);
      const allPages = await Promise.all(
        topMaterials.map((m) => store.readMaterialPages(m.id, 1, 3)),
      );
      const excerpts: Array<{
        materialId: string;
        title: string;
        pageNumber: number;
        heading?: string;
        preview: string;
      }> = [];
      for (let i = 0; i < topMaterials.length; i++) {
        const m = topMaterials[i]!;
        for (const p of allPages[i] ?? []) {
          excerpts.push({
            materialId: m.id,
            title: m.title,
            pageNumber: p.pageNumber,
            ...(p.heading ? { heading: p.heading } : {}),
            preview: p.textContent.slice(0, 900),
          });
        }
      }
      return {
        data: {
          course: course ? { id: course.id, code: course.code, name: course.name } : null,
          materialCount: materials.length,
          annotations: annotations.slice(0, 40).map((a) => ({
            id: a.id,
            materialId: a.materialId,
            pageNumber: a.pageNumber,
            kind: a.kind,
            layer: a.layer,
            color: a.color,
            tag: a.tag,
            ...clippedAnnotationText(a),
          })),
          existingFlashcardCount: cards.length,
          excerpts,
        },
        sourceIds: [],
        summary: `Compiled ${annotations.length} annotations & ${excerpts.length} excerpts for ${course?.code ?? courseId}`,
      };
    },
  }),

  defineStudyTool({
    name: "draft_professor_email",
    description:
      "Fetch verified instructor contact info, course code, section, and upcoming assessments/exams so you can draft an accurate email without guessing details.",
    readOnly: true,
    inputSchema: z.object({
      courseId: CourseIdSchema,
      topic: z.string().min(1).max(200),
    }),
    async execute({ courseId, topic }, store) {
      const semester = await store.getSemester();
      const course = semester.courses.find((c) => c.id === courseId);
      if (!course)
        return { data: { error: "Course not found." }, sourceIds: [], summary: "Course not found" };
      const meetings = semester.meetings.filter((m) => m.courseId === courseId);
      const exams = (semester.exams ?? []).filter(
        (e) =>
          e.courseCode.replace(/\s+/g, "").toUpperCase() ===
          course.code.replace(/\s+/g, "").toUpperCase(),
      );
      const upcoming = semester.assessments
        .filter(
          (a) =>
            a.courseId === courseId &&
            a.score === null &&
            a.state !== "missed" &&
            a.state !== "excused",
        )
        .slice(0, 6)
        .map((a) => ({ id: a.id, title: a.title, due: a.due?.date }));
      return {
        data: {
          topic,
          course: {
            code: course.code,
            name: course.name,
            instructor: course.instructor ?? null,
            email: course.email ?? null,
          },
          sections: [...new Set(meetings.map((m) => m.section).filter(Boolean))],
          upcomingAssessments: upcoming,
          exams: exams.map((e) => ({
            examType: e.examType,
            date: e.date,
            startTime: e.startTime,
            location: e.location,
          })),
        },
        sourceIds: [],
        summary: `Verified details for ${course.code} (${course.instructor ?? "instructor unknown"})`,
      };
    },
  }),
] as const;
