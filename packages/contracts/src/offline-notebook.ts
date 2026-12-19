import { z } from "zod";
import {
  AnnotationIdSchema,
  AnnotationColorSchema,
  InkStrokeSchema,
  MaterialIdSchema,
  NotebookPaperSchema,
  NormalizedRectSchema,
} from "./materials.js";

/** The companion can pin one handwritten notebook, never an unrestricted workspace snapshot. */
import {
  MAX_OFFLINE_NOTEBOOK_PAGES,
  MAX_OFFLINE_SAVED_INK,
  MAX_OFFLINE_PENDING_INK,
} from "./protocol.js";
export {
  MAX_OFFLINE_NOTEBOOK_PAGES,
  MAX_OFFLINE_SAVED_INK,
  MAX_OFFLINE_PENDING_INK,
  OFFLINE_NOTEBOOK_BYTE_LIMIT,
} from "./protocol.js";
const pageKey = z.string().regex(/^[a-z0-9_-]{1,100}$/i);
const position = z.number().int().min(1).max(MAX_OFFLINE_NOTEBOOK_PAGES);
const fingerprint = z.string().regex(/^[a-f0-9]{64}$/);
const offlineInkId = AnnotationIdSchema.refine(
  (v) => /^off_[a-f0-9]{32}$/.test(v),
  "Invalid offline stroke ID",
);

export const OfflineNotebookSnapshotSchema = z.object({
  materialId: MaterialIdSchema,
  title: z.string().min(1).max(300),
  layout: fingerprint,
  pages: z
    .array(z.object({ key: pageKey, paper: NotebookPaperSchema }))
    .min(1)
    .max(MAX_OFFLINE_NOTEBOOK_PAGES),
  ink: z
    .array(
      z.object({
        page: position,
        color: AnnotationColorSchema,
        strokes: z.array(InkStrokeSchema).max(500),
        rects: z.array(NormalizedRectSchema).max(200),
      }),
    )
    .max(MAX_OFFLINE_SAVED_INK),
});
export type OfflineNotebookSnapshot = z.infer<typeof OfflineNotebookSnapshotSchema>;
export const OfflineStrokeSchema = z.object({
  id: offlineInkId,
  page: position,
  pageKey,
  stroke: InkStrokeSchema,
});
export type OfflineStroke = z.infer<typeof OfflineStrokeSchema>;
export const OfflineInkReplaySchema = OfflineStrokeSchema.extend({
  materialId: MaterialIdSchema,
  layout: fingerprint,
});
export type OfflineInkReplay = z.infer<typeof OfflineInkReplaySchema>;

export const OfflineNotebookVaultSchema = z.object({
  version: z.literal(1),
  binding: fingerprint,
  notebook: OfflineNotebookSnapshotSchema,
  draft: z.array(OfflineStrokeSchema).max(MAX_OFFLINE_PENDING_INK),
});
export type OfflineNotebookVault = z.infer<typeof OfflineNotebookVaultSchema>;
