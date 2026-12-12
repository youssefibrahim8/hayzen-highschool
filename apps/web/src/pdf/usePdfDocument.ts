import type { PDFDocumentProxy } from "pdfjs-dist";
import { useEffect, useState } from "react";
import { acquirePdf } from "./pdfjs";

export type PdfDocumentState =
  | { readonly status: "loading"; readonly doc: null }
  | { readonly status: "ready"; readonly doc: PDFDocumentProxy }
  | { readonly status: "error"; readonly doc: null; readonly message: string };

/** Loads the PDF at `url` with Hayzen's own renderer; null `url` stays loading. */
export function usePdfDocument(url: string | null): PdfDocumentState {
  const [state, setState] = useState<PdfDocumentState>({ status: "loading", doc: null });
  useEffect(() => {
    setState({ status: "loading", doc: null });
    if (!url) return;
    const held = acquirePdf(url);
    let alive = true;
    held.promise.then(
      (doc) => alive && setState({ status: "ready", doc }),
      (err: unknown) =>
        alive && setState({ status: "error", doc: null, message: err instanceof Error ? err.message : "This PDF couldn't be opened." }),
    );
    return () => {
      alive = false;
      held.release();
    };
  }, [url]);
  return state;
}
