import { useCallback, useEffect, useRef } from "react";

const isTextField = (el: Element | null): boolean =>
  el instanceof HTMLElement &&
  (el.isContentEditable ||
    el.tagName === "INPUT" ||
    el.tagName === "TEXTAREA" ||
    el.tagName === "SELECT");

/**
 * Lets iPadOS's own undo and redo (three-finger swipe or double tap, the Pencil palette's buttons,
 * ⌘Z on a keyboard) undo ink.
 *
 * Safari only sends those to a focused editable element, and only while its own undo stack has
 * something in it. So a hidden, keyboard-less editable takes focus after each stroke and records a
 * matching edit; when the system undoes or redoes that edit, Hayzen undoes or redoes the ink.
 * Hardware-keyboard shortcuts are also caught directly, so they work whatever has focus.
 */
export function useSystemUndo(
  onUndo: () => void,
  onRedo: () => void,
): { readonly record: () => void } {
  const handlers = useRef({ onUndo, onRedo });
  handlers.current = { onUndo, onRedo };
  const proxyRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const proxy = document.createElement("div");
    proxy.contentEditable = "true";
    proxy.setAttribute("inputmode", "none");
    proxy.setAttribute("aria-hidden", "true");
    proxy.setAttribute("autocorrect", "off");
    proxy.setAttribute("autocapitalize", "off");
    proxy.spellcheck = false;
    proxy.tabIndex = -1;
    proxy.dataset.systemUndo = "";
    Object.assign(proxy.style, {
      position: "fixed",
      left: "0",
      bottom: "0",
      width: "1px",
      height: "1px",
      overflow: "hidden",
      opacity: "0",
      pointerEvents: "none",
      whiteSpace: "pre",
      caretColor: "transparent",
    } satisfies Partial<CSSStyleDeclaration>);
    document.body.append(proxy);
    proxyRef.current = proxy;

    const onInput = (e: Event) => {
      const type = (e as InputEvent).inputType;
      if (type === "historyUndo") handlers.current.onUndo();
      else if (type === "historyRedo") handlers.current.onRedo();
    };
    // Anything typed into it by accident (a hardware key) is thrown away rather than piling up.
    const onBeforeInput = (e: Event) => {
      const type = (e as InputEvent).inputType;
      if (type !== "historyUndo" && type !== "historyRedo" && !recording) e.preventDefault();
    };
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
      const key = e.key.toLowerCase();
      if (key !== "z" && key !== "y") return;
      // Text fields keep their own undo.
      if (e.target !== proxy && isTextField(e.target as Element | null)) return;
      e.preventDefault();
      if (key === "y" || e.shiftKey) handlers.current.onRedo();
      else handlers.current.onUndo();
    };
    proxy.addEventListener("input", onInput);
    proxy.addEventListener("beforeinput", onBeforeInput);
    window.addEventListener("keydown", onKey);
    return () => {
      proxy.removeEventListener("input", onInput);
      proxy.removeEventListener("beforeinput", onBeforeInput);
      window.removeEventListener("keydown", onKey);
      proxy.remove();
      proxyRef.current = null;
    };
  }, []);

  const record = useCallback(() => {
    const proxy = proxyRef.current;
    if (!proxy) return;
    const active = document.activeElement;
    // Never pull focus out of a field the student is typing in.
    if (active !== proxy && isTextField(active)) return;
    if (active !== proxy) proxy.focus({ preventScroll: true });
    const selection = window.getSelection();
    if (selection && !proxy.contains(selection.anchorNode)) {
      selection.selectAllChildren(proxy);
      selection.collapseToEnd();
    }
    recording = true;
    try {
      // `execCommand` is the only way to add an entry to the browser's own undo stack.
      document.execCommand("insertText", false, "·");
    } finally {
      recording = false;
    }
  }, []);

  return { record };
}

/** True while `record` writes into the proxy, so its own edit isn't refused. */
let recording = false;
