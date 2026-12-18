import type {
  AnnotationColor,
  AnnotationTag,
  Assessment,
  ChatContextItem,
  Course,
  CourseMaterial,
  ExamEvent,
  MaterialAnnotation,
} from "@hayzen/contracts";
import type { DragEvent } from "react";

/** dataTransfer type for structured items dragged onto the AI composer. */
export const CONTEXT_MIME = "application/x-hayzen-context";
/** The contract caps `chat.send` at 12 context items. */
export const MAX_CONTEXT_ITEMS = 12;

const KINDS = new Set<ChatContextItem["kind"]>([
  "material",
  "material_page",
  "annotation",
  "assessment",
  "course",
  "exam",
]);

/** Stable identity for de-duplicating chips (the same page attached twice is one chip). */
export function contextItemKey(item: Pick<ChatContextItem, "kind" | "id" | "pageNumber">): string {
  return `${item.kind}:${item.id}:${item.pageNumber ?? ""}`;
}

export function setDragContext(e: DragEvent, item: ChatContextItem): void {
  e.dataTransfer.setData(CONTEXT_MIME, JSON.stringify(item));
  e.dataTransfer.setData("text/plain", item.label);
  e.dataTransfer.effectAllowed = "copy";
}

export function hasDragContext(e: Pick<DragEvent, "dataTransfer">): boolean {
  return Array.from(e.dataTransfer?.types ?? []).includes(CONTEXT_MIME);
}

/** Parses a dropped context item without a schema library (the browser bundle ships zero Zod). */
export function readDragContext(e: Pick<DragEvent, "dataTransfer">): ChatContextItem | null {
  const raw = e.dataTransfer?.getData(CONTEXT_MIME);
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<ChatContextItem> | null;
    if (!v || typeof v !== "object") return null;
    if (
      typeof v.kind !== "string" ||
      !KINDS.has(v.kind) ||
      typeof v.id !== "string" ||
      !v.id ||
      typeof v.label !== "string" ||
      !v.label
    )
      return null;
    if (v.pageNumber !== undefined && (!Number.isInteger(v.pageNumber) || v.pageNumber < 1))
      return null;
    const out: ChatContextItem = {
      kind: v.kind,
      id: v.id.slice(0, 200),
      label: v.label.slice(0, 200),
    };
    if (typeof v.courseId === "string")
      out.courseId = v.courseId as ChatContextItem["courseId"] & string;
    if (typeof v.courseCode === "string") out.courseCode = v.courseCode.slice(0, 40);
    if (typeof v.materialId === "string")
      out.materialId = v.materialId as ChatContextItem["materialId"] & string;
    if (typeof v.pageNumber === "number") out.pageNumber = v.pageNumber;
    if (typeof v.annotationId === "string")
      out.annotationId = v.annotationId as ChatContextItem["annotationId"] & string;
    if (typeof v.assessmentId === "string")
      out.assessmentId = v.assessmentId as ChatContextItem["assessmentId"] & string;
    if (typeof v.examId === "string") out.examId = v.examId as ChatContextItem["examId"] & string;
    if (typeof v.excerpt === "string") out.excerpt = v.excerpt.slice(0, 1000);
    return out;
  } catch {
    return null;
  }
}

function courseFields(
  course: Pick<Course, "id" | "code"> | undefined,
): Pick<ChatContextItem, "courseId" | "courseCode"> {
  return course ? { courseId: course.id, courseCode: course.code } : {};
}

export function courseContextItem(course: Pick<Course, "id" | "code" | "name">): ChatContextItem {
  return { kind: "course", id: course.id, label: course.code, ...courseFields(course) };
}

export function materialContextItem(
  material: CourseMaterial,
  course?: Pick<Course, "id" | "code">,
): ChatContextItem {
  return {
    kind: "material",
    id: material.id,
    label: material.fileName.slice(0, 200),
    materialId: material.id,
    ...courseFields(course),
  };
}

export function assessmentContextItem(
  assessment: Pick<Assessment, "id" | "title">,
  course?: Pick<Course, "id" | "code">,
): ChatContextItem {
  return {
    kind: "assessment",
    id: assessment.id,
    label: assessment.title.slice(0, 200),
    assessmentId: assessment.id,
    ...courseFields(course),
  };
}

export function examContextItem(
  exam: Pick<ExamEvent, "id" | "examType" | "courseCode" | "courseId">,
): ChatContextItem {
  return {
    kind: "exam",
    id: exam.id,
    label: `${exam.courseCode} ${exam.examType.toLowerCase()} exam`,
    examId: exam.id,
    courseCode: exam.courseCode,
    ...(exam.courseId ? { courseId: exam.courseId } : {}),
  };
}

export function materialPageContextItem(
  material: CourseMaterial,
  pageNumber: number,
  course?: Pick<Course, "id" | "code">,
  excerpt?: string,
): ChatContextItem {
  return {
    kind: "material_page",
    id: material.id,
    label: material.fileName.slice(0, 200),
    materialId: material.id,
    pageNumber,
    ...courseFields(course),
    ...(excerpt ? { excerpt: excerpt.slice(0, 1000) } : {}),
  };
}

export const TAG_LABEL: Readonly<Record<AnnotationTag, string>> = {
  key: "Key",
  confused: "Confused",
  exam: "Exam",
  formula: "Formula",
  note: "Note",
};

