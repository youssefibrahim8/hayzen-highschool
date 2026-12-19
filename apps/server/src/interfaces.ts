import type {
  AiProviderId,
  ReasoningEffort,
  Announcement,
  AnnotationColor,
  AnnotationId,
  AnnotationKind,
  AnnotationLayer,
  AnnotationOp,
  AnnotationTag,
  AppSettings,
  AppSettingsPatch,
  Assessment,
  AssessmentId,
  AssessmentKind,
  AssessmentState,
  Change,
  ChangeField,
  ChangeId,
  ChatContextItem,
  ChatEvent,
  ChatGptAuthStatus,
  ChatMessage,
  ChatThread,
  ChatThreadDetail,
  Connection,
  ConnectionProvider,
  Course,
  CourseColor,
  CourseGradingRules,
  CategoryId,
  CourseId,
  CourseMaterial,
  DegreeAuditSummary,
  DueAt,
  ExamEvent,
  Flashcard,
  FlashcardId,
  FolderId,
  FsrsRating,
  InkStroke,
  MaterialAnnotation,
  MaterialId,
  MaterialPage,
  MessageId,
  MaterialSearchHit,
  MaterialsSearchInput,
  NoteFolder,
  NotebookPageEditInput,
  NotebookPageId,
  NormalizedRect,
  ProviderConfig,
  RpcInput,
  RpcOutput,
  Receipt,
  SaveProviderInput,
  SemesterOrigin,
  SemesterView,
  Source,
  SourceId,
  StudentHold,
  StudentProfile,
  Task,
  TaskId,
  ThreadId,
  TranscriptCourse,
  UniversityId,
  ClassMeeting,
} from "@hayzen/contracts";
import type { SearchPage } from "./materials/search-ranking.js";

/**
 * OS-encrypted secret storage injected by Desktop (Electron safeStorage) or a clearly-labelled
 * local dev fallback in standalone server mode. Raw secrets never cross into the renderer or LLM.
 */
export interface SecretStore {
  readonly isEncrypted: boolean;
  readonly get: (key: string) => Promise<string | null>;
  readonly set: (key: string, value: string) => Promise<void>;
  readonly delete: (key: string) => Promise<void>;
}

/**
 * Electron-provided persistent browser bridge. Keeps @hayzen/server 100% free of Electron imports
 * while allowing zero-extra-renderer background Brightspace sync via partition session.fetch().
 */
export interface BrightspaceFetchResult {
  readonly status: number;
  readonly data: unknown;
  readonly isJson: boolean;
  readonly redirectedToSso: boolean;
  /** Optional Canvas pagination and throttling headers; no cookies or other headers cross this bridge. */
  readonly link?: string;
  readonly retryAfter?: string;
  readonly rateLimitRemaining?: string;
}

export interface PortalFetchOptions {
  readonly entryUrl: string;
  readonly expectedOrigin: string;
  readonly path: string;
  readonly method?: "GET" | "POST" | undefined;
  readonly body?: string | undefined;
  /** Clears only cookies on `expectedOrigin` before loading `entryUrl` so SSO IdP cookies survive. */
  readonly clearOriginCookiesBeforeEntry?: boolean | undefined;
}

export interface PortalFetchResult {
  readonly status: number;
  readonly html: string;
  readonly finalUrl: string;
  readonly redirectedToSso: boolean;
}

