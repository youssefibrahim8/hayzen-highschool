import { X } from "lucide-react";
import type { ReactNode } from "react";

/**
 * Tab glyph that turns into a close "×" while its tab is hovered or the button is focused.
 * Adapted from t3code apps/web/src/components/ui/panel-tab-close-button.tsx (MIT).
 */
export function PanelTabCloseButton({
  children,
  label,
  onClick,
}: {
  readonly children: ReactNode;
  readonly label: string;
  readonly onClick: () => void;
}) {
  return (
    <button
      type="button"
      className="group/close relative flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-sm hover:bg-muted"
      aria-label={label}
      title={label}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
    >
      <span className="relative flex size-3 items-center justify-center group-hover/tab:hidden group-focus-visible/close:hidden">
        {children}
      </span>
      <X className="hidden size-3 group-hover/tab:block group-focus-visible/close:block" />
    </button>
  );
}
