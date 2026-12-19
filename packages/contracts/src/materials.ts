import { z } from "zod";
import { AssessmentIdSchema, CourseIdSchema, ExamIdSchema, HttpUrlSchema } from "./domain.js";
import { CONTEXT_EXCERPT_MAX_CHARS, MAX_NOTEBOOK_PAGES, NOTEBOOK_MIME_TYPE } from "./protocol.js";

export { MAX_NOTEBOOK_PAGES, NOTEBOOK_MIME_TYPE };

// ── Branded IDs ──────────────────────────────────────────────────────────────

export const MaterialIdSchema = z.string().min(1).max(200).brand<"MaterialId">();
export type MaterialId = z.infer<typeof MaterialIdSchema>;

export const AnnotationIdSchema = z.string().min(1).max(200).brand<"AnnotationId">();
export type AnnotationId = z.infer<typeof AnnotationIdSchema>;

export const FlashcardIdSchema = z.string().min(1).max(200).brand<"FlashcardId">();
export type FlashcardId = z.infer<typeof FlashcardIdSchema>;

export const FolderIdSchema = z.string().min(1).max(200).brand<"FolderId">();
export type FolderId = z.infer<typeof FolderIdSchema>;

// ── Course Materials ─────────────────────────────────────────────────────────

export const MaterialSourceKindSchema = z.enum([
  "brightspace_content",
  "local_import",
  "lecture_note",
  "audio",
  "notebook",
]);
export type MaterialSourceKind = z.infer<typeof MaterialSourceKindSchema>;

export const MaterialDownloadStateSchema = z.enum([
  "metadata",
  "downloading",
  "cached",
  "indexed",
  "error",
]);
export type MaterialDownloadState = z.infer<typeof MaterialDownloadStateSchema>;

/** Paper style for a handwritten notebook page. */
export const NotebookPaperSchema = z.enum(["blank", "lined", "grid", "dotted"]);
export type NotebookPaper = z.infer<typeof NotebookPaperSchema>;

export const NotebookPageIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]{1,70}$/)
  .brand<"NotebookPageId">();
export type NotebookPageId = z.infer<typeof NotebookPageIdSchema>;
export const NotebookPageSchema = z.object({
  paper: NotebookPaperSchema,
  /** Stable within a notebook. Optional only for existing v7 data and older clients. */
  id: NotebookPageIdSchema.optional(),
});
export type NotebookPage = z.infer<typeof NotebookPageSchema>;

/** Pages of a handwritten notebook. The ink itself lives in annotations, like ink on a PDF. */
export const NotebookSchema = z.object({
  pages: z.array(NotebookPageSchema).min(1).max(MAX_NOTEBOOK_PAGES),
  pageRevision: z.number().int().nonnegative().optional(),
  /** Once positions change, an old bare ordinal is no longer safe to replay. */
  positionsChanged: z.boolean().optional(),
  removedPages: z
    .array(
      z.object({
        page: NotebookPageSchema,
        position: z.number().int().min(1).max(MAX_NOTEBOOK_PAGES),
      }),
    )
    .max(MAX_NOTEBOOK_PAGES)
    .optional(),
});
export type Notebook = z.infer<typeof NotebookSchema>;
const pagePosition = z.number().int().min(1).max(MAX_NOTEBOOK_PAGES);
export const NotebookPageEditSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("insert"), position: pagePosition, paper: NotebookPaperSchema }),
  z.object({ kind: z.literal("move"), pageId: NotebookPageIdSchema, position: pagePosition }),
  z.object({ kind: z.literal("remove"), pageId: NotebookPageIdSchema }),
  z.object({ kind: z.literal("restore"), pageId: NotebookPageIdSchema }),
]);
export type NotebookPageEdit = z.infer<typeof NotebookPageEditSchema>;
export const NotebookPageEditInputSchema = z.object({
  id: MaterialIdSchema,
  expectedRevision: z.number().int().nonnegative(),
  edit: NotebookPageEditSchema,
});
export type NotebookPageEditInput = z.infer<typeof NotebookPageEditInputSchema>;

export const CourseMaterialSchema = z.object({
  id: MaterialIdSchema,
  courseId: CourseIdSchema.optional(),
  sourceKind: MaterialSourceKindSchema,
  /** Breadcrumb path from LMS module tree, e.g. "Week 4 / Lecture Slides". */
  modulePath: z.string().default(""),
  title: z.string().min(1).max(300),
  fileName: z.string().min(1).max(300),
  mimeType: z.string().min(1).max(160),
  sha256: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  byteSize: z.number().int().min(0).default(0),
  pageCount: z.number().int().min(0).default(0),
  downloadState: MaterialDownloadStateSchema,
  remoteOrgUnitId: z.string().max(64).optional(),
  remoteTopicId: z.string().max(64).optional(),
  remoteUrl: HttpUrlSchema.optional(),
  remoteModifiedAt: z.string().datetime({ offset: true }).optional(),
  /** Version of the successful page-tree PDF index; missing on legacy or unindexed blobs. */
  pdfTextVersion: z.number().int().positive().optional(),
  htmlIndexed: z.boolean().optional(),
  error: z.string().max(1000).optional(),
  /** Folder in the notes library (notebooks only for now). */
  folderId: FolderIdSchema.optional(),
  /** Present only when `sourceKind` is "notebook". */
  notebook: NotebookSchema.optional(),
  createdAt: z.string().datetime({ offset: true }),
  updatedAt: z.string().datetime({ offset: true }),
});
export type CourseMaterial = z.infer<typeof CourseMaterialSchema>;

