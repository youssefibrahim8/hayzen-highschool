import { FlaskConical } from "lucide-react";
import { useState } from "react";
import { Button } from "~/components/ui/button";
import { errorMessage } from "~/rpc/client";
import { useHayzen, useUi } from "~/state/store";

/** Persistent while the semester is the isolated demo — demo data is never mistaken for real data. */
export function DemoBanner() {
  const { semester, mutate } = useHayzen();
  const { setConnectOpen } = useUi();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // One click arms it, a second clears: the sample is gone from Today the moment it runs.
  const [armed, setArmed] = useState(false);
  if (semester?.origin !== "demo") return null;

  return (
    <div className="flex flex-none flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-border/70 bg-primary/8 px-4 py-1.5 text-xs folder:border-b-[1.5px] folder:border-border folder:bg-transparent folder:px-5 folder:text-[0.8125rem]">
      <span className="flex items-center gap-1.5 font-semibold text-primary folder:font-bold folder:text-foreground">
        <FlaskConical className="size-3.5" /> Demo semester
      </span>
      <span className="text-muted-foreground">Sample data, stored separately from your own.</span>
      {error && <span className="text-destructive-foreground">{error}</span>}
      <span className="ml-auto flex items-center gap-1.5">
        <Button size="xs" className="folder:font-bold" onClick={() => setConnectOpen(true)}>
          Connect your school
        </Button>
        <Button
          size="xs"
          variant="ghost"
          disabled={busy}
          onBlur={() => setArmed(false)}
          onClick={async () => {
            if (!armed) {
              setArmed(true);
              return;
            }
            setBusy(true);
            setError(null);
            try {
              await mutate("demo.clear");
            } catch (e) {
              setError(errorMessage(e));
            } finally {
              setBusy(false);
              setArmed(false);
            }
          }}
        >
          {armed ? "Clear sample data? You can load it again in Settings" : "Clear demo"}
        </Button>
      </span>
    </div>
  );
}
