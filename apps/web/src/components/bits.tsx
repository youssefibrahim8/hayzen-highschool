import type { Assessment, Course, SourceAuthority, SourceId } from "@hayzen/contracts";
import { isSubmittedLate, type AssessmentUrgencyStatus } from "@hayzen/core";
import { FileText } from "lucide-react";
import type { ReactNode } from "react";
import { COURSE_COLOR, cx, submittedLabel, TONE_CLASS, urgencyLabel } from "~/lib/format";
import { useHayzen, useUi } from "~/state/store";

/** Course colour is never shown without the course code. */
export function CourseTag({
  course,
  code,
  className,
}: {
  readonly course: Course | undefined;
  readonly code?: string | undefined;
  readonly className?: string | undefined;
}) {
  if (!course && !code) return null;
  const color = course ? COURSE_COLOR[course.color] : null;
  return (
    <span
      className={cx(
        "chip font-mono tracking-tight",
        color ? color.chip : "bg-surface-2 text-fg-muted",
        className,
      )}
    >
      <span
        aria-hidden
        className={cx("size-1.5 rounded-full", color ? color.bar : "bg-fg-subtle")}
      />
      {course?.code ?? code}
    </span>
  );
}

export function UrgencyTag({
  urgency,
  daysUntil,
}: {
  readonly urgency: AssessmentUrgencyStatus;
  readonly daysUntil: number | null;
}) {
  const { word, tone } = urgencyLabel(urgency, daysUntil);
  return <span className={cx("chip", TONE_CLASS[tone])}>{word}</span>;
}

/**
 * Where finished work stands: "Graded", "Submitted" or "Submitted late" (LMS hand-in after the due
 * time). The tooltip carries the exact hand-in time when Brightspace reported one.
 */
export function HandInTag({ assessment: a }: { readonly assessment: Assessment }) {
  const { settings } = useHayzen();
  const graded = a.score !== null || a.state === "graded";
  const late = isSubmittedLate(a) === true;
  const word = graded ? "Graded" : late ? "Submitted late" : "Submitted";
  const title = submittedLabel(a, settings?.timezone) ?? undefined;
  return (
    <span
      className={cx(
        "chip flex-none",
        late && !graded ? "bg-warn-soft text-warn" : "bg-ok-soft text-ok",
      )}
      title={title}
    >
      {word}
      {graded && late && <span className="text-warn">· late</span>}
    </span>
  );
}

const AUTHORITY: Readonly<
  Record<SourceAuthority, { readonly label: string; readonly cls: string }>
> = {
  official: { label: "Official", cls: "bg-ok-soft text-ok" },
  historical: { label: "Historical", cls: "bg-warn-soft text-warn" },
  community: { label: "Community", cls: "bg-surface-2 text-fg-muted" },
};

export function AuthorityBadge({ authority }: { readonly authority: SourceAuthority }) {
  const a = AUTHORITY[authority];
  return <span className={cx("chip", a.cls)}>{a.label}</span>;
}

/** Clickable evidence pill — opens the archived quote in the Evidence drawer. */
export function SourceChip({
  sourceId,
  label,
  className,
}: {
  readonly sourceId: SourceId;
  readonly label?: string;
  readonly className?: string;
}) {
  const { semester } = useHayzen();
  const { openEvidence, evidenceId } = useUi();
  const source = semester?.sources.find((s) => s.id === sourceId);
  const text = label ?? source?.title ?? "View source";
  const active = evidenceId === sourceId;
  return (
    <button
      type="button"
      onClick={() => openEvidence(sourceId)}
      aria-pressed={active}
      title={source?.location ?? "Open source"}
      className={cx(
        "inline-flex max-w-full items-center gap-1.5 rounded-md border px-1.5 py-0.5 text-[0.72rem] font-medium transition-colors",
        active
          ? "border-brand/50 bg-brand-soft text-brand-ink"
          : "border-line-strong bg-surface text-fg-muted hover:border-brand/50 hover:text-brand-ink",
        className,
      )}
    >
      <FileText size={12} className="flex-none" />
      <span className="truncate">{text}</span>
    </button>
  );
}

