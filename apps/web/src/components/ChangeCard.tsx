import type {
  CourseSyllabus,
  MaterialId,
  Change,
  ChangeField,
  ChangeId,
  DueAt,
} from "@hayzen/contracts";
import {
  AlertCircle,
  Bot,
  Check,
  GitCompareArrows,
  RefreshCw,
  RotateCcw,
  Undo2,
  X,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Alert, AlertDescription } from "~/components/ui/alert";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { cx, dueLabel, relativeTime } from "~/lib/format";
import { errorMessage } from "~/rpc/client";
import { useStudy, useHayzen, useNow, useSemester } from "~/state/store";
import { CourseTag, SourceChip } from "./bits";

export const FIELD_LABEL: Readonly<Record<ChangeField, string>> = {
  due: "Due date",
  weight: "Weight",
  score: "Score",
  title: "Title",
  state: "Status",
  notes: "Notes",
  deferral: "Deferred exam",
  new_assessment: "New assessment",
  new_task: "New task",
  syllabus: "Course outline",
};

export const PROPOSER: Readonly<
  Record<Change["proposedBy"], { readonly label: string; readonly icon: ReactNode }>
> = {
  brightspace_sync: { label: "Found during sync", icon: <RefreshCw className="size-3" /> },
  moodle_sync: { label: "Found during Moodle sync", icon: <RefreshCw className="size-3" /> },
  canvas_sync: { label: "Found during Canvas sync", icon: <RefreshCw className="size-3" /> },
  ai_assistant: { label: "Suggested by Hayzen", icon: <Bot className="size-3" /> },
  reconciler: {
    label: "Found by comparing sources",
    icon: <GitCompareArrows className="size-3" />,
  },
};

export const STATUS_BADGE: Readonly<
  Record<
    Change["status"],
    { readonly word: string; readonly variant: "info" | "success" | "secondary" | "warning" }
  >
> = {
  pending: { word: "Pending", variant: "info" },
  approved: { word: "Approved", variant: "success" },
  dismissed: { word: "Dismissed", variant: "secondary" },
  undone: { word: "Undone", variant: "warning" },
};

