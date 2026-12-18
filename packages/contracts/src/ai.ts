import { StudyStateSchema } from "./study.js";
import { z } from "zod";
import { isValidHttpUrl, MessageIdSchema, SourceIdSchema, ThreadIdSchema } from "./domain.js";
import { ChatContextItemSchema } from "./materials.js";

export const AiProviderIdSchema = z.enum([
  "chatgpt_oauth",
  "claude_cli",
  "agy_cli",
  "codex_cli",
  "ollama",
  "openai_compat",
  "anthropic",
  "gemini",
]);
export type AiProviderId = z.infer<typeof AiProviderIdSchema>;

/** How hard a model thinks before answering. Only some providers take it; the rest ignore it. */
export const ReasoningEffortSchema = z.enum(["low", "medium", "high", "xhigh", "max"]);
export type ReasoningEffort = z.infer<typeof ReasoningEffortSchema>;

export const AiCapabilitiesSchema = z.object({
  tools: z.boolean(),
  streaming: z.boolean(),
  vision: z.boolean(),
  local: z.boolean(),
});
export type AiCapabilities = z.infer<typeof AiCapabilitiesSchema>;

/** Read model for providers. Secrets never leave the server—only `hasKey` is returned. */
export const ProviderConfigSchema = z.object({
  id: AiProviderIdSchema,
  label: z.string(),
  enabled: z.boolean(),
  isDefault: z.boolean(),
  /** True when an API key or OAuth token is stored in SecretStore (or not required, e.g. Ollama). */
  hasKey: z.boolean(),
  unavailable: z.boolean().optional(),
  requiresKey: z.boolean(),
  model: z.string(),
  baseUrl: z.string().optional(),
  accountEmail: z.string().optional(),
  capabilities: AiCapabilitiesSchema,
});
export type ProviderConfig = z.infer<typeof ProviderConfigSchema>;

export const SaveProviderInputSchema = z.object({
  id: AiProviderIdSchema,
  enabled: z.boolean().optional(),
  isDefault: z.boolean().optional(),
  /** Write-only secret; omitted leaves existing stored key intact. */
  apiKey: z.string().max(512).optional(),
  model: z.string().min(1).max(160).optional(),
  baseUrl: z
    .string()
    .max(500)
    .refine(
      (v) => v.trim() === "" || isValidHttpUrl(v.trim()),
      "baseUrl must be an http:// or https:// URL",
    )
    .optional(),
});
export type SaveProviderInput = z.infer<typeof SaveProviderInputSchema>;

export const ChatRoleSchema = z.enum(["user", "assistant"]);
export type ChatRole = z.infer<typeof ChatRoleSchema>;

export const ChatToolCallRecordSchema = z.object({
  id: z.string(),
  name: z.string(),
  input: z.unknown(),
  outputSummary: z.string().optional(),
});
export type ChatToolCallRecord = z.infer<typeof ChatToolCallRecordSchema>;

export const ChatMessageSchema = z.object({
  id: MessageIdSchema,
  threadId: ThreadIdSchema,
  role: ChatRoleSchema,
  content: z.string(),
  verifiedSourceIds: z.array(SourceIdSchema),
  unverifiedClaims: z.boolean().default(false),
  toolCalls: z.array(ChatToolCallRecordSchema).default([]),
  proposedChangeIds: z.array(z.string()).default([]),
  contextItems: z.array(ChatContextItemSchema).default([]),
  providerId: AiProviderIdSchema.optional(),
  model: z.string().optional(),
  /** The student stopped this answer part-way; `content` is what arrived before the stop. */
  stopped: z.boolean().optional(),
  study: StudyStateSchema.optional(),
  usage: z
    .object({
      input: z.number().int().nonnegative().optional(),
      output: z.number().int().nonnegative().optional(),
      images: z.number().int().nonnegative(),
      imageTokens: z.number().int().nonnegative().optional(),
      cached: z.number().int().nonnegative().optional(),
      reasoning: z.number().int().nonnegative().optional(),
      effort: ReasoningEffortSchema.optional(),
      toolErrors: z.number().int().nonnegative(),
    })
    .optional(),
  createdAt: z.string().datetime({ offset: true }),
});
export type ChatMessage = z.infer<typeof ChatMessageSchema>;

export const ChatThreadSchema = z.object({
  id: ThreadIdSchema,
  title: z.string(),
  createdAt: z.string().datetime({ offset: true }),
  updatedAt: z.string().datetime({ offset: true }),
  pinnedAt: z.string().datetime({ offset: true }).nullable().optional(),
  messageCount: z.number().int().min(0),
});
export type ChatThread = z.infer<typeof ChatThreadSchema>;

export const ChatThreadDetailSchema = ChatThreadSchema.extend({
  messages: z.array(ChatMessageSchema),
});
export type ChatThreadDetail = z.infer<typeof ChatThreadDetailSchema>;

export const ChatEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("text-delta"),
    threadId: ThreadIdSchema,
    messageId: MessageIdSchema,
    delta: z.string(),
  }),
  z.object({
    type: z.literal("tool-call"),
    threadId: ThreadIdSchema,
    toolCallId: z.string(),
    name: z.string(),
    input: z.unknown(),
  }),
  z.object({
    type: z.literal("tool-result"),
    threadId: ThreadIdSchema,
    toolCallId: z.string(),
    name: z.string(),
    summary: z.string(),
  }),
  z.object({
    type: z.literal("citation"),
    threadId: ThreadIdSchema,
    sourceId: SourceIdSchema,
  }),
  z.object({
    type: z.literal("change-proposed"),
    threadId: ThreadIdSchema,
    changeId: z.string(),
    summary: z.string(),
  }),
  z.object({
    type: z.literal("done"),
    threadId: ThreadIdSchema,
    message: ChatMessageSchema,
  }),
  z.object({
    type: z.literal("error"),
    threadId: ThreadIdSchema,
    code: z.string(),
    message: z.string(),
  }),
]);
export type ChatEvent = z.infer<typeof ChatEventSchema>;

export const ChatGptAuthStatusSchema = z.object({
  signedIn: z.boolean(),
  email: z.string().optional(),
  expiresAt: z.string().datetime({ offset: true }).optional(),
  inProgress: z.boolean().default(false),
});
export type ChatGptAuthStatus = z.infer<typeof ChatGptAuthStatusSchema>;
