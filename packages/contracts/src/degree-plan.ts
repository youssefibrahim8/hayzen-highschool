import { z } from "zod";
import { COURSE_CODE_PATTERN } from "./protocol.js";

const code = z.string().trim().regex(COURSE_CODE_PATTERN, "Enter one exact course code");
const id = z
  .string()
  .min(1)
  .max(40)
  .regex(/^[A-Za-z0-9_-]+$/);
const common = { id, label: z.string().trim().min(1).max(120).optional() };
const credits = z.number().positive().max(1_000);
const children = z.array(id).min(1).max(40);
const DegreeRuleSchema = z.discriminatedUnion("kind", [
  z.object({ ...common, kind: z.literal("course"), code }),
  z.object({ ...common, kind: z.literal("all_of"), children }),
  z.object({ ...common, kind: z.literal("n_of"), children, count: z.number().int().min(1) }),
  z.object({
    ...common,
    kind: z.literal("credits"),
    eligible: z.array(code).min(1).max(80),
    minimum: credits,
  }),
  z.object({
    ...common,
    kind: z.literal("gpa"),
    scope: z.enum(["overall", "major"]),
    minimum: z.number().min(0).max(12),
  }),
]);
export const DegreeRuleGraphSchema = z.object({
  root: id,
  rules: z.array(DegreeRuleSchema).min(1).max(80),
});
export type DegreeRuleGraph = z.infer<typeof DegreeRuleGraphSchema>;
export type DegreeRule = z.infer<typeof DegreeRuleSchema>;

export const GraduationPlanSchema = z.object({
  terms: z
    .array(
      z.object({
        label: z.string().trim().min(1).max(40),
        courses: z.array(z.object({ code, credits: credits.max(20).optional() })).max(12),
      }),
    )
    .max(12),
  /** `rule: null` means the calendar lists no prerequisites; a course with no entry is unknown. */
  prerequisites: z.array(z.object({ code, rule: DegreeRuleGraphSchema.nullable() })).max(60),
});
export type GraduationPlan = z.infer<typeof GraduationPlanSchema>;
