import type { Assessment, Course, IsoDate, Task } from "@hayzen/contracts";
import {
  checkExamConflicts,
  dueCalendarDate,
  dueSortKeyMs,
  getLocalParts,
  rankStudyRoi,
  selectRecentAnnouncements,
  selectToday,
  type AssessmentUrgencyStatus,
  type ExamConflictFinding,
  type RankedAssessment,
} from "@hayzen/core";
import { Link } from "@tanstack/react-router";
import { AlertTriangle, CalendarClock, ChevronRight, CircleCheck, Clock, ExternalLink, Inbox, Layers, ListChecks, MapPin, Megaphone, MessageSquareText, Plus, Sparkles, Target, Timer, Trash2, User } from "lucide-react";
import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { CourseTag, EmptyNote, InlineError, PageHeader, Section, SourceChip, UrgencyTag } from "~/components/bits";
import { Button, buttonVariants } from "~/components/ui/button";
import { DiffBlock } from "~/components/ChangeCard";
import { availabilityLabel, countdownLabel, cx, durationLabel, formatDay, MEETING_KIND_SHORT, pct, relativeTime, clockLabel, dueLabel } from "~/lib/format";
import { findNextClass, minutesLabel, upcomingExams, type UpcomingExam } from "~/lib/schedule";
import { openExternal } from "~/lib/external";
import { toast } from "~/lib/toast";
import { errorMessage } from "~/rpc/client";
import { useHayzen, useNow, useSemester, useStudy, useUi } from "~/state/store";

