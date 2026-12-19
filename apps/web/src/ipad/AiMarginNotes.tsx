import type { MaterialAnnotation, MaterialId } from "@hayzen/contracts";
import { ChevronDown, Sparkles } from "lucide-react";

const MAX_VISIBLE_NOTES = 20;

export function aiNotesForPage(
  annotations: readonly MaterialAnnotation[],
  materialId: MaterialId,
  page: number,
) {
  return annotations.filter(
    (note) =>
      note.materialId === materialId &&
      note.pageNumber === page &&
      !note.pageHidden &&
      note.layer === "ai" &&
      note.kind === "ai_note" &&
      Boolean(note.comment?.trim() || note.quote?.trim()),
  );
}

/** The tray lives outside the writing canvas. Opening it never writes annotation operations. */
export function AiMarginNotes({
  annotations,
  materialId,
  page,
}: {
  readonly annotations: readonly MaterialAnnotation[];
  readonly materialId: MaterialId;
  readonly page: number;
}) {
  const notes = aiNotesForPage(annotations, materialId, page);
  if (!notes.length) return null;
  return (
    <details className="group/margin flex-none border-b border-border/70 bg-background px-3">
      <summary className="flex min-h-9 w-fit cursor-pointer list-none items-center gap-1.5 py-1.5 text-xs font-medium text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 [&::-webkit-details-marker]:hidden">
        <Sparkles aria-hidden className="size-3.5 shrink-0 text-violet-500" />
        <span>
          {notes.length} AI {notes.length === 1 ? "note" : "notes"}
        </span>
        <span className="tabular-nums text-muted-foreground">· p.{page}</span>
        <ChevronDown
          aria-hidden
          className="size-3 shrink-0 text-muted-foreground transition-transform group-open/margin:rotate-180"
        />
      </summary>
      <div
        className="max-h-44 overflow-y-auto overscroll-contain pb-2"
        role="region"
        aria-label={`Read-only AI notes on page ${page}`}
      >
        <p className="mb-1.5 text-[0.7rem] text-muted-foreground">
          AI-generated notes · read-only on iPad
        </p>
        <ul className="space-y-1.5">
          {notes.slice(0, MAX_VISIBLE_NOTES).map((note) => (
            <li
              key={note.id}
              className="rounded-md border border-border/70 bg-card px-2.5 py-2 text-xs"
            >
              {note.quote && (
                <blockquote className="mb-1 break-words italic text-muted-foreground">
                  “{note.quote}”
                </blockquote>
              )}
              {note.comment && (
                <p className="whitespace-pre-wrap break-words leading-relaxed">{note.comment}</p>
              )}
            </li>
          ))}
        </ul>
        {notes.length > MAX_VISIBLE_NOTES && (
          <p className="mt-2 text-xs text-muted-foreground">
            More notes are available in Desktop Side View.
          </p>
        )}
      </div>
    </details>
  );
}
