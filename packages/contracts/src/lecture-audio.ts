import { z } from "zod";
import { AnnotationIdSchema, MaterialIdSchema } from "./materials.js";
import { LECTURE_AUDIO_MAX_BYTES, LECTURE_AUDIO_MAX_MS } from "./protocol.js";

const LectureDurationSchema = z.number().int().positive().max(LECTURE_AUDIO_MAX_MS);
const LectureOffsetSchema = z.number().int().min(0).max(LECTURE_AUDIO_MAX_MS);
const LectureAudioCueSchema = z.object({
  annotationId: AnnotationIdSchema,
  offsetMs: LectureOffsetSchema,
});

export const LectureAudioInfoSchema = z.object({
  id: z.uuid(),
  recordedAt: z.iso.datetime(),
  durationMs: LectureDurationSchema,
  byteSize: z.number().int().positive().max(LECTURE_AUDIO_MAX_BYTES),
  cues: z.array(LectureAudioCueSchema).max(1_000),
});
export type LectureAudioInfo = z.infer<typeof LectureAudioInfoSchema>;

const AudioContentSchema = z
  .string()
  .min(4)
  .max(Math.ceil(LECTURE_AUDIO_MAX_BYTES / 3) * 4);
export const LectureAudioSaveSchema = z.object({
  materialId: MaterialIdSchema,
  generation: z.uuid(),
  id: z.uuid(),
  durationMs: LectureDurationSchema,
  cues: z.array(LectureAudioCueSchema).max(1_000),
  content: AudioContentSchema,
});
export type LectureAudioSave = z.infer<typeof LectureAudioSaveSchema>;

export const LectureAudioDetailsSchema = LectureAudioInfoSchema.extend({
  content: AudioContentSchema,
});
