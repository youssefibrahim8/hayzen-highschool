import { randomUUID } from "node:crypto";
import type {
  AiProviderId,
  ChatContextItem,
  ChatEvent,
  ChatMessage,
  ChatToolCallRecord,
  MessageId,
  ProviderConfig,
  SaveProviderInput,
  ThreadId,
  SchoolLevel,
} from "@hayzen/contracts";
import { HayzenRpcError } from "@hayzen/contracts";
import { getUniversity, schoolLevel, verifyCitations } from "@hayzen/core";
import { z } from "zod";
import type { AiService, SecretStore, SemesterStore } from "../interfaces.js";
import { EAGER_HAYZEN_TOOLS, type HayzenToolDef, type ToolExecutionResult } from "../tools/registry.js";
import { compactToolSchema } from "../tools/exposure.js";
import { createChatGptOAuth, type ChatGptOAuth } from "./chatgpt-oauth.js";
import { buildSemesterContext, isLocalCliProvider, streamLocalCliChat } from "./local-cli.js";
import {
  PROVIDER_CATALOG,
  PROVIDER_IDS,
  createLanguageModel,
  probeProvider,
  type ModelFactory,
  type ModelSpec,
} from "./providers.js";

export interface AiServiceDeps {
  readonly store: SemesterStore;
  readonly secrets: SecretStore;
  readonly openExternal?: ((url: string) => Promise<void>) | undefined;
  /** Test seams. */
  readonly modelFactory?: ModelFactory | undefined;
  readonly fetch?: typeof globalThis.fetch | undefined;
  readonly chatGpt?: ChatGptOAuth | undefined;
}

export const providerKeySecret = (id: AiProviderId): string => `ai:key:${id}`;

const MAX_STEPS = 8;
const HISTORY_LIMIT = 30;

type ProviderMeta = {
  enabled: boolean;
  isDefault: boolean;
  model: string;
  baseUrl?: string | undefined;
  accountEmail?: string | undefined;
};

export function buildSystemPrompt(opts: { now: Date; timezone: string; level?: SchoolLevel | undefined }): string {
  const highSchool = opts.level === "secondary";
  return [
    `You are Hayzen, a sharp, calm, local-first academic assistant for a ${highSchool ? "high school" : "university"} student.`,
    `Current time: ${opts.now.toISOString()} (student timezone: ${opts.timezone}).`,
    ...(highSchool
      ? [
          "This student is in high school and may be under 18: keep the tone friendly and age-appropriate, say teacher rather than professor, and explain ideas at a high-school level.",
          "High schools have no CGPA, SIS timetable or degree audit in Hayzen, so don't offer those tools. Marks are percentages; Ontario boards also use achievement levels (Level 1–4, R below 50%).",
          "Work may come from the school's Brightspace (Ontario VLE) and from Google Classroom; both are official sources.",
        ]
      : []),
    "",
    "Capabilities & tools (T3-style deferred discovery):",
    "- Eager tools loaded now: `get_today`, `search_semester`, `get_course`, `get_source`, `simulate_grade`, `material_search`, `propose_change`, plus `tool_search` and `tool_call`.",
    "- Call `tool_search` + `tool_call` to unlock 20+ more tools on demand: PDF/slide reading (`material_list`, `material_outline`, `material_read_pages`), highlights & iPad notes (`annotations_list`, `annotation_add_ai_note`), FSRS flashcards (`flashcard_create_batch`, `flashcard_due_list`, `flashcard_review_record`), strategy (`optimize_study_roi`, `workload_heatmap`, `exam_conflict_check`, `find_study_slots`, `compile_study_sheet`, `draft_professor_email`), and official SIS/audit (`get_class_schedule`, `get_exam_schedule`, `get_transcript_and_cgpa`, `simulate_cgpa`, `get_degree_audit`).",
    "- When citing a course material page, write `[M:<materialId>:p<pageNumber>]` so the student can click straight to that page in Side View.",
    "",
    "Honesty rules (non-negotiable):",
    "1. Always verify facts via tools. Answer only from tool results; if data hasn't been synced or isn't present, say so plainly.",
    "2. Never do grade or CGPA arithmetic yourself. Always call `simulate_grade` for course standing/what-ifs and `simulate_cgpa` for CGPA projections.",
    "3. Cite evidence inline as [S:<sourceId>] using ONLY sourceIds returned by tools in this conversation turn. Never invent or guess an ID.",
    "4. Never invent, estimate, or assume deadlines, exam rooms, seat rows, weights, or policies. If unknown, say it's unknown.",
    "5. You cannot mutate academic records directly. To suggest an edit (due date, weight, score, notes), call `propose_change` — it lands in the student's Inbox for explicit approval.",
    "Keep answers crisp, well-structured, and directly actionable.",
  ].join("\n");
}

