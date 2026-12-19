import type { AiProviderId, ProviderConfig, ReasoningEffort } from "@hayzen/contracts";
import { useNavigate } from "@tanstack/react-router";
import { CheckIcon, PlusIcon, SearchIcon, SparklesIcon } from "lucide-react";
import { useMemo, useState } from "react";

import { MOD_KEY } from "~/components/bits";
import { ProviderLogo } from "~/components/ProviderLogo";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { cn } from "~/lib/utils";
import { ComposerControl } from "./ComposerControl";
import { catalogModelName, modelShortName } from "./modelName";
import {
  EFFORT_LABEL,
  EFFORTS,
  isReady,
  modelChoices,
  PROVIDER_GROUP,
  PROVIDER_SHORT,
  useProviderModelCatalog,
  type ProviderState,
} from "./providers";

const GROUP_ORDER = ["Subscriptions", "Local", "API keys"] as const;

function shortcut(n: number): string {
  return MOD_KEY === "⌘" ? `⌘${n}` : `Ctrl+${n}`;
}

/** "default" means the CLI picks; name it after the provider instead of the word. */
function shortLabel(provider: ProviderConfig, model: string): string {
  return !model || model === "default" ? PROVIDER_SHORT[provider.id] : modelShortName(model);
}

/**
 * Provider and model picker, laid out like t3code's: providers down a rail on the left, the chosen
 * provider's models in the middle, and its reasoning levels on the right when it takes one.
 */
