import type { MouseEventHandler } from "react";

import { Kbd } from "~/components/ui/kbd";
import { Spinner } from "~/components/ui/spinner";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";

// Send and stop buttons, styled after t3code apps/web/src/components/chat/ComposerPrimaryActions.tsx (MIT).

export function SendButton(props: {
  readonly disabled: boolean;
  readonly busy?: boolean;
  readonly label?: string;
  readonly onClick?: MouseEventHandler<HTMLButtonElement>;
}) {
  const label = props.label ?? "Send";
  return (
    <Tooltip>
      <TooltipTrigger render={<span className="inline-flex" />}>
        <button
          type="submit"
          onClick={props.onClick}
          disabled={props.disabled || props.busy}
          aria-label={label}
          aria-busy={props.busy || undefined}
          className={cn(
            "relative isolate flex h-9 w-9 items-center justify-center overflow-hidden rounded-full shadow-xs transition-all duration-150 enabled:cursor-pointer enabled:inset-shadow-control-highlight hover:scale-105 active:inset-shadow-control-pressed active:shadow-none disabled:pointer-events-none disabled:shadow-none disabled:hover:scale-100 sm:h-8 sm:w-8 [&_svg]:pointer-events-none",
            "bg-message-action text-message-action-foreground enabled:shadow-message-action/24 hover:bg-message-action-hover disabled:bg-foreground/12 disabled:text-muted-foreground folder:disabled:bg-(--surface-raised)",
          )}
        >
          {props.busy ? (
            <Spinner size="sm" aria-hidden="true" />
          ) : (
            <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
              <path
                d="M7 11.5V2.5M7 2.5L3 6.5M7 2.5L11 6.5"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          )}
        </button>
      </TooltipTrigger>
      <TooltipPopup>{label}</TooltipPopup>
    </Tooltip>
  );
}

export function StopButton(props: { readonly onStop: () => void; readonly stopping?: boolean }) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            disabled={props.stopping}
            onClick={props.onStop}
            aria-label={props.stopping ? "Stopping" : "Stop answering"}
            className="flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full bg-destructive/90 text-white shadow-xs shadow-destructive/24 inset-shadow-control-highlight transition-colors duration-150 hover:bg-destructive active:inset-shadow-control-pressed active:shadow-none disabled:cursor-default disabled:opacity-64 [&_svg]:pointer-events-none"
          />
        }
      >
        <svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true">
          <rect x="2" y="2" width="8" height="8" rx="1.5" />
        </svg>
      </TooltipTrigger>
      <TooltipPopup>
        {props.stopping ? (
          "Stopping…"
        ) : (
          <span className="flex items-center gap-1.5">
            Stop <Kbd>Esc</Kbd>
          </span>
        )}
      </TooltipPopup>
    </Tooltip>
  );
}