export interface BrightspaceBridge {
  readonly openSignInWindow: (
    universityId: UniversityId,
    platform?: ConnectionProvider,
  ) => Promise<void>;
  readonly checkSession: (universityId: UniversityId) => Promise<boolean>;
  /** Fast, zero-window cookie-jar check so the app never displays fake green Connected badges after restart. */
  readonly hasSessionCookies?: (universityId: UniversityId) => Promise<boolean>;
  readonly beginSync?: (universityId: UniversityId) => Promise<void>;
  readonly endSync?: () => Promise<void>;
  readonly fetchJson: (
    universityId: UniversityId,
    apiPath: string,
    signal?: AbortSignal,
  ) => Promise<BrightspaceFetchResult>;
  readonly fetchPortalPage?: (
    universityId: UniversityId,
    opts: PortalFetchOptions,
    signal?: AbortSignal,
  ) => Promise<PortalFetchResult>;
  readonly fetchBinary?: (
    universityId: UniversityId,
    apiPath: string,
    signal?: AbortSignal,
  ) => Promise<{
    readonly status: number;
    readonly bytes: Buffer;
    readonly contentType: string;
    readonly redirectedToSso: boolean;
  }>;
  readonly clearSession: (universityId: UniversityId) => Promise<void>;
}

export interface ProposeChangeInput {
  readonly courseId?: CourseId | undefined;
  readonly entityType: Change["entityType"];
  readonly entityId: string;
  readonly entityTitle: string;
  readonly field: ChangeField;
  readonly oldValue: unknown;
  readonly newValue: unknown;
  readonly oldDisplay: string;
  readonly newDisplay: string;
  readonly reason: string;
  readonly proposedBy: Change["proposedBy"];
  readonly sourceIds: ReadonlyArray<SourceId>;
}

export interface SemesterStore {
  readonly getOrigin: () => Promise<SemesterOrigin>;
  readonly getSemester: () => Promise<SemesterView>;
  readonly listArchivedTerms: () => Promise<RpcOutput<"terms.list">>;
  readonly getArchivedSemester: (id: string) => Promise<SemesterView>;
  readonly getArchivedStudy: (id: string) => Promise<RpcOutput<"terms.study">>;
  readonly getArchivedPage: (input: {
    termId: string;
    materialId: MaterialId;
    pageNumber: number;
  }) => Promise<RpcOutput<"terms.page">>;
  readonly archivedBlobReference: (hash: string) => Promise<CourseMaterial | null>;
  readonly subscribe: (
    listener: (event: { revision: number; origin: SemesterOrigin }) => void,
  ) => () => void;

  // Courses & Assessments
  readonly updateCourse: (input: {
    id: CourseId;
    name?: string | undefined;
    color?: CourseColor | undefined;
    instructor?: string | undefined;
    grading?: CourseGradingRules | undefined;
  }) => Promise<Course>;
  readonly createAssessment: (input: {
    courseId: CourseId;
    title: string;
    kind: AssessmentKind;
    due?: DueAt | undefined;
    weight: number | null;
    notes?: string | undefined;
    categoryId?: CategoryId | undefined;
  }) => Promise<Assessment>;
  readonly updateAssessment: (input: {
    id: AssessmentId;
    title?: string | undefined;
    kind?: AssessmentKind | undefined;
    due?: DueAt | null | undefined;
    weight?: number | null | undefined;
    score?: number | null | undefined;
    state?: AssessmentState | undefined;
    notes?: string | undefined;
    categoryId?: CategoryId | undefined;
  }) => Promise<Assessment>;
  readonly deleteAssessment: (id: AssessmentId) => Promise<boolean>;

  // Tasks
  readonly createTask: (input: {
    title: string;
    courseId?: CourseId | undefined;
    assessmentId?: AssessmentId | undefined;
    due?: DueAt | undefined;
  }) => Promise<Task>;
  readonly toggleTask: (id: TaskId, done?: boolean) => Promise<Task>;
  readonly updateTask: (input: {
    id: TaskId;
    title?: string | undefined;
    courseId?: CourseId | null | undefined;
    due?: DueAt | null | undefined;
  }) => Promise<Task>;
  readonly deleteTask: (id: TaskId) => Promise<boolean>;

  // Sources
  readonly getSource: (id: SourceId) => Promise<Source | null>;
  readonly upsertSources: (sources: ReadonlyArray<Source>) => Promise<void>;