export function ModelPicker({
  state,
  disabled,
}: {
  readonly state: ProviderState;
  readonly disabled: boolean;
}) {
  const navigate = useNavigate();
  const { providers, selected, model, prefs, setPrefs } = state;
  const [open, setOpen] = useState(false);
  const [browsing, setBrowsing] = useState<AiProviderId | null>(null);
  const [query, setQuery] = useState("");

  const ordered = useMemo(
    () =>
      GROUP_ORDER.flatMap((group) =>
        (providers ?? []).filter((p) => PROVIDER_GROUP[p.id] === group),
      ),
    [providers],
  );
  const browsed = ordered.find((p) => p.id === browsing) ?? selected ?? state.unavailable;
  const browsedModel = browsed ? state.modelFor(browsed) : "";
  const isChatGpt = browsed?.id === "chatgpt_oauth";
  const ready = !!browsed && isReady(browsed);
  const other = useProviderModelCatalog(browsed ?? undefined, open && ready && !isChatGpt);
  const { catalog, retry } = isChatGpt ? state.chatGpt : other;
  const label = (id: string) => catalogModelName(id, catalog?.names[id]);
  const trigger =
    selected?.id === "chatgpt_oauth"
      ? model
        ? modelShortName(model, state.chatGpt.catalog?.names[model])
        : "ChatGPT"
      : selected && shortLabel(selected, model);
  const efforts = browsed ? EFFORTS[browsed.id] : undefined;
  const browsedEffort =
    browsed && efforts ? (prefs.efforts[browsed.id] ?? efforts.fallback) : undefined;

  const models = (() => {
    if (!browsed) return [];
    const all = isChatGpt
      ? (catalog?.models ?? [])
      : modelChoices(catalog, browsed.model, browsedModel);
    // Where an installed CLI only reports family aliases/default, retain the account's explicit setting.
    const cli =
      browsed.id === "claude_cli" || browsed.id === "agy_cli" || browsed.id === "codex_cli";
    const unique = [...new Set(cli && !isChatGpt ? [...all, browsedModel].filter(Boolean) : all)];
    const q = query.trim().toLowerCase();
    return q
      ? unique.filter((m) => m.toLowerCase().includes(q) || label(m).toLowerCase().includes(q))
      : unique;
  })();

  const choose = (provider: ProviderConfig, modelId: string) => {
    const next = { ...prefs.models };
    if (!modelId || modelId === provider.model) delete next[provider.id];
    else next[provider.id] = modelId;
    setPrefs({ ...prefs, providerId: provider.id, models: next });
    setOpen(false);
  };

  const chooseEffort = (provider: ProviderConfig, level: ReasoningEffort) => {
    const next = { ...prefs.efforts };
    if (level === EFFORTS[provider.id]?.fallback) delete next[provider.id];
    else next[provider.id] = level;
    setPrefs({ ...prefs, providerId: provider.id, efforts: next });
    setOpen(false);
  };

  const manage = () => {
    setOpen(false);
    void navigate({ to: "/settings", hash: "ai" });
  };

  const selectedEfforts = selected ? EFFORTS[selected.id] : undefined;
  const triggerEffort =
    selected && selectedEfforts ? EFFORT_LABEL[state.effort ?? selectedEfforts.fallback] : null;

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          setBrowsing(null);
          setQuery("");
        }
      }}
    >
      <PopoverTrigger
        render={
          <ComposerControl
            size="sm"
            disabled={disabled}
            aria-label={
              selected
                ? [
                    PROVIDER_SHORT[selected.id],
                    trigger !== PROVIDER_SHORT[selected.id] ? trigger : null,
                    triggerEffort ? `${triggerEffort} reasoning` : null,
                  ]
                    .filter(Boolean)
                    .join(", ")
                : "Choose an AI provider"
            }
            className="min-w-0 max-w-64 shrink whitespace-nowrap"
          />
        }
      >
        {selected ? (
          <ProviderLogo id={selected.id} />
        ) : (
          <SparklesIcon aria-hidden="true" className="size-4 text-primary" />
        )}
        <span
          data-composer-control-label
          className="min-w-0 truncate font-semibold text-foreground"
        >
          {trigger ?? "Choose AI"}
        </span>
        {triggerEffort && (
          <span className="font-normal text-muted-foreground">{triggerEffort}</span>
        )}
      </PopoverTrigger>
      <PopoverPopup
        side="top"
        align="end"
        sideOffset={8}
        padding="none"
        aria-label="Choose AI model"
        className="w-[min(36rem,calc(100vw-2rem))]"
      >
        <div
          className="flex h-80 min-h-0"
          onKeyDown={(e) => {
            if (!(e.ctrlKey || e.metaKey) || !/^[1-9]$/.test(e.key) || !browsed || !ready) return;
            const pick = models[Number(e.key) - 1];
            if (!pick) return;
            e.preventDefault();
            choose(browsed, pick);
          }}
        >
          <nav
            aria-label="AI providers"
            className="flex w-12 flex-none flex-col items-center gap-1 border-r border-border/70 py-2"
          >
            {ordered.map((p) => {
              const current = browsed?.id === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  title={PROVIDER_SHORT[p.id]}
                  aria-label={PROVIDER_SHORT[p.id]}
                  aria-pressed={current}
                  onClick={() => {
                    setBrowsing(p.id);
                    setQuery("");
                  }}
                  className={cn(
                    "relative grid size-9 cursor-pointer place-items-center rounded-lg outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring",
                    current &&
                      "bg-accent before:absolute before:-right-1.5 before:h-5 before:w-0.5 before:rounded-full before:bg-foreground",
                  )}
                >
                  <ProviderLogo
                    id={p.id}
                    className={cn("size-4.5", !isReady(p) && "opacity-40 grayscale")}
                  />
                </button>
              );
            })}
            <button
              type="button"
              title="Add or manage providers"
              aria-label="Add or manage providers"
              onClick={manage}
              className="mt-auto grid size-9 cursor-pointer place-items-center rounded-lg text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            >
              <PlusIcon className="size-4.5" />
            </button>
          </nav>

          <div className="flex min-w-0 flex-1 flex-col">
            <label className="flex h-11 flex-none items-center gap-2 border-b border-border/70 px-3 text-muted-foreground">
              <SearchIcon className="size-4 shrink-0" aria-hidden="true" />
              <input
                autoFocus
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && browsed && ready) {
                    e.preventDefault();
                    if (models[0]) choose(browsed, models[0]);
                  }
                }}
                placeholder="Search models…"
                spellCheck={false}
                aria-label="Search models"
                className="h-full min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
              />
            </label>
            <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
              {state.error && (
                <p className="px-3 py-2 text-xs text-muted-foreground">
                  {state.error}{" "}
                  <button type="button" className="underline" onClick={() => void state.refresh()}>
                    Retry
                  </button>
                </p>
              )}
              {!browsed ? (
                <p className="px-3 py-6 text-center text-sm text-muted-foreground">
                  {providers === null
                    ? "Loading connections…"
                    : !state.error && "Choose a provider to set up."}
                </p>
              ) : browsed.unavailable ? (
                <p className="px-3 py-6 text-center text-sm text-muted-foreground">
                  Couldn't check {PROVIDER_SHORT[browsed.id]}.{" "}
                  <button type="button" className="underline" onClick={() => void state.refresh()}>
                    Retry
                  </button>
                </p>
              ) : !ready ? (
                <div className="px-3 py-6 text-center text-sm text-muted-foreground">
                  <p>{PROVIDER_SHORT[browsed.id]} isn't set up yet.</p>
                  <button
                    type="button"
                    className="mt-2 cursor-pointer font-medium text-foreground underline-offset-4 hover:underline"
                    onClick={manage}
                  >
                    Set it up in Settings
                  </button>
                </div>
              ) : (
                <>
                  {!catalog && (
                    <p className="p-3 text-xs text-muted-foreground">
                      Checking the provider’s model list…
                    </p>
                  )}
                  {catalog?.error && (
                    <p className="p-3 text-xs text-muted-foreground">
                      {catalog.error}{" "}
                      <button type="button" className="underline" onClick={retry}>
                        Retry
                      </button>
                    </p>
                  )}
                  {!isChatGpt &&
                    catalog &&
                    !catalog.error &&
                    browsedModel &&
                    !catalog.models.includes(browsedModel) && (
                      <p className="p-3 text-xs text-muted-foreground">
                        Your saved model wasn’t listed by this provider. Choose a listed model or
                        check its exact ID in Settings.
                      </p>
                    )}
                  {models.map((m, i) => {
                    const active = selected?.id === browsed.id && m === browsedModel;
                    return (
                      <button
                        key={m}
                        type="button"
                        title={m}
                        onClick={() => choose(browsed, m)}
                        className="flex h-9 w-full cursor-pointer items-center gap-2.5 rounded-md px-2.5 text-left text-sm outline-none hover:bg-accent focus-visible:bg-accent"
                      >
                        <ProviderLogo id={browsed.id} className="size-4" />
                        <span className="min-w-0 truncate font-medium">{label(m)}</span>
                        {active && (
                          <CheckIcon
                            className="size-3.5 flex-none text-muted-foreground"
                            aria-label="Selected"
                          />
                        )}
                        <span className="flex-1" />
                        {i < 9 && (
                          <kbd className="flex-none rounded border border-border/70 bg-muted/60 px-1.5 font-sans text-[0.7rem] text-muted-foreground">
                            {shortcut(i + 1)}
                          </kbd>
                        )}
                      </button>
                    );
                  })}
                  {models.length === 0 && !!catalog && !catalog.error && (
                    <p className="px-3 py-6 text-center text-sm text-muted-foreground">
                      No matching models. Check the provider in Settings.
                    </p>
                  )}
                </>
              )}
            </div>
          </div>

          {browsed && ready && efforts && (
            <div className="flex w-52 flex-none flex-col border-l border-border/70">
              <div className="flex h-11 flex-none items-center justify-between gap-2 px-3 text-sm text-muted-foreground">
                <span>Reasoning</span>
                <span className="truncate text-xs">{shortLabel(browsed, browsedModel)}</span>
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto p-1.5 pt-0">
                {efforts.levels.map((level) => (
                  <button
                    key={level}
                    type="button"
                    onClick={() => chooseEffort(browsed, level)}
                    className="flex h-9 w-full cursor-pointer items-center gap-2 rounded-md px-2.5 text-left text-sm outline-none hover:bg-accent focus-visible:bg-accent"
                  >
                    <span className="flex-1">{EFFORT_LABEL[level]}</span>
                    {level === efforts.fallback && (
                      <span className="text-xs text-muted-foreground">Default</span>
                    )}
                    {level === browsedEffort && (
                      <CheckIcon className="size-3.5 text-muted-foreground" aria-label="Selected" />
                    )}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </PopoverPopup>
    </Popover>
  );
}
