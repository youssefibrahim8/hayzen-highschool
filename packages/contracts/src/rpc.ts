import { OfflineInkReplaySchema, OfflineNotebookSnapshotSchema } from "./offline-notebook.js";
import { StudyRecordSchema } from "./study.js";
import { AnalyticsPreview } from "./telemetry.js";
import { z } from "zod";
import {
  AiProviderIdSchema,
  ReasoningEffortSchema,
  ChatEventSchema,
  ChatMessageSchema,
  ChatGptAuthStatusSchema,
  ChatThreadDetailSchema,
  ChatThreadSchema,
  ProviderConfigSchema,
  SaveProviderInputSchema,
} from "./ai.js";
import {
  ArchivedTermSchema,
  AssessmentIdSchema,
  AssessmentKindSchema,
  AssessmentSchema,
  AssessmentStateSchema,
  ChangeIdSchema,
  ChangeSchema,
  ClassroomStatusSchema,
  ConnectionProviderSchema,
  ConnectionSchema,
  CourseColorSchema,
  CourseGradingRulesSchema,
  CategoryIdSchema,
  CourseIdSchema,
  CourseSchema,
  DueAtSchema,
  MessageIdSchema,
  ReceiptSchema,
  SemesterOriginSchema,
  SemesterViewSchema,
  SourceIdSchema,
  SourceSchema,
  SyncProgressEventSchema,
  TaskIdSchema,
  TaskSchema,
  ThreadIdSchema,
  UniversityIdSchema,
  UniversityManifestSummarySchema,
} from "./domain.js";
import {
  AnnotationColorSchema,
  AnnotationIdSchema,
  AnnotationKindSchema,
  AnnotationLayerSchema,
  AnnotationOpSchema,
  AnnotationTagSchema,
  ChatContextItemSchema,
  CourseMaterialSchema,
  DeskPaneSchema,
  DeskViewSchema,
  FlashcardIdSchema,
  FlashcardSchema,
  FolderIdSchema,
  NoteFolderSchema,
  NotebookPageSchema,
  NotebookPageIdSchema,
  NotebookPageEditInputSchema,
  NotebookPaperSchema,
  FsrsRatingSchema,
  InkStrokeSchema,
  MaterialAnnotationSchema,
  MaterialIdSchema,
  MaterialPageSchema,
  MaterialSearchHitSchema,
  MaterialsMeaningSearchSchema,
  MaterialsSearchInputSchema,
  MAX_NOTEBOOK_PAGES,
  NormalizedRectSchema,
} from "./materials.js";
import {
  LectureAudioDetailsSchema,
  LectureAudioInfoSchema,
  LectureAudioSaveSchema,
} from "./lecture-audio.js";
import { AppSettingsPatchSchema, AppSettingsSchema, McpStatusSchema } from "./settings.js";
import { HayzenRpcError, PROTOCOL_VERSION, type RpcError, type RpcErrorCode } from "./protocol.js";

export { HayzenRpcError, PROTOCOL_VERSION, type RpcError, type RpcErrorCode };

// ── Typed RPC Errors (no untyped string throws across the wire) ──────────────

export const RpcErrorCodeSchema = z.enum([
  "NotFound",
  "Invalid",
  "Conflict",
  "Unauthorized",
  "Unavailable",
  "Internal",
]);

export const RpcErrorSchema = z.object({
  code: RpcErrorCodeSchema,
  message: z.string(),
  details: z.unknown().optional(),
});

// ── Method Definition Helper ─────────────────────────────────────────────────

export interface RpcMethodDef<
  Name extends string,
  Input extends z.ZodTypeAny,
  Output extends z.ZodTypeAny,
  Kind extends "unary" | "stream",
> {
  readonly name: Name;
  readonly input: Input;
  readonly output: Output;
  readonly kind: Kind;
}

export function defineMethod<
  Name extends string,
  Input extends z.ZodTypeAny,
  Output extends z.ZodTypeAny,
  Kind extends "unary" | "stream",
>(def: RpcMethodDef<Name, Input, Output, Kind>): RpcMethodDef<Name, Input, Output, Kind> {
  return def;
}

const EmptyInput = z.object({}).strict().default({});

// ── Single Exhaustive RPC Method Catalog ─────────────────────────────────────

