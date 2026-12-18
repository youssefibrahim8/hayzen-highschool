import type { BrowserCommand, BrowserState } from "@hayzen/contracts";
import { useAttachToAi } from "~/components/chat/ComposerContextChips";
import { Paperclip, ArrowLeft, ArrowRight, ExternalLink, Globe, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { SideTab } from "~/state/store";
import { Button } from "~/components/ui/button";

export function BrowserTab({ tab, active }: { tab: SideTab; active: boolean }) {
  const attach = useAttachToAi();
  const frame = useRef<HTMLDivElement>(null);
  const [address, setAddress] = useState(tab.url ?? "");
  const [state, setState] = useState<BrowserState>();
  const [error, setError] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const update = useCallback(
    (s?: BrowserState) => {
      if (!s || s.id !== tab.id) return;
      setState(s);
      if (document.activeElement !== input.current && s.url) setAddress(s.url);
    },
    [tab.id],
  );
  const run = useCallback(
    (action: BrowserCommand["action"], url?: string) => {
      setError("");
      return window.hayzen
        ?.browser?.({ id: tab.id, action, url, universityId: tab.universityId })
        .then(update)
        .catch((e) => setError(String(e)));
    },
    [tab.id, tab.universityId, update],
  );

  useEffect(() => {
    const dispose = window.hayzen?.onBrowser?.(update);
    void run("create", tab.url);
    return dispose;
  }, [tab.url, run, update]);

  useEffect(() => {
    if (active && !tab.url && tab.id.startsWith("browser:") && !input.current?.value) {
      input.current?.focus({ preventScroll: true });
    }
  }, [active, tab.id, tab.url]);

  const ready = !!state?.url;
  useEffect(() => {
    const host = frame.current;
    const send = window.hayzen?.browser;
    if (!host || !send || !active || !ready) return;
    let previous = "";
    let raf = 0;
    const sync = () => {
      raf = 0;
      const { x, y, width, height } = host.getBoundingClientRect();
      const covered = document.querySelector(
        '[role="dialog"],[role="menu"],[role="alertdialog"],[role="listbox"]',
      );
      const key = covered ? "hide" : `${x},${y},${width},${height}`;
      if (key !== previous) {
        previous = key;
        void send({
          id: tab.id,
          action: covered ? "hide" : "bounds",
          rect: { x, y, width, height },
        });
      }
    };
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(sync);
    };
    sync();
    const ro = new ResizeObserver(schedule);
    ro.observe(host);
    if (host.parentElement) ro.observe(host.parentElement);
    const desk = host.closest("[data-desk]");
    if (desk) ro.observe(desk);
    const mo = new MutationObserver(schedule);
    mo.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["role", "data-open", "hidden"],
    });
    window.addEventListener("resize", schedule);
    window.addEventListener("scroll", schedule, true);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      ro.disconnect();
      mo.disconnect();
      window.removeEventListener("resize", schedule);
      window.removeEventListener("scroll", schedule, true);
      void send({ id: tab.id, action: "hide" });
    };
  }, [active, ready, tab.id]);

  if (!window.hayzen?.browser)
    return (
      <div className="p-5 text-sm text-muted-foreground">
        {tab.url ? (
          <a className="underline" href={tab.url} target="_blank" rel="noreferrer">
            Open resource in browser
          </a>
        ) : (
          "Browser tabs are available in Hayzen Desktop."
        )}
      </div>
    );
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <form
        className="flex items-center gap-1 border-b p-2"
        onSubmit={(e) => {
          e.preventDefault();
          const raw = address.trim();
          if (!raw) return;
          const url = /^https?:\/\//i.test(raw)
            ? raw
            : /^[^\s/]+\.[^\s]+/.test(raw)
              ? "https://" + raw
              : "https://duckduckgo.com/?q=" + encodeURIComponent(raw);
          input.current?.blur();
          void run("navigate", url);
        }}
      >
        {(
          [
            ["back", ArrowLeft],
            ["forward", ArrowRight],
            ["reload", RefreshCw],
          ] as const
        ).map(([action, Icon]) => (
          <Button
            key={action}
            type="button"
            size="icon-xs"
            variant="ghost-muted"
            aria-label={action}
            onClick={() => void run(action)}
          >
            <Icon className={action === "reload" && state?.loading ? "animate-spin" : ""} />
          </Button>
        ))}
        <input
          ref={input}
          aria-label="Address or search"
          className="h-7 min-w-0 flex-1 rounded-md bg-muted px-2 text-xs"
          placeholder="Search or enter address"
          value={address}
          readOnly={!!tab.universityId}
          onFocus={(e) => e.target.select()}
          onChange={(e) => setAddress(e.target.value)}
        />
        <Button
          size="icon-xs"
          type="button"
          variant="ghost-muted"
          aria-label="Attach selection or page excerpt"
          title="Attach selected text or first 1,000 characters"
          disabled={!state?.url}
          onClick={async () => {
            const page = await window.hayzen?.browser?.({ id: tab.id, action: "share" });
            if (
              !page?.excerpt ||
              !attach({
                kind: "selection",
                id: crypto.randomUUID(),
                label: page.title,
                excerpt: page.excerpt,
              })
            )
              setError("Could not attach this text.");
          }}
        >
          <Paperclip />
        </Button>
        <Button
          size="icon-xs"
          type="button"
          variant="ghost-muted"
          aria-label="Open externally"
          disabled={!state?.url}
          onClick={() => state?.url && void window.hayzen?.openExternal(state.url)}
        >
          <ExternalLink />
        </Button>
      </form>
      {state?.agent && (
        <div className="flex items-center justify-between border-b px-3 py-1 text-xs">
          {state.controlled ? "Hayzen is browsing" : "You have control"}
          <Button
            size="xs"
            variant="ghost"
            onClick={() => void run(state.controlled ? "take" : "release")}
          >
            {state.controlled ? "Take control" : "Return control"}
          </Button>
        </div>
      )}
      {(error || state?.error) && (
        <p className="px-3 py-2 text-xs text-destructive">{error || state?.error}</p>
      )}
      <div className="relative flex min-h-0 flex-1 items-center justify-center" ref={frame}>
        {!state?.url && <Globe className="size-8 text-muted-foreground" />}
      </div>
    </div>
  );
}
