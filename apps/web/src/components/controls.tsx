import { Dialog } from "@base-ui/react/dialog";
import { Popover } from "@base-ui/react/popover";
import { Select as BaseSelect } from "@base-ui/react/select";
import { Slider as BaseSlider } from "@base-ui/react/slider";
import { Switch as BaseSwitch } from "@base-ui/react/switch";
import type { IsoDate } from "@hayzen/contracts";
import { addCalendarDays } from "@hayzen/core";
import { CalendarDays, Check, ChevronDown, ChevronLeft, ChevronRight, X } from "lucide-react";
import { useState, type ReactNode } from "react";
import { clockLabel, cx, formatDay, weekdayOf, WEEK_ORDER } from "~/lib/format";

// ── Switch ───────────────────────────────────────────────────────────────────
export function Switch(props: {
  readonly checked: boolean;
  readonly onCheckedChange: (checked: boolean) => void;
  readonly label: string;
  readonly disabled?: boolean;
}) {
  return (
    <BaseSwitch.Root
      checked={props.checked}
      onCheckedChange={(c) => props.onCheckedChange(c)}
      disabled={props.disabled ?? false}
      aria-label={props.label}
      className="relative inline-flex h-[18px] w-8 flex-none items-center rounded-full border border-line-strong bg-surface-3 p-px transition-colors duration-150 data-[checked]:border-brand data-[checked]:bg-brand data-[disabled]:opacity-50"
    >
      <BaseSwitch.Thumb className="block size-[14px] rounded-full bg-white shadow-[0_1px_2px_rgb(0_0_0/0.35)] transition-transform duration-150 data-[checked]:translate-x-[14px]" />
    </BaseSwitch.Root>
  );
}

// ── Select ───────────────────────────────────────────────────────────────────
export interface SelectOption<V extends string> {
  readonly value: V;
  readonly label: ReactNode;
  /** Options sharing a group render under one heading, in the order the groups first appear. */
  readonly group?: string;
}

function groupOptions<V extends string>(options: ReadonlyArray<SelectOption<V>>) {
  const groups: Array<{ label: string | undefined; options: SelectOption<V>[] }> = [];
  for (const o of options) {
    const last = groups.find((g) => g.label === o.group);
    if (last) last.options.push(o);
    else groups.push({ label: o.group, options: [o] });
  }
  return groups;
}

export function Select<V extends string>(props: {
  readonly value: V;
  readonly onChange: (value: V) => void;
  readonly options: ReadonlyArray<SelectOption<V>>;
  readonly label: string;
  readonly className?: string;
  readonly disabled?: boolean;
}) {
  return (
    <BaseSelect.Root
      value={props.value}
      items={props.options.map((o) => ({ value: o.value, label: o.label }))}
      onValueChange={(v) => {
        if (v !== null) props.onChange(v as V);
      }}
      disabled={props.disabled ?? false}
    >
      <BaseSelect.Trigger
        aria-label={props.label}
        className={cx(
          "field flex items-center justify-between gap-2 text-left data-[popup-open]:border-brand",
          props.className,
        )}
      >
        <BaseSelect.Value className="truncate" />
        <BaseSelect.Icon className="flex text-fg-subtle">
          <ChevronDown size={14} />
        </BaseSelect.Icon>
      </BaseSelect.Trigger>
      <BaseSelect.Portal>
        <BaseSelect.Positioner
          sideOffset={6}
          alignItemWithTrigger={false}
          className="z-50 outline-none"
        >
          <BaseSelect.Popup className="popup max-h-[min(320px,var(--available-height))] min-w-[var(--anchor-width)] overflow-y-auto p-1">
            {groupOptions(props.options).map((g, gi) => (
              <BaseSelect.Group key={g.label ?? `group-${gi}`}>
                {g.label && (
                  <BaseSelect.GroupLabel className="px-2 pt-2 pb-1 text-2xs font-medium uppercase tracking-wide text-fg-subtle">
                    {g.label}
                  </BaseSelect.GroupLabel>
                )}
                {g.options.map((o) => (
                  <BaseSelect.Item
                    key={o.value}
                    value={o.value}
                    className="menu-item justify-between pr-2"
                  >
                    <BaseSelect.ItemText>{o.label}</BaseSelect.ItemText>
                    <BaseSelect.ItemIndicator className="flex">
                      <Check size={14} />
                    </BaseSelect.ItemIndicator>
                  </BaseSelect.Item>
                ))}
              </BaseSelect.Group>
            ))}
          </BaseSelect.Popup>
        </BaseSelect.Positioner>
      </BaseSelect.Portal>
    </BaseSelect.Root>
  );
}

