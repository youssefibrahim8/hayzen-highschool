import {
  ChevronDown,
  Eraser,
  Hand,
  Highlighter,
  PenLine,
  Redo2,
  Undo2,
  type LucideIcon,
} from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { cx } from "~/lib/format";
import { HIGHLIGHTERS, PEN_COLORS, PEN_WIDTHS } from "./ink";
import type { Tool } from "./InkSurface";

/**
 * Tools for the page in front of you: pen, highlighter, eraser and lasso, the ink colours (in
 * landscape), and one ink button for widths and finger writing. Undo and redo stay one tap away.
 */
export function Toolbar({
  tool,
  onTool,
  penColor,
  penWidth,
  highlighter,
  onPen,
  onHighlighter,
  fingerDraws,
  onFingerDraws,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  extraTools,
}: {
  readonly tool: Tool;
  readonly onTool: (tool: Tool) => void;
  readonly penColor: string;
  readonly penWidth: number;
  readonly highlighter: number;
  readonly onPen: (color: string, width: number) => void;
  readonly onHighlighter: (index: number) => void;
  readonly fingerDraws: boolean;
  readonly onFingerDraws: (on: boolean) => void;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly onUndo: () => void;
  readonly onRedo: () => void;
  readonly extraTools?: ReactNode;
}) {
  // The pen or highlighter whose options show: the one in hand, else the last one used.
  const lastInk = useRef<"pen" | "highlighter">("pen");
  if (tool.kind === "pen" || tool.kind === "highlighter") lastInk.current = tool.kind;
  const inkKind = lastInk.current;
  const writing = tool.kind === inkKind;
  const [open, setOpen] = useState(false);
  const swatches =
    inkKind === "pen"
      ? PEN_COLORS.map((c) => (
          <Swatch
            key={c}
            color={c}
            active={penColor === c}
            label="Pen colour"
            onClick={() => onPen(c, penWidth)}
          />
        ))
      : HIGHLIGHTERS.map((h, i) => (
          <Swatch
            key={h.color}
            color={h.ink}
            active={highlighter === i}
            label={`${h.label} highlighter`}
            title={h.label}
            onClick={() => onHighlighter(i)}
          />
        ));
  const current = inkKind === "pen" ? penColor : (HIGHLIGHTERS[highlighter]?.ink ?? penColor);
  return (
    <div className="flex items-center gap-1.5 lg:gap-3">
      <div className="flex items-center gap-0.5 rounded-[13px] border-[1.5px] border-border bg-muted p-0.5">
        <ToolButton
          icon={PenLine}
          label="Pen"
          active={tool.kind === "pen"}
          onClick={() => onTool({ kind: "pen", color: penColor, width: penWidth })}
        />
        <ToolButton
          icon={Highlighter}
          label="Highlighter"
          active={tool.kind === "highlighter"}
          onClick={() => onTool({ kind: "highlighter", index: highlighter })}
        />
        <ToolButton
          icon={Eraser}
          label="Eraser"
          active={tool.kind === "eraser"}
          onClick={() => onTool({ kind: "eraser" })}
        />
        {extraTools}
      </div>

      {/* The eraser and lasso keep showing the last pen or highlighter's colours, dimmed: one tap picks it back up. */}
      <div
        className={cx(
          "flex items-center gap-0.5 transition-opacity max-lg:hidden",
          !writing && "opacity-45",
        )}
      >
        {swatches}
      </div>

      <div className="relative">
        <button
          type="button"
          aria-label={inkKind === "pen" ? "Pen options" : "Highlighter options"}
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className={cx(
            "flex h-9 cursor-pointer items-center gap-1 rounded-[10px] border-[1.5px] px-2",
            open ? "border-input bg-(--surface-raised)" : "border-transparent hover:bg-accent/60",
          )}
        >
          <span
            className="size-5 rounded-full ring-[1.5px] ring-foreground/50 lg:hidden"
            style={{ background: current }}
          />
          <span className="grid size-5 place-items-center max-lg:hidden">
            <span
              className="rounded-full bg-foreground/80"
              style={
                inkKind === "pen"
                  ? {
                      width: 4 + PEN_WIDTHS.indexOf(penWidth as (typeof PEN_WIDTHS)[number]) * 3,
                      height: 4 + PEN_WIDTHS.indexOf(penWidth as (typeof PEN_WIDTHS)[number]) * 3,
                    }
                  : { width: 12, height: 6 }
              }
            />
          </span>
          <ChevronDown className="size-3.5 text-muted-foreground" />
        </button>
        {open && (
          <>
            <button
              type="button"
              aria-label="Close ink options"
              className="fixed inset-0 z-40 cursor-default"
              onClick={() => setOpen(false)}
            />
            <div className="absolute top-11 left-1/2 z-50 w-max -translate-x-1/2 space-y-2 rounded-xl border-[1.5px] border-border bg-popover p-2 shadow-xl">
              <div className="flex items-center gap-0.5 lg:hidden">{swatches}</div>
              {inkKind === "pen" && (
                <div className="flex items-center gap-0.5">
                  {PEN_WIDTHS.map((w, i) => (
                    <button
                      key={w}
                      type="button"
                      aria-label={["Fine", "Medium", "Bold"][i]}
                      aria-pressed={penWidth === w}
                      onClick={() => onPen(penColor, w)}
                      className={cx(
                        "grid size-9 cursor-pointer place-items-center rounded-[9px]",
                        penWidth === w
                          ? "bg-(--surface-raised) ring-[1.5px] ring-input ring-inset"
                          : "hover:bg-accent/60",
                      )}
                    >
                      <span
                        className="rounded-full bg-foreground/80"
                        style={{ width: 4 + i * 3, height: 4 + i * 3 }}
                      />
                    </button>
                  ))}
                </div>
              )}
              <button
                type="button"
                aria-pressed={fingerDraws}
                onClick={() => onFingerDraws(!fingerDraws)}
                className="flex h-9 w-full cursor-pointer items-center gap-2 rounded-[9px] px-2 text-left text-[0.8rem] hover:bg-accent"
              >
                <Hand className="size-4 text-muted-foreground" />
                <span className="flex-1">Write with finger</span>
                <span
                  className={cx(
                    "h-4 w-7 rounded-full p-0.5 transition-colors",
                    fingerDraws ? "bg-foreground" : "bg-input",
                  )}
                >
                  <span
                    className={cx(
                      "block size-3 rounded-full bg-background transition-transform",
                      fingerDraws && "translate-x-3",
                    )}
                  />
                </span>
              </button>
            </div>
          </>
        )}
      </div>

      <div className="flex items-center gap-0.5">
        <ToolButton icon={Undo2} label="Undo" disabled={!canUndo} onClick={onUndo} />
        <ToolButton icon={Redo2} label="Redo" disabled={!canRedo} onClick={onRedo} />
      </div>
    </div>
  );
}

