import type { AiCapabilities, AiProviderId, RpcOutput } from "@hayzen/contracts";
import type { LanguageModel } from "ai";
import { isLocalCliProvider, probeLocalCli } from "./local-cli.js";

/**
 * Provider catalog + lazy model factory. Provider SDKs are dynamically imported only when a model
 * is actually built, keeping startup RAM minimal.
 */

export interface ProviderCatalogEntry {
  readonly id: AiProviderId;
  readonly label: string;
  readonly requiresKey: boolean;
  readonly defaultModel: string;
  /** Model IDs the provider no longer serves; a saved one falls back to `defaultModel`. */
  readonly retiredModels?: readonly string[];
  readonly defaultBaseUrl?: string;
  readonly capabilities: AiCapabilities;
}

const cloud: AiCapabilities = { tools: true, streaming: true, vision: true, local: false };
const localSub: AiCapabilities = { tools: false, streaming: true, vision: false, local: true };

export const PROVIDER_CATALOG: Readonly<Record<AiProviderId, ProviderCatalogEntry>> = {
  chatgpt_oauth: {
    id: "chatgpt_oauth",
    label: "ChatGPT",
    requiresKey: true,
    defaultModel: "default",
    retiredModels: ["gpt-5-mini", "gpt-5"],
    capabilities: cloud,
  },
  claude_cli: {
    id: "claude_cli",
    label: "Claude (Local Subscription)",
    requiresKey: false,
    defaultModel: "default",
    capabilities: localSub,
  },
  agy_cli: {
    id: "agy_cli",
    label: "Antigravity / Gemini (Local Subscription)",
    requiresKey: false,
    defaultModel: "default",
    capabilities: localSub,
  },
  codex_cli: {
    id: "codex_cli",
    label: "Codex / ChatGPT (Local CLI)",
    requiresKey: false,
    defaultModel: "default",
    capabilities: localSub,
  },
  ollama: {
    id: "ollama",
    label: "Ollama (local)",
    requiresKey: false,
    defaultModel: "llama3.2",
    defaultBaseUrl: "http://127.0.0.1:11434/v1",
    capabilities: { tools: true, streaming: true, vision: false, local: true },
  },
  openai_compat: {
    id: "openai_compat",
    label: "OpenAI-compatible API",
    requiresKey: true,
    defaultModel: "gpt-4.1-mini",
    defaultBaseUrl: "https://api.openai.com/v1",
    capabilities: cloud,
  },
  anthropic: {
    id: "anthropic",
    label: "Claude (Anthropic API)",
    requiresKey: true,
    defaultModel: "claude-sonnet-5-5",
    // The previous default, retired 2026-11-30; keys saved before then still have it stored.
    retiredModels: ["claude-sonnet-4-5"],
    capabilities: cloud,
  },
  gemini: {
    id: "gemini",
    label: "Google Gemini (API key)",
    requiresKey: true,
    // Google retires this alias in favor of Flash-Lite; retain an explicit migration for saved configs.
    defaultModel: "gemini-3.5-flash-lite",
    retiredModels: ["gemini-2.5-flash"],
    capabilities: cloud,
  },
};

export const PROVIDER_IDS = Object.keys(PROVIDER_CATALOG) as ReadonlyArray<AiProviderId>;

export interface ModelSpec {
  readonly id: AiProviderId;
  readonly model: string;
  /** API key, or the ChatGPT OAuth access token for `chatgpt_oauth`. */
  readonly apiKey?: string | undefined;
  readonly baseUrl?: string | undefined;
}

export type ModelFactory = (spec: ModelSpec) => Promise<LanguageModel>;

const nonEmpty = (v: string | undefined): string | undefined =>
  v && v.trim() ? v.trim() : undefined;

export const createLanguageModel: ModelFactory = async (spec) => {
  const baseUrl = nonEmpty(spec.baseUrl);
  switch (spec.id) {
    case "chatgpt_oauth": {
      const { createOpenAI } = await import("@ai-sdk/openai");
      const openai = createOpenAI({
        apiKey: spec.apiKey ?? "",
        baseURL: "https://api.openai.com/v1",
      });
      return openai.responses(spec.model);
    }
    case "ollama": {
      const { createOpenAI } = await import("@ai-sdk/openai");
      const ollama = createOpenAI({
        apiKey: "ollama",
        baseURL: baseUrl ?? "http://127.0.0.1:11434/v1",
      });
      return ollama.chat(spec.model);
    }
    case "openai_compat": {
      const { createOpenAI } = await import("@ai-sdk/openai");
      const base = baseUrl ?? "https://api.openai.com/v1";
      const client = createOpenAI({
        apiKey: spec.apiKey ?? "",
        baseURL: base,
      });
      return client.chat(spec.model);
    }
    case "anthropic": {
      const { createAnthropic } = await import("@ai-sdk/anthropic");
      return createAnthropic({ apiKey: spec.apiKey ?? "" })(spec.model);
    }
    case "gemini": {
      const { createGoogleGenerativeAI } = await import("@ai-sdk/google");
      return createGoogleGenerativeAI({ apiKey: spec.apiKey ?? "" })(spec.model);
    }
    case "claude_cli":
    case "agy_cli":
    case "codex_cli":
      throw new Error(`${spec.id} runs via local subscription CLI, not createLanguageModel.`);
  }
};

