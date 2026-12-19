import type {
  CourseMaterial,
  MaterialAnnotation,
  Notebook,
  NotebookPage,
  NotebookPageEdit,
  NotebookPageId,
} from "@hayzen/contracts";
import { HayzenRpcError, MAX_NOTEBOOK_PAGES } from "@hayzen/contracts/protocol";

/** IDs are scoped by material ID, so deriving legacy IDs is deterministic across devices and restarts. */
export const legacyNotebookPageId = (ordinal: number) => `legacy_${ordinal}` as NotebookPageId;
type IdentifiedPage = NotebookPage & { id: NotebookPageId };
type IdentifiedNotebook = Omit<Notebook, "pages"> & { pages: IdentifiedPage[] };

export function identifiedNotebook(notebook: Notebook): IdentifiedNotebook {
  return {
    ...notebook,
    pages: notebook.pages.map((p, i) => ({ ...p, id: p.id ?? legacyNotebookPageId(i + 1) })),
  };
}

export function identifyNotebookMaterial(material: CourseMaterial): CourseMaterial {
  return material.sourceKind === "notebook" && material.notebook?.pages.some((p) => !p.id)
    ? { ...material, notebook: identifiedNotebook(material.notebook) }
    : material;
}

export function pageIdentityAt(
  material: Pick<CourseMaterial, "notebook">,
  ordinal: number,
): NotebookPageId | undefined {
  const page = material.notebook?.pages[ordinal - 1];
  return page ? (page.id ?? legacyNotebookPageId(ordinal)) : undefined;
}

/** Remap a live or buffered annotation by identity instead of reusing an obsolete page position. */
export function visibleNotebookAnnotations(
  material: CourseMaterial,
  annotations: readonly MaterialAnnotation[],
): MaterialAnnotation[] {
  const book = material.notebook;
  if (!book) return [...annotations];
  const positions = new Map(identifiedNotebook(book).pages.map((p, i) => [p.id, i + 1]));
  return annotations.flatMap((a) => {
    if (a.pageHidden) return [];
    const id =
      a.pageId ?? (book.positionsChanged ? undefined : pageIdentityAt(material, a.pageNumber));
    const pageNumber = id ? positions.get(id) : undefined;
    return id && pageNumber !== undefined ? [{ ...a, pageId: id, pageNumber }] : [];
  });
}

export function notebookPageRelocator(
  before: Pick<CourseMaterial, "notebook">,
  after: Notebook,
): (
  pageNumber: number,
  pageId?: NotebookPageId,
) => { pageId: NotebookPageId; pageNumber: number; pageHidden?: true } {
  const positions = new Map(after.pages.map((p, i) => [p.id, i + 1]));
  const hidden = new Set(after.removedPages?.map((r) => r.page.id));
  return (pageNumber, pageId) => {
    const id = pageId ?? pageIdentityAt(before, pageNumber) ?? legacyNotebookPageId(pageNumber);
    return {
      pageId: id,
      pageNumber: positions.get(id) ?? pageNumber,
      ...(hidden.has(id) || !positions.has(id) ? { pageHidden: true } : {}),
    };
  };
}

export function editNotebookPages(
  notebook: Notebook,
  expectedRevision: number,
  edit: NotebookPageEdit,
  freshId: () => NotebookPageId,
): Notebook {
  const original = identifiedNotebook(notebook);
  const revision = original.pageRevision ?? 0;
  if (expectedRevision !== revision)
    throw new HayzenRpcError("Conflict", "The notebook layout changed. Refresh it and try again.");
  const pages = [...original.pages];
  const removedPages = [...(original.removedPages ?? [])];
  const ids = [...pages.map((p) => p.id), ...removedPages.map((p) => p.page.id)];
  if (ids.some((id) => !id) || new Set(ids).size !== ids.length)
    throw new HayzenRpcError(
      "Conflict",
      "Notebook page IDs are inconsistent; no pages were changed.",
    );
  let positionsChanged = Boolean(original.positionsChanged);
  switch (edit.kind) {
    case "insert": {
      if (pages.length + removedPages.length >= MAX_NOTEBOOK_PAGES)
        throw new HayzenRpcError(
          "Invalid",
          `This notebook reached its ${MAX_NOTEBOOK_PAGES}-page safety limit, including removed pages.`,
        );
      if (edit.position > pages.length + 1)
        throw new HayzenRpcError("Invalid", "Page insertion position is outside the notebook.");
      const id = freshId();
      if (ids.includes(id))
        throw new HayzenRpcError("Conflict", "A new page ID already exists; try again.");
      positionsChanged ||= edit.position <= pages.length;
      pages.splice(edit.position - 1, 0, { id, paper: edit.paper });
      break;
    }
    case "move": {
      const at = pages.findIndex((p) => p.id === edit.pageId);
      if (at < 0) throw new HayzenRpcError("NotFound", "Page is not in the notebook.");
      if (edit.position > pages.length)
        throw new HayzenRpcError("Invalid", "Page move position is outside the notebook.");
      if (at === edit.position - 1) return original;
      const [page] = pages.splice(at, 1);
      pages.splice(edit.position - 1, 0, page!);
      positionsChanged = true;
      break;
    }
    case "remove": {
      if (pages.length === 1)
        throw new HayzenRpcError("Invalid", "Keep at least one page in the notebook.");
      const at = pages.findIndex((p) => p.id === edit.pageId);
      if (at < 0) throw new HayzenRpcError("NotFound", "Page is not in the notebook.");
      const [page] = pages.splice(at, 1);
      removedPages.push({ page: page!, position: at + 1 });
      // Even removing the last page invalidates old positions if a later page reuses the ordinal.
      positionsChanged = true;
      break;
    }
    case "restore": {
      if (pages.length >= MAX_NOTEBOOK_PAGES)
        throw new HayzenRpcError(
          "Invalid",
          `This notebook reached its ${MAX_NOTEBOOK_PAGES}-page safety limit.`,
        );
      const at = removedPages.findIndex((p) => p.page.id === edit.pageId);
      if (at < 0) throw new HayzenRpcError("NotFound", "Page is not in Recently removed.");
      const [removed] = removedPages.splice(at, 1);
      pages.splice(Math.min(removed!.position - 1, pages.length), 0, {
        ...removed!.page,
        id: edit.pageId,
      });
      positionsChanged = true;
      break;
    }
  }
  return { ...original, pages, removedPages, pageRevision: revision + 1, positionsChanged };
}
