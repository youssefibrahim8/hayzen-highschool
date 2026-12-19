import type { Assessment, Course, IsoDate, Task } from "@hayzen/contracts";
import {
  addCalendarDays,
  buildDayTimeline,
  checkExamConflicts,
  dueCalendarDate,
  dueSortKeyMs,
  getLocalParts,
  rankStudyRoi,
  selectToday,
  type DayEntry,
  type ExamConflictFinding,
  type RankedAssessment,
} from "@hayzen/core";
import { Link } from "@tanstack/react-router";
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  CircleCheck,
  ExternalLink,
  Sparkles,
} from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import {
  CourseTag,
  EmptyNote,
  MOD_KEY,
  PageHeader,
  Section,
  SourceChip,
  UrgencyTag,
} from "~/components/bits";
import { Button } from "~/components/ui/button";
import { CompactChange } from "~/components/ChangeCard";
import { Kbd, KbdGroup } from "~/components/ui/kbd";
import {
  availabilityLabel,
  COURSE_COLOR,
  cx,
  durationLabel,
  formatDay,
  pct,
  clockLabel,
  dueLabel,
} from "~/lib/format";
import { findNextClass, minutesLabel, upcomingExams } from "~/lib/schedule";
import { todayLead, type TodayLead } from "~/lib/todayLead";
import { openExternal } from "~/lib/external";
import { toast } from "~/lib/toast";
import { errorMessage } from "~/rpc/client";
import { useHayzen, useNow, useSemester, useUi } from "~/state/store";

// ── Exam conflicts (shared with the Calendar crunch strip) ──────────────────
export interface ExamConflictView {
  readonly key: string;
  readonly kind: ExamConflictFinding["kind"] | "same_day";
  readonly severity: "high" | "medium";
  readonly date: IsoDate;
  readonly courseCodes: ReadonlyArray<string>;
  readonly label: string;
  readonly detail: string;
}

const CONFLICT_LABEL: Readonly<Record<ExamConflictView["kind"], string>> = {
  direct_overlap: "Overlapping exams",
  three_in_24h: "3 exams in 24 hours",
  back_to_back: "Back-to-back exams",
  same_day: "Two exams, one day",
};

/**
 * Upcoming official-exam conflicts from `checkExamConflicts`, plus a quieter same-day note for
 * days carrying two or more exams that are not already flagged as overlapping or back-to-back.
 */
export function useUpcomingExamConflicts(): ReadonlyArray<ExamConflictView> {
  const semester = useSemester();
  const now = useNow();
  const { settings } = useHayzen();
  const today = getLocalParts(now, settings?.timezone ?? "America/Toronto").date;
  return useMemo(() => {
    const upcoming = (semester.exams ?? []).filter((e) => e.date >= today);
    if (upcoming.length < 2) return [];
    const findings = checkExamConflicts(upcoming);
    const flaggedDays = new Set(
      findings.filter((f) => f.kind !== "three_in_24h").map((f) => f.exams[0]?.date),
    );
    const views: ExamConflictView[] = findings.map((f) => {
      const first = f.exams[0]!;
      const day = formatDay(first.date, { weekday: "short", month: "short", day: "numeric" });
      const detail =
        f.kind === "three_in_24h"
          ? `${f.exams.map((e) => e.courseCode).join(", ")} starting ${day} — often eligible for an official deferral.`
          : f.kind === "direct_overlap"
            ? `${day}: ${f.exams.map((e) => `${e.courseCode} ${clockLabel(e.startTime)}–${clockLabel(e.endTime)}`).join(" and ")}.`
            : `${day}: ${f.exams[0]?.courseCode} ends ${clockLabel(f.exams[0]?.endTime ?? "")}, ${f.exams[1]?.courseCode} starts ${clockLabel(f.exams[1]?.startTime ?? "")}.`;
      return {
        key: `${f.kind}:${f.exams.map((e) => e.id).join("+")}`,
        kind: f.kind,
        severity: f.severity,
        date: first.date,
        courseCodes: f.exams.map((e) => e.courseCode),
        label: CONFLICT_LABEL[f.kind],
        detail,
      };
    });
    const byDay = new Map<IsoDate, typeof upcoming>();
    for (const e of upcoming) byDay.set(e.date, [...(byDay.get(e.date) ?? []), e]);
    for (const [date, list] of byDay) {
      if (list.length < 2 || flaggedDays.has(date)) continue;
      const sorted = [...list].sort((a, b) => a.startTime.localeCompare(b.startTime));
      views.push({
        key: `same_day:${date}`,
        kind: "same_day",
        severity: "medium",
        date,
        courseCodes: sorted.map((e) => e.courseCode),
        label: CONFLICT_LABEL.same_day,
        detail: `${formatDay(date, { weekday: "short", month: "short", day: "numeric" })}: ${sorted.map((e) => `${e.courseCode} ${e.deferral?.timeTba ? "TBA" : clockLabel(e.startTime)}`).join(", ")}.`,
      });
    }
    return views.sort(
      (a, b) =>
        a.date.localeCompare(b.date) ||
        (a.severity === b.severity ? 0 : a.severity === "high" ? -1 : 1),
    );
  }, [semester.exams, today]);
}