export function useChangeAction() {
  const { mutate } = useHayzen();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = async (id: ChangeId, action: "change.approve" | "change.dismiss" | "change.undo") => {
    setBusy(`${id}:${action}`);
    setError(null);
    try {
      await mutate(action, { id });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };
  return { run, busy, error };
}

/** Unified-diff style block: `- old` / `+ new`. */
function isDueAt(value: unknown): value is DueAt {
  return typeof value === "object" && value !== null && typeof (value as DueAt).date === "string";
}

/** A change's old or new value as students read it: due dates in their own words and clock. */
export function changeValueLabel(change: Change, side: "old" | "new", now: Date): string {
  const value = side === "old" ? change.oldValue : change.newValue;
  const display = side === "old" ? (change.oldDisplay ?? "") : change.newDisplay;
  return change.field === "due" && isDueAt(value) ? dueLabel(value, now, value.tz) : display;
}

export function DiffBlock({
  change,
  compact,
}: {
  readonly change: Change;
  readonly compact?: boolean | undefined;
}) {
  const now = useNow();
  const isNew = change.field === "new_assessment" || change.field === "new_task";
  return (
    <div
      className={cx(
        "overflow-hidden rounded-lg border border-border/70 font-mono text-xs leading-relaxed",
        compact && "text-[0.72rem]",
      )}
    >
      <div className="flex items-center justify-between border-b border-border/60 bg-muted/40 px-2.5 py-1 font-sans text-[0.65rem] text-muted-foreground">
        <span className="font-semibold uppercase tracking-wider">{FIELD_LABEL[change.field]}</span>
      </div>
      {!isNew && (
        <div className="flex gap-2 bg-error-surface/80 px-2.5 py-1 text-destructive-foreground">
          <span aria-hidden className="select-none opacity-70">
            −
          </span>
          <span className="min-w-0 break-words tabular-nums line-through decoration-destructive/50">
            {changeValueLabel(change, "old", now) || "—"}
          </span>
        </div>
      )}
      <div className="flex gap-2 bg-success-surface/80 px-2.5 py-1 text-success-foreground">
        <span aria-hidden className="select-none opacity-70">
          +
        </span>
        <span className="min-w-0 break-words font-semibold tabular-nums">
          {changeValueLabel(change, "new", now)}
        </span>
      </div>
    </div>
  );
}

function SyllabusReview({ syllabus }: { syllabus: CourseSyllabus }) {
  const { openMaterialTab } = useStudy();
  const { latePolicy } = syllabus.plan ?? {};
  return (
    <div className="w-full space-y-2 text-xs">
      {syllabus.sourceTerm && (
        <p className="text-muted-foreground">Source term: {syllabus.sourceTerm}</p>
      )}
      {syllabus.plan?.components.map((c) => (
        <details key={c.name}>
          <summary className="cursor-pointer">
            {c.name} {c.weight}% / Best {c.keepBest ?? c.items.length} of {c.items.length}
            {c.capPoints != null && ` / Cap ${c.capPoints} base points`}
            {c.passCount &&
              ` / Need ${c.passCount.atLeast} scores of ${c.passCount.score}% or higher`}
          </summary>
          {c.items.map((i) => (
            <div key={i.title} className="pl-3 text-muted-foreground">
              {i.title} {i.points != null && "(" + i.points + " pts)"}
            </div>
          ))}
        </details>
      ))}
      {syllabus.plan?.alternatives?.map((a) => (
        <p key={a.name}>
          {a.name} (if higher) ? {a.weights.map((w) => `${w.component} ${w.weight}%`).join(", ")}
        </p>
      ))}
      {latePolicy && (
        <p>
          Shared grace days for {latePolicy.components.join(", ")} total {latePolicy.graceDays}.
          Each additional day costs {latePolicy.penaltyPerDay} percentage points.
        </p>
      )}
      {syllabus.plan?.minimums.map((m, i) => (
        <p key={i}>
          {m.components.join(" + ")} require {m.points} points
        </p>
      ))}
      {syllabus.facts.map((f, i) => (
        <p key={i}>
          <b>{f.topic}</b> {f.detail}{" "}
          <button
            type="button"
            className="underline"
            aria-label={`Open citation [M:${syllabus.materialId}:p${f.page}]`}
            onClick={() => openMaterialTab(syllabus.materialId as MaterialId, f.page)}
          >
            p. {f.page}
          </button>
        </p>
      ))}
    </div>
  );
}

/** A proposed change with its evidence and review actions. */
export function ChangeCard({
  change,
  focused,
  compact,
}: {
  readonly change: Change;
  readonly focused?: boolean | undefined;
  readonly compact?: boolean | undefined;
}) {
  const semester = useSemester();
  const now = useNow();
  const { run, busy, error } = useChangeAction();
  const ref = useRef<HTMLDivElement>(null);
  const course = change.courseId
    ? semester.courses.find((c) => c.id === change.courseId)
    : undefined;
  const status = STATUS_BADGE[change.status];
  const proposer = PROPOSER[change.proposedBy];

  useEffect(() => {
    if (focused) ref.current?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [focused]);

  return (
    <div
      ref={ref}
      className={cx(
        "overflow-hidden rounded-xl border border-border/60 bg-card/40 shadow-xs/5 transition-shadow",
        focused && "border-primary ring-2 ring-primary/40",
      )}
    >
      <div className="flex flex-wrap items-center gap-2 border-b border-border/50 px-3.5 py-2.5">
        <CourseTag course={course} />
        <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
          {change.entityTitle}
        </span>
        {change.status !== "pending" && (
          <Badge variant={status.variant} size="sm">
            {status.word}
          </Badge>
        )}
        <span className="text-[0.7rem] tabular-nums text-muted-foreground">
          {relativeTime(change.createdAt, now)}
        </span>
      </div>

      <div className={cx("space-y-2.5 px-3.5", compact ? "py-2.5" : "py-3")}>
        <DiffBlock change={change} compact={compact} />
        <p className="text-xs leading-relaxed text-muted-foreground">{change.reason}</p>
        <div className="flex flex-wrap items-center gap-1.5">
          {change.field === "syllabus" ? (
            <SyllabusReview syllabus={change.newValue as CourseSyllabus} />
          ) : change.sourceIds.length > 0 ? (
            change.sourceIds.map((id) => <SourceChip key={id} sourceId={id} />)
          ) : (
            <span className="text-xs text-warning-foreground">
              No source attached. Check before approving.
            </span>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-1.5 border-t border-border/50 bg-muted/20 px-3.5 py-2">
        <span className="mr-auto flex items-center gap-1.5 text-xs text-muted-foreground">
          {proposer.icon} {proposer.label}
        </span>
        {change.status === "pending" ? (
          <>
            <Button
              size="xs"
              variant="ghost"
              disabled={busy !== null}
              onClick={() => void run(change.id, "change.dismiss")}
            >
              <X /> Dismiss
            </Button>
            <Button
              size="xs"
              disabled={busy !== null}
              onClick={() => void run(change.id, "change.approve")}
            >
              <Check /> {busy?.endsWith("approve") ? "Applying…" : "Approve"}
            </Button>
          </>
        ) : change.status === "approved" ||
          change.status === "dismissed" ||
          change.status === "undone" ? (
          <Button
            size="xs"
            variant="ghost"
            disabled={busy !== null}
            onClick={() => void run(change.id, "change.undo")}
          >
            {change.status === "undone" ? (
              <>
                <RotateCcw /> Review again
              </>
            ) : (
              <>
                <Undo2 /> Undo
              </>
            )}
          </Button>
        ) : null}
      </div>

      {error && (
        <div className="px-3.5 pb-2.5">
          <Alert variant="error">
            <AlertCircle />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        </div>
      )}
    </div>
  );
}

/** One pending change in a few lines: what moved, from what to what, and the two answers. */
export function CompactChange({ change }: { readonly change: Change }) {
  const semester = useSemester();
  const now = useNow();
  const { run, busy, error } = useChangeAction();
  const course = change.courseId
    ? semester.courses.find((c) => c.id === change.courseId)
    : undefined;
  const isNew = change.field === "new_assessment" || change.field === "new_task";
  return (
    <div className="py-2.5 first:pt-0">
      <div className="flex min-w-0 items-center gap-1.5 text-[0.8125rem]">
        <CourseTag course={course} className="flex-none" />
        <span className="truncate font-medium text-foreground">{change.entityTitle}</span>
      </div>
      <p className="mt-1 text-[0.8125rem] tabular-nums">
        <span className="text-muted-foreground">{FIELD_LABEL[change.field]}: </span>
        {!isNew && (
          <span className="text-muted-foreground line-through">
            {changeValueLabel(change, "old", now) || "none"}
          </span>
        )}
        {!isNew && " → "}
        <span className="font-semibold text-foreground">
          {changeValueLabel(change, "new", now)}
        </span>
      </p>
      <div className="mt-2 flex items-center gap-1.5">
        <Button
          size="xs"
          disabled={busy !== null}
          onClick={() => void run(change.id, "change.approve")}
        >
          {busy?.endsWith("approve") ? "Applying…" : isNew ? "Add" : "Update"}
        </Button>
        <Button
          size="xs"
          variant="ghost"
          disabled={busy !== null}
          onClick={() => void run(change.id, "change.dismiss")}
        >
          {isNew ? "Skip" : "Keep current"}
        </Button>
      </div>
      {error && <p className="mt-1.5 text-xs text-destructive-foreground">{error}</p>}
    </div>
  );
}