const NO_PROVIDER_MESSAGE =
  "No AI provider is set up yet. Open Settings → AI and choose one: Sign in with ChatGPT (no API key), run Ollama locally for free, or add an API key for OpenAI, Claude, Gemini, or another OpenAI-compatible service.";

function toolJsonSchema(schema: z.ZodType): Record<string, unknown> {
  return compactToolSchema(schema);
}

async function buildAttachedContextBlock(
  items: ReadonlyArray<ChatContextItem> | undefined,
  store: SemesterStore,
): Promise<string> {
  if (!items || items.length === 0) return "";
  const parts: string[] = ["", "[ATTACHED STUDENT CONTEXT]"];
  for (const item of items.slice(0, 8)) {
    if ((item.kind === "material" || item.kind === "material_page") && item.materialId && typeof store.readMaterialPages === "function") {
      const page = item.pageNumber ?? 1;
      const pages = await store.readMaterialPages(item.materialId, page, page + 1).catch(() => []);
      const anns = typeof store.listAnnotations === "function"
        ? (await store.listAnnotations({ materialId: item.materialId }).catch(() => [])).filter((a) => !item.pageNumber || a.pageNumber === item.pageNumber)
        : [];
      parts.push(`- Material ${item.label} (materialId=${item.materialId}, page=${page})`);
      for (const p of pages) {
        parts.push(`  [M:${item.materialId}:p${p.pageNumber}] ${p.heading ? p.heading + ": " : ""}${p.textContent.slice(0, 1400)}`);
      }
      for (const a of anns.slice(0, 8)) {
        parts.push(`  [Annotation ${a.id} · ${a.tag}/${a.color}${a.layer === "ai" ? "/AI" : ""}] ${a.quote ? `"${a.quote}" ` : ""}${a.comment ?? a.ocrText ?? ""}`);
      }
    } else if (item.kind === "annotation") {
      parts.push(`- Highlight/Note: ${item.label}${item.materialId ? ` [M:${item.materialId}:p${item.pageNumber ?? 1}]` : ""}${item.excerpt ? ` — "${item.excerpt}"` : ""}`);
    } else {
      parts.push(`- ${item.kind}: ${item.label} (id=${item.id}${item.courseCode ? `, course=${item.courseCode}` : ""})${item.excerpt ? ` — ${item.excerpt}` : ""}`);
    }
  }
  return parts.join("\n");
}

const newMessageId = (): MessageId => `msg_${randomUUID()}` as MessageId;

function safeErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  // Never echo anything that looks like a credential back to the client.
  return raw
    .replace(/((?:sk-|AIza|gsk_|hf_|xai-|fw_|hzn_mcp_|hzd_|Bearer\s+))[A-Za-z0-9_\-.]+/gi, "$1***")
    .replace(/([?&](?:key|api_key|token|access_token|refresh_token)=)[^&\s]+/gi, "$1***")
    .slice(0, 500);
}