/** In-page header under the workspace top bar. */
export function PageHeader(props: {
  readonly title: string;
  readonly note?: ReactNode;
  readonly actions?: ReactNode;
  readonly children?: ReactNode;
}) {
  return (
    <header className="mb-6 flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
      <div className="min-w-0">
        <h1 className="text-[1.35rem] font-semibold tracking-tight text-fg folder:font-display folder:font-bold folder:tracking-normal folder:text-[1.75rem] folder:leading-tight">
          {props.title}
        </h1>
        {props.note && <div className="mt-1 text-[0.8125rem] text-fg-muted">{props.note}</div>}
        {props.children}
      </div>
      {props.actions && <div className="flex flex-wrap items-center gap-2">{props.actions}</div>}
    </header>
  );
}

export function Section(props: {
  readonly title: string;
  readonly icon?: ReactNode;
  readonly aside?: ReactNode;
  readonly children: ReactNode;
  readonly className?: string;
}) {
  return (
    <section className={cx("mb-7", props.className)}>
      <div className="mb-2 flex items-center justify-between gap-4">
        <h2 className="flex items-center gap-1.5 text-[0.8125rem] font-semibold text-fg">
          {props.icon && <span className="text-fg-subtle">{props.icon}</span>}
          {props.title}
        </h2>
        {props.aside && <div className="text-xs text-fg-muted">{props.aside}</div>}
      </div>
      {props.children}
    </section>
  );
}

/** An empty state says what will appear and how to get it. */
export function EmptyNote(props: {
  readonly children: ReactNode;
  readonly action?: ReactNode;
  readonly className?: string;
}) {
  return (
    <div
      className={cx(
        "flex flex-wrap items-center justify-between gap-3 rounded-[10px] border border-dashed border-line-strong px-4 py-3 text-[0.8125rem] text-fg-muted",
        props.className,
      )}
    >
      <span>{props.children}</span>
      {props.action}
    </div>
  );
}

export function InlineError({ message }: { readonly message: string | null }) {
  if (!message) return null;
  return (
    <p
      role="alert"
      className="mt-2 rounded-md border border-bad/25 bg-bad-soft px-3 py-2 text-[0.78rem] text-bad"
    >
      {message}
    </p>
  );
}

/** Compact statistic used in context strips and summary rows. */
export function Stat(props: {
  readonly label: string;
  readonly value: ReactNode;
  readonly sub?: ReactNode;
  readonly icon?: ReactNode;
  readonly tone?: "default" | "accent" | "warn" | "bad" | "ok";
  readonly className?: string;
}) {
  return (
    <div className={cx("min-w-0", props.className)}>
      <div className="flex items-center gap-1.5 text-[0.6875rem] font-medium uppercase tracking-[0.06em] text-fg-subtle">
        {props.icon}
        {props.label}
      </div>
      <div
        className={cx(
          "nums mt-1 truncate text-[0.95rem] font-semibold",
          props.tone === "accent" && "text-brand-ink",
          props.tone === "warn" && "text-warn",
          props.tone === "bad" && "text-bad",
          props.tone === "ok" && "text-ok",
        )}
      >
        {props.value}
      </div>
      {props.sub && <div className="mt-0.5 truncate text-[0.72rem] text-fg-muted">{props.sub}</div>}
    </div>
  );
}

/** Thin progress bar. `value` 0..1. */
export function Progress({
  value,
  tone = "accent",
  className,
}: {
  readonly value: number;
  readonly tone?: "accent" | "ok" | "warn" | "bad";
  readonly className?: string;
}) {
  const pctValue = Math.max(0, Math.min(1, value)) * 100;
  return (
    <div
      className={cx("h-1.5 overflow-hidden rounded-full bg-surface-3", className)}
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(pctValue)}
    >
      <div
        className={cx(
          "h-full rounded-full transition-[width] duration-300",
          tone === "accent" && "bg-brand",
          tone === "ok" && "bg-ok",
          tone === "warn" && "bg-warn",
          tone === "bad" && "bg-bad",
        )}
        style={{ width: `${pctValue}%` }}
      />
    </div>
  );
}

export function Kbd({ children }: { readonly children: ReactNode }) {
  return <kbd className="kbd">{children}</kbd>;
}

export const MOD_KEY =
  typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl";
