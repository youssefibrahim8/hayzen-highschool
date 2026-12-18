import { useEffect, useState } from "react";

/**
 * For dialogs opened without a trigger element (shortcuts, menus, other pages): remembers what had
 * focus when the dialog mounted and puts focus back there when it unmounts, so keyboard and screen
 * reader users keep their place.
 */
export function useRestoreFocusOnUnmount(): void {
  const [opener] = useState(() => {
    const el = typeof document === "undefined" ? null : document.activeElement;
    return el instanceof HTMLElement && el !== document.body ? el : null;
  });
  useEffect(
    () => () => {
      if (!opener) return;
      requestAnimationFrame(() => {
        if (opener.isConnected && !document.querySelector("[role=dialog]"))
          opener.focus({ preventScroll: true });
      });
    },
    [opener],
  );
}