export const TAG_COLOR: Readonly<Record<AnnotationTag, AnnotationColor>> = {
  key: "yellow",
  confused: "red",
  exam: "blue",
  formula: "green",
  note: "purple",
};

/** Swatch, highlight and text classes per annotation colour (Tailwind palette, readable in both themes). */
export const ANNOTATION_TONE: Readonly<
  Record<
    AnnotationColor,
    {
      readonly dot: string;
      readonly mark: string;
      readonly bar: string;
      readonly text: string;
      readonly stroke: string;
    }
  >
> = {
  yellow: {
    dot: "bg-amber-400",
    mark: "bg-amber-300/45 dark:bg-amber-400/30",
    bar: "bg-amber-400",
    text: "text-amber-700 dark:text-amber-400",
    stroke: "#f59e0b",
  },
  red: {
    dot: "bg-red-500",
    mark: "bg-red-400/30 dark:bg-red-500/30",
    bar: "bg-red-500",
    text: "text-red-700 dark:text-red-400",
    stroke: "#ef4444",
  },
  blue: {
    dot: "bg-blue-500",
    mark: "bg-blue-400/30 dark:bg-blue-500/30",
    bar: "bg-blue-500",
    text: "text-blue-700 dark:text-blue-400",
    stroke: "#3b82f6",
  },
  green: {
    dot: "bg-emerald-500",
    mark: "bg-emerald-400/30 dark:bg-emerald-500/30",
    bar: "bg-emerald-500",
    text: "text-emerald-700 dark:text-emerald-400",
    stroke: "#10b981",
  },
  purple: {
    dot: "bg-fuchsia-500",
    mark: "bg-fuchsia-400/25 dark:bg-fuchsia-500/25",
    bar: "bg-fuchsia-500",
    text: "text-fuchsia-600 dark:text-fuchsia-300",
    stroke: "#d946ef",
  },
};

export function annotationContextItem(
  ann: MaterialAnnotation,
  material?: Pick<CourseMaterial, "fileName">,
  course?: Pick<Course, "id" | "code">,
): ChatContextItem {
  const excerpt = [ann.quote, ann.comment].filter(Boolean).join(" — ");
  return {
    kind: "annotation",
    id: ann.id,
    label:
      `${ann.layer === "ai" ? "AI note" : TAG_LABEL[ann.tag]}${material ? ` · ${material.fileName}` : ""}`.slice(
        0,
        200,
      ),
    annotationId: ann.id,
    materialId: ann.materialId,
    pageNumber: ann.pageNumber,
    ...courseFields(course),
    ...(excerpt ? { excerpt: excerpt.slice(0, 1000) } : {}),
  };
}

// ── Files dropped from the OS ────────────────────────────────────────────────
const TEXT_EXT: Readonly<Record<string, string>> = {
  md: "text/markdown",
  markdown: "text/markdown",
  txt: "text/plain",
  csv: "text/csv",
  tsv: "text/tab-separated-values",
  json: "application/json",
  tex: "text/x-tex",
  html: "text/html",
  htm: "text/html",
};
const BINARY_EXT: Readonly<Record<string, string>> = {
  pdf: "application/pdf",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  wav: "audio/wav",
};

/** Loopback WebSocket frames cap at 28 MiB; base64 inflates by 4/3. */
export const MAX_IMPORT_BYTES = 20 * 1024 * 1024;

export interface FilePayload {
  readonly fileName: string;
  readonly mimeType: string;
  readonly content: string;
  readonly isBase64: boolean;
}

function extOf(name: string): string {
  const i = name.lastIndexOf(".");
  return i >= 0 ? name.slice(i + 1).toLowerCase() : "";
}

export function mimeTypeOf(file: Pick<File, "name" | "type">): string {
  const ext = extOf(file.name);
  return TEXT_EXT[ext] ?? BINARY_EXT[ext] ?? (file.type || "application/octet-stream");
}

export function isTextFile(file: Pick<File, "name" | "type">): boolean {
  const mime = mimeTypeOf(file);
  return extOf(file.name) in TEXT_EXT || mime.startsWith("text/");
}

function readAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error ?? new Error(`Couldn't read ${file.name}.`));
    reader.onload = () => {
      const url = String(reader.result ?? "");
      const comma = url.indexOf(",");
      resolve(comma >= 0 ? url.slice(comma + 1) : url);
    };
    reader.readAsDataURL(file);
  });
}

/** Text files travel as UTF-8, everything else as base64 (`materials.import`). */
export async function readFilePayload(file: File): Promise<FilePayload> {
  if (file.size > MAX_IMPORT_BYTES) {
    throw new Error(
      `${file.name} is larger than ${Math.round(MAX_IMPORT_BYTES / 1024 / 1024)} MB.`,
    );
  }
  if (file.size === 0) throw new Error(`${file.name} is empty.`);
  const mimeType = mimeTypeOf(file);
  if (isTextFile(file)) {
    const text = await file.text();
    if (!text.trim()) throw new Error(`${file.name} is empty.`);
    return { fileName: file.name.slice(0, 300), mimeType, content: text, isBase64: false };
  }
  return {
    fileName: file.name.slice(0, 300),
    mimeType,
    content: await readAsBase64(file),
    isBase64: true,
  };
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}
