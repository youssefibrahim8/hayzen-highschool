import type {
  Announcement,
  Assessment,
  AssessmentKind,
  AssessmentState,
  Course,
  Source,
  SourceKind,
} from "@hayzen/contracts";
import {
  brightspaceQuizzesListUrl,
  classifyMaterialCategory,
  classifyUrgency,
  dueSortKeyMs,
  evaluateCourseGrades,
  getLocalParts,
  getUniversity,
  lmsName,
  isSubmittedLate,
  MATERIAL_CATEGORY_ORDER,
  organizeCourseMaterials,
  universityLetterGrade,
  type MaterialCategory,
} from "@hayzen/core";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import {
  ArrowLeft,
  Ban,
  ChevronRight,
  CircleCheck,
  Copy,
  ExternalLink,
  FolderOpen,
  Layers,
  Mail,
  MapPin,
  Megaphone,
  MessageSquareText,
  MoreHorizontal,
  Pencil,
  Plus,
  RotateCcw,
  Sparkles,
  Timer,
  Trash2,
  Undo2,
  User,
} from "lucide-react";
import { useEffect, useId, useMemo, useState, type ReactNode } from "react";
import { isManualAssessment } from "~/components/AddDialogs";
import { EmptyNote, InlineError, PageHeader, Section, SourceChip } from "~/components/bits";
import { useAttachToAi } from "~/components/chat/ComposerContextChips";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "~/components/ui/menu";
import { Slider } from "~/components/controls";
import { Badge } from "~/components/ui/badge";
import { Button, buttonVariants } from "~/components/ui/button";
import { Collapsible, CollapsiblePanel } from "~/components/ui/collapsible";
import {
  availabilityLabel,
  COURSE_COLOR,
  countdownLabel,
  cx,
  daysBetween,
  durationLabel,
  formatDay,
  MEETING_KIND_SHORT,
  parseScoreInput,
  pct,
  relativeTime,
  WEEK_ORDER,
  clockLabel,
  dueLabel,
  submittedLabel,
} from "~/lib/format";
import { openExternal } from "~/lib/external";
import { examCourse, findNextClass, minutesLabel } from "~/lib/schedule";
import { errorMessage } from "~/rpc/client";
import {
  defaultGroupOpen,
  ImportButton,
  MaterialFolder,
  materialMatches,
  MaterialRow,
  MaterialsToolbar,
  useGroupOpenState,
  useMaterialGroupMode,
} from "~/components/sideview/MaterialRow";
import { courseContextItem, MAX_CONTEXT_ITEMS, setDragContext } from "~/lib/studyContext";
import { toast } from "~/lib/toast";
import { useHayzen, useNow, useSemester, useStudy, useUi } from "~/state/store";

/** Validate an inline percentage cell draft against 0..max (blank clears the value). */
export function validateNumberCell(
  draft: string,
  max: number,
):
  | { readonly ok: true; readonly value: number | null }
  | { readonly ok: false; readonly message: string } {
  const parsed = parseScoreInput(draft);
  if (parsed === "invalid" || (parsed !== null && parsed > max)) {
    return { ok: false, message: `Enter 0–${max}%` };
  }
  return { ok: true, value: parsed };
}

// ── Inline numeric cell: commit on Enter/blur, Escape reverts ────────────────
function NumberCell(props: {
  readonly value: number | null;
  readonly max: number;
  readonly label: string;
  readonly onCommit: (value: number | null) => Promise<void>;
  readonly disabled?: boolean;
  readonly placeholder?: string;
}) {
  const errorId = useId();
  const [draft, setDraft] = useState(props.value === null ? "" : String(props.value));
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    setDraft(props.value === null ? "" : String(props.value));
    setError(null);
  }, [props.value]);

  const commit = async () => {
    const check = validateNumberCell(draft, props.max);
    if (!check.ok) {
      setError(check.message);
      return;
    }
    setError(null);
    if (check.value === props.value) return;
    setSaving(true);
    try {
      await props.onCommit(check.value);
    } catch {
      setDraft(props.value === null ? "" : String(props.value));
    } finally {
      setSaving(false);
    }
  };

  if (props.disabled) {
    return (
      <span className="nums inline-block w-[4.25rem] px-1.5 text-right">
        {props.value === null ? "—" : `${props.value}%`}
      </span>
    );
  }
  return (
    <span className="inline-flex flex-col items-end">
      <span className="relative inline-flex items-center">
        <input
          className={cx("cell-input pr-4", saving && "opacity-60")}
          inputMode="decimal"
          aria-label={props.label}
          aria-invalid={error !== null}
          aria-describedby={error ? errorId : undefined}
          value={draft}
          placeholder={props.placeholder ?? "—"}
          onChange={(e) => {
            setDraft(e.target.value);
            if (error) setError(null);
          }}
          onBlur={() => void commit()}
          onKeyDown={(e) => {
            if (e.key === "Enter") (e.target as HTMLInputElement).blur();
            if (e.key === "Escape") {
              setDraft(props.value === null ? "" : String(props.value));
              setError(null);
            }
          }}
        />
        <span className="pointer-events-none absolute right-1.5 text-xs text-fg-subtle">%</span>
      </span>
      {error && (
        <span id={errorId} role="alert" className="mt-0.5 text-[0.68rem] leading-tight text-bad">
          {error}
        </span>
      )}
    </span>
  );
}

// ── Filter chips (material categories, assessment kinds) ─────────────────────
function FilterChips<T extends string>(props: {
  readonly value: T;
  readonly options: ReadonlyArray<{
    readonly value: T;
    readonly label: string;
    readonly count: number;
  }>;
  readonly onChange: (value: T) => void;
  readonly label: string;
  readonly className?: string;
}) {
  return (
    <div
      role="group"
      aria-label={props.label}
      className={cx("flex flex-wrap gap-1", props.className)}
    >
      {props.options.map((o) => {
        const active = props.value === o.value;
        return (
          <button
            key={o.value}
            type="button"
            aria-pressed={active}
            onClick={() => props.onChange(o.value)}
            className={cx(
              "inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-[0.72rem] font-semibold transition-colors",
              active
                ? "bg-brand-soft text-brand-ink"
                : "text-fg-subtle hover:bg-hover hover:text-fg",
            )}
          >
            {o.label}
            <span className="nums font-normal opacity-70">{o.count}</span>
          </button>
        );
      })}
    </div>
  );
}

/** Payload to recreate a deleted manual assessment on Undo. */
export function assessmentRestoreInput(a: Assessment) {
  return {
    courseId: a.courseId,
    title: a.title,
    kind: a.kind,
    weight: a.weight,
    ...(a.categoryId ? { categoryId: a.categoryId } : {}),
    ...(a.due ? { due: a.due } : {}),
    ...(a.notes ? { notes: a.notes } : {}),
  };
}