  // Changes & Transactional Receipts
  readonly proposeChange: (input: ProposeChangeInput) => Promise<Change>;
  readonly approveChange: (id: ChangeId) => Promise<{ change: Change; receipt: Receipt }>;
  readonly dismissChange: (id: ChangeId) => Promise<{ change: Change; receipt: Receipt }>;
  readonly undoChange: (id: ChangeId) => Promise<{ change: Change; receipt: Receipt }>;

  // Sync persistence
  readonly getConnection: () => Promise<Connection>;
  readonly saveConnection: (connection: Connection) => Promise<Connection>;
  /** Writes one LMS's synced courses. `idPrefix` "gc" stores Google Classroom rows next to Brightspace ("bs") ones. */
  readonly applyBrightspaceSync: (payload: {
    universityId: UniversityId;
    idPrefix?: "bs" | "gc" | undefined;
    lmsDriver?: "canvas_lms" | "moodle_lms";
    courses: ReadonlyArray<Course>;
    assessments: ReadonlyArray<Assessment>;
    announcements?: ReadonlyArray<Announcement> | undefined;
    sources: ReadonlyArray<Source>;
    materials?: ReadonlyArray<CourseMaterial> | undefined;
    proposedChanges: ReadonlyArray<ProposeChangeInput>;
    /** Synced items folded into another one that is the same work; the store removes them. */
    retiredAssessments?:
      | ReadonlyArray<{ readonly id: AssessmentId; readonly into: AssessmentId }>
      | undefined;
    syncedAt: string;
  }) => Promise<{ coursesSynced: number; changesProposed: number }>;
  readonly applySisSync: (payload: {
    universityId: UniversityId;
    meetings: ReadonlyArray<ClassMeeting>;
    exams: ReadonlyArray<ExamEvent>;
    transcript: ReadonlyArray<TranscriptCourse>;
    holds: ReadonlyArray<StudentHold>;
    /** When false, preserves existing holds (e.g. holds fetch failed or expired mid-sync). Defaults to true. */
    holdsSynced?: boolean | undefined;
    profile?: StudentProfile | undefined;
    sources: ReadonlyArray<Source>;
    termLabel?: string | undefined;
    syncedAt: string;
  }) => Promise<{ meetingsSynced: number; examsSynced: number; transcriptCoursesSynced: number }>;
  readonly applyAuditSync: (payload: {
    universityId: UniversityId;
    degreeAudit: DegreeAuditSummary;
    sources: ReadonlyArray<Source>;
    syncedAt: string;
  }) => Promise<void>;

  // Demo isolation (demo.db vs hayzen.db)
  readonly loadDemo: () => Promise<SemesterView>;
  readonly clearDemo: () => Promise<SemesterView>;

  // Settings & Data Management
  readonly getSettings: () => Promise<AppSettings>;
  readonly updateSettings: (patch: AppSettingsPatch) => Promise<AppSettings>;
  readonly wipeAll: () => Promise<void>;

  // AI Provider metadata (non-secret config only)
  readonly getProviderMeta: (id: AiProviderId) => Promise<{
    enabled: boolean;
    isDefault: boolean;
    model: string;
    baseUrl?: string;
    accountEmail?: string;
  } | null>;
  readonly saveProviderMeta: (
    id: AiProviderId,
    meta: {
      enabled: boolean;
      isDefault: boolean;
      model: string;
      baseUrl?: string | undefined;
      accountEmail?: string | undefined;
    },
  ) => Promise<void>;
  readonly listProviderMeta: () => Promise<
    ReadonlyArray<{
      id: AiProviderId;
      enabled: boolean;
      isDefault: boolean;
      model: string;
      baseUrl?: string;
      accountEmail?: string;
    }>
  >;

