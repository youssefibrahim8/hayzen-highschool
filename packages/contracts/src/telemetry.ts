import { z } from "zod";

// This file is also the public collector's wire contract. Every field is allowlisted.
const count = z.int().min(0).max(100_000);
const total = z.int().min(0).max(2_000_000_000);
const id = z.uuidv4();
const school = z.enum(["carleton", "uottawa"]);
export const AnalyticsModel = z.enum([
  "default",
  "custom",
  "gpt-4.1-mini",
  "gpt-5.2",
  "gpt-5.3-codex",
  "gpt-5.4",
  "gpt-5.4-mini",
  "gpt-5.5",
  "gpt-6",
  "gpt-6.3-astra",
  "claude-sonnet-5-5",
  "claude-opus-5-5",
  "claude-sonnet-4-6",
  "claude-opus-4-7",
  "gemini-2.5-flash",
  "gemini-3-pro-preview",
  "gemini-3-flash-preview",
  "gemini-4-neon",
  "llama3.2",
]);
export const AnalyticsReport = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("active"),
    id,
    platform: z.enum(["win32", "darwin", "linux", "other"]),
    version: z
      .string()
      .regex(
        /^\d{1,3}\.\d{1,3}\.\d{1,4}(?:-(?:alpha|beta|rc)\.\d{1,4}|-nightly\.\d{8}\.\d{1,8})?$/,
      ),
    companion: z.boolean(),
  }),
  z.strictObject({ kind: z.literal("campus"), id, school }),
  z.strictObject({
    kind: z.literal("sync"),
    id,
    school,
    ok: count,
    failed: count,
    reauth: count,
    ms: total,
  }),
  z.strictObject({
    kind: z.literal("runtime"),
    id,
    startupMs: total.optional(),
    rssMiB: count.optional(),
    errors: count,
  }),
  z.strictObject({
    kind: z.literal("ai"),
    id,
    provider: z.enum([
      "chatgpt_oauth",
      "claude_cli",
      "agy_cli",
      "codex_cli",
      "ollama",
      "openai_compat",
      "anthropic",
      "gemini",
    ]),
    model: AnalyticsModel,
    effort: z.enum(["default", "low", "medium", "high", "xhigh", "max"]),
    turns: count.positive(),
    sessions: count,
    conversations: count,
    failures: count,
    stopped: count,
    limits: count,
    tools: count,
    toolErrors: count,
    ms: total,
    firstMs: total,
    firstCount: count,
    input: total,
    inputs: count,
    output: total,
    outputs: count,
    cached: total,
    cacheReports: count,
    reasoning: total,
    reasoningReports: count,
    images: count,
    imageTokens: total,
    imageReports: count,
  }),
]);
export type AnalyticsReport = z.infer<typeof AnalyticsReport>;
export type AnalyticsKind<K extends AnalyticsReport["kind"]> = Extract<
  AnalyticsReport,
  { kind: K }
>;
export const AnalyticsPreview = z.object({
  available: z.boolean(),
  enabled: z.boolean(),
  pending: z.array(AnalyticsReport),
});
