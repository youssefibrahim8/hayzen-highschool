import { useSyncExternalStore } from "react";

/** A short confirmation at the bottom of the window, usually with an Undo. */
export interface Toast {
  readonly id: number;
  readonly message: string;
  readonly action?: { readonly label: string; readonly run: () => void | Promise<unknown> };
  readonly tone?: "default" | "error";
  /** Stays until the student closes it. */
  readonly persistent?: boolean;
}

const DURATION_MS = 6000;
let toasts: ReadonlyArray<Toast> = [];
let seq = 0;
const listeners = new Set<() => void>();
const timers = new Map<number, number>();

function emit(): void {
  for (const l of listeners) l();
}

export function dismissToast(id: number): void {
  const t = timers.get(id);
  if (t !== undefined) window.clearTimeout(t);
  timers.delete(id);
  toasts = toasts.filter((x) => x.id !== id);
  emit();
}

/** Shows a toast; at most three stay on screen, newest last. */
export function toast(input: Omit<Toast, "id">): number {
  seq += 1;
  const id = seq;
  toasts = [...toasts.slice(-2), { ...input, id }];
  if (!input.persistent)
    timers.set(
      id,
      window.setTimeout(() => dismissToast(id), DURATION_MS),
    );
  emit();
  return id;
}

/** Pauses auto-dismiss while the pointer or focus is on the toast. */
export function holdToast(id: number, hold: boolean): void {
  const t = timers.get(id);
  if (t !== undefined) window.clearTimeout(t);
  timers.delete(id);
  if (!hold && toasts.some((x) => x.id === id && !x.persistent))
    timers.set(
      id,
      window.setTimeout(() => dismissToast(id), DURATION_MS / 2),
    );
}

export function useToasts(): ReadonlyArray<Toast> {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => toasts,
    () => toasts,
  );
}
