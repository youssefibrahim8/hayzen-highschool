import type { AiProviderId, ProviderConfig, ReasoningEffort } from "@hayzen/contracts";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import type { RpcTransport } from "~/rpc/client";
import { useHayzen } from "~/state/store";
import { providerList } from "./providerList";

export const PROVIDER_SHORT: Readonly<Record<AiProviderId, string>> = {
  chatgpt_oauth: "ChatGPT",
  claude_cli: "Claude Code",
  agy_cli: "Antigravity",
  codex_cli: "Codex CLI",
  ollama: "Ollama",
  openai_compat: "OpenAI-compatible",
  anthropic: "Anthropic API",
  gemini: "Gemini API",
};

export const PROVIDER_GROUP: Readonly<
  Record<AiProviderId, "Subscriptions" | "Local" | "API keys">
> = {
  chatgpt_oauth: "Subscriptions",
  claude_cli: "Subscriptions",
  agy_cli: "Subscriptions",
  codex_cli: "Subscriptions",
  ollama: "Local",
  openai_compat: "API keys",
  anthropic: "API keys",
  gemini: "API keys",
};

type ModelCatalog = { models: string[]; names: Record<string, string>; error: string | null };

export function modelChoices(
  catalog: ModelCatalog | null,
  configured: string,
  chosen: string,
): string[] {
  // A successful listing, even if empty, is stronger than an old saved selection.
  return [
    ...new Set((catalog && !catalog.error ? catalog.models : [configured, chosen]).filter(Boolean)),
  ];
}

/** Discover account- or machine-specific IDs without generating a reply. */
export function useProviderModelCatalog(provider: ProviderConfig | undefined, enabled: boolean) {
  const { transport, status } = useHayzen();
  const id = provider?.id;
  const base = provider?.baseUrl;
  const [state, setState] = useState<{
    id: AiProviderId;
    base: string | undefined;
    catalog: ModelCatalog;
  } | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    setState(null);
    if (!enabled || !id || status.kind !== "open") return;
    let alive = true;
    transport.call("ai.provider.test", { id }).then(
      (r) =>
        alive &&
        setState({
          id,
          base,
          catalog: {
            models: r.models ?? [],
            names: r.modelNames ?? {},
            error: r.ok ? null : r.message,
          },
        }),
      () =>
        alive &&
        setState({
          id,
          base,
          catalog: { models: [], names: {}, error: "Couldn’t load this provider’s model list." },
        }),
    );
    return () => {
      alive = false;
    };
  }, [enabled, id, base, provider?.hasKey, transport, status.kind, attempt]);
  return {
    catalog: state?.id === id && state?.base === base ? (state?.catalog ?? null) : null,
    retry: () => setAttempt((n) => n + 1),
  };
}

/** Providers whose CLI takes a reasoning effort, the levels it takes, and the one it uses unasked. */
export const EFFORTS: Partial<
  Record<
    AiProviderId,
    { readonly levels: readonly ReasoningEffort[]; readonly fallback: ReasoningEffort }
  >
> = {
  claude_cli: { levels: ["low", "medium", "high", "xhigh", "max"], fallback: "medium" },
  codex_cli: { levels: ["low", "medium", "high", "xhigh"], fallback: "medium" },
};

export const EFFORT_LABEL: Readonly<Record<ReasoningEffort, string>> = {
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra High",
  max: "Max",
};

export function isReady(p: ProviderConfig): boolean {
  return !p.unavailable && p.enabled && (p.hasKey || !p.requiresKey);
}

export interface ComposerPrefs {
  readonly providerId: AiProviderId | null;
  readonly models: Partial<Record<AiProviderId, string>>;
  readonly efforts: Partial<Record<AiProviderId, ReasoningEffort>>;
}

const PREFS_KEY = "hayzen.composer.v1";

function loadPrefs(): ComposerPrefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<ComposerPrefs>;
      return {
        providerId: parsed.providerId ?? null,
        models: parsed.models ?? {},
        efforts: parsed.efforts ?? {},
      };
    }
  } catch {
    // ignore
  }
  return { providerId: null, models: {}, efforts: {} };
}