function NextClassCard() {
  const semester = useSemester();
  const now = useNow();
  const { settings } = useHayzen();
  const tz = settings?.timezone ?? "America/Toronto";
  const today = useMemo(() => selectToday(semester, now, tz), [semester, now, tz]);
  const next = useMemo(() => findNextClass(semester, now, tz), [semester, now, tz]);

  if (semester.meetings.length === 0) {
    return <EmptyNote>Your class schedule appears here once your SIS timetable or Brightspace sync adds meetings.</EmptyNote>;
  }

  let eyebrow = "No more classes today";
  let when = "";
  if (next?.status === "in_progress") {
    eyebrow = "In class now";
    when = `until ${clockLabel(next.meeting.endTime)}`;
  } else if (next?.status === "upcoming") {
    eyebrow = "Next class";
    when = minutesLabel(next.minutesUntil ?? 0);
  } else if (next) {
    eyebrow = "Next class";
    when = formatDay(next.date, { weekday: "long" });
  }

  return (
    <div className="card overflow-hidden">
      <div className="px-4 pb-3.5 pt-3.5">
        <div className="flex items-center gap-2">
          <span className={cx("eyebrow", next?.status === "in_progress" && "!text-brand-ink")}>{eyebrow}</span>
          {when && <span className={cx("chip ml-auto", next?.status === "in_progress" ? "bg-brand-soft text-brand-ink" : "bg-surface-2 text-fg-muted")}>{when}</span>}
        </div>
        {next ? (
          <div className="mt-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <CourseTag course={next.course} code={next.meeting.courseCode} />
              <span className="chip bg-surface-2 font-mono text-fg-muted">{MEETING_KIND_SHORT[next.meeting.kind]}</span>
              {next.meeting.section && <span className="text-[0.7rem] text-fg-subtle">Sec {next.meeting.section}</span>}
            </div>
            <p className="mt-1.5 text-[0.95rem] font-semibold leading-snug">{next.course?.name ?? "Class"}</p>
            <div className="nums mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[0.75rem] text-fg-muted">
              <span className="inline-flex items-center gap-1">
                <Clock size={12} /> {clockLabel(next.meeting.startTime)} – {clockLabel(next.meeting.endTime)}
              </span>
              {next.meeting.location && (
                <span className="inline-flex items-center gap-1 font-medium text-fg">
                  <MapPin size={12} /> {next.meeting.location}
                </span>
              )}
              {next.meeting.instructor && (
                <span className="inline-flex items-center gap-1">
                  <User size={12} /> {next.meeting.instructor}
                </span>
              )}
            </div>
          </div>
        ) : (
          <p className="mt-2 text-[0.8125rem] text-fg-muted">Nothing scheduled in the next week.</p>
        )}
      </div>
      {today.todayMeetings.length > 0 && (
        <ul className="divided border-t border-line">
          {today.todayMeetings.map(({ meeting, course, status }) => (
            <li key={meeting.id} className={cx("flex items-center gap-2.5 px-4 py-1.5 text-[0.75rem]", status === "done" && "opacity-45")}>
              <span className={cx("size-1.5 flex-none rounded-full", status === "in_progress" ? "bg-brand" : status === "done" ? "bg-fg-subtle" : "border border-fg-subtle")} />
              <span className="nums w-[3.9rem] flex-none text-fg-muted">{clockLabel(meeting.startTime)}</span>
              <CourseTag course={course} code={meeting.courseCode} />
              <span className="font-mono text-[0.65rem] text-fg-subtle">{MEETING_KIND_SHORT[meeting.kind]}</span>
              <span className="ml-auto truncate text-fg-subtle">{meeting.location}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function ExamCard({ item, className }: { readonly item: UpcomingExam; readonly className?: string }) {
  const { exam, days, course } = item;
  const soon = days <= 7;
  return (
    <div className={cx("card flex flex-col gap-2 px-3.5 py-3", className)}>
      <div className="flex items-center gap-1.5">
        <CourseTag course={course} code={exam.courseCode} />
        <span className="text-[0.68rem] text-fg-subtle">{exam.examType}</span>
        <span className={cx("chip ml-auto", soon ? "bg-warn-soft text-warn" : "bg-surface-2 text-fg-muted")}>{countdownLabel(days)}</span>
      </div>
      <div>
        <p className="nums text-[0.8125rem] font-semibold">
          {formatDay(exam.date, { weekday: "short", month: "short", day: "numeric" })} · {clockLabel(exam.startTime)}
        </p>
        <p className="nums text-[0.7rem] text-fg-subtle">
          until {clockLabel(exam.endTime)}
          {durationLabel(exam.durationMinutes) ? ` · ${durationLabel(exam.durationMinutes)}` : ""}
        </p>
      </div>
      <div className="mt-auto flex flex-wrap items-center gap-x-2.5 gap-y-1 border-t border-line pt-2 text-[0.72rem]">
        {exam.delivery === "online" ? (
          <span className="chip bg-info-soft text-info">Online</span>
        ) : exam.delivery === "tba" ? (
          <span className="chip bg-surface-2 text-fg-muted">Location TBA</span>
        ) : (
          <span className="inline-flex min-w-0 items-center gap-1 font-medium">
            <MapPin size={12} className="flex-none text-fg-subtle" />
            <span className="truncate">{exam.location ?? "Room TBA"}</span>
          </span>
        )}
        {exam.rows && <span className="nums text-fg-muted">Rows {exam.rows}</span>}
      </div>
    </div>
  );
}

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
    const flaggedDays = new Set(findings.filter((f) => f.kind !== "three_in_24h").map((f) => f.exams[0]?.date));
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
        detail: `${formatDay(date, { weekday: "short", month: "short", day: "numeric" })}: ${sorted.map((e) => `${e.courseCode} ${clockLabel(e.startTime)}`).join(", ")}.`,
      });
    }
    return views.sort((a, b) => a.date.localeCompare(b.date) || (a.severity === b.severity ? 0 : a.severity === "high" ? -1 : 1));
  }, [semester.exams, today]);
}

/** One compact line per conflict; high severity reads red, the rest amber. */
export function ExamConflictList({ conflicts, className }: { readonly conflicts: ReadonlyArray<ExamConflictView>; readonly className?: string }) {
  return (
    <ul className={cx("space-y-1", className)}>
      {conflicts.map((c) => (
        <li key={c.key} className="flex items-start gap-2 text-[0.75rem] leading-snug">
          <span aria-hidden className={cx("mt-[0.4rem] size-1.5 flex-none rounded-full", c.severity === "high" ? "bg-bad" : "bg-warn")} />
          <span className="min-w-0">
            <span className={cx("font-medium", c.severity === "high" ? "text-bad" : "text-warn")}>{c.label}</span>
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
    <div role="alert" className={cx("mb-2.5 flex items-start gap-2.5 rounded-[10px] border px-3.5 py-2.5", high ? "border-bad/30 bg-bad-soft" : "border-warn/25 bg-warn-soft")}>
      <AlertTriangle size={14} className={cx("mt-0.5 flex-none", high ? "text-bad" : "text-warn")} />
      <div className="min-w-0 flex-1">
        <p className="text-[0.78rem] font-semibold text-fg">
          {conflicts.length === 1 ? "Exam conflict to check" : `${conflicts.length} exam conflicts to check`}
        </p>
        <ExamConflictList conflicts={conflicts.slice(0, 3)} className="mt-1" />
      </div>
      <Link to="/calendar" className="flex-none text-[0.75rem] font-medium text-brand-ink hover:underline">
        Review
      </Link>
    </div>
  );
}

// ── Study focus: grade leverage + due flashcards ─────────────────────────────
/** Due FSRS cards, or null when the deck can't be reached (older server, reconnecting). */
function useDueFlashcardCount(): number | null {
  const { transport, status, mode, semester } = useHayzen();
  const [due, setDue] = useState<number | null>(null);
  const connected = mode === "offline" || status.kind === "open";
  const revision = semester?.revision;
  useEffect(() => {
    if (!connected) return;
    let alive = true;
    const load = () =>
      transport.call("flashcards.list", { dueOnly: true }).then(
        (cards) => alive && setDue(cards.length),
        () => alive && setDue(null),
      );
    void load();
    // Reviews happen in the Side View; recount when the student comes back to the window.
    const onFocus = () => void load();
    window.addEventListener("focus", onFocus);
    return () => {
      alive = false;
      window.removeEventListener("focus", onFocus);
    };
  }, [transport, connected, revision]);
  return connected ? due : null;
}

function StudyFocus() {
  const semester = useSemester();
  const now = useNow();
  const { settings } = useHayzen();
  const { openFlashcardsTab } = useStudy();
  const tz = settings?.timezone ?? "America/Toronto";
  const top = useMemo(() => rankStudyRoi(semester, now, tz).slice(0, 3), [semester, now, tz]);
  const due = useDueFlashcardCount();
  const courses = useMemo(() => new Map<string, Course>(semester.courses.map((c) => [c.id, c])), [semester.courses]);

  if (top.length === 0 && !due) return null;
  return (
    <Section title="Study focus" icon={<Target size={13} />} aside={top.length > 0 ? <span>ranked by grade leverage</span> : undefined}>
      <div className="card divided overflow-hidden">
        {due !== null && due > 0 && (
          <div className="flex items-center gap-3 px-3.5 py-2">
            <span className="grid size-7 flex-none place-items-center rounded-md bg-brand-soft text-brand-ink">
              <Layers size={14} />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-[0.8125rem] font-medium">
                <span className="nums">{due}</span> flashcard{due === 1 ? "" : "s"} due
              </p>
              <p className="text-[0.7rem] text-fg-subtle">Spaced repetition · a few minutes keeps them from piling up</p>
            </div>
            <Button size="xs" onClick={() => openFlashcardsTab()}>
              Review now
            </Button>
          </div>
        )}
        {top.map((item, i) => (
          <Link
            key={item.assessmentId}
            to="/courses/$courseId"
            params={{ courseId: item.courseId }}
            className="group flex items-center gap-3 px-3.5 py-2 transition-colors hover:bg-hover"
          >
            <span className="nums w-7 flex-none text-center font-mono text-[0.72rem] font-semibold text-fg-subtle">{i + 1}</span>
            <div className="min-w-0 flex-1">
              <div className="flex min-w-0 items-center gap-1.5">
                <CourseTag course={courses.get(item.courseId)} code={item.courseCode} className="flex-none" />
                <span className="truncate text-[0.8125rem] font-medium group-hover:text-brand-ink">{item.title}</span>
              </div>
              <p className="nums mt-0.5 truncate text-[0.7rem] text-fg-subtle">{item.rationale}</p>
            </div>
            <span className="hidden flex-none sm:inline-flex">
              <UrgencyTag urgency={item.urgency as AssessmentUrgencyStatus} daysUntil={item.daysUntil} />
            </span>
            <ChevronRight size={14} className="flex-none text-fg-subtle opacity-0 transition-opacity group-hover:opacity-100" />
          </Link>
        ))}
      </div>
    </Section>
  );
}

function ExamStrip() {
  const semester = useSemester();
  const now = useNow();
  const { settings } = useHayzen();
  const today = getLocalParts(now, settings?.timezone ?? "America/Toronto").date;
  const exams = useMemo(() => upcomingExams(semester, today), [semester, today]);
  if (exams.length === 0) return null;
  return (
    <Section
      title="Upcoming exams"
      icon={<Timer size={13} />}
      aside={
        <Link to="/calendar" className="font-medium text-brand-ink hover:underline">
          Exam schedule
        </Link>
      }
    >
      <ExamConflictAlert />
      <div className="-mx-1 flex snap-x gap-2.5 overflow-x-auto px-1 pb-1">
        {exams.slice(0, 6).map((e) => (
          <ExamCard key={e.exam.id} item={e} className="w-[15.5rem] flex-none snap-start" />
        ))}
      </div>
    </Section>
  );
}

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
      aria-label={`Open “${assessment.title}” on Brightspace`}
      title="Submit on Brightspace. Hayzen sees it on the next sync."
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
        action: { label: "Undo", run: () => mutate("assessment.update", { id: assessment.id, state: previous }) },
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
        <Link to="/courses/$courseId" params={{ courseId: a.courseId }} className="block truncate text-[0.8125rem] font-medium hover:text-brand-ink">
          {a.title}
        </Link>
        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[0.7rem] text-fg-subtle">
          <CourseTag course={course} />
          <span className="nums">{dueLabel(a.due, now, a.due?.tz)}</span>
          {avail && (
            <span className={cx("nums", avail.kind === "late_open" ? "font-medium text-warn" : "text-fg-muted")}>
              · {avail.label}
            </span>
          )}
          {a.weight !== null && <span className="nums">· {pct(a.weight)}</span>}
        </div>
      </div>
      {a.sourceIds[0] && <SourceChip sourceId={a.sourceIds[0]} label="Source" className="hidden sm:inline-flex" />}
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
  readonly courses: ReadonlyArray<{ readonly id: string; readonly course: Course | undefined; readonly count: number }>;
  readonly value: string | null;
  readonly onChange: (id: string | null) => void;
  readonly total: number;
  readonly className?: string;
}) {
  return (
    <div role="group" aria-label="Filter by course" className={cx("flex flex-wrap items-center gap-1", className)}>
      <button
        type="button"
        aria-pressed={value === null}
        onClick={() => onChange(null)}
        className={cx("chip cursor-pointer transition-colors", value === null ? "bg-surface-3 text-fg" : "bg-transparent text-fg-subtle hover:text-fg")}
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
function GroupToggle({ open, onToggle, label, count }: { readonly open: boolean; readonly onToggle: () => void; readonly label: string; readonly count: number }) {
  return (
    <li>
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className="flex w-full cursor-pointer items-center gap-1.5 bg-surface-2/60 px-3.5 py-1.5 text-left text-[0.72rem] font-medium text-fg-muted transition-colors hover:bg-hover hover:text-fg"
      >
        <ChevronRight size={12} className={cx("flex-none transition-transform", open && "rotate-90")} />
        {label}
        <span className="nums text-fg-subtle">({count})</span>
      </button>
    </li>
  );
}

/** Overdue work first under its own label, then the next three days; one plain list when only one kind exists. */
function DueSoon({ items }: { readonly items: ReadonlyArray<RankedAssessment> }) {
  const overdue = items.filter((i) => i.status === "overdue");
  const soon = items.filter((i) => i.status !== "overdue");
  const split = overdue.length > 0 && soon.length > 0;
  return (
    <ul className="card divided overflow-hidden">
      {split && <li className="eyebrow bg-bad-soft/50 px-3.5 py-1.5 text-[0.6rem] !text-bad">Overdue</li>}
      {overdue.map((item) => (
        <DeadlineRow key={item.assessment.id} item={item} />
      ))}
      {split && <li className="eyebrow bg-surface-2/60 px-3.5 py-1.5 text-[0.6rem]">Next 3 days</li>}
      {soon.map((item) => (
        <DeadlineRow key={item.assessment.id} item={item} />
      ))}
    </ul>
  );
}

function ComingUp({ items }: { readonly items: ReadonlyArray<RankedAssessment> }) {
  const [course, setCourse] = useState<string | null>(null);
  const [laterPref, setLaterPref] = useState<boolean | null>(null);

  const courseOptions = useMemo(() => {
    const m = new Map<string, { id: string; course: Course | undefined; count: number }>();
    for (const i of items) {
      const id = i.assessment.courseId;
      const prev = m.get(id);
      m.set(id, { id, course: i.course, count: (prev?.count ?? 0) + 1 });
    }
    return [...m.values()];
  }, [items]);

  const showPills = courseOptions.length >= 2 && items.length > 4;
  const activeCourse = showPills && course !== null && courseOptions.some((c) => c.id === course) ? course : null;
  const shown = activeCourse ? items.filter((i) => i.assessment.courseId === activeCourse) : items;
  const split = shown.length > 5;
  const thisWeek = split ? shown.filter((i) => i.status === "overdue" || i.status === "due_today" || (i.daysUntil !== null && i.daysUntil <= 7)) : shown;
  const later = split ? shown.filter((i) => !thisWeek.includes(i)) : [];
  // Never hide everything: Later only starts collapsed when This week has something to show.
  const laterOpen = laterPref ?? !(thisWeek.length > 0 && later.length > 4);

  return (
    <>
      {showPills && <CoursePills courses={courseOptions} value={activeCourse} onChange={setCourse} total={items.length} className="mb-2" />}
      <ul className="card divided overflow-hidden">
        {split && thisWeek.length > 0 && <li className="eyebrow bg-surface-2/60 px-3.5 py-1.5 text-[0.6rem]">This week</li>}
        {thisWeek.map((item) => (
          <DeadlineRow key={item.assessment.id} item={item} />
        ))}
        {later.length > 0 && (
          <>
            <GroupToggle open={laterOpen} onToggle={() => setLaterPref(!laterOpen)} label="Later" count={later.length} />
            {laterOpen && later.map((item) => <DeadlineRow key={item.assessment.id} item={item} />)}
          </>
        )}
      </ul>
    </>
  );
}

function Tasks() {
  const semester = useSemester();
  const { mutate, settings } = useHayzen();
  const { setAddDialog } = useUi();
  const now = useNow();
  const today = getLocalParts(now, settings?.timezone ?? "America/Toronto").date;
  const [title, setTitle] = useState("");
  const [error, setError] = useState<string | null>(null);
  const courses = new Map(semester.courses.map((c) => [c.id, c]));
  const [showDone, setShowDone] = useState(false);
  // Dated tasks first by due time, then undated in the order they were added.
  const open = semester.tasks
    .filter((t) => !t.done)
    .sort((a, b) => (a.due ? dueSortKeyMs(a.due) : Infinity) - (b.due ? dueSortKeyMs(b.due) : Infinity) || Date.parse(a.createdAt) - Date.parse(b.createdAt));
  const completed = semester.tasks
    .filter((t) => t.done)
    .sort((a, b) => (b.completedAt ? Date.parse(b.completedAt) : 0) - (a.completedAt ? Date.parse(a.completedAt) : 0));

  const act = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  const add = (e: FormEvent) => {
    e.preventDefault();
    const t = title.trim();
    if (!t) return;
    setTitle("");
    void act(() => mutate("task.create", { title: t }));
  };

  const remove = (task: Task) =>
    void act(async () => {
      await mutate("task.delete", { id: task.id });
      toast({
        message: `Deleted “${task.title}”`,
        action: {
          label: "Undo",
          run: () =>
            mutate("task.create", {
              title: task.title,
              ...(task.courseId ? { courseId: task.courseId } : {}),
              ...(task.assessmentId ? { assessmentId: task.assessmentId } : {}),
              ...(task.due ? { due: task.due } : {}),
            }),
        },
      });
    });

  const row = (task: Task, extra?: ReactNode) => {
    const { id, done, title: label } = task;
    return (
      <li key={id} className="group flex items-center gap-2.5 px-3.5 py-1.5">
        <input
          type="checkbox"
          className="check"
          checked={done}
          aria-label={done ? `Mark "${label}" not done` : `Mark "${label}" done`}
          onChange={() => void act(() => mutate("task.toggle", { id, done: !done }))}
        />
        <button
          type="button"
          onClick={() => setAddDialog({ kind: "task", taskId: id })}
          title="Edit task"
          className={cx("min-w-0 flex-1 cursor-pointer truncate text-left text-[0.8125rem] hover:text-brand-ink", done && "text-fg-subtle line-through")}
        >
          {label}
        </button>
        {extra}
        <button
          type="button"
          className="btn btn-ghost btn-icon size-6 opacity-0 transition-opacity hover:!text-bad focus:opacity-100 group-hover:opacity-100"
          aria-label={`Delete "${label}"`}
          onClick={() => remove(task)}
        >
          <Trash2 size={13} />
        </button>
      </li>
    );
  };

  return (
    <Section title="Tasks" icon={<ListChecks size={13} />} aside={open.length > 0 ? <span className="nums">{open.length} open</span> : undefined}>
      <div className="card overflow-hidden">
        {open.length > 0 && (
          <ul className="divided border-b border-line">
            {open.map((t) => {
              // A date-only task is overdue from the next day; a timed one from its time.
              const overdue = t.due ? (t.due.dateOnly || !t.due.instant ? dueCalendarDate(t.due) < today : dueSortKeyMs(t.due) < now.getTime()) : false;
              return row(
                t,
                <span className="flex flex-none items-center gap-2 text-[0.7rem] text-fg-subtle">
                  {t.courseId && <CourseTag course={courses.get(t.courseId)} />}
                  {t.due && <span className={cx("nums", overdue && "font-medium text-bad")}>{overdue ? "Overdue · " : ""}{dueLabel(t.due, now, t.due.tz)}</span>}
                </span>,
              );
            })}
          </ul>
        )}
        <form onSubmit={add} className="flex items-center gap-2 px-3.5">
          <Plus size={14} className="flex-none text-fg-subtle" />
          <input
            className="h-9 min-w-0 flex-1 bg-transparent text-[0.8125rem] outline-none placeholder:text-fg-subtle focus-visible:outline-none"
            placeholder="Add a task and press Enter"
            value={title}
            maxLength={240}
            onChange={(e) => setTitle(e.target.value)}
            aria-label="New task"
          />
        </form>
        {completed.length > 0 && (
          <ul className="divided border-t border-line">
            <GroupToggle open={showDone} onToggle={() => setShowDone(!showDone)} label="Completed" count={completed.length} />
            {showDone && completed.map((t) => row(t))}
          </ul>
        )}
      </div>
      <InlineError message={error} />
    </Section>
  );
}

/**
 * Courses where Brightspace has feedback the student hasn't opened yet (counted at the last sync).
 * Each row goes to the course page, where the feedback sits under its assessment.
 */
function NewFeedback() {
  const semester = useSemester();
  const courses = semester.courses
    .filter((c) => (c.lmsUpdates?.unreadFeedback ?? 0) > 0)
    .sort((a, b) => (b.lmsUpdates?.unreadFeedback ?? 0) - (a.lmsUpdates?.unreadFeedback ?? 0));
  if (courses.length === 0) return null;
  return (
    <Section title="New feedback" icon={<MessageSquareText size={13} />}>
      <ul className="card divided overflow-hidden">
        {courses.map((c) => {
          const n = c.lmsUpdates?.unreadFeedback ?? 0;
          return (
            <li key={c.id}>
              <Link to="/courses/$courseId" params={{ courseId: c.id }} className="group flex items-center gap-2.5 px-3.5 py-2 text-[0.78rem] transition-colors hover:bg-hover">
                <CourseTag course={c} className="flex-none" />
                <span className="min-w-0 flex-1 truncate text-fg-muted group-hover:text-fg">{c.name}</span>
                <span className="nums flex-none font-medium text-brand-ink">{n} unread</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </Section>
  );
}

/** Recent Brightspace course announcements from the last 7 days; hidden when quiet. */
function RecentAnnouncements() {
  const semester = useSemester();
  const now = useNow();
  const { openEvidence } = useUi();
  const [expanded, setExpanded] = useState(false);
  const recent = useMemo(() => selectRecentAnnouncements(semester.announcements ?? [], now, 7), [semester.announcements, now]);
  const courses = useMemo(() => new Map(semester.courses.map((c) => [c.id, c])), [semester.courses]);
  if (recent.length === 0) return null;
  const shown = expanded ? recent : recent.slice(0, 3);

  return (
    <Section title="Recent announcements" icon={<Megaphone size={13} />} aside={<span className="nums">last 7 days</span>}>
      <ul className="card divided overflow-hidden">
        {shown.map((ann) => {
          const course = courses.get(ann.courseId);
          const content = (
            <>
              <div className="flex items-center gap-2">
                <CourseTag course={course} className="flex-none" />
                <span className="nums ml-auto flex-none text-[0.68rem] text-fg-subtle">{relativeTime(ann.postedAt, now)}</span>
              </div>
              <p className="mt-1 truncate text-[0.8rem] font-medium text-fg group-hover:text-brand-ink">{ann.title}</p>
              {ann.body && (
                <p className="mt-0.5 line-clamp-2 text-[0.72rem] leading-snug text-fg-muted">{ann.body}</p>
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
                  {content}
                </button>
              ) : (
                <Link
                  to="/courses/$courseId"
                  params={{ courseId: ann.courseId }}
                  className="group block px-3.5 py-2.5 transition-colors hover:bg-hover"
                >
                  {content}
                </Link>
              )}
            </li>
          );
        })}
        {recent.length > 3 && (
          <li>
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              className="w-full cursor-pointer px-3.5 py-1.5 text-left text-[0.72rem] text-fg-subtle transition-colors hover:bg-hover hover:text-fg"
            >
              {expanded ? "Show fewer" : `+${recent.length - 3} more this week`}
            </button>
          </li>
        )}
      </ul>
    </Section>
  );
}

function PendingChanges() {
  const semester = useSemester();
  const pending = semester.changes.filter((c) => c.status === "pending");
  const courses = new Map(semester.courses.map((c) => [c.id, c]));
  if (pending.length === 0) return null;
  return (
    <Section
      title="Waiting for your approval"
      icon={<Inbox size={13} />}
      aside={
        <Link to="/inbox" search={{}} className="font-medium text-brand-ink hover:underline">
          Inbox ({pending.length})
        </Link>
      }
    >
      <ul className="space-y-2">
        {pending.slice(0, 3).map((c) => (
          <li key={c.id}>
            <Link to="/inbox" search={{ change: c.id }} className="card block space-y-2 px-3 py-2.5 transition-colors hover:border-line-strong">
              <div className="flex items-center gap-2">
                <CourseTag course={c.courseId ? courses.get(c.courseId) : undefined} />
                <span className="truncate text-[0.78rem] font-medium">{c.entityTitle}</span>
              </div>
              <DiffBlock change={c} compact />
            </Link>
          </li>
        ))}
      </ul>
      {pending.length > 3 && <p className="mt-2 text-[0.75rem] text-fg-subtle">and {pending.length - 3} more in Inbox</p>}
    </Section>
  );
}

export default function TodayPage() {
  const semester = useSemester();
  const now = useNow();
  const { settings, mode } = useHayzen();
  const { setConnectOpen, setAddDialog } = useUi();
  const tz = settings?.timezone ?? "America/Toronto";
  const snap = useMemo(() => selectToday(semester, now, tz), [semester, now, tz]);
  const local = getLocalParts(now, tz);
  // The whole runway: ComingUp splits it into This week / Later so a long semester stays calm.
  const upcoming = snap.upcomingAssessments.filter((a) => a.urgency === "upcoming");
  const undated = snap.upcomingAssessments.filter((a) => a.urgency === "no_date");
  const isEmpty = semester.courses.length === 0 && semester.meetings.length === 0 && (semester.exams ?? []).length === 0;

  return (
    <div className="enter">
      <PageHeader
        title="Today"
        note={<span className="nums">{formatDay(local.date, { weekday: "long", month: "long", day: "numeric" })}</span>}
        actions={
          <>
            <Button size="sm" variant="outline" onClick={() => setAddDialog("task")}>
              <Plus /> Task
            </Button>
            <Link to="/" search={{ q: "What should I focus on today?", send: true }} className={buttonVariants({ size: "sm" })}>
              <Sparkles /> Plan my day
            </Link>
          </>
        }
      />

      {isEmpty ? (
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
      ) : (
        <div className="grid gap-x-8 xl:grid-cols-[minmax(0,1fr)_340px]">
          <div className="min-w-0">
            <StudyFocus />
            <ExamStrip />
            <Section title="Due soon" icon={<Clock size={13} />} aside={<span className="nums">next 3 days</span>}>
              {snap.urgentAssessments.length > 0 ? (
                <DueSoon items={snap.urgentAssessments} />
              ) : (
                <EmptyNote>Nothing due in the next three days.</EmptyNote>
              )}
            </Section>
            <Tasks />
            {upcoming.length > 0 && (
              <Section
                title="Coming up"
                icon={<CalendarClock size={13} />}
                aside={
                  <Link to="/calendar" className="font-medium text-brand-ink hover:underline">
                    Schedule
                  </Link>
                }
              >
                <ComingUp items={upcoming} />
              </Section>
            )}
            {undated.length > 0 && (
              <p className="text-[0.75rem] text-fg-subtle">
                <span className="nums">{undated.length}</span> assessment{undated.length === 1 ? " has" : "s have"} no due date yet — see each course.
              </p>
            )}
            {snap.missedAssessments.length > 0 && (
              <p className="mt-1 text-[0.75rem] text-fg-subtle">
                <span className="nums">{snap.missedAssessments.length}</span> past missed assessment{snap.missedAssessments.length === 1 ? "" : "s"} — see each course.
              </p>
            )}
          </div>
          <div className="min-w-0">
            <div className="mb-7">
              <NextClassCard />
            </div>
            <NewFeedback />
            <RecentAnnouncements />
            <PendingChanges />
          </div>
        </div>
      )}
    </div>
  );
}