export function ToolButton({
  icon: Icon,
  label,
  active = false,
  disabled = false,
  onClick,
}: {
  readonly icon: LucideIcon;
  readonly label: string;
  readonly active?: boolean;
  readonly disabled?: boolean;
  readonly onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={active}
      disabled={disabled}
      onClick={onClick}
      className={cx(
        "grid size-9 cursor-pointer place-items-center rounded-[10px] border-[1.5px] transition-colors disabled:cursor-default disabled:opacity-35",
        active
          ? "border-input bg-(--surface-raised) text-foreground"
          : "border-transparent text-muted-foreground hover:text-foreground",
      )}
    >
      <Icon className="size-[18px]" />
    </button>
  );
}

function Swatch({
  color,
  active,
  label,
  title,
  onClick,
}: {
  readonly color: string;
  readonly active: boolean;
  readonly label: string;
  readonly title?: string;
  readonly onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={title}
      aria-pressed={active}
      onClick={onClick}
      className="grid size-9 cursor-pointer place-items-center rounded-lg"
    >
      <span
        className={cx(
          "size-5 rounded-full",
          active
            ? "ring-[1.5px] ring-foreground/75 ring-offset-2 ring-offset-card"
            : "ring-[1.5px] ring-input",
        )}
        style={{ background: color }}
      />
    </button>
  );
}