function savePrefs(p: ComposerPrefs): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(p));
  } catch {
    // ignore
  }
}

export function useProviderList() {
  const { transport, status } = useHayzen();
  const list = providerList(transport);
  const snapshot = useSyncExternalStore(list.subscribe, list.snapshot);
  useEffect(() => {
    if (status.kind === "open") void list.refresh();
  }, [list, status.kind]);
  return { ...snapshot, refresh: list.refresh };
}

type ChatGptCatalog = {
  models: string[];
  names: Record<string, string>;
  error: string | null;
};

const chatGptCatalogCache = new WeakMap<RpcTransport, ChatGptCatalog>();

function useChatGptModels(enabled: boolean) {
  const { transport, status } = useHayzen();
  const [catalog, setCatalog] = useState<ChatGptCatalog | null>(() =>
    enabled ? (chatGptCatalogCache.get(transport) ?? null) : null,
  );
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!enabled || status.kind !== "open") {
      if (!enabled) {
        chatGptCatalogCache.delete(transport);
        setCatalog(null);
      }
      return;
    }
    const cached = attempt === 0 ? chatGptCatalogCache.get(transport) : undefined;
    if (cached && !cached.error && cached.models.length > 0) {
      setCatalog(cached);
      return;
    }
    if (attempt > 0) {
      chatGptCatalogCache.delete(transport);
      setCatalog(null);
    }
    let alive = true;
    transport.call("ai.provider.test", { id: "chatgpt_oauth" }).then(
      (r) => {
        if (!alive) return;
        const next: ChatGptCatalog = {
          models: r.models ?? [],
          names: r.modelNames ?? {},
          error: r.ok ? null : r.message,
        };
        if (r.ok && next.models.length > 0) chatGptCatalogCache.set(transport, next);
        setCatalog(next);
      },
      () => alive && setCatalog({ models: [], names: {}, error: "Couldn't load ChatGPT models." }),
    );
    return () => {
      alive = false;
    };
  }, [enabled, transport, status.kind, attempt]);
  return { catalog, retry: () => setAttempt((n) => n + 1) };
}

export function useProviders() {
  const { mode } = useHayzen();
  const { providers, error, refresh } = useProviderList();
  const [prefs, setPrefsState] = useState<ComposerPrefs>(loadPrefs);
  const setPrefs = useCallback((p: ComposerPrefs) => {
    setPrefsState(p);
    savePrefs(p);
  }, []);
  const ready = (providers ?? []).filter(isReady);
  const chatGpt = useChatGptModels(ready.some((p) => p.id === "chatgpt_oauth"));
  const preferred =
    providers?.find((p) => p.id === prefs.providerId && p.enabled) ??
    providers?.find((p) => p.isDefault && p.enabled);
  const unavailable = preferred?.unavailable ? preferred : null;
  const selected = unavailable
    ? null
    : (ready.find((p) => p.id === prefs.providerId) ??
      ready.find((p) => p.isDefault) ??
      ready[0] ??
      null);
  const modelFor = (p: ProviderConfig) => {
    const saved = prefs.models[p.id] ?? p.model;
    const preferred =
      p.id === "gemini" && saved === "gemini-2.5-flash" ? "gemini-3.5-flash-lite" : saved;
    if (p.id !== "chatgpt_oauth") return preferred;
    const models = chatGpt.catalog?.models ?? [];
    return models.includes(preferred) ? preferred : (models[0] ?? "");
  };
  const model = selected ? modelFor(selected) : "";
  const effort = selected ? prefs.efforts[selected.id] : undefined;
  return {
    providers,
    error,
    refresh,
    ready,
    selected,
    unavailable,
    model,
    modelFor,
    chatGpt,
    effort,
    prefs,
    setPrefs,
    offline: mode === "offline",
  };
}

export type ProviderState = ReturnType<typeof useProviders>;