export const RPC_METHODS = {
  // Session
  "server.hello": defineMethod({
    name: "server.hello",
    kind: "unary",
    input: EmptyInput,
    output: z.object({
      version: z.string(),
      protocolVersion: z.number().int(),
      origin: SemesterOriginSchema,
      capabilities: z.object({
        embeddedBrowser: z.boolean(),
        safeStorage: z.boolean(),
        mcp: z.boolean(),
      }),
    }),
  }),

  // Semester
  "semester.get": defineMethod({
    name: "semester.get",
    kind: "unary",
    input: EmptyInput,
    output: SemesterViewSchema,
  }),
  "terms.list": defineMethod({
    name: "terms.list",
    kind: "unary",
    input: EmptyInput,
    output: z.array(ArchivedTermSchema),
  }),
  "terms.read": defineMethod({
    name: "terms.read",
    kind: "unary",
    input: z.object({ termId: z.string().uuid() }),
    output: SemesterViewSchema,
  }),
  "terms.study": defineMethod({
    name: "terms.study",
    kind: "unary",
    input: z.object({ termId: z.string().uuid() }),
    output: z.object({
      materials: z.array(CourseMaterialSchema),
      flashcards: z.array(FlashcardSchema),
      folders: z.array(NoteFolderSchema),
    }),
  }),
  "terms.page": defineMethod({
    name: "terms.page",
    kind: "unary",
    input: z.object({
      termId: z.string().uuid(),
      materialId: MaterialIdSchema,
      pageNumber: z.number().int().min(1),
    }),
    output: z.object({ text: z.string(), annotations: z.array(MaterialAnnotationSchema) }),
  }),
  "semester.subscribe": defineMethod({
    name: "semester.subscribe",
    kind: "stream",
    input: EmptyInput,
    output: z.object({
      revision: z.number().int().min(0),
      origin: SemesterOriginSchema,
    }),
  }),

  // Courses & Assessments
  "course.update": defineMethod({
    name: "course.update",
    kind: "unary",
    input: z.object({
      id: CourseIdSchema,
      name: z.string().min(1).max(180).optional(),
      color: CourseColorSchema.optional(),
      instructor: z.string().max(120).optional(),
      grading: CourseGradingRulesSchema.optional(),
    }),
    output: CourseSchema,
  }),
  "assessment.update": defineMethod({
    name: "assessment.update",
    kind: "unary",
    input: z.object({
      id: AssessmentIdSchema,
      title: z.string().min(1).max(240).optional(),
      kind: AssessmentKindSchema.optional(),
      due: DueAtSchema.nullable().optional(),
      weight: z.number().min(0).max(100).nullable().optional(),
      score: z.number().min(0).max(150).nullable().optional(),
      state: AssessmentStateSchema.optional(),
      notes: z.string().max(4000).optional(),
      categoryId: CategoryIdSchema.optional(),
    }),
    output: AssessmentSchema,
  }),
  /** Only assessments the student added by hand; synced ones come back on the next sync. */
  "assessment.delete": defineMethod({
    name: "assessment.delete",
    kind: "unary",
    input: z.object({ id: AssessmentIdSchema }),
    output: z.object({ deleted: z.boolean() }),
  }),
  "assessment.create": defineMethod({
    name: "assessment.create",
    kind: "unary",
    input: z.object({
      courseId: CourseIdSchema,
      title: z.string().min(1).max(240),
      kind: AssessmentKindSchema,
      due: DueAtSchema.optional(),
      weight: z.number().min(0).max(100).nullable().default(null),
      notes: z.string().max(4000).optional(),
      categoryId: CategoryIdSchema.optional(),
    }),
    output: AssessmentSchema,
  }),

  // Tasks
  "task.create": defineMethod({
    name: "task.create",
    kind: "unary",
    input: z.object({
      title: z.string().min(1).max(240),
      courseId: CourseIdSchema.optional(),
      assessmentId: AssessmentIdSchema.optional(),
      due: DueAtSchema.optional(),
    }),
    output: TaskSchema,
  }),
  "task.toggle": defineMethod({
    name: "task.toggle",
    kind: "unary",
    input: z.object({
      id: TaskIdSchema,
      done: z.boolean().optional(),
    }),
    output: TaskSchema,
  }),
  "task.update": defineMethod({
    name: "task.update",
    kind: "unary",
    input: z.object({
      id: TaskIdSchema,
      title: z.string().min(1).max(240).optional(),
      /** null clears the course or due date. */
      courseId: CourseIdSchema.nullable().optional(),
      due: DueAtSchema.nullable().optional(),
    }),
    output: TaskSchema,
  }),
  "task.delete": defineMethod({
    name: "task.delete",
    kind: "unary",
    input: z.object({
      id: TaskIdSchema,
    }),
    output: z.object({ deleted: z.boolean() }),
  }),

  // Changes & Receipts (Transactional Approve / Dismiss / Undo)
  "change.approve": defineMethod({
    name: "change.approve",
    kind: "unary",
    input: z.object({ id: ChangeIdSchema }),
    output: z.object({ change: ChangeSchema, receipt: ReceiptSchema }),
  }),
  "change.dismiss": defineMethod({
    name: "change.dismiss",
    kind: "unary",
    input: z.object({ id: ChangeIdSchema }),
    output: z.object({ change: ChangeSchema, receipt: ReceiptSchema }),
  }),
  "change.undo": defineMethod({
    name: "change.undo",
    kind: "unary",
    input: z.object({ id: ChangeIdSchema }),
    output: z.object({ change: ChangeSchema, receipt: ReceiptSchema }),
  }),

  // Sources
  "source.get": defineMethod({
    name: "source.get",
    kind: "unary",
    input: z.object({ id: SourceIdSchema }),
    output: SourceSchema,
  }),

  // University Platform (Pluggable Multi-System Single-SSO)
  "university.list": defineMethod({
    name: "university.list",
    kind: "unary",
    input: EmptyInput,
    output: z.array(UniversityManifestSummarySchema),
  }),
  "university.syncAll": defineMethod({
    name: "university.syncAll",
    kind: "unary",
    input: z.object({
      universityId: UniversityIdSchema.optional(),
    }),
    output: z.object({
      connections: z.array(ConnectionSchema),
      coursesSynced: z.number().int().min(0),
      meetingsSynced: z.number().int().min(0),
      examsSynced: z.number().int().min(0),
      transcriptCoursesSynced: z.number().int().min(0),
      changesProposed: z.number().int().min(0),
    }),
  }),

  // Brightspace (Embedded Browser + Session Fetch)
  "brightspace.status": defineMethod({
    name: "brightspace.status",
    kind: "unary",
    input: EmptyInput,
    output: ConnectionSchema,
  }),
  "brightspace.connect": defineMethod({
    name: "brightspace.connect",
    kind: "unary",
    input: z.object({
      universityId: UniversityIdSchema.optional(),
      platform: ConnectionProviderSchema.optional(),
    }),
    output: ConnectionSchema,
  }),
  "brightspace.syncNow": defineMethod({
    name: "brightspace.syncNow",
    kind: "unary",
    input: z.object({
      universityId: UniversityIdSchema.optional(),
    }),
    output: z.object({
      connection: ConnectionSchema,
      coursesSynced: z.number().int().min(0),
      changesProposed: z.number().int().min(0),
    }),
  }),
  "brightspace.disconnect": defineMethod({
    name: "brightspace.disconnect",
    kind: "unary",
    input: EmptyInput,
    output: ConnectionSchema,
  }),

  // Google Classroom (official API, system-browser OAuth; works next to any school's LMS)
  "classroom.status": defineMethod({
    name: "classroom.status",
    kind: "unary",
    input: EmptyInput,
    output: ClassroomStatusSchema,
  }),
  "classroom.connect": defineMethod({
    name: "classroom.connect",
    kind: "unary",
    input: EmptyInput,
    output: ClassroomStatusSchema,
  }),
  "classroom.cancelConnect": defineMethod({
    name: "classroom.cancelConnect",
    kind: "unary",
    input: EmptyInput,
    output: ClassroomStatusSchema,
  }),
  "classroom.syncNow": defineMethod({
    name: "classroom.syncNow",
    kind: "unary",
    input: EmptyInput,
    output: z.object({
      connection: ConnectionSchema,
      coursesSynced: z.number().int().min(0),
      changesProposed: z.number().int().min(0),
    }),
  }),
  "classroom.disconnect": defineMethod({
    name: "classroom.disconnect",
    kind: "unary",
    input: EmptyInput,
    output: ClassroomStatusSchema,
  }),
  "sync.progress": defineMethod({
    name: "sync.progress",
    kind: "stream",
    input: EmptyInput,
    output: SyncProgressEventSchema,
  }),

  // Demo Semester (Isolated demo.db vs hayzen.db)
  "demo.load": defineMethod({
    name: "demo.load",
    kind: "unary",
    input: EmptyInput,
    output: SemesterViewSchema,
  }),
  "demo.clear": defineMethod({
    name: "demo.clear",
    kind: "unary",
    input: EmptyInput,
    output: SemesterViewSchema,
  }),

  // AI Providers & ChatGPT One-Click OAuth
  "ai.providers.list": defineMethod({
    name: "ai.providers.list",
    kind: "unary",
    input: EmptyInput,
    output: z.array(ProviderConfigSchema),
  }),
  "ai.provider.save": defineMethod({
    name: "ai.provider.save",
    kind: "unary",
    input: SaveProviderInputSchema,
    output: ProviderConfigSchema,
  }),
  "ai.provider.test": defineMethod({
    name: "ai.provider.test",
    kind: "unary",
    input: z.object({ id: AiProviderIdSchema }),
    output: z.object({
      ok: z.boolean(),
      message: z.string(),
      models: z.array(z.string()).optional(),
      modelNames: z.record(z.string(), z.string()).optional(),
    }),
  }),
  "ai.provider.remove": defineMethod({
    name: "ai.provider.remove",
    kind: "unary",
    input: z.object({ id: AiProviderIdSchema }),
    output: ProviderConfigSchema,
  }),
  "ai.chatgpt.status": defineMethod({
    name: "ai.chatgpt.status",
    kind: "unary",
    input: EmptyInput,
    output: ChatGptAuthStatusSchema,
  }),
  "ai.chatgpt.signIn": defineMethod({
    name: "ai.chatgpt.signIn",
    kind: "unary",
    input: EmptyInput,
    output: ChatGptAuthStatusSchema,
  }),
  "ai.chatgpt.signOut": defineMethod({
    name: "ai.chatgpt.signOut",
    kind: "unary",
    input: EmptyInput,
    output: ChatGptAuthStatusSchema,
  }),

  // Chat ("Ask Hayzen")
  "chat.threads.list": defineMethod({
    name: "chat.threads.list",
    kind: "unary",
    input: EmptyInput,
    output: z.array(ChatThreadSchema),
  }),
  "study.record": defineMethod({
    name: "study.record",
    kind: "unary",
    input: StudyRecordSchema,
    output: ChatMessageSchema,
  }),
  "chat.thread.get": defineMethod({
    name: "chat.thread.get",
    kind: "unary",
    input: z.object({ threadId: ThreadIdSchema }),
    output: ChatThreadDetailSchema,
  }),
  "chat.send": defineMethod({
    name: "chat.send",
    kind: "stream",
    input: z.object({
      threadId: ThreadIdSchema.optional(),
      prompt: z.string().min(1).max(16000),
      providerId: AiProviderIdSchema.optional(),
      model: z.string().min(1).max(160).optional(),
      effort: ReasoningEffortSchema.optional(),
      contextItems: z.array(ChatContextItemSchema).max(12).optional(),
      /**
       * Regenerate / edit: this user message and everything after it are removed from the
       * thread before `prompt` is sent in its place. Requires `threadId`.
       */
      replaceFromMessageId: MessageIdSchema.optional(),
    }),
    output: ChatEventSchema,
  }),
  "chat.cancel": defineMethod({
    name: "chat.cancel",
    kind: "unary",
    input: z.object({ threadId: ThreadIdSchema }),
    output: z.object({ cancelled: z.boolean() }),
  }),
  "chat.thread.rename": defineMethod({
    name: "chat.thread.rename",
    kind: "unary",
    input: z.object({ threadId: ThreadIdSchema, title: z.string().trim().min(1).max(80) }),
    output: ChatThreadSchema,
  }),
  "chat.thread.pin": defineMethod({
    name: "chat.thread.pin",
    kind: "unary",
    input: z.object({ threadId: ThreadIdSchema, pinned: z.boolean() }),
    output: ChatThreadSchema,
  }),
  "chat.thread.delete": defineMethod({
    name: "chat.thread.delete",
    kind: "unary",
    input: z.object({ threadId: ThreadIdSchema }),
    output: z.object({ deleted: z.boolean() }),
  }),

  // Settings & Data Management
  "analytics.preview": defineMethod({
    name: "analytics.preview",
    kind: "unary",
    input: z.object({}),
    output: AnalyticsPreview,
  }),
  "settings.get": defineMethod({
    name: "settings.get",
    kind: "unary",
    input: EmptyInput,
    output: AppSettingsSchema,
  }),
  "settings.update": defineMethod({
    name: "settings.update",
    kind: "unary",
    input: AppSettingsPatchSchema,
    output: AppSettingsSchema,
  }),
  "data.export": defineMethod({
    name: "data.export",
    kind: "unary",
    input: EmptyInput,
    output: z.object({
      exportedAt: z.string().datetime({ offset: true }),
      semester: SemesterViewSchema,
      settings: AppSettingsSchema,
    }),
  }),
  "data.wipeAll": defineMethod({
    name: "data.wipeAll",
    kind: "unary",
    input: z.object({ confirm: z.literal("DELETE_MY_DATA") }),
    output: z.object({ wiped: z.boolean() }),
  }),

  // Calendar export & desktop notifications
  "calendar.exportIcs": defineMethod({
    name: "calendar.exportIcs",
    kind: "unary",
    input: EmptyInput,
    /** RFC 5545 text; stable UIDs, so importing it again updates the same events. */
    output: z.object({
      filename: z.string().min(1).max(120),
      ics: z.string(),
      eventCount: z.number().int().min(0),
    }),
  }),
  "notifications.test": defineMethod({
    name: "notifications.test",
    kind: "unary",
    input: EmptyInput,
    /** `shown: false` when no desktop notifier is attached (browser preview) or the OS has none. */
    output: z.object({ shown: z.boolean() }),
  }),

  // Local MCP Server
  "mcp.status": defineMethod({
    name: "mcp.status",
    kind: "unary",
    input: EmptyInput,
    output: McpStatusSchema,
  }),
  "mcp.setEnabled": defineMethod({
    name: "mcp.setEnabled",
    kind: "unary",
    input: z.object({ enabled: z.boolean() }),
    output: McpStatusSchema,
  }),
  "mcp.revealConfig": defineMethod({
    name: "mcp.revealConfig",
    kind: "unary",
    input: EmptyInput,
    output: z.object({
      endpointUrl: z.string(),
      token: z.string(),
      claudeDesktopConfig: z.string(),
    }),
  }),

  // Course Materials, Live Annotations & Flashcards
  "materials.list": defineMethod({
    name: "materials.list",
    kind: "unary",
    input: z.object({ courseId: CourseIdSchema.optional() }).default({}),
    output: z.array(CourseMaterialSchema),
  }),
  "materials.get": defineMethod({
    name: "materials.get",
    kind: "unary",
    input: z.object({ id: MaterialIdSchema }),
    output: CourseMaterialSchema,
  }),
  "materials.import": defineMethod({
    name: "materials.import",
    kind: "unary",
    input: z.object({
      courseId: CourseIdSchema.optional(),
      title: z.string().min(1).max(300).optional(),
      fileName: z
        .string()
        .min(1)
        .max(300)
        .refine(
          (v) => !/[\\/\p{Cc}]/u.test(v) && !v.includes(".."),
          "fileName must not contain path separators, '..', or control characters",
        ),
      mimeType: z.string().min(1).max(160),
      modulePath: z.string().max(300).optional(),
      /** Base64 encoded binary content (PDF, image, etc.) or UTF-8 text when isBase64 is false. */
      content: z
        .string()
        .min(1)
        .max(30 * 1024 * 1024),
      isBase64: z.boolean().default(true),
    }),
    output: CourseMaterialSchema,
  }),
  "materials.download": defineMethod({
    name: "materials.download",
    kind: "unary",
    input: z.object({ id: MaterialIdSchema }),
    output: CourseMaterialSchema,
  }),
  "materials.readPages": defineMethod({
    name: "materials.readPages",
    kind: "unary",
    input: z
      .object({
        materialId: MaterialIdSchema,
        startPage: z.number().int().min(1).max(100_000).default(1),
        endPage: z.number().int().min(1).max(100_000).optional(),
      })
      .refine((v) => v.endPage === undefined || v.endPage >= v.startPage, {
        message: "endPage must be greater than or equal to startPage",
      }),
    output: z.array(MaterialPageSchema),
  }),
  "materials.search": defineMethod({
    name: "materials.search",
    kind: "unary",
    input: MaterialsSearchInputSchema,
    output: z.array(MaterialSearchHitSchema),
  }),
  "materials.searchByMeaning": defineMethod({
    name: "materials.searchByMeaning",
    kind: "unary",
    input: MaterialsSearchInputSchema,
    output: MaterialsMeaningSearchSchema,
  }),
  "materials.delete": defineMethod({
    name: "materials.delete",
    kind: "unary",
    input: z.object({ id: MaterialIdSchema }),
    output: z.object({ deleted: z.boolean() }),
  }),

  // Private recordings are intentionally separate from the material/companion/AI APIs.
  "lectureAudio.status": defineMethod({
    name: "lectureAudio.status",
    kind: "unary",
    input: z.object({ materialId: MaterialIdSchema }),
    output: z.object({ generation: z.uuid(), clip: LectureAudioInfoSchema.nullable() }),
  }),
  "lectureAudio.save": defineMethod({
    name: "lectureAudio.save",
    kind: "unary",
    input: LectureAudioSaveSchema,
    output: LectureAudioInfoSchema,
  }),
  "lectureAudio.playback": defineMethod({
    name: "lectureAudio.playback",
    kind: "unary",
    input: z.object({ materialId: MaterialIdSchema, id: z.uuid() }),
    output: LectureAudioDetailsSchema,
  }),
  "lectureAudio.delete": defineMethod({
    name: "lectureAudio.delete",
    kind: "unary",
    input: z.object({ materialId: MaterialIdSchema, id: z.uuid() }),
    output: z.object({ deleted: z.boolean() }),
  }),

  // Handwritten notebooks and the folders that hold them
  "notebooks.create": defineMethod({
    name: "notebooks.create",
    kind: "unary",
    input: z.object({
      title: z.string().trim().min(1).max(300),
      courseId: CourseIdSchema.optional(),
      folderId: FolderIdSchema.optional(),
      paper: NotebookPaperSchema.default("lined"),
    }),
    output: CourseMaterialSchema,
  }),
  "notebooks.update": defineMethod({
    name: "notebooks.update",
    kind: "unary",
    input: z.object({
      id: MaterialIdSchema,
      title: z.string().trim().min(1).max(300).optional(),
      /** null takes the notebook out of its class or folder. */
      courseId: CourseIdSchema.nullable().optional(),
      folderId: FolderIdSchema.nullable().optional(),
      /** Pages can be added or restyled, never removed, so ink stays on its page. */
      pages: z.array(NotebookPageSchema).min(1).max(MAX_NOTEBOOK_PAGES).optional(),
    }),
    output: CourseMaterialSchema,
  }),
  "notebooks.offlineBinding": defineMethod({
    name: "notebooks.offlineBinding",
    kind: "unary",
    input: EmptyInput,
    output: z.object({ binding: z.string().regex(/^[0-9a-f]{64}$/) }),
  }),
  "notebooks.offlineSnapshot": defineMethod({
    name: "notebooks.offlineSnapshot",
    kind: "unary",
    input: z.object({ id: MaterialIdSchema }),
    output: z.object({
      notebook: OfflineNotebookSnapshotSchema,
      binding: z.string().regex(/^[0-9a-f]{64}$/),
    }),
  }),
  "notebooks.replayOfflineInk": defineMethod({
    name: "notebooks.replayOfflineInk",
    kind: "unary",
    input: OfflineInkReplaySchema.extend({ binding: z.string().regex(/^[0-9a-f]{64}$/) }),
    output: z.object({ result: z.enum(["applied", "already_applied"]) }),
  }),
  "notebooks.pages.edit": defineMethod({
    name: "notebooks.pages.edit",
    kind: "unary",
    input: NotebookPageEditInputSchema,
    output: CourseMaterialSchema,
  }),
  "notebooks.pages.snapshot": defineMethod({
    name: "notebooks.pages.snapshot",
    kind: "unary",
    input: z.object({ id: MaterialIdSchema, expectedRevision: z.number().int().nonnegative() }),
    output: z.object({
      material: CourseMaterialSchema,
      annotations: z.array(MaterialAnnotationSchema),
    }),
  }),
  "notebooks.delete": defineMethod({
    name: "notebooks.delete",
    kind: "unary",
    input: z.object({ id: MaterialIdSchema }),
    output: z.object({ deleted: z.boolean() }),
  }),
  "folders.list": defineMethod({
    name: "folders.list",
    kind: "unary",
    input: EmptyInput,
    output: z.array(NoteFolderSchema),
  }),
  "folders.save": defineMethod({
    name: "folders.save",
    kind: "unary",
    input: z.object({
      /** Omit to create a folder. */
      id: FolderIdSchema.optional(),
      name: z.string().trim().min(1).max(120),
      courseId: CourseIdSchema.optional(),
    }),
    output: NoteFolderSchema,
  }),
  "folders.delete": defineMethod({
    name: "folders.delete",
    kind: "unary",
    input: z.object({ id: FolderIdSchema }),
    output: z.object({ deleted: z.boolean() }),
  }),
  // Desk link: each screen says what it has open; the others follow along live.
  "desk.update": defineMethod({
    name: "desk.update",
    kind: "unary",
    input: z.object({ panes: z.array(DeskPaneSchema).min(1).max(2) }),
    output: DeskViewSchema,
  }),
  "desk.subscribe": defineMethod({
    name: "desk.subscribe",
    kind: "stream",
    input: EmptyInput,
    /** Every other screen's current view on subscribe, then each change. */
    output: DeskViewSchema,
  }),
  "annotations.list": defineMethod({
    name: "annotations.list",
    kind: "unary",
    input: z
      .object({
        materialId: MaterialIdSchema.optional(),
        courseId: CourseIdSchema.optional(),
        tag: AnnotationTagSchema.optional(),
        layer: AnnotationLayerSchema.optional(),
      })
      .default({}),
    output: z.array(MaterialAnnotationSchema),
  }),
  "annotations.upsert": defineMethod({
    name: "annotations.upsert",
    kind: "unary",
    input: z.object({
      id: AnnotationIdSchema.optional(),
      materialId: MaterialIdSchema,
      courseId: CourseIdSchema.optional(),
      pageId: NotebookPageIdSchema.optional(),
      pageNumber: z.number().int().min(1).max(100_000),
      kind: AnnotationKindSchema,
      layer: AnnotationLayerSchema.optional(),
      color: AnnotationColorSchema.optional(),
      tag: AnnotationTagSchema.optional(),
      quote: z.string().max(4000).optional(),
      comment: z.string().max(8000).optional(),
      ocrText: z.string().max(4000).optional(),
      rects: z.array(NormalizedRectSchema).max(200).optional(),
      strokes: z.array(InkStrokeSchema).max(500).optional(),
      audioOffsetMs: z.number().int().min(0).optional(),
      linkedAssessmentId: AssessmentIdSchema.optional(),
      deviceId: z.string().max(80).optional(),
    }),
    output: z.object({ annotation: MaterialAnnotationSchema, op: AnnotationOpSchema }),
  }),
  "annotations.delete": defineMethod({
    name: "annotations.delete",
    kind: "unary",
    input: z.object({
      id: AnnotationIdSchema,
      deviceId: z.string().max(80).optional(),
    }),
    output: z.object({ deleted: z.boolean(), op: AnnotationOpSchema.optional() }),
  }),
  "annotations.subscribe": defineMethod({
    name: "annotations.subscribe",
    kind: "stream",
    input: z
      .object({
        materialId: MaterialIdSchema.optional(),
        sinceSeq: z.number().int().min(0).optional(),
      })
      .default({}),
    output: AnnotationOpSchema,
  }),
  "flashcards.list": defineMethod({
    name: "flashcards.list",
    kind: "unary",
    input: z
      .object({
        courseId: CourseIdSchema.optional(),
        materialId: MaterialIdSchema.optional(),
        dueOnly: z.boolean().optional(),
      })
      .default({}),
    output: z.array(FlashcardSchema),
  }),
  "flashcards.create": defineMethod({
    name: "flashcards.create",
    kind: "unary",
    input: z.object({
      cards: z
        .array(
          z.object({
            courseId: CourseIdSchema.optional(),
            materialId: MaterialIdSchema.optional(),
            pageNumber: z.number().int().min(1).optional(),
            annotationId: AnnotationIdSchema.optional(),
            front: z.string().min(1).max(2000),
            back: z.string().min(1).max(4000),
            tags: z.array(z.string().max(60)).max(30).optional(),
          }),
        )
        .min(1)
        .max(40),
    }),
    output: z.array(FlashcardSchema),
  }),
  "flashcards.review": defineMethod({
    name: "flashcards.review",
    kind: "unary",
    input: z.object({
      id: FlashcardIdSchema,
      rating: FsrsRatingSchema,
    }),
    output: FlashcardSchema,
  }),
  "flashcards.delete": defineMethod({
    name: "flashcards.delete",
    kind: "unary",
    input: z.object({ id: FlashcardIdSchema }),
    output: z.object({ deleted: z.boolean() }),
  }),
} as const;

