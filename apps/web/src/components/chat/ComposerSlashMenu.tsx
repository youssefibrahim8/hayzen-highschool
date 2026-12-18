import { CornerDownLeft } from "lucide-react";
import { useEffect, useRef } from "react";
import { Kbd } from "~/components/ui/kbd";
import { cx } from "~/lib/format";
import type { SlashCommand } from "./slashCommands";

/**
 * Floating `/` command menu anchored above the composer.
 * Visual rhythm matches Hayzen's CommandPalette and t3code's ComposerCommandMenu (MIT).
 */
export function ComposerSlashMenu({
  items,
  activeIndex,
  onHover,
  onSelect,
}: {
  readonly items: ReadonlyArray<SlashCommand>;
  readonly activeIndex: number;
  readonly onHover: (index: number) => void;
  readonly onSelect: (cmd: SlashCommand, mode: "enter" | "tab") => void;
}) {
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    listRef.current
      ?.querySelector(`[data-slash-index="${activeIndex}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [activeIndex]);

  if (items.length === 0) return null;

  return (
    <div
      id="composer-slash-menu"
      role="listbox"
      aria-label="Quick prompts"
      className="enter absolute inset-x-0 bottom-full z-30 mb-2 overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-lg/20"
    >
      <div ref={listRef} className="max-h-64 overflow-y-auto p-1">
        {items.map((cmd, i) => {
          const selected = i === activeIndex;
          return (
            <button
              key={cmd.command}
              type="button"
              role="option"
              id={`composer-slash-${cmd.command}`}
              data-slash-index={i}
              aria-selected={selected}
              // Keep focus inside the textarea so the student doesn't lose the caret.
              onMouseDown={(e) => e.preventDefault()}
              onMouseMove={() => onHover(i)}
              onClick={() => onSelect(cmd, "enter")}
              className={cx(
                "flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors",
                selected ? "bg-accent text-accent-foreground" : "text-foreground/90",
              )}
            >
              <span className="flex-none font-mono font-semibold text-primary">/{cmd.command}</span>
              {cmd.placeholder && (
                <span className="hidden flex-none font-mono text-[0.7rem] text-muted-foreground/70 sm:inline">
                  {cmd.placeholder}
                </span>
              )}
              <span className="min-w-0 flex-1 truncate text-muted-foreground">
                {cmd.description}
              </span>
              {selected && (
                <CornerDownLeft
                  className="size-3 flex-none text-muted-foreground"
                  aria-hidden="true"
                />
              )}
            </button>
          );
        })}
      </div>
      <div className="flex items-center gap-3 border-t border-border/70 bg-muted/30 px-2.5 py-1.5 text-[0.68rem] text-muted-foreground">
        <span className="flex items-center gap-1">
          <Kbd>↵</Kbd> run
        </span>
        <span className="flex items-center gap-1">
          <Kbd>Tab</Kbd> edit first
        </span>
        <span className="ml-auto flex items-center gap-1">
          <Kbd>Esc</Kbd> dismiss
        </span>
      </div>
    </div>
  );
}