// ── Row actions: everything a student does to one assessment ──────────────────
function AssessmentActions({
  a,
  demo = false,
}: {
  readonly a: Assessment;
  readonly demo?: boolean;
}) {
  const { mutate } = useHayzen();
  const { setAddDialog } = useUi();
  const setState = async (state: AssessmentState, message: string) => {
    const previous = a.state;
    try {
      await mutate("assessment.update", { id: a.id, state });
      toast({
        message,
        action: {
          label: "Undo",
          run: () => mutate("assessment.update", { id: a.id, state: previous }),
        },
      });
    } catch (e) {
      toast({ message: errorMessage(e), tone: "error" });
    }
  };
  const remove = async () => {
    try {
      await mutate("assessment.delete", { id: a.id });
      toast({
        message: `Deleted “${a.title}”`,
        action: {
          label: "Undo",
          run: async () => {
            const restored = await mutate("assessment.create", assessmentRestoreInput(a));
            // Create starts every item fresh; put back the score and status the student had entered.
            if (a.score !== null || a.state !== "upcoming") {
              await mutate("assessment.update", {
                id: restored.id,
                state: a.state,
                ...(a.score !== null ? { score: a.score } : {}),
              });
            }
          },
        },
      });
    } catch (e) {
      toast({ message: errorMessage(e), tone: "error" });
    }
  };
  const open = a.state === "upcoming" || a.state === "missing" || a.state === "missed";
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={`Actions for ${a.title}`}
            className="flex-none text-fg-subtle opacity-0 transition-opacity focus-visible:opacity-100 group-hover:opacity-100 data-[popup-open]:opacity-100 pointer-coarse:opacity-100"
          />
        }
      >
        <MoreHorizontal />
      </MenuTrigger>
      <MenuPopup align="end" sideOffset={4} className="min-w-44">
        <MenuItem onClick={() => setAddDialog({ kind: "assessment", assessmentId: a.id })}>
          <Pencil /> Edit…
        </MenuItem>
        {!demo && a.url && (
          <MenuItem onClick={() => openExternal(a.url)}>
            <ExternalLink /> Open on Brightspace
          </MenuItem>
        )}
        {/* Brightspace reports hand-ins for tracked work, so only untracked work is marked by hand. */}
        {!a.submissionTracked && open && (
          <MenuItem onClick={() => void setState("submitted", `Marked “${a.title}” submitted`)}>
            <CircleCheck /> Mark submitted
          </MenuItem>
        )}
        {!a.submissionTracked && a.state === "submitted" && (
          <MenuItem onClick={() => void setState("upcoming", `Marked “${a.title}” not submitted`)}>
            <Undo2 /> Mark not submitted
          </MenuItem>
        )}
        {a.state === "excused" && (
          <MenuItem onClick={() => void setState("upcoming", `“${a.title}” is no longer excused`)}>
            <Undo2 /> Undo excuse
          </MenuItem>
        )}
        {a.state !== "excused" && a.score === null && (
          <MenuItem onClick={() => void setState("excused", `Excused “${a.title}”`)}>
            <Ban /> Mark excused
          </MenuItem>
        )}
        {isManualAssessment(a) && (
          <>
            <MenuSeparator />
            <MenuItem variant="destructive" onClick={() => void remove()}>
              <Trash2 /> Delete
            </MenuItem>
          </>
        )}
      </MenuPopup>
    </Menu>
  );
}

/** Unread Brightspace feedback, discussion posts, and unattempted quizzes, each opening the right Brightspace page. */
export function LmsUpdates({
  course,
  demo = false,
}: {
  readonly course: Course;
  readonly demo?: boolean;
}) {
  const u = course.lmsUpdates;
  const unattemptedQuizzes = u?.unattemptedQuizzes ?? 0;
  if (!u || (u.unreadFeedback === 0 && u.unreadDiscussions === 0 && unattemptedQuizzes === 0))
    return null;
  const origin = getUniversity(course.universityId).brightspaceOrigin ?? "";
  const canOpen = !demo && Boolean(origin);
  const org = course.brightspaceOrgId ? encodeURIComponent(course.brightspaceOrgId) : null;
  const feedbackUrl = org
    ? `${origin}/d2l/lms/dropbox/user/folders_list.d2l?ou=${org}`
    : `${origin}/d2l/home`;
  const discussionsUrl = org ? `${origin}/d2l/le/${org}/discussions/List` : `${origin}/d2l/home`;
  const quizzesUrl = course.brightspaceOrgId
    ? brightspaceQuizzesListUrl(origin, course.brightspaceOrgId)
    : `${origin}/d2l/home`;
  const link = "inline-flex cursor-pointer items-center gap-1 text-brand-ink hover:underline";
  const staticChip = "inline-flex items-center gap-1 text-fg-muted";
  const sampleTitle = "Sample data. Connect your university to open Brightspace.";
  const item = (key: string, url: string, title: string, content: ReactNode) =>
    canOpen ? (
      <button
        key={key}
        type="button"
        className={link}
        onClick={() => openExternal(url)}
        title={title}
      >
        {content}
      </button>
    ) : (
      <span key={key} className={staticChip} title={demo ? sampleTitle : undefined}>
        {content}
      </span>
    );
  return (
    <>
      {u.unreadFeedback > 0 &&
        item(
          "feedback",
          feedbackUrl,
          "Open assignment feedback on Brightspace",
          <>
            <MessageSquareText size={13} /> {u.unreadFeedback} new feedback
          </>,
        )}
      {u.unreadDiscussions > 0 &&
        item(
          "discussions",
          discussionsUrl,
          "Open discussions on Brightspace",
          <>
            {u.unreadDiscussions} unread {u.unreadDiscussions === 1 ? "post" : "posts"}
          </>,
        )}
      {unattemptedQuizzes > 0 &&
        item(
          "quizzes",
          quizzesUrl,
          "Open quizzes on Brightspace",
          <>
            {unattemptedQuizzes} unattempted {unattemptedQuizzes === 1 ? "quiz" : "quizzes"}
          </>,
        )}
    </>
  );
}

/** The course's Brightspace home page, when the sync knows its org unit. */
function LmsHomeLink({
  course,
  demo = false,
}: {
  readonly course: Course;
  readonly demo?: boolean;
}) {
  const uni = getUniversity(course.universityId);
  const { brightspaceOrigin } = uni;
  const url =
    course.lmsUrl ??
    (course.brightspaceOrgId && brightspaceOrigin
      ? `${brightspaceOrigin}/d2l/home/${encodeURIComponent(course.brightspaceOrgId)}`
      : null);
  if (demo || !url) return null;
  const label = lmsName(uni);
  return (
    <button
      type="button"
      className="inline-flex cursor-pointer items-center gap-1 hover:text-fg"
      onClick={() => openExternal(url)}
      title={`Open ${course.code} on ${label}`}
    >
      <ExternalLink size={13} /> {label}
    </button>
  );
}

