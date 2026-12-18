import { useEffect, useState } from "react";
import { Button } from "~/components/ui/button";
import { Switch } from "~/components/ui/switch";
import { useHayzen } from "~/state/store";

export function Privacy({ notice = false }: { readonly notice?: boolean }) {
  const { settings, updateSettings, transport } = useHayzen();
  const [available, setAvailable] = useState<boolean>();
  const [choice, setChoice] = useState(true);
  const [pending, setPending] = useState<string>();
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const hidden = notice && settings?.shareUsage !== null;
  useEffect(() => {
    if (hidden) return;
    let live = true;
    transport.call("analytics.preview", {}).then(
      (r) => {
        if (live) setAvailable(r.available);
      },
      () => {
        if (live) setError(true);
      },
    );
    return () => {
      live = false;
    };
  }, [transport, hidden]);
  async function save(shareUsage: boolean) {
    setError(false);
    setBusy(true);
    setPending(undefined);
    try {
      await updateSettings({ shareUsage });
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  if (hidden || !settings || (notice && !available)) return null;
  const first = settings.shareUsage === null;
  return (
    <section className={notice ? "shrink-0 border-b border-border bg-bg px-4 py-3" : "py-3"}>
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-52 flex-1 text-xs text-muted-foreground">
          <label htmlFor="share-usage" className="mb-1 block text-sm font-medium text-foreground">
            Share usage statistics
          </label>
          Help prioritize university support and improve performance. Sends your synced university,
          app version and OS family, AI provider, known model, reasoning setting, token and image
          counts, timings and error counts. Monthly random IDs count installations. No messages,
          files or grades.{" "}
          <a
            className="underline"
            href="https://analytics.hayzen.ca/privacy"
            target="_blank"
            rel="noreferrer"
          >
            Privacy policy
          </a>
          {first && available && (
            <p className="mt-1">
              Nothing is sent until you continue. Change this anytime in Settings → Privacy.
            </p>
          )}
          {available === false && (
            <p className="mt-1">Reporting is disabled in this environment.</p>
          )}
          {error && <p role="alert">Could not load or save usage sharing. Please try again.</p>}
        </div>
        <Switch
          id="share-usage"
          disabled={!available || busy}
          checked={!!available && (first ? choice : settings.shareUsage === true)}
          onCheckedChange={(value) => (first ? setChoice(value) : void save(value))}
        />
        {first && available && (
          <Button size="sm" disabled={busy} onClick={() => void save(choice)}>
            Continue
          </Button>
        )}
      </div>
      {!notice && available && settings.shareUsage && (
        <div className="mt-2">
          <Button
            size="xs"
            variant="ghost"
            onClick={async () => {
              try {
                const snapshot = await transport.call("analytics.preview", {});
                setPending(
                  snapshot.pending.length
                    ? JSON.stringify(snapshot.pending, null, 2)
                    : "No reports queued.",
                );
              } catch {
                setError(true);
              }
            }}
          >
            {pending ? "Refresh queued reports" : "View queued reports"}
          </Button>
          {pending && (
            <pre className="mt-2 max-h-60 overflow-auto rounded border border-border p-3 text-xs">
              {pending}
            </pre>
          )}
        </div>
      )}
    </section>
  );
}