export function createAiService(deps: AiServiceDeps): AiService {
  const { store, secrets } = deps;
  const modelFactory = deps.modelFactory ?? createLanguageModel;
  const chatGpt = deps.chatGpt ?? createChatGptOAuth({ secrets, openBrowser: deps.openExternal, fetch: deps.fetch });
  const activeChats = new Map<ThreadId, AbortController>();

  async function readMeta(id: AiProviderId): Promise<ProviderMeta> {
    const meta = await store.getProviderMeta(id);
    const entry = PROVIDER_CATALOG[id];
    return {
      enabled: meta?.enabled ?? false,
      isDefault: meta?.isDefault ?? false,
      model: meta?.model ?? entry.defaultModel,
      baseUrl: meta?.baseUrl,
      accountEmail: meta?.accountEmail,
    };
  }

  async function hasKey(id: AiProviderId): Promise<boolean> {
    if (id === "chatgpt_oauth") return (await chatGpt.status()).signedIn;
    if (!PROVIDER_CATALOG[id].requiresKey) return true;
    return (await secrets.get(providerKeySecret(id))) !== null;
  }

  async function toConfig(id: AiProviderId): Promise<ProviderConfig> {
    const entry = PROVIDER_CATALOG[id];
    const meta = await readMeta(id);
    let accountEmail = meta.accountEmail;
    if (id === "chatgpt_oauth") accountEmail = (await chatGpt.status()).email;
    const baseUrl = meta.baseUrl ?? entry.defaultBaseUrl;
    return {
      id,
      label: entry.label,
      enabled: meta.enabled,
      isDefault: meta.isDefault,
      hasKey: await hasKey(id),
      requiresKey: entry.requiresKey,
      model: meta.model,
      ...(baseUrl !== undefined ? { baseUrl } : {}),
      ...(accountEmail !== undefined ? { accountEmail } : {}),
      capabilities: entry.capabilities,
    };
  }

  async function clearOtherDefaults(except: AiProviderId): Promise<void> {
    for (const other of await store.listProviderMeta()) {
      if (other.id !== except && other.isDefault) {
        await store.saveProviderMeta(other.id, { ...other, isDefault: false });
      }
    }
  }

  async function writeMeta(id: AiProviderId, meta: ProviderMeta): Promise<void> {
    if (meta.isDefault) await clearOtherDefaults(id);
    await store.saveProviderMeta(id, meta);
  }

  async function hasAnyDefault(except: AiProviderId): Promise<boolean> {
    return (await store.listProviderMeta()).some((m) => m.id !== except && m.isDefault && m.enabled);
  }

  async function resolveSpec(id: AiProviderId, modelOverride?: string): Promise<ModelSpec> {
    const meta = await readMeta(id);
    const model = modelOverride?.trim() || meta.model;
    if (id === "chatgpt_oauth") {
      return { id, model, apiKey: await chatGpt.getAccessToken() };
    }
    const apiKey = PROVIDER_CATALOG[id].requiresKey
      ? ((await secrets.get(providerKeySecret(id))) ?? undefined)
      : undefined;
    return { id, model, apiKey, baseUrl: meta.baseUrl };
  }

  /** Explicit provider, else enabled default, else first enabled+usable provider. */
  async function pickProvider(requested?: AiProviderId): Promise<AiProviderId | null> {
    if (requested) return (await hasKey(requested)) ? requested : null;
    const metas = await store.listProviderMeta();
    const enabled = metas.filter((m) => m.enabled);
    const ordered = [...enabled.filter((m) => m.isDefault), ...enabled.filter((m) => !m.isDefault)];
    for (const m of ordered) {
      if (await hasKey(m.id)) return m.id;
    }
    return null;
  }

  const service: AiService = {
    async listProviders() {
      return Promise.all(PROVIDER_IDS.map((id) => toConfig(id)));
    },

    async saveProvider(input: SaveProviderInput) {
      const entry = PROVIDER_CATALOG[input.id];
      if (input.apiKey !== undefined && input.id === "chatgpt_oauth") {
        throw new HayzenRpcError("Invalid", "ChatGPT uses sign-in, not an API key.");
      }
      const current = await readMeta(input.id);
      const baseUrl = input.baseUrl !== undefined ? input.baseUrl.trim() || undefined : current.baseUrl;
      if (baseUrl !== undefined) {
        let parsed: URL;
        try {
          parsed = new URL(baseUrl);
        } catch {
          throw new HayzenRpcError("Invalid", "Base URL must be a valid http:// or https:// URL");
        }
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
          throw new HayzenRpcError("Invalid", "Base URL must start with http:// or https://");
        }
      }
      if (input.apiKey !== undefined) {
        const key = input.apiKey.trim();
        if (key) await secrets.set(providerKeySecret(input.id), key);
        else await secrets.delete(providerKeySecret(input.id));
      }
      const enabled = input.enabled ?? (input.apiKey ? true : current.enabled);
      await writeMeta(input.id, {
        enabled,
        isDefault: input.isDefault ?? (current.isDefault || (enabled && !(await hasAnyDefault(input.id)))),
        model: input.model?.trim() || current.model || entry.defaultModel,
        baseUrl,
        accountEmail: current.accountEmail,
      });
      return toConfig(input.id);
    },

    async testProvider(id) {
      if (!(await hasKey(id))) {
        return {
          ok: false,
          message: id === "chatgpt_oauth" ? "Sign in with ChatGPT first." : "Add an API key first.",
        };
      }
      try {
        return await probeProvider(await resolveSpec(id), deps.fetch);
      } catch (err) {
        return { ok: false, message: safeErrorMessage(err) };
      }
    },

    async removeProvider(id) {
      if (id === "chatgpt_oauth") await chatGpt.signOut();
      else await secrets.delete(providerKeySecret(id));
      await store.saveProviderMeta(id, {
        enabled: false,
        isDefault: false,
        model: PROVIDER_CATALOG[id].defaultModel,
      });
      return toConfig(id);
    },

    chatGptStatus: () => chatGpt.status(),

    async chatGptSignIn() {
      const status = await chatGpt.signIn();
      if (status.signedIn) {
        const current = await readMeta("chatgpt_oauth");
        await writeMeta("chatgpt_oauth", {
          ...current,
          enabled: true,
          isDefault: current.isDefault || !(await hasAnyDefault("chatgpt_oauth")),
          accountEmail: status.email,
        });
      }
      return status;
    },

    async chatGptSignOut() {
      const status = await chatGpt.signOut();
      const current = await readMeta("chatgpt_oauth");
      await store.saveProviderMeta("chatgpt_oauth", {
        ...current,
        enabled: false,
        isDefault: false,
        accountEmail: undefined,
      });
      return status;
    },

    streamChat(input, signal) {
      return runChat(input, signal);
    },

    cancelChat(threadId) {
      const controller = activeChats.get(threadId);
      if (!controller) return false;
      controller.abort();
      return true;
    },

    close() {
      for (const controller of activeChats.values()) controller.abort();
      activeChats.clear();
      chatGpt.cancelSignIn();
    },
  };

  async function* runChat(
    input: Parameters<AiService["streamChat"]>[0],
    signal: AbortSignal,
  ): AsyncGenerator<ChatEvent> {
    const providerId = await pickProvider(input.providerId);
    if (!providerId) {
      yield {
        type: "error",
        threadId: input.threadId ?? (`thr_unsaved_${randomUUID()}` as ThreadId),
        code: "NoProvider",
        message: input.providerId
          ? `${PROVIDER_CATALOG[input.providerId].label} isn't connected yet. Open Settings → AI to finish setting it up.`
          : NO_PROVIDER_MESSAGE,
      };
      return;
    }

    // Thread: reuse or create.
    let threadId: ThreadId;
    let history: ReadonlyArray<ChatMessage> = [];
    if (input.threadId) {
      const existing = await store.getThread(input.threadId);
      if (!existing) {
        yield { type: "error", threadId: input.threadId, code: "NotFound", message: "That conversation no longer exists." };
        return;
      }
      threadId = existing.id;
      history = existing.messages;
      if (input.replaceFromMessageId) {
        // Regenerate / edit: drop the replaced user message and everything after it.
        const at = history.findIndex((m) => m.id === input.replaceFromMessageId);
        if (at < 0 || history[at]?.role !== "user") {
          yield { type: "error", threadId, code: "NotFound", message: "That message is no longer in this conversation." };
          return;
        }
        await store.truncateThread(threadId, input.replaceFromMessageId);
        history = history.slice(0, at);
      }
    } else if (input.replaceFromMessageId) {
      yield {
        type: "error",
        threadId: `thr_unsaved_${randomUUID()}` as ThreadId,
        code: "Invalid",
        message: "Replacing a message needs its conversation.",
      };
      return;
    } else {
      const title = input.prompt.replace(/\s+/g, " ").trim().slice(0, 60) || "New chat";
      threadId = (await store.createThread(title)).id;
    }

    await store.appendMessage({
      id: newMessageId(),
      threadId,
      role: "user",
      content: input.prompt,
      verifiedSourceIds: [],
      unverifiedClaims: false,
      toolCalls: [],
      proposedChangeIds: [],
      contextItems: [...(input.contextItems ?? [])],
      createdAt: new Date().toISOString(),
    });

    const controller = new AbortController();
    activeChats.get(threadId)?.abort();
    activeChats.set(threadId, controller);
    const onAbort = () => controller.abort();
    if (signal.aborted) controller.abort();
    else signal.addEventListener("abort", onAbort, { once: true });

    const assistantId = newMessageId();
    const allowedSourceIds = new Set<string>();
    const toolResults = new Map<string, ToolExecutionResult>();
    const toolCalls: ChatToolCallRecord[] = [];
    const proposedChangeIds: string[] = [];
    let text = "";
    let model = "";

    /** Verifies citations against this turn's tool results and saves the answer. */
    async function* finish(wasStopped: boolean): AsyncGenerator<ChatEvent> {
      const { verifiedSourceIds, invalidSourceIds } = verifyCitations(text, allowedSourceIds);
      const invalid = new Set(invalidSourceIds);
      const content = invalid.size
        ? text.replace(/\s?\[S:([A-Za-z0-9_.:-]+)\]/g, (m, id: string) => (invalid.has(id) ? "" : m))
        : text;
      for (const sourceId of verifiedSourceIds) {
        yield { type: "citation", threadId, sourceId };
      }
      const message = await store.appendMessage({
        id: assistantId,
        threadId,
        role: "assistant",
        content,
        verifiedSourceIds: [...verifiedSourceIds],
        unverifiedClaims: invalid.size > 0,
        toolCalls,
        proposedChangeIds,
        contextItems: [],
        providerId: providerId as AiProviderId,
        model,
        ...(wasStopped ? { stopped: true } : {}),
        createdAt: new Date().toISOString(),
      });
      yield { type: "done", threadId, message };
    }

    /** A stop keeps whatever already arrived; with nothing yet, the turn just ends. */
    async function* stopped(): AsyncGenerator<ChatEvent> {
      if (text.trim()) yield* finish(true);
      else yield { type: "error", threadId, code: "Cancelled", message: "Stopped." };
    }

    try {
      const spec = await resolveSpec(providerId, input.model);
      model = spec.model;
      const settings = await store.getSettings();
      const attachedContext = await buildAttachedContextBlock(input.contextItems, store);
      const turnPrompt = attachedContext ? `${input.prompt}\n${attachedContext}` : input.prompt;

      if (isLocalCliProvider(providerId)) {
        const { contextText, sourceIds } = await buildSemesterContext(store);
        for (const sid of sourceIds) allowedSourceIds.add(sid);
        const stream = streamLocalCliChat({
          id: providerId,
          model,
          systemPrompt: buildSystemPrompt({ now: new Date(), timezone: settings.timezone, level: schoolLevel(getUniversity(settings.universityId)) }),
          contextText,
          history,
          prompt: turnPrompt,
          signal: controller.signal,
        });
        for await (const delta of stream) {
          if (controller.signal.aborted) break;
          text += delta;
          yield { type: "text-delta", threadId, messageId: assistantId, delta };
        }
      } else {
        const languageModel = await modelFactory(spec);
        const { streamText, tool, jsonSchema } = await import("ai");

        const tools = Object.fromEntries(
          EAGER_HAYZEN_TOOLS.map((raw) => {
            const def = raw as unknown as HayzenToolDef;
            return [
              def.name,
              tool({
                description: def.description,
                parameters: jsonSchema<Record<string, unknown>>(toolJsonSchema(def.inputSchema) as never),
                execute: async (args: Record<string, unknown>, { toolCallId }) => {
                  const parsed = def.inputSchema.safeParse(args);
                  if (!parsed.success) {
                    const result: ToolExecutionResult = {
                      data: { error: "Invalid tool input", issues: parsed.error.issues.slice(0, 5) },
                      sourceIds: [],
                      summary: "Invalid tool input",
                    };
                    toolResults.set(toolCallId, result);
                    return result.data;
                  }
                  const result = await def.execute(parsed.data, store);
                  for (const id of result.sourceIds) allowedSourceIds.add(id);
                  toolResults.set(toolCallId, result);
                  return result.data;
                },
              }),
            ];
          }),
        );

        const messages = [
          ...history.slice(-HISTORY_LIMIT).map((m) => ({ role: m.role, content: m.content })),
          { role: "user" as const, content: turnPrompt },
        ];

        const result = streamText({
          model: languageModel,
          system: buildSystemPrompt({ now: new Date(), timezone: settings.timezone, level: schoolLevel(getUniversity(settings.universityId)) }),
          messages,
          tools,
          maxSteps: MAX_STEPS,
          abortSignal: controller.signal,
          providerOptions: { openai: { strictSchemas: false } },
        });

        for await (const part of result.fullStream) {
          if (controller.signal.aborted) break;
          switch (part.type) {
            case "text-delta":
              if (!part.textDelta) break;
              text += part.textDelta;
              yield { type: "text-delta", threadId, messageId: assistantId, delta: part.textDelta };
              break;
            case "tool-call":
              yield { type: "tool-call", threadId, toolCallId: part.toolCallId, name: part.toolName, input: part.args };
              break;
            case "tool-result": {
              const res = toolResults.get(part.toolCallId);
              const summary = res?.summary ?? "Done";
              toolCalls.push({ id: part.toolCallId, name: part.toolName, input: part.args, outputSummary: summary });
              yield { type: "tool-result", threadId, toolCallId: part.toolCallId, name: part.toolName, summary };
              if (res?.proposedChangeId) {
                proposedChangeIds.push(res.proposedChangeId);
                yield { type: "change-proposed", threadId, changeId: res.proposedChangeId, summary };
              }
              break;
            }
            case "error":
              throw part.error;
            default:
              break;
          }
        }
      }

      if (controller.signal.aborted) {
        yield* stopped();
        return;
      }
      yield* finish(false);
    } catch (err) {
      if (controller.signal.aborted) {
        yield* stopped();
      } else if (err instanceof HayzenRpcError) {
        yield { type: "error", threadId, code: err.code, message: safeErrorMessage(err) };
      } else {
        yield { type: "error", threadId, code: "ProviderError", message: safeErrorMessage(err) };
      }
    } finally {
      signal.removeEventListener("abort", onAbort);
      if (activeChats.get(threadId) === controller) activeChats.delete(threadId);
    }
  }

  return service;
}
