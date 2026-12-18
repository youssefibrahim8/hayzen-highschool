import type { ReactNode } from "react";

/**
 * English-only stand-in for the `gt-react` API used by components ported from t3code.
 * Hayzen ships in English for now; keeping the same call shapes (`gt\`…\``, `msg()`, `<T>`)
 * means ported files stay close to upstream and real translations can drop in later.
 */
type Template = TemplateStringsArray | string;
type Values = ReadonlyArray<unknown>;

function render(strings: Template, values: Values = []): string {
  if (typeof strings === "string") return strings;
  if (!Array.isArray(strings)) return String(strings ?? "");
  return strings.reduce((out, part, i) => {
    if (i >= values.length) return out + part;
    const v = values[i];
    // gt-react passes variables as `${{ name: value }}`.
    const text =
      v !== null && typeof v === "object" && !Array.isArray(v) ? Object.values(v as object)[0] : v;
    return out + part + String(text ?? "");
  }, "");
}

export type Translate = (strings: Template, ...values: unknown[]) => string;

function tagOrContext(first: Template | { readonly context?: string }, ...rest: Values) {
  if (first !== null && typeof first === "object" && !Array.isArray(first) && !("raw" in first)) {
    return (strings: Template, ...values: unknown[]) => render(strings, values);
  }
  return render(first as Template, rest);
}

export function useGT() {
  return tagOrContext as unknown as Translate &
    ((options: { readonly context?: string }) => Translate);
}

export const msg = tagOrContext as unknown as Translate &
  ((options: { readonly context?: string }) => Translate);

export function m(message: string): string {
  return message;
}

export function T({ children }: { readonly children?: ReactNode }) {
  return <>{children}</>;
}

export function Var({ children }: { readonly children?: ReactNode }) {
  return <>{children}</>;
}
