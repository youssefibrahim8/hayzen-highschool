import { useState } from "react";
import type { CourseMaterial, NotebookPageEdit } from "@hayzen/contracts";
import { MAX_NOTEBOOK_PAGES } from "@hayzen/contracts/protocol";
import { pageIdentityAt } from "@hayzen/core";
import { ArrowDown, ArrowUp, Download, Plus, Trash2, Undo2 } from "lucide-react";
import { Button } from "~/components/ui/button";
import { errorMessage, type RpcTransport } from "~/rpc/client";

export function saveLocalNotebookFile(data: Blob, name: string): void {
  const url = URL.createObjectURL(data);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

const sanitizeFilename = (title: string) =>
  title
    .replace(/[<>:"/\\|?*\p{Cc}]/gu, "_")
    .trim()
    .slice(0, 100) || "Hayzen notebook";

export function NotebookPageControls({
  material,
  page,
  transport,
  onLayout,
}: {
  readonly material: CourseMaterial;
  readonly page: number;
  readonly transport: RpcTransport;
  readonly onLayout: (next: CourseMaterial, nextPage: number) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const book = material.notebook;
  if (!book) return null;
  const actualPage = Math.max(1, Math.min(page, book.pages.length));
  const id = pageIdentityAt(material, actualPage);
  const full = book.pages.length + (book.removedPages?.length ?? 0) >= MAX_NOTEBOOK_PAGES;
  const canRemove = book.pages.length > 1;
  const edit = async (action: NotebookPageEdit) => {
    setBusy(true);
    setError("");
    try {
      const next = await transport.call("notebooks.pages.edit", {
        id: material.id,
        expectedRevision: book.pageRevision ?? 0,
        edit: action,
      });
      const followId = action.kind === "restore" ? action.pageId : id;
      const at = followId ? (next.notebook?.pages.findIndex((p) => p.id === followId) ?? -1) : -1;
      const target =
        action.kind === "insert"
          ? action.position
          : at >= 0
            ? at + 1
            : Math.min(actualPage, next.pageCount);
      onLayout(next, target);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const exportPdf = async () => {
    setBusy(true);
    setError("");
    try {
      const { material: layout, annotations } = await transport.call("notebooks.pages.snapshot", {
        id: material.id,
        expectedRevision: book.pageRevision ?? 0,
      });
      const { notebookPdf } = await import("@hayzen/core/notebook-pdf");
      saveLocalNotebookFile(
        new Blob([notebookPdf(layout, annotations)], { type: "application/pdf" }),
        `${sanitizeFilename(layout.title)}.pdf`,
      );
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <details className="border-b border-border bg-surface-2 px-3 py-2 text-xs">
      <summary className="cursor-pointer font-medium">
        Notebook pages · {actualPage} of {book.pages.length}
      </summary>
      <div className="mt-2 flex flex-wrap gap-1.5">
        <Button
          size="compact"
          variant="outline"
          disabled={busy || full}
          onClick={() =>
            void edit({
              kind: "insert",
              position: actualPage,
              paper: book.pages[actualPage - 1]!.paper,
            })
          }
        >
          <Plus size={13} /> Insert before
        </Button>
        <Button
          size="compact"
          variant="outline"
          disabled={busy || !id || actualPage <= 1}
          onClick={() => id && void edit({ kind: "move", pageId: id, position: actualPage - 1 })}
        >
          <ArrowUp size={13} /> Move up
        </Button>
        <Button
          size="compact"
          variant="outline"
          disabled={busy || !id || actualPage >= book.pages.length}
          onClick={() => id && void edit({ kind: "move", pageId: id, position: actualPage + 1 })}
        >
          <ArrowDown size={13} /> Move down
        </Button>
        <Button
          size="compact"
          variant="ghost"
          disabled={busy || !id || !canRemove}
          onClick={() => id && void edit({ kind: "remove", pageId: id })}
        >
          <Trash2 size={13} /> Remove page
        </Button>
        <Button size="compact" variant="outline" disabled={busy} onClick={() => void exportPdf()}>
          <Download size={13} /> Save notebook PDF
        </Button>
      </div>
      {Boolean(book.removedPages?.length) && (
        <details className="mt-2 text-fg-muted">
          <summary className="cursor-pointer">
            Recently removed · {book.removedPages?.length}
          </summary>
          <ul className="mt-1 flex flex-wrap gap-2">
            {book.removedPages!.map(
              (r) =>
                r.page.id && (
                  <li key={r.page.id}>
                    <Button
                      size="compact"
                      variant="outline"
                      disabled={busy}
                      onClick={() => void edit({ kind: "restore", pageId: r.page.id! })}
                    >
                      <Undo2 size={13} /> Restore page {r.position} · {r.page.paper}
                    </Button>
                  </li>
                ),
            )}
          </ul>
        </details>
      )}
      <p className="mt-2 text-fg-muted">
        Removed pages keep their ink and can be restored. PDF export includes visible pages and
        embedded notes.
      </p>
      {error && (
        <p role="alert" className="mt-1 text-destructive-foreground">
          {error}
        </p>
      )}
    </details>
  );
}
