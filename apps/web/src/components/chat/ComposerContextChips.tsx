import type { AnnotationTag, ChatContextItem } from "@hayzen/contracts";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { BookOpen, ClipboardList, FileText, LassoSelect, Paperclip, Timer, X } from "lucide-react";
import { useCallback, useState, type DragEvent, type ReactNode } from "react";
import { COURSE_COLOR, cx } from "~/lib/format";
import {
  ANNOTATION_TONE,
  contextItemKey,
  hasDragContext,
  MAX_CONTEXT_ITEMS,
  readDragContext,
  TAG_COLOR,
  TAG_LABEL,
} from "~/lib/studyContext";
import { useHayzen, useStudy } from "~/state/store";

function annotationTagOf(item: ChatContextItem): AnnotationTag | "ai" | null {
  if (item.kind !== "annotation") return null;
  if (item.label.startsWith("AI note")) return "ai";
  return (
    (Object.keys(TAG_LABEL) as AnnotationTag[]).find((t) => item.label.startsWith(TAG_LABEL[t])) ??
    "note"
  );
}

function ChipIcon({ item }: { readonly item: ChatContextItem }) {
  const { semester } = useHayzen();
  switch (item.kind) {
    case "material":
    case "material_page":
      return <FileText className="size-3 shrink-0 text-muted-foreground" />;
    case "annotation": {
      const tag = annotationTagOf(item);
      const tone =
        tag === "ai" ? ANNOTATION_TONE.purple : ANNOTATION_TONE[TAG_COLOR[tag ?? "note"]];
      return (
        <span
          aria-hidden
          className={cx(
            "size-2 shrink-0 rounded-full",
            tone.dot,
            tag === "ai" && "ring-1 ring-fuchsia-400/60 ring-offset-1 ring-offset-background",
          )}
        />
      );
    }
    case "course": {
      const course = semester?.courses.find((c) => c.id === item.courseId);
      return (
        <BookOpen
          className={cx(
            "size-3 shrink-0",
            course ? COURSE_COLOR[course.color].text : "text-muted-foreground",
          )}
        />
      );
    }
    case "assessment":
      return <ClipboardList className="size-3 shrink-0 text-muted-foreground" />;
    case "exam":
      return <Timer className="size-3 shrink-0 text-muted-foreground" />;
    case "selection":
      return <LassoSelect className="size-3 shrink-0 text-primary" />;
  }
}

export function contextChipLabel(item: ChatContextItem): string {
  return item.pageNumber && item.kind !== "course"
    ? `${item.label} · p.${item.pageNumber}`
    : item.label;
}

/** One context pill. Material chips open their page in the Side View. */
export function ContextChip({
  item,
  onRemove,
  className,
}: {
  readonly item: ChatContextItem;
  readonly onRemove?: () => void;
  readonly className?: string;
}) {
  const { openMaterialTab } = useStudy();
  const label = contextChipLabel(item);
  const openable = Boolean(item.materialId);
  const body: ReactNode = (
    <>
      <ChipIcon item={item} />
      <span className="min-w-0 truncate">{label}</span>
    </>
  );
  return (
    <span
      title={item.excerpt ? `${label}\n\n${item.excerpt}` : label}
      className={cx(
        "group/chip inline-flex h-6 max-w-[16rem] items-center gap-1.5 rounded-md border border-border/80 bg-muted/50 pl-1.5 text-xs text-foreground/90",
        onRemove ? "pr-0.5" : "pr-2",
        className,
      )}
    >
      {openable ? (
        <button
          type="button"
          className="flex min-w-0 cursor-pointer items-center gap-1.5 hover:text-foreground"
          onClick={() => item.materialId && openMaterialTab(item.materialId, item.pageNumber)}
        >
          {body}
        </button>
      ) : (
        <span className="flex min-w-0 items-center gap-1.5">{body}</span>
      )}
      {onRemove && (
        <button
          type="button"
          aria-label={`Remove ${label}`}
          onClick={onRemove}
          className="flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <X className="size-3" />
        </button>
      )}
    </span>
  );
}

/** Removable chips inside the composer surface; sent as `contextItems` with the next message. */
export function ComposerContextChips({ className }: { readonly className?: string }) {
  const { composerContext, removeContextItem, clearContextItems } = useStudy();
  if (composerContext.length === 0) return null;
  return (
    <div
      className={cx("flex flex-wrap items-center gap-1.5", className)}
      aria-label="Attached context"
    >
      {composerContext.map((item) => {
        const key = contextItemKey(item);
        return <ContextChip key={key} item={item} onRemove={() => removeContextItem(key)} />;
      })}
      {composerContext.length > 1 && (
        <button
          type="button"
          onClick={clearContextItems}
          className="cursor-pointer px-1 text-xs text-muted-foreground hover:text-foreground"
        >
          Clear
        </button>
      )}
    </div>
  );
}

/** Read-only chips shown above a sent user message. */
export function MessageContextChips({
  items,
  className,
}: {
  readonly items: ReadonlyArray<ChatContextItem>;
  readonly className?: string;
}) {
  if (items.length === 0) return null;
  return (
    <div className={cx("flex max-w-[80%] flex-wrap justify-end gap-1.5", className)}>
      {items.map((item) => (
        <ContextChip key={contextItemKey(item)} item={item} />
      ))}
    </div>
  );
}

/**
 * Attach an item to the AI composer and bring the composer into view: adds the chip, routes to the
 * assistant if needed (keeping the open thread), and asks the composer to take focus.
 */
export function useAttachToAi(): (item: ChatContextItem) => boolean {
  const { addContextItem, requestComposerFocus } = useStudy();
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  return useCallback(
    (item: ChatContextItem) => {
      const ok = addContextItem(item);
      if (!ok) return false;
      if (pathname !== "/ask") void navigate({ to: "/ask", search: {} });
      requestComposerFocus();
      return true;
    },
    [addContextItem, requestComposerFocus, navigate, pathname],
  );
}

/** Drop target for internal `application/x-hayzen-context` drags (course cards, material rows, notes). */
export function useComposerDrop(): {
  readonly over: boolean;
  readonly full: boolean;
  readonly handlers: {
    readonly onDragEnter: (e: DragEvent) => void;
    readonly onDragOver: (e: DragEvent) => void;
    readonly onDragLeave: (e: DragEvent) => void;
    readonly onDrop: (e: DragEvent) => void;
  };
} {
  const { addContextItem, composerContext } = useStudy();
  const [over, setOver] = useState(false);
  const full = composerContext.length >= MAX_CONTEXT_ITEMS;
  return {
    over,
    full,
    handlers: {
      onDragEnter: (e) => {
        if (!hasDragContext(e)) return;
        e.preventDefault();
        setOver(true);
      },
      onDragOver: (e) => {
        if (!hasDragContext(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = full ? "none" : "copy";
      },
      onDragLeave: (e) => {
        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
        setOver(false);
      },
      onDrop: (e) => {
        if (!hasDragContext(e)) return;
        e.preventDefault();
        e.stopPropagation();
        setOver(false);
        const item = readDragContext(e);
        if (item) addContextItem(item);
      },
    },
  };
}

/** Compact "drag here" affordance rendered inside the composer while an internal drag hovers it. */
export function ComposerDropHint({ full }: { readonly full: boolean }) {
  return (
    <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center rounded-2xl border border-dashed border-primary/60 bg-primary/8 text-xs font-medium text-primary backdrop-blur-[1px]">
      <Paperclip className="mr-1.5 size-3.5" />{" "}
      {full ? `Up to ${MAX_CONTEXT_ITEMS} items per message` : "Drop to attach to your message"}
    </div>
  );
}