  // Chat Threads & Messages
  readonly listThreads: () => Promise<ReadonlyArray<ChatThread>>;
  readonly getThread: (threadId: ThreadId) => Promise<ChatThreadDetail | null>;
  readonly createThread: (title: string) => Promise<ChatThread>;
  readonly renameThread: (threadId: ThreadId, title: string) => Promise<ChatThread>;
  readonly setThreadPinned: (threadId: ThreadId, pinned: boolean) => Promise<ChatThread>;
  readonly deleteThread: (threadId: ThreadId) => Promise<boolean>;
  readonly recordStudy: (input: import("@hayzen/contracts").StudyRecord) => Promise<ChatMessage>;
  readonly appendMessage: (message: ChatMessage) => Promise<ChatMessage>;
  /** Removes `fromMessageId` and every later message in the thread; returns how many went. */
  readonly truncateThread: (threadId: ThreadId, fromMessageId: MessageId) => Promise<number>;

  readonly getLectureAudioStatus: (
    materialId: MaterialId,
  ) => Promise<RpcOutput<"lectureAudio.status">>;
  readonly saveLectureAudio: (
    input: RpcInput<"lectureAudio.save">,
  ) => Promise<RpcOutput<"lectureAudio.save">>;
  readonly getLectureAudioPlayback: (
    materialId: MaterialId,
    id: string,
  ) => Promise<RpcOutput<"lectureAudio.playback">>;
  readonly deleteLectureAudio: (
    materialId: MaterialId,
    id: string,
  ) => Promise<RpcOutput<"lectureAudio.delete">>;

  // Course Materials, Live Annotations & Flashcards
  readonly listMaterials: (courseId?: CourseId) => Promise<ReadonlyArray<CourseMaterial>>;
  readonly getMaterial: (id: MaterialId) => Promise<CourseMaterial | null>;
  /** Rebuild derived page/FTS rows only if this exact material still belongs to the active workspace. */
  readonly replacePdfIndex: (
    origin: SemesterOrigin,
    id: MaterialId,
    sha256: string,
    version: number,
    pages: ReadonlyArray<import("@hayzen/core").ExtractedPageDraft>,
    options?: { readonly notify?: boolean | undefined },
  ) => Promise<boolean>;
  readonly getMaterialBySha256: (
    sha256: string,
    courseId?: CourseId,
  ) => Promise<CourseMaterial | null>;
  readonly offlineWorkspaceGeneration: () => Promise<string>;
  readonly offlineNotebookSnapshot: (
    id: MaterialId,
  ) => Promise<import("@hayzen/contracts").OfflineNotebookSnapshot>;
  readonly replayOfflineInk: (
    input: import("@hayzen/contracts").OfflineInkReplay,
  ) => Promise<{ result: "applied" | "already_applied" }>;
  readonly upsertMaterial: (
    material: CourseMaterial,
    pages?: ReadonlyArray<{
      pageNumber: number;
      heading?: string | undefined;
      textContent: string;
    }>,
    options?: { readonly notify?: boolean | undefined },
  ) => Promise<CourseMaterial>;
  /** Emits a single semester revision event for any earlier silent `upsertMaterial(..., { notify: false })` writes. */
  readonly flushNotifications?: () => void;
  readonly snapshotNotebook: (
    input: RpcInput<"notebooks.pages.snapshot">,
  ) => Promise<RpcOutput<"notebooks.pages.snapshot">>;
  readonly editNotebookPage: (input: NotebookPageEditInput) => Promise<CourseMaterial>;
  readonly deleteMaterial: (id: MaterialId) => Promise<boolean>;
  readonly listFolders: () => Promise<ReadonlyArray<NoteFolder>>;
  readonly upsertFolder: (folder: NoteFolder) => Promise<NoteFolder>;
  readonly deleteFolder: (id: FolderId) => Promise<boolean>;
  readonly readMaterialPages: (
    materialId: MaterialId,
    startPage?: number,
    endPage?: number,
  ) => Promise<ReadonlyArray<MaterialPage>>;
  readonly searchMaterials: (
    input: MaterialsSearchInput,
  ) => Promise<ReadonlyArray<MaterialSearchHit>>;
  readonly listMaterialSearchPages: (
    input: MaterialsSearchInput,
  ) => Promise<{ pages: ReadonlyArray<SearchPage>; limited: boolean }>;

