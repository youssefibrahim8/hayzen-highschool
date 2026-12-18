import { X } from "lucide-react";
import { errorMessage } from "~/rpc/client";
import { cx } from "~/lib/format";
import { dismissToast, holdToast, toast, useToasts } from "~/lib/toast";

/**
 * Bottom-centre stack of confirmations. Undo runs the toast's action and closes it.
 * The live region stays mounted even when empty: screen readers only announce changes
 * to a region they already know about. Errors use role="alert" so they interrupt.
 */
export function Toaster() {
  const items = useToasts();
  return (
    <div
      role="status"
      aria-live="polite"
      className="pointer-events-none fixed inset-x-0 bottom-4 z-[60] flex flex-col items-center gap-2 px-4"
    >
      {items.map((t) => (
        <div
          key={t.id}
          role={t.tone === "error" ? "alert" : undefined}
          onPointerEnter={() => holdToast(t.id, true)}
          onPointerLeave={() => holdToast(t.id, false)}
          onFocus={() => holdToast(t.id, true)}
          onBlur={() => holdToast(t.id, false)}
          className={cx(
            "enter pointer-events-auto flex max-w-md items-center gap-3 rounded-xl border bg-popover py-2 pl-3.5 pr-1.5 text-[0.8125rem] text-popover-foreground shadow-pop",
            t.tone === "error" ? "border-bad/40" : "border-border",
          )}
        >
          <span className={cx("min-w-0 flex-1", t.tone === "error" && "text-bad")}>
            {t.message}
          </span>
          {t.action && (
            <button
              type="button"
              className="flex-none rounded-md px-2 py-1 text-[0.78rem] font-semibold text-brand-ink transition-colors hover:bg-hover"
              onClick={() => {
                const run = t.action?.run;
                dismissToast(t.id);
                if (!run) return;
                Promise.resolve(run()).catch((e: unknown) =>
                  toast({ message: errorMessage(e), tone: "error" }),
                );
              }}
            >
              {t.action.label}
            </button>
          )}
          <button
            type="button"
            aria-label="Dismiss"
            className="flex-none rounded-md p-1 text-fg-subtle transition-colors hover:bg-hover hover:text-fg"
            onClick={() => dismissToast(t.id)}
          >
            <X className="size-3.5" />
          </button>
        </div>
      ))}
    </div>
  );
}