export type RpcMethodName = keyof typeof RPC_METHODS;

export type RpcInput<M extends RpcMethodName> = z.input<(typeof RPC_METHODS)[M]["input"]>;
export type RpcParsedInput<M extends RpcMethodName> = z.output<(typeof RPC_METHODS)[M]["input"]>;
export type RpcOutput<M extends RpcMethodName> = z.output<(typeof RPC_METHODS)[M]["output"]>;
export type RpcKind<M extends RpcMethodName> = (typeof RPC_METHODS)[M]["kind"];

// ── Wire Envelope (Loopback WebSocket) ───────────────────────────────────────

export const RpcClientFrameSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("request"),
    id: z.string().min(1).max(128),
    method: z.string().min(1).max(128),
    params: z.unknown().optional(),
  }),
  z.object({
    type: z.literal("cancel"),
    id: z.string().min(1).max(128),
  }),
]);
export type RpcClientFrame = z.infer<typeof RpcClientFrameSchema>;

export const RpcServerFrameSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("response"),
    id: z.string().min(1),
    ok: z.literal(true),
    result: z.unknown(),
  }),
  z.object({
    type: z.literal("response"),
    id: z.string().min(1),
    ok: z.literal(false),
    error: RpcErrorSchema,
  }),
  z.object({
    type: z.literal("event"),
    id: z.string().min(1),
    event: z.unknown(),
  }),
  z.object({
    type: z.literal("stream-end"),
    id: z.string().min(1),
  }),
]);
export type RpcServerFrame = z.infer<typeof RpcServerFrameSchema>;