/** A folder of notebooks, optionally tied to a class. */
export const NoteFolderSchema = z.object({
  id: FolderIdSchema,
  name: z.string().trim().min(1).max(120),
  courseId: CourseIdSchema.optional(),
  createdAt: z.string().datetime({ offset: true }),
  updatedAt: z.string().datetime({ offset: true }),
});
export type NoteFolder = z.infer<typeof NoteFolderSchema>;

// ── Desk link: what each screen has open, live ───────────────────────────────

export const DeskPaneSchema = z.object({
  materialId: MaterialIdSchema,
  pageNumber: z.number().int().min(1).max(100_000),
  /** The reading line's position down that page, 0 (top) to 1 (bottom). */
  offset: z.number().min(0).max(1).default(0),
});
export type DeskPane = z.infer<typeof DeskPaneSchema>;

/** One screen's open document, or two side by side (lecture left, notes right). */
export const DeskViewSchema = z.object({
  /** "desktop" for the computer, else the paired device's id. */
  deviceId: z.string().min(1).max(80),
  deviceName: z.string().max(80),
  panes: z.array(DeskPaneSchema).min(1).max(2),
  updatedAt: z.string().datetime({ offset: true }),
});
export type DeskView = z.infer<typeof DeskViewSchema>;

export const MaterialPageSchema = z.object({
  materialId: MaterialIdSchema,
  pageNumber: z.number().int().min(1),
  heading: z.string().optional(),
  textContent: z.string(),
});
export type MaterialPage = z.infer<typeof MaterialPageSchema>;

export const MaterialSearchHitSchema = z.object({
  materialId: MaterialIdSchema,
  courseId: CourseIdSchema.optional(),
  title: z.string(),
  pageNumber: z.number().int().min(1),
  heading: z.string().optional(),
  snippet: z.string(),
  score: z.number(),
});
export type MaterialSearchHit = z.infer<typeof MaterialSearchHitSchema>;

export const MaterialsSearchInputSchema = z.object({
  query: z.string().min(1).max(300),
  courseId: CourseIdSchema.optional(),
  materialId: MaterialIdSchema.optional(),
  limit: z.number().int().min(1).max(30).optional(),
});
export type MaterialsSearchInput = z.infer<typeof MaterialsSearchInputSchema>;
export const MaterialsMeaningSearchSchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("hybrid"),
    hits: z.array(MaterialSearchHitSchema),
    limited: z.boolean(),
  }),
  z.object({
    mode: z.literal("lexical"),
    hits: z.array(MaterialSearchHitSchema),
    reason: z.enum(["unavailable", "busy", "empty"]),
  }),
]);
export type MaterialsMeaningSearch = z.infer<typeof MaterialsMeaningSearchSchema>;

// ── Semantic Annotations & Live Ink Op-Log ───────────────────────────────────

export const AnnotationKindSchema = z.enum(["highlight", "note", "ink", "ai_note"]);
export type AnnotationKind = z.infer<typeof AnnotationKindSchema>;

export const AnnotationLayerSchema = z.enum(["student", "ai"]);
export type AnnotationLayer = z.infer<typeof AnnotationLayerSchema>;

export const AnnotationColorSchema = z.enum(["yellow", "red", "blue", "green", "purple"]);
export type AnnotationColor = z.infer<typeof AnnotationColorSchema>;

export const AnnotationTagSchema = z.enum(["key", "confused", "exam", "formula", "note"]);
export type AnnotationTag = z.infer<typeof AnnotationTagSchema>;

/** Normalized rectangle in [0..1] page coordinates so desktop PDF.js & iPad PDFKit align cleanly. */
export const NormalizedRectSchema = z.object({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  w: z.number().min(0).max(1),
  h: z.number().min(0).max(1),
});
export type NormalizedRect = z.infer<typeof NormalizedRectSchema>;