// ── Slider ───────────────────────────────────────────────────────────────────
export function Slider(props: {
  readonly value: number;
  readonly onChange: (value: number) => void;
  readonly min: number;
  readonly max: number;
  readonly step?: number;
  readonly label: string;
}) {
  return (
    <BaseSlider.Root
      value={props.value}
      min={props.min}
      max={props.max}
      step={props.step ?? 1}
      onValueChange={(v) =>
        props.onChange(typeof v === "number" ? v : ((v as readonly number[])[0] ?? props.min))
      }
      aria-label={props.label}
      className="w-full"
    >
      <BaseSlider.Control className="flex h-6 w-full touch-none items-center">
        <BaseSlider.Track className="relative h-1 w-full rounded-full bg-surface-3">
          <BaseSlider.Indicator className="rounded-full bg-brand" />
          <BaseSlider.Thumb
            aria-label={props.label}
            className="size-[14px] rounded-full border-2 border-brand bg-white shadow-[0_1px_3px_rgb(0_0_0/0.3)] outline-none transition-shadow focus-visible:shadow-[0_0_0_4px_var(--brand-soft)] data-[dragging]:shadow-[0_0_0_6px_var(--brand-soft)]"
          />
        </BaseSlider.Track>
      </BaseSlider.Control>
    </BaseSlider.Root>
  );
}

// ── Date picker: a compact month grid, never the browser default ─────────────
function monthGrid(anchor: IsoDate): IsoDate[] {
  const first = `${anchor.slice(0, 7)}-01` as IsoDate;
  const lead = WEEK_ORDER.indexOf(weekdayOf(first));
  const start = addCalendarDays(first, -lead);
  return Array.from({ length: 42 }, (_, i) => addCalendarDays(start, i));
}

function shiftMonth(anchor: IsoDate, delta: number): IsoDate {
  const [y, m] = anchor.split("-").map(Number);
  const total = (y ?? 2026) * 12 + ((m ?? 1) - 1) + delta;
  const yy = Math.floor(total / 12);
  const mm = (total % 12) + 1;
  return `${yy}-${String(mm).padStart(2, "0")}-01`;
}

export function DatePicker(props: {
  readonly value: IsoDate | null;
  readonly onChange: (value: IsoDate | null) => void;
  readonly today: IsoDate;
  readonly label: string;
}) {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<IsoDate>(props.value ?? props.today);
  const month = view.slice(0, 7);
  return (
    <Popover.Root
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (o) setView(props.value ?? props.today);
      }}
    >
      <Popover.Trigger
        aria-label={props.label}
        className="field flex items-center gap-2 text-left data-[popup-open]:border-brand"
      >
        <CalendarDays size={14} className="flex-none text-fg-subtle" />
        <span className={cx("nums truncate", !props.value && "text-fg-subtle")}>
          {props.value
            ? formatDay(props.value, {
                weekday: "short",
                month: "short",
                day: "numeric",
                year: "numeric",
              })
            : "No date"}
        </span>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner sideOffset={6} align="start" className="z-50">
          <Popover.Popup className="popup w-[272px] p-3">
            <div className="mb-2 flex items-center justify-between">
              <button
                type="button"
                className="btn btn-ghost btn-icon"
                aria-label="Previous month"
                onClick={() => setView(shiftMonth(view, -1))}
              >
                <ChevronLeft size={16} />
              </button>
              <span className="text-[0.8125rem] font-semibold">
                {formatDay(`${month}-15`, { month: "long", year: "numeric" })}
              </span>
              <button
                type="button"
                className="btn btn-ghost btn-icon"
                aria-label="Next month"
                onClick={() => setView(shiftMonth(view, 1))}
              >
                <ChevronRight size={16} />
              </button>
            </div>
            <div className="grid grid-cols-7 gap-0.5 text-center">
              {WEEK_ORDER.map((d) => (
                <span key={d} className="eyebrow py-1 text-[0.6rem]">
                  {d.slice(0, 2)}
                </span>
              ))}
              {monthGrid(view).map((d) => {
                const selected = d === props.value;
                const inMonth = d.startsWith(month);
                return (
                  <button
                    type="button"
                    key={d}
                    onClick={() => {
                      props.onChange(d);
                      setOpen(false);
                    }}
                    aria-label={formatDay(d, { weekday: "long", month: "long", day: "numeric" })}
                    aria-pressed={selected}
                    className={cx(
                      "nums h-7 rounded-md text-[0.78rem] transition-colors",
                      selected ? "bg-brand font-semibold text-brand-fg" : "hover:bg-hover",
                      !selected && !inMonth && "text-fg-subtle/50",
                      !selected && d === props.today && "font-bold text-brand-ink",
                    )}
                  >
                    {Number(d.slice(8))}
                  </button>
                );
              })}
            </div>
            <div className="mt-2 flex justify-between border-t border-line pt-2">
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => {
                  props.onChange(props.today);
                  setOpen(false);
                }}
              >
                Today
              </button>
              {props.value && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => {
                    props.onChange(null);
                    setOpen(false);
                  }}
                >
                  Clear
                </button>
              )}
            </div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

