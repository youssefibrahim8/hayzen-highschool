import { z } from "zod";
import { MaterialIdSchema } from "./materials.js";
import { MessageIdSchema, ThreadIdSchema } from "./domain.js";

const label = z.string().trim().min(1).max(160);
const line = z.string().trim().min(1).max(3000);
const number = z.number().min(-1e8).max(1e8);
const index = z.number().int().min(0).max(31);
const point = z.tuple([number, number]);
const question = z
  .object({
    skill: label,
    prompt: line,
    hint: line.optional(),
    why: line.optional(),
    options: z.array(line).min(2).max(10).optional(),
    answer: z.union([z.array(index).min(1).max(10), number, line]),
    tolerance: z.number().nonnegative().optional(),
    written: z.boolean().optional(),
  })
  .refine((q) =>
    Array.isArray(q.answer)
      ? !q.written &&
        !!q.options &&
        new Set(q.answer).size === q.answer.length &&
        q.answer.every((i) => i < q.options!.length)
      : !q.options,
  );
const page = z.object({ materialId: MaterialIdSchema, page: z.number().int().min(1).max(10000) });
export const StudyBlockSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("plan"),
    title: label,
    examId: label.optional(),
    until: z.iso.datetime({ offset: true }).optional(),
    modules: z
      .array(
        z.object({
          name: label,
          minutes: z.number().int().min(1).max(1440),
          sections: z.number().int().min(1).max(50).default(1),
        }),
      )
      .min(1)
      .max(24),
  }),
  z.object({ type: z.literal("quiz"), title: label, questions: z.array(question).min(1).max(32) }),
  z.object({ type: z.literal("steps"), title: label, steps: z.array(line).min(1).max(24) }),
  z.object({ type: z.literal("bisection"), formula: label, domain: point }),
  z.object({ type: z.literal("sorting"), values: z.array(number).min(2).max(16) }),
  z.object({
    type: z.literal("plot"),
    title: label,
    kind: z.enum(["line", "scatter", "bar", "histogram"]).default("line"),
    points: z.array(point).min(1).max(160).optional(),
    formula: label.optional(),
    domain: point.optional(),
    parameter: number.optional(),
    shade: point.optional(),
  }),
  z.object({
    type: z.literal("diagram"),
    title: label,
    nodes: z.array(label).min(1).max(16),
    edges: z.array(z.tuple([index, index, z.string().max(48).optional()])).max(26),
  }),
  z.object({
    type: z.literal("timeline"),
    title: label,
    events: z
      .array(z.tuple([label, line]))
      .min(1)
      .max(24),
  }),
  page.extend({
    type: z.literal("figure"),
    caption: label.optional(),
    hide: z.array(label).max(10).optional(),
  }),
]);
export type StudyBlock = z.infer<typeof StudyBlockSchema>;
export const StudyRecordSchema = z.object({
  threadId: ThreadIdSchema,
  messageId: MessageIdSchema,
  block: index,
  item: index,
  value: z.union([z.string().max(6000), z.array(index).max(10), z.number().int().min(0).max(50)]),
  hint: z.boolean().optional(),
  self: z.boolean().optional(),
});
export type StudyRecord = z.infer<typeof StudyRecordSchema>;
export const StudyStateSchema = z.object({
  blocks: z.array(StudyBlockSchema).max(16),
  records: z.array(
    StudyRecordSchema.omit({ threadId: true, messageId: true }).extend({
      correct: z.boolean().optional(),
      attempts: z.number().int().positive(),
      at: z.iso.datetime(),
    }),
  ),
});
export type StudyState = z.infer<typeof StudyStateSchema>;