const SAFE_INK_COLOR_RE =
  /^(?:#[0-9a-fA-F]{3,8}|rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\)|[a-zA-Z]{3,20})$/;

/** Normalized stroke polyline in [0..1] page coordinates for cross-platform ink rendering. */
export const InkStrokeSchema = z.object({
  color: z.string().min(1).max(32).regex(SAFE_INK_COLOR_RE, "Expected safe CSS color"),
  width: z.number().positive().max(0.05),
  /** Flattened or paired [x, y, pressure?] points in [0..1] page coordinates. */
  points: z
    .array(z.tuple([z.number().min(0).max(1), z.number().min(0).max(1)]))
    .min(1)
    .max(5000),
});
export type InkStroke = z.infer<typeof InkStrokeSchema>;

export const MaterialAnnotationSchema = z.object({
  id: AnnotationIdSchema,
  materialId: MaterialIdSchema,
  courseId: CourseIdSchema.optional(),
  pageNumber: z.number().int().min(1).max(100_000),
  pageId: NotebookPageIdSchema.optional(),
  /** Kept for restore but hidden from annotation feeds and exports. */
  pageHidden: z.boolean().optional(),
  kind: AnnotationKindSchema,
  layer: AnnotationLayerSchema.default("student"),
  color: AnnotationColorSchema.default("yellow"),
  tag: AnnotationTagSchema.default("key"),
  quote: z.string().max(4000).optional(),
  comment: z.string().max(8000).optional(),
  ocrText: z.string().max(4000).optional(),
  rects: z.array(NormalizedRectSchema).max(200).default([]),
  strokes: z.array(InkStrokeSchema).max(500).default([]),
  audioOffsetMs: z.number().int().min(0).optional(),
  linkedAssessmentId: AssessmentIdSchema.optional(),
  createdAt: z.string().datetime({ offset: true }),
  updatedAt: z.string().datetime({ offset: true }),
});
export type MaterialAnnotation = z.infer<typeof MaterialAnnotationSchema>;

export const AnnotationOpSchema = z.object({
  seq: z.number().int().min(1),
  opId: z.string().min(1),
  deviceId: z.string().min(1),
  materialId: MaterialIdSchema,
  annotationId: AnnotationIdSchema,
  opType: z.enum(["upsert", "delete"]),
  pageId: NotebookPageIdSchema.optional(),
  annotation: MaterialAnnotationSchema.optional(),
  createdAt: z.string().datetime({ offset: true }),
});
export type AnnotationOp = z.infer<typeof AnnotationOpSchema>;

// ── FSRS Flashcards ──────────────────────────────────────────────────────────

export const FlashcardStateSchema = z.enum(["new", "learning", "review", "relearning"]);
export type FlashcardState = z.infer<typeof FlashcardStateSchema>;

export const FsrsRatingSchema = z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]);
export type FsrsRating = z.infer<typeof FsrsRatingSchema>;

export const FlashcardSchema = z.object({
  id: FlashcardIdSchema,
  courseId: CourseIdSchema.optional(),
  materialId: MaterialIdSchema.optional(),
  pageNumber: z.number().int().min(1).optional(),
  pageId: NotebookPageIdSchema.optional(),
  pageHidden: z.boolean().optional(),
  annotationId: AnnotationIdSchema.optional(),
  front: z.string().min(1).max(2000),
  back: z.string().min(1).max(4000),
  tags: z.array(z.string().max(60)).max(30).default([]),
  state: FlashcardStateSchema.default("new"),
  dueAt: z.string().datetime({ offset: true }),
  stability: z.number().min(0).default(0),
  difficulty: z.number().min(1).max(10).default(5),
  reps: z.number().int().min(0).default(0),
  lapses: z.number().int().min(0).default(0),
  lastReviewedAt: z.string().datetime({ offset: true }).optional(),
  createdAt: z.string().datetime({ offset: true }),
});
export type Flashcard = z.infer<typeof FlashcardSchema>;

// ── Drag-and-Drop AI Composer Context Chips ──────────────────────────────────

/** A cropped picture of a lasso selection, so a vision model can read handwriting and diagrams. */
export const SELECTION_IMAGE_MAX_CHARS = 1_600_000;
export const SelectionImageSchema = z
  .string()
  .max(SELECTION_IMAGE_MAX_CHARS)
  .regex(
    /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/,
    "Expected a base64 image data URL",
  );

export const ChatContextItemSchema = z.object({
  /** "selection": an area the student circled on a page (slide text, their own ink, or both). */
  kind: z.enum([
    "material",
    "material_page",
    "annotation",
    "assessment",
    "course",
    "exam",
    "selection",
  ]),
  id: z.string().min(1),
  label: z.string().min(1).max(200),
  courseId: CourseIdSchema.optional(),
  courseCode: z.string().max(40).optional(),
  materialId: MaterialIdSchema.optional(),
  pageNumber: z.number().int().min(1).optional(),
  annotationId: AnnotationIdSchema.optional(),
  assessmentId: AssessmentIdSchema.optional(),
  examId: ExamIdSchema.optional(),
  excerpt: z.string().max(CONTEXT_EXCERPT_MAX_CHARS).optional(),
  /** Only on a "selection": sent to the model with the turn, never stored with the message. */
  image: SelectionImageSchema.optional(),
});
export type ChatContextItem = z.infer<typeof ChatContextItemSchema>;