/** Instructor email as a mail link, plus a copy button for students who write from webmail. */
function InstructorEmail({ email }: { readonly email: string }) {
  const copy = () =>
    navigator.clipboard.writeText(email).then(
      () => toast({ message: `Copied ${email}` }),
      () => toast({ message: "Couldn't copy to the clipboard.", tone: "error" }),
    );
  return (
    <span className="inline-flex items-center gap-1">
      <a href={`mailto:${email}`} className="inline-flex items-center gap-1 hover:text-fg">
        <Mail size={13} /> {email}
      </a>
      <button
        type="button"
        onClick={() => void copy()}
        aria-label={`Copy ${email}`}
        title="Copy email"
        className="grid size-5 cursor-pointer place-items-center rounded text-fg-subtle transition-colors hover:bg-hover hover:text-fg"
      >
        <Copy size={11} />
      </button>
    </span>
  );
}

/** Second line under an assessment: availability window, LMS hand-in time, category, notes, then instructor feedback. */
function AssessmentDetails({
  a,
  category,
}: {
  readonly a: Assessment;
  readonly category: string | undefined;
}) {
  const { settings } = useHayzen();
  const now = useNow();
  const tz = a.due?.tz ?? settings?.timezone;
  const submitted = submittedLabel(a, settings?.timezone);
  const avail = availabilityLabel(a, now, tz);
  const late = isSubmittedLate(a) === true;
  const parts = [category, a.notes].filter((p): p is string => Boolean(p));
  if (!submitted && !avail && parts.length === 0 && !a.feedback) return null;
  return (
    <div className="pl-8 text-xs text-fg-subtle">
      {(submitted || avail || parts.length > 0) && (
        <div className="truncate" title={a.notes ?? avail?.label}>
          {submitted && (
            <span className={cx("nums", late ? "text-warn" : "text-ok")}>{submitted}</span>
          )}
          {submitted && (avail || parts.length > 0) ? " · " : ""}
          {avail && (
            <span
              className={cx(
                "nums",
                avail.kind === "late_open"
                  ? "font-medium text-warn"
                  : avail.kind === "not_open_yet"
                    ? "text-fg-muted"
                    : "text-fg-subtle",
              )}
            >
              {avail.label}
            </span>
          )}
          {avail && parts.length > 0 ? " · " : ""}
          {parts.join(" · ")}
        </div>
      )}
      {a.feedback && (
        <p className="mt-0.5 line-clamp-2 whitespace-pre-line text-fg-muted" title={a.feedback}>
          <MessageSquareText
            size={11}
            aria-hidden
            className="mr-1 inline -translate-y-px text-fg-subtle"
          />
          {a.feedback}
        </p>
      )}
    </div>
  );
}

