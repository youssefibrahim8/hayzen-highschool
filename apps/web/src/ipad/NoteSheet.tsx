import type {
  Course,
  CourseId,
  FolderId,
  MaterialId,
  NoteFolder,
  NotebookPaper,
} from "@hayzen/contracts";
import { Loader2 } from "lucide-react";
import { useState, type ReactNode } from "react";
import { cx } from "~/lib/format";
import { PAPER_LABEL, paperBackground } from "~/lib/paper";
import { errorMessage } from "~/rpc/client";

export type NoteDraft =
  | {
      readonly kind: "notebook";
      readonly id?: MaterialId | undefined;
      readonly title: string;
      readonly courseId?: CourseId | undefined;
      readonly folderId?: FolderId | undefined;
      readonly paper: NotebookPaper;
    }
  | {
      readonly kind: "folder";
      readonly id?: FolderId | undefined;
      readonly name: string;
      readonly courseId?: CourseId | undefined;
    };

const PAPERS: ReadonlyArray<NotebookPaper> = ["lined", "grid", "dotted", "blank"];

/** Create or edit a notebook or folder: its name, its class, and for a notebook its folder and paper. */
export function NoteSheet({
  draft: initial,
  courses,
  folders,
  onSave,
  onDelete,
  onClose,
}: {
  readonly draft: NoteDraft;
  readonly courses: ReadonlyArray<Course>;
  readonly folders: ReadonlyArray<NoteFolder>;
  readonly onSave: (draft: NoteDraft) => Promise<void>;
  readonly onDelete: (draft: NoteDraft) => Promise<void>;
  readonly onClose: () => void;
}) {
  const [draft, setDraft] = useState<NoteDraft>(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const isNew = !draft.id;
  const name = draft.kind === "notebook" ? draft.title : draft.name;
  const noun = draft.kind === "notebook" ? "notebook" : "folder";
  const classFolders = folders.filter((f) => f.courseId === draft.courseId);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
      onClose();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  const setCourse = (value: string) => {
    const courseId = (value || undefined) as CourseId | undefined;
    // A notebook's folder belongs to one class, so changing class leaves the folder.
    setDraft(
      draft.kind === "notebook"
        ? { ...draft, courseId, folderId: undefined }
        : { ...draft, courseId },
    );
  };

  return (
    <div
      className="absolute inset-0 z-50 flex items-start justify-center bg-black/30 p-4 pt-[12vh]"
      onClick={onClose}
    >
      <form
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) void run(() => onSave(draft));
        }}
        className="w-full max-w-md rounded-2xl border border-border bg-background p-5 shadow-2xl"
      >
        <h2 className="text-[1rem] font-semibold tracking-tight">
          {isNew ? `New ${noun}` : `Edit ${noun}`}
        </h2>

        <Field label="Name">
          <input
            autoFocus={isNew}
            value={name}
            maxLength={draft.kind === "notebook" ? 300 : 120}
            onChange={(e) =>
              setDraft(
                draft.kind === "notebook"
                  ? { ...draft, title: e.target.value }
                  : { ...draft, name: e.target.value },
              )
            }
            className="h-11 w-full rounded-lg border border-input bg-background px-3 text-[0.95rem] outline-none focus:border-ring"
          />
        </Field>

        <Field label="Class">
          <select
            value={draft.courseId ?? ""}
            onChange={(e) => setCourse(e.target.value)}
            className="h-11 w-full rounded-lg border border-input bg-background px-2.5 text-[0.95rem]"
          >
            <option value="">No class</option>
            {courses.map((c) => (
              <option key={c.id} value={c.id}>
                {c.code} · {c.name}
              </option>
            ))}
          </select>
        </Field>

        {draft.kind === "notebook" && classFolders.length > 0 && (
          <Field label="Folder">
            <select
              value={draft.folderId ?? ""}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  folderId: (e.target.value || undefined) as FolderId | undefined,
                })
              }
              className="h-11 w-full rounded-lg border border-input bg-background px-2.5 text-[0.95rem]"
            >
              <option value="">No folder</option>
              {classFolders.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </select>
          </Field>
        )}

        {draft.kind === "notebook" && isNew && (
          <Field label="Paper">
            <div className="flex gap-3">
              {PAPERS.map((paper) => (
                <button
                  key={paper}
                  type="button"
                  aria-pressed={draft.paper === paper}
                  onClick={() => setDraft({ ...draft, paper })}
                  className="flex cursor-pointer flex-col items-center gap-1 text-xs text-muted-foreground"
                >
                  <span
                    className={cx(
                      "block h-20 w-[3.9rem] hz-paper rounded-[3px] shadow-sm ring-1",
                      draft.paper === paper ? "ring-2 ring-primary" : "ring-black/10",
                    )}
                    style={paperBackground(paper, 62)}
                  />
                  <span className={cx(draft.paper === paper && "font-medium text-foreground")}>
                    {PAPER_LABEL[paper]}
                  </span>
                </button>
              ))}
            </div>
          </Field>
        )}

        {error && (
          <p
            className="mt-3 rounded-lg bg-error-surface px-3 py-2 text-xs text-destructive-foreground"
            role="alert"
          >
            {error}
          </p>
        )}

        <div className="mt-5 flex items-center gap-2">
          {!isNew && (
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                confirmDelete ? void run(() => onDelete(draft)) : setConfirmDelete(true)
              }
              className="h-10 cursor-pointer rounded-lg px-3 text-sm font-medium text-destructive-foreground hover:bg-error-surface"
            >
              {confirmDelete
                ? draft.kind === "folder"
                  ? "Delete folder, keep notebooks"
                  : "Tap again to delete"
                : "Delete"}
            </button>
          )}
          <span className="flex-1" />
          <button
            type="button"
            onClick={onClose}
            className="h-10 cursor-pointer rounded-lg px-4 text-sm text-muted-foreground hover:bg-accent"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={busy || !name.trim()}
            className="flex h-10 cursor-pointer items-center gap-1.5 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground disabled:opacity-50"
          >
            {busy && <Loader2 className="size-4 animate-spin" />}
            {isNew ? "Create" : "Save"}
          </button>
        </div>
      </form>
    </div>
  );
}

function Field({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="mt-4">
      <p className="mb-1.5 text-xs font-medium text-muted-foreground">{label}</p>
      {children}
    </div>
  );
}