/** One compact line per conflict; high severity reads red, the rest amber. */
export function ExamConflictList({
  conflicts,
  className,
}: {
  readonly conflicts: ReadonlyArray<ExamConflictView>;
  readonly className?: string;
}) {
  return (
    <ul className={cx("space-y-1", className)}>
      {conflicts.map((c) => (
        <li key={c.key} className="flex items-start gap-2 text-[0.75rem] leading-snug">
          <span
            aria-hidden
            className={cx(
              "mt-[0.4rem] size-1.5 flex-none rounded-full",
              c.severity === "high" ? "bg-bad" : "bg-warn",
            )}
          />
          <span className="min-w-0">
            <span className={cx("font-medium", c.severity === "high" ? "text-bad" : "text-warn")}>
              {c.label}
            </span>
            <span className="nums text-fg-muted"> · {c.detail}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

function ExamConflictAlert() {
  const conflicts = useUpcomingExamConflicts();
  if (conflicts.length === 0) return null;
  const high = conflicts.some((c) => c.severity === "high");
  return (
    <div
      role="alert"
      className={cx(
        "mb-2.5 flex items-start gap-2.5 rounded-[10px] border px-3.5 py-2.5",
        high ? "border-bad/30 bg-bad-soft" : "border-warn/25 bg-warn-soft",
      )}
    >
      <AlertTriangle
        size={14}
        className={cx("mt-0.5 flex-none", high ? "text-bad" : "text-warn")}
      />
      <div className="min-w-0 flex-1">
        <p className="text-[0.78rem] font-semibold text-fg">
          {conflicts.length === 1
            ? "Exam conflict to check"
            : `${conflicts.length} exam conflicts to check`}
        </p>
        <ExamConflictList conflicts={conflicts.slice(0, 3)} className="mt-1" />
      </div>
      <Link
        to="/calendar"
        className="flex-none text-[0.75rem] font-medium text-brand-ink hover:underline"
      >
        Review
      </Link>
    </div>
  );
}

// ── Study focus: grade leverage + due flashcards ─────────────────────────────
/** Due FSRS cards, or null when the deck can't be reached (older server, reconnecting). */
/**
 * Brightspace reports whether tracked work was handed in, so those rows get a shortcut to the submit
 * page instead of a checkbox. Everything else keeps the one-click "I handed this in" with Undo.
 */
export function SubmitButton({ assessment }: { readonly assessment: Assessment }) {
  if (assessment.submissionTracked) {
    const open = assessment.state === "upcoming" || assessment.state === "missing";
    return open && assessment.url ? <OpenOnLmsButton assessment={assessment} /> : null;
  }
  return <MarkSubmittedButton assessment={assessment} />;
}

function OpenOnLmsButton({ assessment }: { readonly assessment: Assessment }) {
  return (
    <button
      type="button"
      onClick={() => openExternal(assessment.url)}
      aria-label={`Open “${assessment.title}” in the LMS`}
      title="Submit in your LMS. Hayzen sees it on the next sync."
      className="grid size-6 flex-none cursor-pointer place-items-center rounded-full text-fg-subtle transition-[opacity,color] hover:bg-hover hover:text-brand-ink focus-visible:opacity-100 pointer-fine:opacity-0 pointer-fine:group-hover:opacity-100"
    >
      <ExternalLink size={14} />
    </button>
  );
}

function MarkSubmittedButton({ assessment }: { readonly assessment: Assessment }) {
  const { mutate } = useHayzen();
  const [busy, setBusy] = useState(false);
  const mark = async () => {
    const previous = assessment.state;
    setBusy(true);
    try {
      await mutate("assessment.update", { id: assessment.id, state: "submitted" });
      toast({
        message: `Marked “${assessment.title}” submitted`,
        action: {
          label: "Undo",
          run: () => mutate("assessment.update", { id: assessment.id, state: previous }),
        },
      });
    } catch (e) {
      toast({ message: errorMessage(e), tone: "error" });
    } finally {
      setBusy(false);
    }
  };
  return (
    <button
      type="button"
      disabled={busy}
      onClick={() => void mark()}
      aria-label={`Mark “${assessment.title}” submitted`}
      title="Mark submitted"
      className="grid size-6 flex-none cursor-pointer place-items-center rounded-full text-fg-subtle transition-[opacity,color] hover:bg-ok-soft hover:text-ok focus-visible:opacity-100 disabled:opacity-40 pointer-fine:opacity-0 pointer-fine:group-hover:opacity-100"
    >
      <CircleCheck size={15} />
    </button>
  );
}

function DeadlineRow({ item }: { readonly item: RankedAssessment }) {
  const now = useNow();
  const { settings } = useHayzen();
  const { assessment: a, course } = item;
  const avail = availabilityLabel(a, now, a.due?.tz ?? settings?.timezone);
  return (
    <li className="group flex items-center gap-3 px-3.5 py-2">
      <div className="w-[5.4rem] flex-none">
        <UrgencyTag urgency={item.status} daysUntil={item.daysUntil} />
      </div>
      <div className="min-w-0 flex-1">
        <Link
          to="/courses/$courseId"
          params={{ courseId: a.courseId }}
          title={a.title}
          className="block truncate text-[0.8125rem] font-medium hover:text-brand-ink"
        >
          {a.title}
        </Link>
        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[0.7rem] text-fg-subtle">
          <CourseTag course={course} />
          <span className="nums">{dueLabel(a.due, now, a.due?.tz)}</span>
          {avail && (
            <span
              className={cx(
                "nums",
                avail.kind === "late_open" ? "font-medium text-warn" : "text-fg-muted",
              )}
            >
              · {avail.label}
            </span>
          )}
          {a.weight !== null && <span className="nums">· {pct(a.weight)}</span>}
        </div>
      </div>
      {a.sourceIds[0] && (
        <SourceChip sourceId={a.sourceIds[0]} label="Source" className="hidden sm:inline-flex" />
      )}
      {a.submittable !== false && <SubmitButton assessment={a} />}
    </li>
  );
}

/** Course filter pills: `All` plus one CourseTag per course, in first-appearance order. */
export function CoursePills({
  courses,
  value,
  onChange,
  total,
  className,
}: {
  readonly courses: ReadonlyArray<{
    readonly id: string;
    readonly course: Course | undefined;
    readonly count: number;
  }>;
  readonly value: string | null;
  readonly onChange: (id: string | null) => void;
  readonly total: number;
  readonly className?: string;
}) {
  return (
    <div
      role="group"
      aria-label="Filter by course"
      className={cx("flex flex-wrap items-center gap-1", className)}
    >
      <button
        type="button"
        aria-pressed={value === null}
        onClick={() => onChange(null)}
        className={cx(
          "chip cursor-pointer transition-colors",
          value === null ? "bg-surface-3 text-fg" : "bg-transparent text-fg-subtle hover:text-fg",
        )}
      >
        All <span className="nums text-fg-subtle">{total}</span>
      </button>
      {courses.map((c) => {
        const active = value === c.id;
        return (
          <button
            key={c.id}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(active ? null : c.id)}
            title={`${c.count} item${c.count === 1 ? "" : "s"}${c.course ? ` · ${c.course.name}` : ""}`}
            className={cx(
              "cursor-pointer rounded-[5px] transition-opacity focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70",
              value === null || active ? "opacity-100" : "opacity-50 hover:opacity-100",
              active && "ring-1 ring-line-strong",
            )}
          >
            <CourseTag course={c.course} code={c.course ? undefined : "Other"} />
          </button>
        );
      })}
    </div>
  );
}

/** Toggle row living inside a `divided` list card. */
const MARGIN_LABEL =
  "mb-2 text-[0.6875rem] font-semibold uppercase tracking-[0.08em] text-fg-subtle";

/** Changes Hayzen found that wait for the student's answer. The rest live in the Inbox. */
function NeedsYourOk() {
  const semester = useSemester();
  const pending = semester.changes.filter((c) => c.status === "pending");
  if (pending.length === 0) return null;
  return (
    <section className="mb-7">
      <h2 className={MARGIN_LABEL}>Needs your OK</h2>
      <div className="divide-y divide-line">
        {pending.slice(0, 2).map((c) => (
          <CompactChange key={c.id} change={c} />
        ))}
      </div>
      {pending.length > 2 && (
        <Link
          to="/inbox"
          search={{}}
          className="mt-2 inline-block text-[0.75rem] font-medium text-brand-ink hover:underline"
        >
          {pending.length - 2} more in Inbox
        </Link>
      )}
    </section>
  );
}

interface AheadItem {
  readonly key: string;
  readonly date: string;
  readonly course: Course | undefined;
  readonly code: string | undefined;
  readonly title: string;
  readonly detail: string;
  readonly courseId: string | undefined;
}

/** Exams and deadlines after tomorrow, soonest first: the semester's next landmarks. */
function ComingUpMargin({ after }: { readonly after: string }) {
  const semester = useSemester();
  const now = useNow();
  const { settings } = useHayzen();
  const tz = settings?.timezone ?? "America/Toronto";
  const today = getLocalParts(now, tz).date;
  const items = useMemo(() => {
    const out: AheadItem[] = [];
    for (const { exam, course } of upcomingExams(semester, today)) {
      if (exam.date <= after) continue;
      out.push({
        key: exam.id,
        date: exam.date,
        course,
        code: exam.courseCode,
        title: exam.examType,
        detail: [
          exam.deferral?.status === "submitted" ? "Tentative" : "",
          exam.deferral?.timeTba ? "Time TBA" : clockLabel(exam.startTime),
          exam.location,
        ]
          .filter(Boolean)
          .join(" · "),
        courseId: course?.id,
      });
    }
    const snap = selectToday(semester, now, tz);
    for (const a of [...snap.urgentAssessments, ...snap.upcomingAssessments]) {
      if (!a.assessment.due) continue;
      const date = dueCalendarDate(a.assessment.due);
      if (date <= after) continue;
      out.push({
        key: a.assessment.id,
        date,
        course: a.course,
        code: undefined,
        title: a.assessment.title,
        detail: [
          a.assessment.due.dateOnly
            ? null
            : dueLabel(a.assessment.due, now, a.assessment.due.tz).split(" · ").pop(),
          a.assessment.weight !== null ? pct(a.assessment.weight) : null,
        ]
          .filter(Boolean)
          .join(" · "),
        courseId: a.assessment.courseId,
      });
    }
    return out.sort((x, y) => x.date.localeCompare(y.date)).slice(0, 6);
  }, [semester, now, tz, today, after]);
  if (items.length === 0) return null;
  return (
    <section className="mb-7">
      <h2 className={cx(MARGIN_LABEL, "flex items-center")}>
        Coming up
        <Link
          to="/calendar"
          search={{ view: "month" }}
          className="ml-auto text-[0.6875rem] font-medium normal-case tracking-normal text-brand-ink hover:underline"
        >
          Calendar
        </Link>
      </h2>
      <ExamConflictAlert />
      <ul className="space-y-2.5">
        {items.map((it) => (
          <li key={it.key} className="flex items-start gap-3">
            <span className="nums w-12 flex-none pt-px text-[0.75rem] text-fg-muted">
              {formatDay(it.date, { month: "short", day: "numeric" })}
            </span>
            <div className="min-w-0 flex-1 text-[0.8125rem]">
              {it.courseId ? (
                <Link
                  to="/courses/$courseId"
                  params={{ courseId: it.courseId }}
                  title={it.title}
                  className="line-clamp-2 break-words font-medium leading-snug hover:text-brand-ink"
                >
                  {it.title}
                </Link>
              ) : (
                <span
                  title={it.title}
                  className="line-clamp-2 break-words font-medium leading-snug"
                >
                  {it.title}
                </span>
              )}
              <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                <CourseTag course={it.course} code={it.code} className="flex-none" />
                {it.detail && (
                  <span className="nums text-[0.75rem] text-fg-muted" title={it.detail}>
                    {it.detail}
                  </span>
                )}
              </div>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Split tasks into open (due soonest first) and completed (most recently completed first). */
export function partitionTasks(tasks: ReadonlyArray<Task>): {
  readonly open: Task[];
  readonly done: Task[];
} {
  const open = tasks
    .filter((t) => !t.done)
    .sort(
      (a, b) =>
        (a.due ? dueSortKeyMs(a.due) : Infinity) - (b.due ? dueSortKeyMs(b.due) : Infinity) ||
        Date.parse(a.createdAt) - Date.parse(b.createdAt),
    );
  const done = tasks
    .filter((t) => t.done)
    .sort(
      (a, b) => Date.parse(b.completedAt ?? b.createdAt) - Date.parse(a.completedAt ?? a.createdAt),
    );
  return { open, done };
}

/** The student's own to-dos, with click-to-edit and a collapsible Completed list. */
function YourTasks() {
  const semester = useSemester();
  const { mutate } = useHayzen();
  const { setAddDialog } = useUi();
  const now = useNow();
  const [showAllOpen, setShowAllOpen] = useState(false);
  const [showDone, setShowDone] = useState(false);
  const { open, done } = useMemo(() => partitionTasks(semester.tasks), [semester.tasks]);
  if (open.length === 0 && done.length === 0) return null;

  const toggle = (t: Task, nextDone: boolean) => {
    void mutate("task.toggle", { id: t.id, done: nextDone })
      .then(() =>
        toast({
          message: nextDone ? `Done: “${t.title}”` : `Reopened “${t.title}”`,
          action: {
            label: "Undo",
            run: () => mutate("task.toggle", { id: t.id, done: !nextDone }),
          },
        }),
      )
      .catch((e: unknown) => toast({ message: errorMessage(e), tone: "error" }));
  };

  const visibleOpen = showAllOpen ? open : open.slice(0, 6);

  return (
    <section className="mb-7">
      <h2 className={MARGIN_LABEL}>Your tasks</h2>
      {visibleOpen.length > 0 && (
        <ul className="space-y-1">
          {visibleOpen.map((t) => (
            <li key={t.id} className="flex items-start gap-2 py-0.5 text-[0.8125rem]">
              <input
                type="checkbox"
                checked={false}
                aria-label={`Mark “${t.title}” done`}
                className="mt-[3px] flex-none"
                onChange={() => toggle(t, true)}
              />
              <button
                type="button"
                onClick={() => setAddDialog({ kind: "task", taskId: t.id })}
                title={t.title}
                className="min-w-0 flex-1 cursor-pointer rounded-xs text-left hover:text-brand-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className="line-clamp-2 break-words leading-snug">{t.title}</span>
                {t.due && (
                  <span className="nums block text-[0.75rem] text-fg-muted">
                    {dueLabel(t.due, now, t.due.tz)}
                  </span>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
      {open.length > 6 && (
        <button
          type="button"
          onClick={() => setShowAllOpen((v) => !v)}
          className="mt-1 cursor-pointer text-[0.75rem] text-fg-subtle hover:text-fg"
        >
          {showAllOpen ? "Show fewer" : `Show ${open.length - 6} more`}
        </button>
      )}
      {done.length > 0 && (
        <div className={cx(visibleOpen.length > 0 && "mt-2")}>
          <button
            type="button"
            aria-expanded={showDone}
            onClick={() => setShowDone((v) => !v)}
            className="inline-flex cursor-pointer items-center gap-1 text-[0.75rem] text-fg-subtle hover:text-fg"
          >
            {showDone ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            <span>Completed ({done.length})</span>
          </button>
          {showDone && (
            <ul className="mt-1.5 space-y-1">
              {done.map((t) => (
                <li
                  key={t.id}
                  className="flex items-start gap-2 py-0.5 text-[0.8125rem] text-fg-muted"
                >
                  <input
                    type="checkbox"
                    checked
                    aria-label={`Reopen “${t.title}”`}
                    className="mt-[3px] flex-none"
                    onChange={() => toggle(t, false)}
                  />
                  <button
                    type="button"
                    onClick={() => setAddDialog({ kind: "task", taskId: t.id })}
                    title={t.title}
                    className="min-w-0 flex-1 cursor-pointer rounded-xs text-left hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <span className="line-clamp-2 break-words leading-snug line-through">
                      {t.title}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}

type PlanView = "timeline" | "week" | "month";

/** Today is the timeline; Week and Month open the calendar on that view. */
function ViewSwitch() {
  const views: ReadonlyArray<{ readonly id: PlanView; readonly label: string }> = [
    { id: "timeline", label: "Timeline" },
    { id: "week", label: "Week" },
    { id: "month", label: "Month" },
  ];
  return (
    <div
      role="group"
      aria-label="View"
      className="flex flex-none items-center rounded-lg border border-line p-0.5 text-[0.75rem] font-medium"
    >
      {views.map((v) =>
        v.id === "timeline" ? (
          <span
            key={v.id}
            aria-current="page"
            className="rounded-md bg-surface-3 px-2.5 py-1 text-fg"
          >
            {v.label}
          </span>
        ) : (
          <Link
            key={v.id}
            to="/calendar"
            search={{ view: v.id }}
            className="rounded-md px-2.5 py-1 text-fg-muted hover:text-fg"
          >
            {v.label}
          </Link>
        ),
      )}
    </div>
  );
}

/** Search and ask from the bottom of the page: opens the palette, where Enter asks Hayzen. */
function AskLine() {
  const { setPaletteOpen } = useUi();
  return (
    <div className="sticky bottom-0 -mx-1 mt-4 bg-gradient-to-t xl:col-start-1 from-bg via-bg to-transparent px-1 pb-4 pt-6">
      <button
        type="button"
        data-focus-fallback
        onClick={() => setPaletteOpen(true)}
        className="flex w-full cursor-pointer items-center gap-2.5 rounded-xl border border-line bg-surface px-3.5 py-2.5 text-left text-[0.875rem] text-fg-subtle shadow-xs/5 transition-colors hover:border-line-strong hover:text-fg-muted"
      >
        <Sparkles size={15} className="flex-none text-fg-muted" />
        <span className="flex-1">Ask or search anything about your semester</span>
        <KbdGroup>
          <Kbd>{MOD_KEY}</Kbd>
          <Kbd>K</Kbd>
        </KbdGroup>
      </button>
    </div>
  );
}

/** "10:05 AM" from minutes of the local day. */
function clockOf(minutes: number): string {
  const h = Math.floor(minutes / 60) % 24;
  const m = minutes % 60;
  return clockLabel(`${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`);
}

function Lead({ lead, date }: { readonly lead: TodayLead; readonly date: string }) {
  return (
    <header className="mb-7">
      <p className="nums text-[0.8125rem] text-fg-muted">{date}</p>
      <h1 className="mt-1 max-w-[34ch] text-[1.75rem] font-semibold leading-[1.15] tracking-[-0.02em] text-balance folder:font-display folder:font-bold folder:tracking-normal folder:text-[2.1rem] folder:leading-[1.1]">
        {lead.headline}
        {lead.place && <span className="text-fg-muted"> in {lead.place}</span>}.
      </h1>
      <div className="mt-2 flex flex-wrap items-start gap-x-6 gap-y-3">
        {lead.follow && (
          <p className="min-w-0 max-w-[62ch] flex-1 text-[0.9375rem] leading-relaxed text-fg-muted">
            {lead.follow}
          </p>
        )}
        <div className="ml-auto">
          <ViewSwitch />
        </div>
      </div>
    </header>
  );
}

function RailDot({ entry }: { readonly entry: DayEntry }) {
  if (entry.kind === "free")
    return (
      <span className="block size-2.5 rounded-full border border-dashed border-fg-subtle bg-surface" />
    );
  const color = entry.course ? COURSE_COLOR[entry.course.color] : null;
  if (entry.kind === "due")
    return (
      <span
        className={cx("block size-2.5 rotate-45 rounded-[2px]", color?.bar ?? "bg-fg-subtle")}
      />
    );
  if (entry.status === "done") return <span className="block size-2 rounded-full bg-line-strong" />;
  return (
    <span
      className={cx(
        "block size-2.5 rounded-full border-2 bg-surface",
        color?.text ?? "text-fg-subtle",
        "border-current",
        entry.status === "in_progress" && (color?.bar ?? "bg-fg-subtle"),
      )}
    />
  );
}

function TimelineRow({
  time,
  timeClass,
  dot,
  children,
  last,
}: {
  readonly time: ReactNode;
  readonly timeClass?: string | undefined;
  readonly dot: ReactNode;
  readonly children: ReactNode;
  readonly last?: boolean | undefined;
}) {
  return (
    <li className="group grid grid-cols-[4.75rem_1.25rem_minmax(0,1fr)] gap-x-2.5">
      <span
        className={cx("nums pt-[3px] text-right font-mono text-[0.72rem] text-fg-muted", timeClass)}
      >
        {time}
      </span>
      <span className="relative flex justify-center pt-[6px]">
        {!last && <span aria-hidden className="absolute inset-y-0 top-3 w-px bg-line" />}
        <span className="relative block">{dot}</span>
      </span>
      <div className={cx("min-w-0", last ? "pb-1" : "pb-4")}>{children}</div>
    </li>
  );
}

function ClassBody({
  entry,
  nowMin,
}: {
  readonly entry: DayEntry & { kind: "class" };
  readonly nowMin: number | null;
}) {
  const { meeting, course, status } = entry;
  const soon =
    nowMin !== null && status === "upcoming" && entry.startMin - nowMin <= 60
      ? minutesLabel(entry.startMin - nowMin)
      : null;
  return (
    <div className={cx(status === "done" && "opacity-50")}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <CourseTag course={course} code={meeting.courseCode} />
        <span className="text-[0.875rem] font-medium">
          {meeting.kind === "OfficeHours" ? "Office hours" : meeting.kind}
        </span>
        {status === "in_progress" && <span className="chip bg-brand-soft text-brand-ink">Now</span>}
        {soon && <span className="chip bg-warn-soft text-warn">{soon}</span>}
      </div>
      {status !== "done" && (
        <div className="nums mt-0.5 flex flex-wrap gap-x-3 text-[0.75rem] text-fg-muted">
          <span>
            {clockLabel(meeting.startTime)} – {clockLabel(meeting.endTime)}
          </span>
          {meeting.location && <span className="font-medium text-fg">{meeting.location}</span>}
        </div>
      )}
    </div>
  );
}

function DueBody({
  entry,
  overdue,
  today,
}: {
  readonly entry: DayEntry & { kind: "due" };
  readonly overdue: boolean;
  readonly today: boolean;
}) {
  const a = entry.assessment;
  return (
    <div className="flex items-start gap-2">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <CourseTag course={entry.course} />
          <Link
            to="/courses/$courseId"
            params={{ courseId: a.courseId }}
            className="text-[0.875rem] font-medium hover:text-brand-ink"
          >
            {a.title}
          </Link>
          {today ? (
            <span className="chip bg-bad-soft text-bad">
              {overdue
                ? "Overdue"
                : entry.atMin !== null && entry.atMin >= 17 * 60
                  ? "Due tonight"
                  : "Due today"}
            </span>
          ) : (
            <span className="chip bg-warn-soft text-warn">Due</span>
          )}
        </div>
        <p className="nums mt-0.5 text-[0.75rem] text-fg-muted">
          {[
            a.weight !== null ? pct(a.weight) : null,
            a.state === "missing" ? "Missing" : "Not submitted",
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
      </div>
      {a.submittable !== false && <SubmitButton assessment={a} />}
    </div>
  );
}

function FreeBody({
  entry,
  nowMin,
  best,
}: {
  readonly entry: DayEntry & { kind: "free" };
  readonly nowMin: number | null;
  readonly best: string | null;
}) {
  const start = nowMin !== null ? Math.max(entry.startMin, nowMin) : entry.startMin;
  return (
    <div className="rounded-lg border border-dashed border-line-strong px-3 py-2">
      <p className="text-[0.8125rem]">
        <span className="font-medium">Free until {clockOf(entry.endMin)}</span>
        <span className="nums text-fg-muted"> · {durationLabel(entry.endMin - start)}</span>
      </p>
      {best && <p className="mt-0.5 text-[0.75rem] text-fg-muted">Best used on {best}</p>}
    </div>
  );
}

function DayTimeline({
  label,
  note,
  entries,
  nowMin,
  best,
}: {
  readonly label: string;
  readonly note: string;
  readonly entries: ReadonlyArray<DayEntry>;
  /** Minutes of the day right now, when this is today. */
  readonly nowMin: number | null;
  readonly best: string | null;
}) {
  const rows: ReactNode[] = [];
  let nowShown = nowMin === null;
  const nowRow = (key: string) => (
    <TimelineRow
      key={key}
      time={clockOf(nowMin ?? 0)}
      timeClass="font-semibold !text-brand-ink"
      dot={<span className="block size-2 rounded-full bg-brand" />}
    >
      <span aria-label="Now" className="mt-[7px] block h-px bg-brand" />
    </TimelineRow>
  );
  entries.forEach((e, i) => {
    const at = e.kind === "due" ? (e.atMin ?? 24 * 60) : e.startMin;
    if (
      !nowShown &&
      nowMin !== null &&
      at > nowMin &&
      !(e.kind === "class" && e.status === "in_progress")
    ) {
      rows.push(nowRow("now"));
      nowShown = true;
    }
    const last = i === entries.length - 1 && nowShown;
    if (e.kind === "class") {
      rows.push(
        <TimelineRow
          key={e.meeting.id}
          time={clockLabel(e.meeting.startTime)}
          dot={<RailDot entry={e} />}
          last={last}
        >
          <ClassBody entry={e} nowMin={nowMin} />
        </TimelineRow>,
      );
    } else if (e.kind === "due") {
      const overdue = nowMin !== null && e.atMin !== null && e.atMin < nowMin;
      rows.push(
        <TimelineRow
          key={e.assessment.id}
          time={e.atMin === null ? "Any time" : clockOf(e.atMin)}
          timeClass={nowMin !== null ? "!text-bad" : undefined}
          dot={<RailDot entry={e} />}
          last={last}
        >
          <DueBody entry={e} overdue={overdue} today={nowMin !== null} />
        </TimelineRow>,
      );
    } else {
      rows.push(
        <TimelineRow
          key={`free-${e.startMin}`}
          time={clockOf(nowMin !== null ? Math.max(e.startMin, nowMin) : e.startMin)}
          dot={<RailDot entry={e} />}
          last={last}
        >
          <FreeBody entry={e} nowMin={nowMin} best={best} />
        </TimelineRow>,
      );
    }
  });
  if (!nowShown && entries.length > 0) rows.push(nowRow("now-end"));
  return (
    <section className="mb-7">
      <h2 className="mb-3 flex items-baseline gap-2">
        <span className="text-[0.9375rem] font-semibold folder:font-display folder:text-[1.15rem] folder:font-bold">
          {label}
        </span>
        <span className="text-[0.75rem] text-fg-subtle">{note}</span>
      </h2>
      {entries.length === 0 ? (
        <p className="text-[0.8125rem] text-fg-muted">No classes or deadlines.</p>
      ) : (
        <ol>{rows}</ol>
      )}
    </section>
  );
}

function dayNote(entries: ReadonlyArray<DayEntry>, nowMin: number | null): string {
  const classes = entries.filter(
    (e) => e.kind === "class" && (nowMin === null || e.status !== "done"),
  ).length;
  const due = entries.filter((e) => e.kind === "due").length;
  const parts = [
    classes > 0
      ? `${classes} class${classes === 1 ? "" : "es"}${nowMin === null ? "" : " left"}`
      : null,
    due > 0 ? `${due} deadline${due === 1 ? "" : "s"}` : null,
  ].filter(Boolean);
  return parts.join(" · ");
}

export default function TodayPage() {
  const semester = useSemester();
  const now = useNow();
  const { settings, mode } = useHayzen();
  const { setConnectOpen } = useUi();
  const tz = settings?.timezone ?? "America/Toronto";
  const snap = useMemo(() => selectToday(semester, now, tz), [semester, now, tz]);
  const local = getLocalParts(now, tz);
  const tomorrow = addCalendarDays(local.date, 1);
  const todayEntries = useMemo(
    () => buildDayTimeline(semester, local.date, now, tz),
    [semester, local.date, now, tz],
  );
  const tomorrowEntries = useMemo(
    () => buildDayTimeline(semester, tomorrow, now, tz),
    [semester, tomorrow, now, tz],
  );
  const next = useMemo(() => findNextClass(semester, now, tz), [semester, now, tz]);
  const best = useMemo(() => rankStudyRoi(semester, now, tz)[0], [semester, now, tz]);
  const lead = todayLead({
    next,
    today: todayEntries,
    nowMin: local.minutesOfDay,
    clock: clockOf,
    dayName: (d) => formatDay(d, { weekday: "long" }),
  });
  const bestLabel = best ? `${best.courseCode} ${best.title}` : null;
  // Today and tomorrow are on the timeline; the lists below hold the rest.
  const onTimeline = (a: RankedAssessment) => {
    const date = a.assessment.due ? dueCalendarDate(a.assessment.due) : null;
    return date === local.date || date === tomorrow;
  };
  const overdue = snap.urgentAssessments.filter((a) => a.status === "overdue" && !onTimeline(a));
  const undated = snap.upcomingAssessments.filter((a) => a.urgency === "no_date");
  const isEmpty =
    semester.courses.length === 0 &&
    semester.meetings.length === 0 &&
    (semester.exams ?? []).length === 0 &&
    semester.tasks.length === 0;

  if (isEmpty) {
    return (
      <div className="enter">
        <PageHeader
          title="Today"
          note={
            <span className="nums">
              {formatDay(local.date, { weekday: "long", month: "long", day: "numeric" })}
            </span>
          }
        />
        <EmptyNote
          action={
            mode === "live" ? (
              <Button size="sm" onClick={() => setConnectOpen(true)}>
                Connect your school
              </Button>
            ) : undefined
          }
        >
          Your classes, exams, deadlines and tasks appear here once your school is connected.
        </EmptyNote>
      </div>
    );
  }

  return (
    <div className="enter grid gap-x-10 xl:grid-cols-[minmax(0,1fr)_340px]">
      <div className="min-w-0">
        <Lead
          lead={lead}
          date={`${formatDay(local.date, { weekday: "long", month: "long", day: "numeric" })} · ${clockOf(local.minutesOfDay)}`}
        />
        <DayTimeline
          label="Today"
          note={dayNote(todayEntries, local.minutesOfDay)}
          entries={todayEntries}
          nowMin={local.minutesOfDay}
          best={bestLabel}
        />
        <DayTimeline
          label={formatDay(tomorrow, { weekday: "long" })}
          note={dayNote(tomorrowEntries, null)}
          entries={tomorrowEntries}
          nowMin={null}
          best={bestLabel}
        />
        {overdue.length > 0 && (
          <Section title="Overdue" icon={<AlertTriangle size={13} />}>
            <ul className="card divided overflow-hidden">
              {overdue.map((item) => (
                <DeadlineRow key={item.assessment.id} item={item} />
              ))}
            </ul>
          </Section>
        )}
        {undated.length > 0 && (
          <p className="text-[0.75rem] text-fg-subtle">
            <span className="nums">{undated.length}</span> assessment
            {undated.length === 1 ? " has" : "s have"} no due date yet. See each course.
          </p>
        )}
        {snap.missedAssessments.length > 0 && (
          <p className="mt-1 text-[0.75rem] text-fg-subtle">
            <span className="nums">{snap.missedAssessments.length}</span> past missed assessment
            {snap.missedAssessments.length === 1 ? "" : "s"}. See each course.
          </p>
        )}
      </div>
      <aside className="min-w-0 xl:border-l xl:border-line xl:pl-8">
        <NeedsYourOk />
        <ComingUpMargin after={tomorrow} />
        <YourTasks />
      </aside>
      <AskLine />
    </div>
  );
}