const SLOT_VALUES: ReadonlyArray<string> = [
  ...Array.from({ length: 34 }, (_, i) => {
    const mins = 7 * 60 + i * 30;
    return `${String(Math.floor(mins / 60)).padStart(2, "0")}:${String(mins % 60).padStart(2, "0")}`;
  }),
  "23:59",
];

export function TimeSelect(props: {
  readonly value: string | null;
  readonly onChange: (v: string | null) => void;
  readonly label: string;
  readonly disabled?: boolean;
}) {
  // An existing due time off the half-hour grid (10:15) still shows as itself.
  const values =
    props.value && !SLOT_VALUES.includes(props.value)
      ? [...SLOT_VALUES, props.value].sort()
      : SLOT_VALUES;
  const options: ReadonlyArray<SelectOption<string>> = [
    { value: "none", label: "No time" },
    ...values.map((v) => ({ value: v, label: clockLabel(v) })),
  ];
  return (
    <Select
      label={props.label}
      value={props.value ?? "none"}
      options={options}
      onChange={(v) => props.onChange(v === "none" ? null : v)}
      {...(props.disabled ? { disabled: true } : {})}
    />
  );
}

// ── Sheet: a centred dialog ──────────────────────────────────────────────────
export function Sheet(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly title: string;
  readonly description?: ReactNode;
  readonly children: ReactNode;
  readonly width?: string;
}) {
  return (
    <Dialog.Root open={props.open} onOpenChange={(o) => props.onOpenChange(o)}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-40 bg-black/50 backdrop-blur-[2px] transition-opacity duration-200 data-[ending-style]:opacity-0 data-[starting-style]:opacity-0" />
        <Dialog.Popup
          className={cx(
            "card fixed left-1/2 top-[10vh] z-50 max-h-[80vh] w-[calc(100vw-2rem)] -translate-x-1/2 overflow-y-auto p-5 shadow-[var(--shadow-pop)] outline-none transition-[opacity,transform] duration-200 data-[ending-style]:translate-y-1 data-[ending-style]:opacity-0 data-[starting-style]:translate-y-1 data-[starting-style]:opacity-0",
            props.width ?? "max-w-[460px]",
          )}
        >
          <div className="mb-4 flex items-start justify-between gap-4">
            <div>
              <Dialog.Title className="text-[1rem] font-semibold tracking-tight">
                {props.title}
              </Dialog.Title>
              {props.description && (
                <Dialog.Description className="mt-1 text-[0.8125rem] text-fg-muted">
                  {props.description}
                </Dialog.Description>
              )}
            </div>
            <Dialog.Close className="btn btn-ghost btn-icon -mr-1.5 -mt-1" aria-label="Close">
              <X size={15} />
            </Dialog.Close>
          </div>
          {props.children}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function FieldLabel(props: {
  readonly label: string;
  readonly children: ReactNode;
  readonly hint?: string;
}) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-[0.75rem] font-medium text-fg-muted">{props.label}</span>
      {props.children}
      {props.hint && <span className="mt-1 block text-[0.72rem] text-fg-subtle">{props.hint}</span>}
    </label>
  );
}