/** Lightweight connectivity check: lists models without spending tokens. */
export async function probeProvider(
  spec: ModelSpec,
  fetchImpl: typeof globalThis.fetch = globalThis.fetch,
): Promise<RpcOutput<"ai.provider.test">> {
  if (isLocalCliProvider(spec.id)) {
    return probeLocalCli(spec.id);
  }
  const baseUrl = nonEmpty(spec.baseUrl);
  let url: string;
  const headers: Record<string, string> = { accept: "application/json" };
  switch (spec.id) {
    case "chatgpt_oauth":
    case "openai_compat":
      url = `${(spec.id === "chatgpt_oauth" ? undefined : baseUrl) ?? "https://api.openai.com/v1"}/models`;
      headers.authorization = `Bearer ${spec.apiKey ?? ""}`;
      break;
    case "ollama":
      url = `${baseUrl ?? "http://127.0.0.1:11434/v1"}/models`;
      break;
    case "anthropic":
      url = "https://api.anthropic.com/v1/models?limit=100";
      headers["x-api-key"] = spec.apiKey ?? "";
      headers["anthropic-version"] = "2023-06-01";
      break;
    case "gemini":
      url = "https://generativelanguage.googleapis.com/v1beta/models?pageSize=200";
      headers["x-goog-api-key"] = spec.apiKey ?? "";
      break;
  }
  let res: Response;
  try {
    res = await fetchImpl(url.replace(/([^:])\/\/+/g, "$1/"), {
      headers,
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    return {
      ok: false,
      message:
        spec.id === "ollama"
          ? "Couldn't reach Ollama. Is it running? (ollama serve)"
          : "Couldn't reach the provider. Check your connection and base URL.",
    };
  }
  if (res.status === 401 || res.status === 403) {
    if (spec.id === "chatgpt_oauth") {
      return {
        ok: false,
        message: "ChatGPT denied model access. Sign in again in Settings.",
        models: [],
      };
    }
    return { ok: false, message: "The provider rejected the credentials." };
  }
  if (!res.ok) {
    return { ok: false, message: `The provider responded with HTTP ${res.status}.` };
  }
  const body: unknown = await res.json().catch(() => null);
  if (spec.id === "chatgpt_oauth") {
    const choices = new Map<string, string>();
    const list = (body as { models?: unknown } | null)?.models;
    for (const item of Array.isArray(list) ? list : []) {
      if (item?.visibility !== "list" || typeof item.slug !== "string") continue;
      const id = item.slug.trim();
      if (!id || id.length > 160 || choices.has(id)) continue;
      const label = typeof item.display_name === "string" ? item.display_name.trim() : "";
      choices.set(id, label || id);
    }
    if (!choices.size)
      return { ok: false, message: "ChatGPT returned no available models.", models: [] };
    return {
      ok: true,
      message: "Connected to ChatGPT.",
      models: [...choices.keys()],
      modelNames: Object.fromEntries(choices),
    };
  }
  const choices = catalogModels(spec.id, body);
  const models = [...choices.keys()];
  return {
    ok: true,
    message: models.length
      ? `Connected. ${models.length} models listed by this provider.`
      : "Connected. This provider returned no selectable models.",
    models,
    modelNames: Object.fromEntries(choices),
  };
}

function catalogModels(provider: AiProviderId, body: unknown): Map<string, string> {
  const out = new Map<string, string>();
  if (!body || typeof body !== "object") return out;
  const b = body as { data?: unknown; models?: unknown };
  const list = Array.isArray(b.data) ? b.data : Array.isArray(b.models) ? b.models : [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const rec = item as {
      id?: unknown;
      name?: unknown;
      display_name?: unknown;
      displayName?: unknown;
      supportedGenerationMethods?: unknown;
    };
    const raw =
      typeof rec.id === "string"
        ? rec.id.trim()
        : typeof rec.name === "string"
          ? rec.name.trim()
          : "";
    if (!raw || raw.length > 160) continue;
    if (
      provider === "gemini" &&
      Array.isArray(rec.supportedGenerationMethods) &&
      !rec.supportedGenerationMethods.includes("generateContent")
    )
      continue;
    const id = provider === "gemini" ? raw.replace(/^models\//, "") : raw;
    if (!id || out.has(id)) continue;
    // OpenAI's own /models catalog includes speech/embeddings/images/etc. They aren't chat models.
    if (
      provider === "openai_compat" &&
      /^(?:text-embedding-|whisper-|tts-|dall-e-|gpt-image-|omni-moderation-|text-moderation-|sora-)|^gpt-.*(?:realtime|audio|transcri|\btts\b)/i.test(
        id,
      )
    )
      continue;
    const name =
      typeof rec.display_name === "string"
        ? rec.display_name
        : typeof rec.displayName === "string"
          ? rec.displayName
          : id;
    out.set(id, name.trim() || id);
    if (out.size === 200) break;
  }
  return out;
}
