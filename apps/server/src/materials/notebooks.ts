import { randomUUID } from "node:crypto";
import {
  HayzenRpcError,
  NOTEBOOK_MIME_TYPE,
  type CourseId,
  type CourseMaterial,
  type FolderId,
  type MaterialId,
  type NoteFolder,
  type NotebookPage,
  type NotebookPaper,
} from "@hayzen/contracts";
import type { SemesterStore } from "../interfaces.js";

async function requireFolder(store: SemesterStore, id: FolderId): Promise<NoteFolder> {
  const folder = (await store.listFolders()).find((f) => f.id === id);
  if (!folder) throw new HayzenRpcError("NotFound", `Folder ${id} not found.`);
  return folder;
}

async function requireNotebook(
  store: SemesterStore,
  id: MaterialId,
): Promise<CourseMaterial & { notebook: NonNullable<CourseMaterial["notebook"]> }> {
  const material = await store.getMaterial(id);
  if (!material || material.sourceKind !== "notebook" || !material.notebook) {
    throw new HayzenRpcError("NotFound", `Notebook ${id} not found.`);
  }
  return material as CourseMaterial & { notebook: NonNullable<CourseMaterial["notebook"]> };
}

/** A new notebook lands in its folder's class unless a class is given. */
export async function createNotebook(
  store: SemesterStore,
  input: {
    title: string;
    courseId?: CourseId | undefined;
    folderId?: FolderId | undefined;
    paper: NotebookPaper;
  },
): Promise<CourseMaterial> {
  const folder = input.folderId ? await requireFolder(store, input.folderId) : undefined;
  const courseId = input.courseId ?? folder?.courseId;
  const now = new Date().toISOString();
  return store.upsertMaterial({
    id: `nb_${randomUUID().slice(0, 12)}` as MaterialId,
    ...(courseId ? { courseId } : {}),
    ...(folder ? { folderId: folder.id } : {}),
    sourceKind: "notebook",
    modulePath: "",
    title: input.title,
    fileName: input.title,
    mimeType: NOTEBOOK_MIME_TYPE,
    byteSize: 0,
    pageCount: 1,
    downloadState: "cached",
    notebook: { pages: [{ paper: input.paper }] },
    createdAt: now,
    updatedAt: now,
  });
}

export async function updateNotebook(
  store: SemesterStore,
  input: {
    id: MaterialId;
    title?: string | undefined;
    courseId?: CourseId | null | undefined;
    folderId?: FolderId | null | undefined;
    pages?: ReadonlyArray<NotebookPage> | undefined;
  },
): Promise<CourseMaterial> {
  const current = await requireNotebook(store, input.id);
  if (input.pages && input.pages.length < current.notebook.pages.length) {
    throw new HayzenRpcError("Invalid", "Notebook pages can be added, not removed.");
  }
  if (input.folderId) await requireFolder(store, input.folderId);
  const { courseId: _course, folderId: _folder, ...rest } = current;
  const courseId = input.courseId === undefined ? current.courseId : (input.courseId ?? undefined);
  const folderId = input.folderId === undefined ? current.folderId : (input.folderId ?? undefined);
  const pages = input.pages ? [...input.pages] : current.notebook.pages;
  return store.upsertMaterial({
    ...rest,
    ...(courseId ? { courseId } : {}),
    ...(folderId ? { folderId } : {}),
    title: input.title ?? current.title,
    fileName: input.title ?? current.fileName,
    pageCount: pages.length,
    notebook: { ...current.notebook, pages },
    updatedAt: new Date().toISOString(),
  });
}

export async function deleteNotebook(store: SemesterStore, id: MaterialId): Promise<boolean> {
  await requireNotebook(store, id);
  return store.deleteMaterial(id);
}

/** Moving a folder to another class moves its notebooks with it. */
export async function saveFolder(
  store: SemesterStore,
  input: { id?: FolderId | undefined; name: string; courseId?: CourseId | undefined },
): Promise<NoteFolder> {
  const now = new Date().toISOString();
  const existing = input.id ? await requireFolder(store, input.id) : undefined;
  const folder: NoteFolder = {
    id: existing?.id ?? (`fld_${randomUUID().slice(0, 12)}` as FolderId),
    name: input.name,
    ...(input.courseId ? { courseId: input.courseId } : {}),
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
  const saved = await store.upsertFolder(folder);
  if (existing && existing.courseId !== folder.courseId) {
    for (const m of await store.listMaterials()) {
      if (m.folderId !== folder.id) continue;
      const { courseId: _course, ...rest } = m;
      await store.upsertMaterial({
        ...rest,
        ...(folder.courseId ? { courseId: folder.courseId } : {}),
        updatedAt: now,
      });
    }
  }
  return saved;
}

/** Deleting a folder keeps its notebooks: they fall back to their class. */
export async function deleteFolder(store: SemesterStore, id: FolderId): Promise<boolean> {
  const now = new Date().toISOString();
  for (const m of await store.listMaterials()) {
    if (m.folderId !== id) continue;
    const { folderId: _folder, ...rest } = m;
    await store.upsertMaterial({ ...rest, updatedAt: now });
  }
  return store.deleteFolder(id);
}