// ── Assessments table ────────────────────────────────────────────────────────
function AssessmentTable(props: {
  readonly title: string;
  readonly items: ReadonlyArray<Assessment>;
  readonly course: Course;
  readonly effectiveWeights: Readonly<Record<string, number>>;
  readonly droppedIds: ReadonlySet<string>;
  readonly categoryMode: boolean;
  readonly demo: boolean;
  readonly onError: (message: string) => void;
  /** Lets the student fold a long secondary list away behind its header. */
  readonly collapsible?: boolean;
  /** Initial state for a collapsible table; follows the data until the student toggles it. */
  readonly defaultOpen?: boolean;
  /** Extra summary next to the count (e.g. the average on graded work). */
  readonly badge?: ReactNode;
}) {
  const { mutate } = useHayzen();
  const { setAddDialog } = useUi();
  const now = useNow();
  const [openOverride, setOpenOverride] = useState<boolean | null>(null);
  const categories = new Map((props.course.grading?.categories ?? []).map((c) => [c.id, c]));
  if (props.items.length === 0) return null;
  const open = !props.collapsible || (openOverride ?? props.defaultOpen ?? true);

  const update = async (
    a: Assessment,
    patch: { weight?: number | null; score?: number | null },
  ) => {
    try {
      const statePatch =
        patch.score !== undefined && patch.score !== null && a.state !== "graded"
          ? { state: "graded" as const }
          : {};
      await mutate("assessment.update", { id: a.id, ...patch, ...statePatch });
    } catch (e) {
      props.onError(errorMessage(e));
      throw e;
    }
  };

  const aside = (
    <span className="flex items-center gap-2">
      {props.badge}
      <span className="nums">{props.items.length}</span>
    </span>
  );

  const table = (
    <div className="card overflow-x-auto">
      <table className="w-full min-w-[420px] table-fixed border-collapse text-[0.8125rem]">
        <colgroup>
          <col />
          <col className="w-[9.25rem]" />
          <col className={props.categoryMode ? "w-[4.5rem]" : "w-[5.5rem]"} />
          <col className="w-[6rem]" />
        </colgroup>
        <thead>
          <tr className="border-b border-line text-left">
            <th className="eyebrow px-4 py-2.5 font-semibold">Assessment</th>
            <th className="eyebrow px-2 py-2.5 font-semibold">Due</th>
            <th className="eyebrow px-2 py-2.5 text-right font-semibold">
              {props.categoryMode ? "Counts" : "Weight"}
            </th>
            <th className="eyebrow py-2.5 pl-2 pr-4 text-right font-semibold">Score</th>
          </tr>
        </thead>
        <tbody>
          {props.items.map((a) => {
            const cat = a.categoryId ? categories.get(a.categoryId) : undefined;
            const dropped = props.droppedIds.has(a.id);
            const urgency = classifyUrgency(a, now);
            const isMissed = a.state === "missed" || (a.score === null && urgency.missed);
            const overdue =
              !isMissed &&
              (a.state === "upcoming" || a.state === "missing") &&
              a.score === null &&
              urgency.status === "overdue";
            return (
              <tr
                key={a.id}
                className={cx(
                  "group border-b border-line last:border-b-0 hover:bg-hover",
                  dropped && "opacity-60",
                )}
              >
                <td className="min-w-0 py-2 pl-4 pr-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <AssessmentActions a={a} demo={props.demo} />
                    <button
                      type="button"
                      onClick={() => setAddDialog({ kind: "assessment", assessmentId: a.id })}
                      title={a.title}
                      className={cx(
                        "min-w-0 cursor-pointer truncate text-left font-medium hover:text-brand-ink",
                        dropped && "line-through decoration-muted-foreground/60",
                      )}
                    >
                      {a.title}
                    </button>
                    {dropped && (
                      <Badge
                        variant="secondary"
                        size="sm"
                        title="Dropped under course drop-lowest rule"
                      >
                        Dropped
                      </Badge>
                    )}
                    {isMissed && !dropped && (
                      <Badge variant="secondary" size="sm">
                        Missed
                      </Badge>
                    )}
                    {a.state === "missing" && !isMissed && (
                      <Badge variant="error" size="sm">
                        Missing
                      </Badge>
                    )}
                    {a.state === "excused" && (
                      <Badge variant="secondary" size="sm">
                        Excused
                      </Badge>
                    )}
                    {a.sourceIds[0] && (
                      <SourceChip
                        sourceId={a.sourceIds[0]}
                        label="Source"
                        className="ml-auto flex-none"
                      />
                    )}
                  </div>
                  <AssessmentDetails a={a} category={cat?.name} />
                </td>
                <td
                  className={cx(
                    "nums px-2 py-2 leading-snug",
                    overdue ? "font-medium text-bad" : "text-fg-subtle",
                  )}
                >
                  {overdue && "Overdue · "}
                  {a.due ? dueLabel(a.due, now, a.due.tz) : "No date yet"}
                </td>
                <td className="px-2 py-2 text-right">
                  {props.categoryMode ? (
                    <span
                      className="nums text-fg-muted"
                      title={cat ? `${cat.name}: ${cat.weight}% of the course` : undefined}
                    >
                      {cat ? pct(props.effectiveWeights[a.id] ?? 0) : "—"}
                    </span>
                  ) : (
                    <NumberCell
                      value={a.weight}
                      max={100}
                      label={`Weight of ${a.title}`}
                      onCommit={(weight) => update(a, { weight })}
                    />
                  )}
                </td>
                <td className="py-2 pl-2 pr-4 text-right">
                  <NumberCell
                    value={a.score}
                    max={150}
                    label={`Score on ${a.title}`}
                    onCommit={(score) => update(a, { score })}
                    placeholder="add"
                  />
                  {a.displayedGrade && a.score === null && (
                    <div className="text-xs text-fg-subtle">{a.displayedGrade}</div>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );

  if (!props.collapsible) {
    return (
      <Section title={props.title} aside={aside}>
        {table}
      </Section>
    );
  }
  return (
    <Collapsible
      open={open}
      render={<section className={cx("transition-[margin]", open ? "mb-7" : "mb-4")} />}
    >
      <div className="mb-2 flex items-center justify-between gap-4">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpenOverride(!open)}
          className="-ml-1 flex cursor-pointer items-center gap-1 rounded-md px-1 py-0.5 text-[0.8125rem] font-semibold text-fg outline-none transition-colors hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring/70"
        >
          <ChevronRight
            size={13}
            aria-hidden
            className={cx(
              "text-fg-subtle transition-transform duration-150 motion-reduce:transition-none",
              open && "rotate-90",
            )}
          />
          {props.title}
        </button>
        <div className="text-xs text-fg-muted">{aside}</div>
      </div>
      <CollapsiblePanel>{table}</CollapsiblePanel>
    </Collapsible>
  );
}

// ── Live deterministic grade simulator (runs @hayzen/core on the client) ─────
function Simulator({
  course,
  items,
}: {
  readonly course: Course;
  readonly items: ReadonlyArray<Assessment>;
}) {
  const now = useNow();
  const [target, setTarget] = useState(80);
  const [whatIf, setWhatIf] = useState<Record<string, string>>({});

  const scenario = useMemo(() => {
    const out: Record<string, number> = {};
    for (const [id, raw] of Object.entries(whatIf)) {
      const v = parseScoreInput(raw);
      if (typeof v === "number") out[id] = Math.min(100, v);
    }
    return out;
  }, [whatIf]);

  const result = useMemo(
    () => evaluateCourseGrades(course, items, target, scenario),
    [course, items, target, scenario],
  );
  const sim = result.simulation;
  const open =
    result.planInputs ??
    items.filter(
      (a) =>
        a.score === null &&
        a.state !== "excused" &&
        a.state !== "missed" &&
        !classifyUrgency(a, now).missed,
    );
  const letter = universityLetterGrade(target, course.universityId);
  const letters = getUniversity(course.universityId).letterGrades;
  const hasWhatIf = Object.keys(scenario).length > 0;

  let headline: { text: string; tone: "ink" | "brick" | "ok" | "quiet"; sub: string };
  if (!sim.complete) {
    headline = {
      text: "Can't project yet",
      tone: "quiet",
      sub: "The grading scheme isn't complete enough to calculate honestly.",
    };
  } else if (result.examBlocked) {
    headline = {
      text: "Minimum missed",
      tone: "brick",
      sub: "A required course minimum cannot be met with these scores.",
    };
  } else if (sim.requiredOnOpen === null) {
    headline =
      sim.projectedFinal !== null
        ? {
            text: pct(sim.projectedFinal),
            tone: "ink",
            sub: `Projected final · ${universityLetterGrade(sim.projectedFinal, course.universityId, true)}`,
          }
        : { text: "—", tone: "quiet", sub: "Nothing left to project." };
  } else if (sim.requiredOnOpen > 100) {
    headline = {
      text: "Out of reach",
      tone: "brick",
      sub: `Even 100% on everything left won't reach ${pct(target, 0)}.`,
    };
  } else if (sim.requiredOnOpen <= 0) {
    headline = {
      text: "Secured",
      tone: "ok",
      sub: `You reach ${pct(target, 0)} even with 0% on what's left.`,
    };
  } else {
    headline = {
      text: pct(sim.requiredOnOpen, 2),
      tone: "ink",
      sub: result.planInputs
        ? "needed on each remaining item"
        : `average needed on ${hasWhatIf ? "the rest" : "everything left"}`,
    };
  }

  return (
    <div className="card px-4 py-4">
      <div className="flex items-baseline justify-between">
        <h2 className="text-[0.875rem] font-semibold">Grade simulator</h2>
        <span className="text-[0.7rem] text-fg-subtle">what if…</span>
      </div>

      <div className="mt-4">
        <div className="mb-1 flex items-baseline justify-between">
          <span className="text-[0.82rem] font-semibold text-fg-muted">Target final</span>
          <span className="nums text-[0.95rem] font-semibold">
            {pct(target, 0)} <span className="text-fg-subtle">· {letter}</span>
          </span>
        </div>
        <Slider value={target} onChange={setTarget} min={50} max={100} label="Target final grade" />
        <div className="mt-1.5 flex flex-wrap gap-1">
          {letters.slice(0, 6).map(([l, min]) => (
            <button
              key={l}
              type="button"
              onClick={() => setTarget(min)}
              className={cx(
                "nums rounded-md px-1.5 py-0.5 text-[0.72rem] font-semibold transition-colors",
                target === min ? "bg-brand-soft text-brand-ink" : "text-fg-subtle hover:bg-hover",
              )}
            >
              {l}
            </button>
          ))}
        </div>
      </div>

      <div className="mt-4 rounded-xl border border-line bg-surface-2 px-4 py-3" aria-live="polite">
        <div
          className={cx(
            "nums text-[1.6rem] font-semibold leading-none",
            headline.tone === "brick" && "text-bad",
            headline.tone === "ok" && "text-ok",
            headline.tone === "quiet" && "text-[1.1rem] text-fg-subtle",
          )}
        >
          {headline.text}
        </div>
        <p className="mt-1 text-[0.8rem] text-fg-subtle">{headline.sub}</p>
        {sim.complete && sim.minimumPossible !== null && sim.maximumPossible !== null && (
          <p className="nums mt-2 border-t border-line pt-2 text-[0.8rem] text-fg-muted">
            Possible final: {pct(sim.minimumPossible)} – {pct(sim.maximumPossible)}
          </p>
        )}
        {sim.heaviestOpen &&
          sim.requiredOnOpen !== null &&
          sim.requiredOnOpen > 0 &&
          sim.requiredOnOpen <= 100 && (
            <p className="mt-1 text-[0.8rem] text-fg-subtle">
              Biggest lever: {sim.heaviestOpen.title}
            </p>
          )}
      </div>

      {result.examBlocked && (
        <p className="mt-3 rounded-lg bg-bad-soft px-3 py-2 text-[0.8rem] text-bad">
          A required minimum is unmet in this scenario.
        </p>
      )}

      {open.length > 0 && (
        <div className="mt-4">
          <div className="mb-1.5 flex items-center justify-between">
            <span className="eyebrow">Try scores</span>
            {hasWhatIf && (
              <Button size="xs" variant="ghost" className="-mr-2" onClick={() => setWhatIf({})}>
                <RotateCcw /> Reset
              </Button>
            )}
          </div>
          <ul className="divided">
            {open.map((a) => (
              <li key={a.id} className="flex items-center gap-2 py-1.5">
                <span className="min-w-0 flex-1 truncate text-[0.84rem]">{a.title}</span>
                <span className="nums text-xs text-fg-subtle">
                  {pct(result.effectiveWeights[a.id] ?? 0)}
                </span>
                <span className="relative inline-flex items-center">
                  <input
                    className="cell-input border-line-strong pr-4"
                    inputMode="decimal"
                    aria-label={`What-if score on ${a.title}`}
                    placeholder="?"
                    value={whatIf[a.id] ?? ""}
                    onChange={(e) => setWhatIf((w) => ({ ...w, [a.id]: e.target.value }))}
                  />
                  <span className="pointer-events-none absolute right-1.5 text-xs text-fg-subtle">
                    %
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {(result.notes.length > 0 ||
        (course.syllabus?.plan ? [] : (course.grading?.categories ?? [])).some(
          (c) => c.dropLowest > 0,
        )) && (
        <ul className="mt-4 space-y-1.5 border-t border-line pt-3 text-[0.78rem] text-fg-subtle">
          {(course.syllabus?.plan ? [] : (course.grading?.categories ?? []))
            .filter((c) => c.dropLowest > 0)
            .map((c) => (
              <li key={c.id}>
                {c.name}: lowest {c.dropLowest === 1 ? "score is" : `${c.dropLowest} scores are`}{" "}
                dropped.
              </li>
            ))}
          {result.notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      )}
      <p className="mt-3 text-[0.72rem] text-fg-subtle">
        Calculated on this computer from your course's confirmed weights. Nothing here is saved.
      </p>
    </div>
  );
}

const CATEGORY_CHIP_LABEL: Readonly<Record<MaterialCategory, string>> = {
  syllabus: "Syllabus",
  lectures: "Lectures",
  labs: "Labs",
  assignments: "Assignments",
  exams: "Exams",
  other: "Other",
};

/** Course files: open in the Side View, drag onto the composer, or import your own. */
function MaterialsSection({ course }: { readonly course: Course }) {
  const { materials, materialsLoaded, openFlashcardsTab } = useStudy();
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<MaterialCategory | "all">("all");
  const [mode, setMode] = useMaterialGroupMode();
  const list = useMemo(
    () => materials.filter((m) => m.courseId === course.id),
    [materials, course.id],
  );
  const categoryOf = useMemo(
    () => new Map(list.map((m) => [m.id, classifyMaterialCategory(m)])),
    [list],
  );
  const categoryOptions = useMemo(() => {
    const counts = new Map<MaterialCategory, number>();
    for (const c of categoryOf.values()) counts.set(c, (counts.get(c) ?? 0) + 1);
    return MATERIAL_CATEGORY_ORDER.filter((c) => counts.has(c)).map((c) => ({
      value: c,
      label: CATEGORY_CHIP_LABEL[c],
      count: counts.get(c) ?? 0,
    }));
  }, [categoryOf]);
  const activeCategory =
    category !== "all" && categoryOptions.some((o) => o.value === category) ? category : "all";
  const filtering = query.trim() !== "" || activeCategory !== "all";
  const groups = useMemo(() => {
    const filtered = list.filter(
      (m) =>
        materialMatches(m, query) &&
        (activeCategory === "all" || categoryOf.get(m.id) === activeCategory),
    );
    return organizeCourseMaterials(filtered, { mode, courseCode: course.code });
  }, [list, query, activeCategory, categoryOf, mode, course.code]);
  const openState = useGroupOpenState(defaultGroupOpen(groups.length), filtering);
  const allOpen = groups.every((g, i) => openState.isOpen(g.id, i));
  const organized = list.length >= 4;

  return (
    <Section
      title="Materials"
      icon={<FolderOpen size={13} />}
      className="!mb-0"
      aside={
        <span className="flex items-center gap-1">
          <Button
            size="xs"
            variant="ghost"
            onClick={() => openFlashcardsTab(course.id)}
            title={`Review ${course.code} flashcards`}
          >
            <Layers /> Flashcards
          </Button>
          <ImportButton courseId={course.id} label="Import" onError={setError} />
        </span>
      }
    >
      {error && (
        <p className="mb-2 rounded-md bg-error-surface px-2.5 py-1.5 text-xs text-destructive-foreground">
          {error}
        </p>
      )}
      {list.length === 0 ? (
        <p className="rounded-[10px] border border-dashed border-line-strong px-3.5 py-3 text-[0.75rem] text-fg-muted">
          {materialsLoaded
            ? `Lecture slides and notes for ${course.code} appear here after a sync. Drop files onto this page to add your own.`
            : "Loading materials…"}
        </p>
      ) : !organized ? (
        <div className="card p-1">
          {list.map((m) => (
            <MaterialRow key={m.id} material={m} />
          ))}
        </div>
      ) : (
        <div className="card p-1.5">
          <MaterialsToolbar
            query={query}
            onQuery={setQuery}
            mode={mode}
            onMode={setMode}
            allOpen={groups.length > 2 ? allOpen : undefined}
            onToggleAll={() =>
              openState.setAll(
                groups.map((g) => g.id),
                !allOpen,
              )
            }
          />
          {categoryOptions.length > 1 && (
            <FilterChips
              className="mt-1.5 px-0.5"
              label="Filter by type"
              value={activeCategory}
              onChange={setCategory}
              options={[{ value: "all", label: "All", count: list.length }, ...categoryOptions]}
            />
          )}
          <div className="mt-1.5 space-y-px">
            {groups.length === 0 ? (
              <p className="px-2 py-2 text-xs text-muted-foreground">
                No files match{query.trim() ? ` “${query.trim()}”` : " this filter"}.{" "}
                <button
                  type="button"
                  className="cursor-pointer font-medium text-foreground underline-offset-2 hover:underline"
                  onClick={() => {
                    setQuery("");
                    setCategory("all");
                  }}
                >
                  Clear
                </button>
              </p>
            ) : (
              groups.map((g, i) => (
                <MaterialFolder
                  key={g.id}
                  group={g}
                  mode={mode}
                  open={openState.isOpen(g.id, i)}
                  onToggle={() => openState.toggle(g.id, i)}
                />
              ))
            )}
          </div>
        </div>
      )}
    </Section>
  );
}

const SOURCE_GROUPS: ReadonlyArray<{
  readonly id: string;
  readonly label: string;
  readonly kinds: ReadonlyArray<SourceKind>;
}> = [
  {
    id: "official",
    label: "Syllabus & Official",
    kinds: [
      "syllabus",
      "brightspace_file",
      "banner_schedule",
      "banner_exam",
      "banner_status",
      "banner_holds",
      "uachieve_audit",
    ],
  },
  {
    id: "announcements",
    label: "Announcements",
    kinds: ["brightspace_announcement", "canvas_announcement"],
  },
];
const SOURCE_PREVIEW = 4;

/** Recent course announcements from Brightspace, clicking opens the full text in the Evidence drawer. */
function AnnouncementsSection({
  announcements,
  demo = false,
}: {
  readonly announcements: ReadonlyArray<Announcement>;
  readonly demo?: boolean;
}) {
  const now = useNow();
  const { openEvidence } = useUi();
  const [showAll, setShowAll] = useState(false);
  if (announcements.length === 0) return null;
  const shown = showAll ? announcements : announcements.slice(0, 3);
  const boardItem = announcements.find((a) => a.url);
  const boardUrl = demo ? undefined : boardItem?.url;

  return (
    <Section
      title="Announcements"
      icon={<Megaphone size={13} />}
      className="!mb-0"
      aside={
        <span className="flex items-center gap-2">
          <span className="nums">{announcements.length}</span>
          {boardUrl && (
            <button
              type="button"
              onClick={() => openExternal(boardUrl)}
              title="Open course announcements in the LMS"
              className="inline-flex cursor-pointer items-center gap-1 text-brand-ink hover:underline"
            >
              <ExternalLink size={11} />{" "}
              {boardItem?.sourceId?.startsWith("src_canvas_") ? "Canvas" : "Brightspace"}
            </button>
          )}
        </span>
      }
    >
      <ul className="card divided overflow-hidden">
        {shown.map((ann) => {
          const inner = (
            <>
              <div className="flex items-baseline justify-between gap-2">
                <span className="min-w-0 truncate text-[0.8rem] font-medium text-fg group-hover:text-brand-ink">
                  {ann.title}
                </span>
                <span className="nums flex-none text-[0.68rem] text-fg-subtle">
                  {relativeTime(ann.postedAt, now)}
                </span>
              </div>
              {ann.body && (
                <p className="mt-0.5 line-clamp-2 whitespace-pre-line text-[0.74rem] leading-snug text-fg-muted">
                  {ann.body}
                </p>
              )}
            </>
          );
          return (
            <li key={ann.id}>
              {ann.sourceId ? (
                <button
                  type="button"
                  onClick={() => openEvidence(ann.sourceId!)}
                  className="group block w-full cursor-pointer px-3.5 py-2.5 text-left transition-colors hover:bg-hover"
                >
                  {inner}
                </button>
              ) : (
                <div className="px-3.5 py-2.5">{inner}</div>
              )}
            </li>
          );
        })}
        {announcements.length > 3 && (
          <li>
            <button
              type="button"
              onClick={() => setShowAll((v) => !v)}
              className="w-full cursor-pointer px-3.5 py-1.5 text-left text-[0.72rem] text-fg-subtle transition-colors hover:bg-hover hover:text-fg"
            >
              {showAll ? "Show fewer" : `Show all ${announcements.length} announcements`}
            </button>
          </li>
        )}
      </ul>
    </Section>
  );
}

/** Evidence the course data came from, grouped by kind so a long sync history never becomes a wall of chips. */
function SourcesSection({ sources }: { readonly sources: ReadonlyArray<Source> }) {
  const [showAll, setShowAll] = useState(false);
  const groups = useMemo(() => {
    const out = SOURCE_GROUPS.map((g) => ({
      id: g.id,
      label: g.label,
      items: sources.filter((s) => g.kinds.includes(s.kind)),
    }));
    out.push({
      id: "other",
      label: "Gradebook & Other",
      items: sources.filter((s) => !SOURCE_GROUPS.some((g) => g.kinds.includes(s.kind))),
    });
    return out.filter((g) => g.items.length > 0);
  }, [sources]);
  const openState = useGroupOpenState((_id, index) => index === 0, showAll);
  const grouped = sources.length > 5;

  return (
    <Section
      title="Sources"
      className="!mb-0"
      aside={grouped ? <span className="nums">{sources.length}</span> : undefined}
    >
      {!grouped ? (
        <ul className="space-y-1.5">
          {sources.map((src) => (
            <li key={src.id}>
              <SourceChip sourceId={src.id} className="w-full" />
            </li>
          ))}
        </ul>
      ) : (
        <div className="space-y-1">
          {groups.map((g, i) => {
            const open = openState.isOpen(g.id, i);
            const shown = showAll ? g.items : g.items.slice(0, SOURCE_PREVIEW);
            return (
              <Collapsible key={g.id} open={open}>
                <button
                  type="button"
                  aria-expanded={open}
                  onClick={() => openState.toggle(g.id, i)}
                  className="flex h-7 w-full cursor-pointer items-center gap-1.5 rounded-md px-1 text-left text-[0.75rem] font-medium text-fg-muted outline-none transition-colors hover:bg-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-ring/70"
                >
                  <ChevronRight
                    size={12}
                    aria-hidden
                    className={cx(
                      "flex-none text-fg-subtle transition-transform duration-150 motion-reduce:transition-none",
                      open && "rotate-90",
                    )}
                  />
                  <span className="min-w-0 flex-1 truncate">{g.label}</span>
                  <span className="nums text-fg-subtle">{g.items.length}</span>
                </button>
                <CollapsiblePanel>
                  <ul className="space-y-1.5 pb-1.5 pl-5 pt-0.5">
                    {shown.map((src) => (
                      <li key={src.id}>
                        <SourceChip sourceId={src.id} className="w-full" />
                      </li>
                    ))}
                    {g.items.length > shown.length && (
                      <li>
                        <button
                          type="button"
                          onClick={() => setShowAll(true)}
                          className="cursor-pointer px-1 text-[0.72rem] text-fg-subtle hover:text-fg"
                        >
                          +{g.items.length - shown.length} more
                        </button>
                      </li>
                    )}
                  </ul>
                </CollapsiblePanel>
              </Collapsible>
            );
          })}
          <button
            type="button"
            onClick={() => setShowAll((v) => !v)}
            className="mt-0.5 w-full cursor-pointer rounded-md px-1 py-1 text-left text-[0.75rem] text-fg-subtle transition-colors hover:bg-hover hover:text-fg"
          >
            {showAll ? "Show fewer" : `Show all ${sources.length} sources`}
          </button>
        </div>
      )}
    </Section>
  );
}

const KIND_ORDER: ReadonlyArray<AssessmentKind> = ["Assignment", "Lab", "Quiz", "Exam", "Project"];
const KIND_PLURAL: Readonly<Record<AssessmentKind, string>> = {
  Assignment: "Assignments",
  Lab: "Labs",
  Quiz: "Quizzes",
  Exam: "Exams",
  Project: "Projects",
};

export default function CourseDetailPage() {
  const { courseId } = useParams({ from: "/courses/$courseId" });
  return <CourseDetail key={courseId} courseId={courseId} />;
}

/** Click and drag both attach this exact course, never a prewritten message. */
function AskAboutCourse({ course }: { readonly course: Course }) {
  const attach = useAttachToAi();
  const navigate = useNavigate();
  const { composerContext } = useStudy();
  const item = courseContextItem(course);
  const ask = () => {
    if (!attach(item)) {
      toast({
        tone: "error",
        message: `${course.code} wasn't added. Remove one of the ${MAX_CONTEXT_ITEMS} attachments first.`,
        action: { label: "Review draft", run: () => navigate({ to: "/ask", search: {} }) },
      });
    } else if (composerContext.some((chip) => chip.courseId && chip.courseId !== course.id)) {
      toast({
        message: "Your draft includes another course. Check the attachments before sending.",
      });
    }
  };
  return (
    <Button
      size="sm"
      variant="outline"
      onClick={ask}
      draggable
      onDragStart={(e) => setDragContext(e, item)}
    >
      <Sparkles size={13} /> Ask about {course.code}
    </Button>
  );
}

function CourseDetail({ courseId }: { readonly courseId: string }) {
  const semester = useSemester();
  const now = useNow();
  const { settings } = useHayzen();
  const { setAddDialog } = useUi();
  const tz = settings?.timezone ?? "America/Toronto";
  const today = getLocalParts(now, tz).date;
  const [error, setError] = useState<string | null>(null);
  const [kindFilter, setKindFilter] = useState<AssessmentKind | "all">("all");
  const course = semester.courses.find((c) => c.id === courseId);
  const items = useMemo(
    () => semester.assessments.filter((a) => a.courseId === courseId),
    [semester.assessments, courseId],
  );
  const grades = useMemo(
    () => (course ? evaluateCourseGrades(course, items) : null),
    [course, items],
  );
  const kindOptions = useMemo(() => {
    const counts = new Map<AssessmentKind, number>();
    for (const a of items) counts.set(a.kind, (counts.get(a.kind) ?? 0) + 1);
    return KIND_ORDER.filter((k) => counts.has(k)).map((k) => ({
      value: k,
      label: KIND_PLURAL[k],
      count: counts.get(k) ?? 0,
    }));
  }, [items]);

  if (!course || !grades) {
    return (
      <div className="enter">
        <PageHeader title="Course not found" />
        <EmptyNote
          action={
            <Link to="/courses" className={buttonVariants({ size: "sm", variant: "outline" })}>
              All courses
            </Link>
          }
        >
          This course isn't in your semester anymore.
        </EmptyNote>
      </div>
    );
  }

  const showKindFilter = items.length > 6 && kindOptions.length > 1;
  const activeKind =
    showKindFilter && kindFilter !== "all" && kindOptions.some((o) => o.value === kindFilter)
      ? kindFilter
      : "all";
  const visible = activeKind === "all" ? items : items.filter((a) => a.kind === activeKind);
  const bySort = (a: Assessment, b: Assessment) => dueSortKeyMs(a.due) - dueSortKeyMs(b.due);
  const isMissedNow = (a: Assessment) => classifyUrgency(a, now, tz).missed;
  const graded = visible.filter((a) => a.score !== null || a.state === "graded").sort(bySort);
  const upcoming = visible
    .filter(
      (a) =>
        a.score === null && (a.state === "upcoming" || a.state === "missing") && !isMissedNow(a),
    )
    .sort(bySort);
  const submitted = visible.filter((a) => a.score === null && a.state === "submitted").sort(bySort);
  const missed = visible
    .filter(
      (a) =>
        a.score === null &&
        (a.state === "missed" ||
          ((a.state === "upcoming" || a.state === "missing") && isMissedNow(a))),
    )
    .sort(bySort);
  const excused = visible.filter((a) => a.score === null && a.state === "excused");
  const droppedIds = new Set<string>(grades.droppedAssessmentIds);
  // Plain mean of the scores shown (dropped ones excluded): a quick read, not the weighted course grade.
  const gradedScores = graded.flatMap((a) =>
    a.score === null || droppedIds.has(a.id) ? [] : [a.score],
  );
  const gradedAverage =
    gradedScores.length > 0
      ? gradedScores.reduce((sum, v) => sum + v, 0) / gradedScores.length
      : null;
  const sources = semester.sources.filter((s) => s.courseId === course.id);
  const announcements = (semester.announcements ?? [])
    .filter((a) => a.courseId === course.id && !a.dismissed)
    .sort((a, b) => Date.parse(b.postedAt) - Date.parse(a.postedAt));
  const meetings = semester.meetings
    .filter((m) => m.courseId === course.id)
    .sort(
      (a, b) =>
        WEEK_ORDER.indexOf(a.day) - WEEK_ORDER.indexOf(b.day) ||
        a.startTime.localeCompare(b.startTime),
    );
  const nextClass = meetings.length > 0 ? findNextClass({ ...semester, meetings }, now, tz) : null;
  const nextClassLabel = !nextClass
    ? null
    : nextClass.status === "in_progress"
      ? `Now · until ${clockLabel(nextClass.meeting.endTime)}`
      : nextClass.status === "upcoming"
        ? `Next ${MEETING_KIND_SHORT[nextClass.meeting.kind]} ${minutesLabel(nextClass.minutesUntil ?? 0)}`
        : `Next ${MEETING_KIND_SHORT[nextClass.meeting.kind]} ${formatDay(nextClass.date, { weekday: "short" })} ${clockLabel(nextClass.meeting.startTime)}`;
  const s = grades.summary;
  const exams = (semester.exams ?? [])
    .filter((e) => examCourse(semester, e)?.id === course.id)
    .sort((a, b) => a.date.localeCompare(b.date) || a.startTime.localeCompare(b.startTime));

  const isDemo = semester.origin === "demo";
  const tableProps = {
    course,
    effectiveWeights: grades.effectiveWeights,
    droppedIds,
    categoryMode: grades.categoryMode,
    demo: isDemo,
    onError: setError,
  };

  return (
    <div className="enter">
      <Link
        to="/courses"
        className="mb-3 inline-flex items-center gap-1 text-[0.75rem] text-fg-subtle hover:text-fg"
      >
        <ArrowLeft size={14} /> Courses
      </Link>
      <PageHeader
        title={course.name}
        note={
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className={cx("chip font-mono", COURSE_COLOR[course.color].chip)}>
              {course.code}
            </span>
            {course.instructor && <span>{course.instructor}</span>}
            {course.email && <InstructorEmail email={course.email} />}
            <LmsHomeLink course={course} demo={isDemo} />
            <LmsUpdates course={course} demo={isDemo} />
          </span>
        }
        actions={
          <div className="flex items-center gap-4">
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                variant="outline"
                onClick={() => setAddDialog({ kind: "assessment", courseId: course.id })}
              >
                <Plus /> Assessment
              </Button>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={`Edit ${course.code}`}
                title="Name, colour and instructor"
                onClick={() => setAddDialog({ kind: "course", courseId: course.id })}
              >
                <Pencil />
              </Button>
              <AskAboutCourse course={course} />
            </div>
            {s.currentPercent !== null ? (
              <div className="text-right">
                <div className="nums text-[1.6rem] font-semibold leading-none">
                  {pct(s.currentPercent)}{" "}
                  <span className="text-[1rem] text-fg-muted">
                    {universityLetterGrade(s.currentPercent, course.universityId)}
                  </span>
                </div>
                <div className="nums text-xs text-fg-subtle">
                  standing on {pct(s.gradedWeight, 0)} of the course graded
                </div>
              </div>
            ) : null}
          </div>
        }
      />
      <InlineError message={error} />

      <div className="grid gap-x-8 xl:grid-cols-[minmax(0,1fr)_340px]">
        <div className="min-w-0">
          {items.length === 0 && (
            <EmptyNote
              action={
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setAddDialog({ kind: "assessment", courseId: course.id })}
                >
                  <Plus /> Assessment
                </Button>
              }
            >
              Assessments appear here after an LMS sync, or add the ones from your syllabus.
            </EmptyNote>
          )}
          {showKindFilter && (
            <FilterChips
              className="-ml-1.5 mb-4"
              label="Filter assessments by kind"
              value={activeKind}
              onChange={setKindFilter}
              options={[{ value: "all", label: "All", count: items.length }, ...kindOptions]}
            />
          )}
          <AssessmentTable title="Coming up" items={upcoming} {...tableProps} />
          <AssessmentTable title="Submitted, awaiting grade" items={submitted} {...tableProps} />
          <AssessmentTable
            title="Graded"
            items={graded}
            collapsible
            defaultOpen={graded.length <= 8}
            badge={
              gradedAverage !== null ? (
                <span className="nums text-fg-subtle" title="Plain average of these scores">
                  avg {pct(gradedAverage)}
                </span>
              ) : undefined
            }
            {...tableProps}
          />
          <AssessmentTable
            title="Past / Missed"
            items={missed}
            collapsible
            defaultOpen={missed.length <= 3}
            {...tableProps}
          />
          <AssessmentTable
            title="Excused"
            items={excused}
            collapsible
            defaultOpen={excused.length <= 3}
            {...tableProps}
          />{" "}
          {!grades.categoryMode && Math.abs(s.totalWeight - 100) > 0.01 && items.length > 0 && (
            <p className="nums -mt-4 mb-8 text-[0.82rem] text-warn">
              Weights add up to {pct(s.totalWeight)}, not 100%. Fix them above so projections can be
              trusted.
            </p>
          )}
        </div>
        <div className="space-y-6">
          <MaterialsSection course={course} />
          {items.length > 0 && <Simulator course={course} items={items} />}
          {announcements.length > 0 && (
            <AnnouncementsSection announcements={announcements} demo={isDemo} />
          )}
          {exams.length > 0 && (
            <Section title="Exams" icon={<Timer size={13} />} className="!mb-0">
              <ul className="space-y-2">
                {exams.map((e) => {
                  const days = daysBetween(today, e.date);
                  return (
                    <li key={e.id} className={cx("card px-3.5 py-2.5", days < 0 && "opacity-50")}>
                      <div className="flex items-center gap-2">
                        <span className="text-[0.8125rem] font-semibold">{e.examType} exam</span>
                        {days >= 0 && (
                          <span
                            className={cx(
                              "chip ml-auto",
                              days <= 7 ? "bg-warn-soft text-warn" : "bg-surface-2 text-fg-muted",
                            )}
                          >
                            {countdownLabel(days)}
                          </span>
                        )}
                      </div>
                      <p className="nums mt-1 text-[0.75rem] text-fg-muted">
                        {formatDay(e.date, { weekday: "short", month: "short", day: "numeric" })} ·{" "}
                        {clockLabel(e.startTime)}–{clockLabel(e.endTime)}
                        {durationLabel(e.durationMinutes)
                          ? ` · ${durationLabel(e.durationMinutes)}`
                          : ""}
                      </p>
                      <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[0.75rem]">
                        <span className="inline-flex items-center gap-1 font-medium">
                          <MapPin size={11} className="text-fg-subtle" />{" "}
                          {e.delivery === "online" ? "Online" : (e.location ?? "Room TBA")}
                        </span>
                        {e.rows && <span className="nums text-fg-subtle">Rows {e.rows}</span>}
                      </p>
                    </li>
                  );
                })}
              </ul>
            </Section>
          )}
          {meetings.length > 0 && (
            <Section
              title="Class meetings"
              className="!mb-0"
              aside={
                nextClassLabel ? (
                  <span className="nums font-medium text-brand-ink">{nextClassLabel}</span>
                ) : undefined
              }
            >
              <ul className="card divided overflow-hidden text-[0.75rem]">
                {meetings.map((m) => (
                  <li key={m.id} className="flex items-start gap-2.5 px-3.5 py-2">
                    <span className="w-8 flex-none font-mono font-semibold">{m.day}</span>
                    <div className="min-w-0 flex-1">
                      <div className="nums flex items-center gap-1.5">
                        <span className="text-fg">
                          {clockLabel(m.startTime)}–{clockLabel(m.endTime)}
                        </span>
                        <span className="chip bg-surface-2 font-mono text-fg-muted">
                          {MEETING_KIND_SHORT[m.kind]}
                        </span>
                        {m.section && <span className="text-fg-subtle">Sec {m.section}</span>}
                      </div>
                      <div className="mt-0.5 flex flex-wrap gap-x-2.5 text-fg-subtle">
                        {m.location && (
                          <span className="inline-flex items-center gap-1">
                            <MapPin size={11} /> {m.location}
                          </span>
                        )}
                        {m.instructor && (
                          <span className="inline-flex items-center gap-1">
                            <User size={11} /> {m.instructor}
                          </span>
                        )}
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            </Section>
          )}
          {sources.length > 0 && <SourcesSection sources={sources} />}
        </div>
      </div>
    </div>
  );
}