// ── Electron Preload Bridge Contract ─────────────────────────────────────────

export interface HayzenDesktopBootstrap {
  readonly wsUrl: string;
  readonly token: string;
  readonly protocolVersion: number;
  readonly platform: string;
}

// Desktop auto-update state, modelled on t3code packages/contracts/src/ipc.ts (MIT).

/** `stable` follows the GitHub release marked Latest; `nightly` follows prerelease builds of main. */
export type DesktopUpdateChannel = "stable" | "nightly";

export type DesktopUpdateStatus =
  | "disabled"
  | "idle"
  | "checking"
  | "up-to-date"
  | "available"
  | "downloading"
  | "downloaded"
  | "error";

export interface DesktopUpdateState {
  readonly enabled: boolean;
  readonly status: DesktopUpdateStatus;
  readonly channel: DesktopUpdateChannel;
  readonly currentVersion: string;
  readonly availableVersion: string | null;
  readonly downloadedVersion: string | null;
  readonly downloadPercent: number | null;
  readonly checkedAt: string | null;
  /** Why updates are off, or what went wrong; never contains URLs or credentials. */
  readonly message: string | null;
  readonly errorContext: "check" | "download" | "install" | null;
  readonly canRetry: boolean;
  /**
   * True when this build can't replace itself (an unsigned macOS build): the app still checks,
   * but "update" opens the release page instead of installing in place.
   */
  readonly manualInstall: boolean;
  /** GitHub release page for the offered version, for release notes and manual installs. */
  readonly releaseUrl: string | null;
}

