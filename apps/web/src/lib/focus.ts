import { useEffect, useState } from "react";

export interface FocusTarget {
  readonly isConnected: boolean;
  focus(options?: { preventScroll?: boolean }): void;
  closest?(selector: string): unknown;
}

export interface FocusDocument {
  readonly activeElement: unknown;
  readonly body: unknown;
  querySelector(selector: string): unknown;
}

function isFocusTarget(el: unknown): el is FocusTarget {
  return (
    typeof el === "object" &&
    el !== null &&
    typeof (el as FocusTarget).focus === "function" &&
    typeof (el as FocusTarget).isConnected === "boolean"
  );
}

let pendingOpener: FocusTarget | null = null;

/** Capture the non-dialog element that had focus before a dialog opened, preserving it across dialog handoffs. */
export function captureFocusOpener(
  doc: FocusDocument | undefined = typeof document === "undefined" ? undefined : document,
): FocusTarget | null {
  if (!doc) return null;
  const el = doc.activeElement;
  if (
    isFocusTarget(el) &&
    el !== doc.body &&
    !(typeof el.closest === "function" && el.closest("[role=dialog]"))
  ) {
    pendingOpener = el;
    return el;
  }
  return pendingOpener?.isConnected ? pendingOpener : null;
}

/** Restore focus after a dialog closes, unless another dialog or non-body element already claimed focus. */
export function restoreFocusOpener(
  opener: FocusTarget | null,
  doc: FocusDocument | undefined = typeof document === "undefined" ? undefined : document,
): void {
  if (!doc) return;
  if (doc.querySelector("[role=dialog]")) return;
  if (pendingOpener === opener) pendingOpener = null;
  if (doc.activeElement && doc.activeElement !== doc.body) return;
  const fallback = doc.querySelector("[data-focus-fallback]");
  const target = opener?.isConnected
    ? opener
    : isFocusTarget(fallback) && fallback.isConnected
      ? fallback
      : null;
  target?.focus({ preventScroll: true });
}

export function resetFocusHandoffForTests(): void {
  pendingOpener = null;
}

/**
 * For dialogs opened without a trigger element (shortcuts, menus, command palette handoffs):
 * remembers what had focus before the dialog opened and puts focus back there when it closes,
 * so keyboard and screen reader users keep their place.
 */
export function useRestoreFocusOnUnmount(): void {
  const [opener] = useState(() => captureFocusOpener());
  useEffect(
    () => () => {
      requestAnimationFrame(() => restoreFocusOpener(opener));
    },
    [opener],
  );
}