  readonly listAnnotations: (filter?: {
    materialId?: MaterialId | undefined;
    courseId?: CourseId | undefined;
    tag?: AnnotationTag | undefined;
    layer?: AnnotationLayer | undefined;
  }) => Promise<ReadonlyArray<MaterialAnnotation>>;
  readonly upsertAnnotation: (input: {
    id?: AnnotationId | undefined;
    materialId: MaterialId;
    courseId?: CourseId | undefined;
    pageNumber: number;
    pageId?: NotebookPageId | undefined;
    kind: AnnotationKind;
    layer?: AnnotationLayer | undefined;
    color?: AnnotationColor | undefined;
    tag?: AnnotationTag | undefined;
    quote?: string | undefined;
    comment?: string | undefined;
    ocrText?: string | undefined;
    rects?: ReadonlyArray<NormalizedRect> | undefined;
    strokes?: ReadonlyArray<InkStroke> | undefined;
    audioOffsetMs?: number | undefined;
    linkedAssessmentId?: AssessmentId | undefined;
    deviceId?: string | undefined;
  }) => Promise<{ annotation: MaterialAnnotation; op: AnnotationOp }>;
  readonly deleteAnnotation: (
    id: AnnotationId,
    deviceId?: string,
  ) => Promise<{ deleted: boolean; op?: AnnotationOp | undefined }>;
  readonly listAnnotationOps: (
    sinceSeq: number,
    materialId?: MaterialId,
  ) => Promise<ReadonlyArray<AnnotationOp>>;
  readonly subscribeAnnotations: (listener: (op: AnnotationOp) => void) => () => void;

  readonly listFlashcards: (filter?: {
    courseId?: CourseId | undefined;
    materialId?: MaterialId | undefined;
    dueOnly?: boolean | undefined;
  }) => Promise<ReadonlyArray<Flashcard>>;
  readonly createFlashcards: (
    cards: ReadonlyArray<{
      courseId?: CourseId | undefined;
      materialId?: MaterialId | undefined;
      pageNumber?: number | undefined;
      annotationId?: AnnotationId | undefined;
      front: string;
      back: string;
      tags?: ReadonlyArray<string> | undefined;
    }>,
  ) => Promise<ReadonlyArray<Flashcard>>;
  readonly reviewFlashcard: (id: FlashcardId, rating: FsrsRating) => Promise<Flashcard>;
  readonly deleteFlashcard: (id: FlashcardId) => Promise<boolean>;

  readonly close: () => Promise<void>;
}

export interface AiService {
  readonly listProviders: () => Promise<ReadonlyArray<ProviderConfig>>;
  readonly saveProvider: (input: SaveProviderInput) => Promise<ProviderConfig>;
  readonly testProvider: (id: AiProviderId) => Promise<RpcOutput<"ai.provider.test">>;
  readonly removeProvider: (id: AiProviderId) => Promise<ProviderConfig>;
  readonly chatGptStatus: () => Promise<ChatGptAuthStatus>;
  readonly chatGptSignIn: () => Promise<ChatGptAuthStatus>;
  readonly chatGptSignOut: () => Promise<ChatGptAuthStatus>;
  readonly streamChat: (
    input: {
      threadId?: ThreadId | undefined;
      prompt: string;
      providerId?: AiProviderId | undefined;
      model?: string | undefined;
      effort?: ReasoningEffort | undefined;
      contextItems?: ReadonlyArray<ChatContextItem> | undefined;
      /** Regenerate / edit: replace this user message and everything after it. */
      replaceFromMessageId?: MessageId | undefined;
    },
    signal: AbortSignal,
    /** `browser`: offer the desktop research browser tool. Only the desktop renderer may drive it. */
    options?: { readonly browser?: boolean },
  ) => AsyncIterable<ChatEvent>;
  readonly cancelChat: (threadId: ThreadId) => boolean;
  readonly close?: () => void;
}