export interface DesktopUpdateActionResult {
  readonly accepted: boolean;
  readonly state: DesktopUpdateState;
}

export interface HayzenDesktopBridge {
  readonly browser?: (
    command: import("./browser.js").BrowserCommand,
  ) => Promise<import("./browser.js").BrowserState | undefined>;
  readonly onBrowser?: (
    listener: (state: import("./browser.js").BrowserState) => void,
  ) => () => void;
  readonly bootstrap: () => Promise<HayzenDesktopBootstrap>;
  readonly openBrightspace: (universityId?: string) => Promise<void>;
  readonly openExternal: (url: string) => Promise<void>;
  readonly showDataFolder: () => Promise<void>;
  readonly getMemoryUsage: () => Promise<{ rssMb: number; heapUsedMb: number }>;
  /** Recolours the native window controls drawn over the renderer's title bar. */
  readonly setTitleBarTheme?: (dark: boolean) => Promise<void>;
  // Optional so a renderer served to an older desktop build degrades to "no updater".
  readonly getUpdateState?: () => Promise<DesktopUpdateState>;
  readonly checkForUpdate?: () => Promise<DesktopUpdateActionResult>;
  readonly downloadUpdate?: () => Promise<DesktopUpdateActionResult>;
  /** Quits, installs the downloaded update, and relaunches. */
  readonly installUpdate?: () => Promise<DesktopUpdateActionResult>;
  readonly setUpdateChannel?: (channel: DesktopUpdateChannel) => Promise<DesktopUpdateState>;
  /** Returns an unsubscribe function. */
  readonly onUpdateState?: (listener: (state: DesktopUpdateState) => void) => () => void;
  /**
   * A clicked desktop notification asks the renderer to open an in-app route (already checked
   * against `NOTIFICATION_ROUTE_PATTERN`). Returns an unsubscribe function.
   */
  readonly onNavigate?: (listener: (route: string) => void) => () => void;
}
