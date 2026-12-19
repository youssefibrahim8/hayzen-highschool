import type { Course, IsoDate } from "@hayzen/contracts";
import {
  addCalendarDays,
  classifyUrgency,
  computeWorkloadHeatmap,
  getLocalParts,
  type WorkloadWeekBucket,
} from "@hayzen/core";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { CalendarDays, CalendarPlus, ChevronLeft, ChevronRight, MapPin, Timer } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import {
  CourseTag,
  EmptyNote,
  HandInTag,
  PageHeader,
  Section,
  SourceChip,
  UrgencyTag,
} from "~/components/bits";
import { Button } from "~/components/ui/button";
import {
  countdownLabel,
  cx,
  daysBetween,
  durationLabel,
  formatDay,
  MEETING_KIND_SHORT,
  WEEK_ORDER,
  weekdayOf,
  clockLabel,
  dueLabel,
} from "~/lib/format";
import { useCalendarExport } from "~/lib/calendarExport";
import { monthStart } from "~/lib/month";
import { workloadNote } from "~/lib/workload";
import { examCourse } from "~/lib/schedule";
import { useHayzen, useNow, useSemester } from "~/state/store";
import {
  agendaEntries,
  hasWeekendItems,
  isDone,
  MonthGrid,
  planDays,
  Timetable,
} from "~/components/CalendarGrids";
import { ExamConflictList, SubmitButton, useUpcomingExamConflicts } from "./today";

// ── Agenda ───────────────────────────────────────────────────────────────────
function Agenda({
  start,
  today,
  courses,
}: {
  readonly start: IsoDate;
  readonly today: IsoDate;
  readonly courses: ReadonlyMap<string, Course>;
}) {
  const semester = useSemester();
  const plan = useMemo(() => planDays(semester, start, 14), [semester, start]);
  const now = useNow();
  const { settings } = useHayzen();
  const tz = settings?.timezone ?? "America/Toronto";
  const busy = plan.filter((d) => d.meetings.length > 0 || d.due.length > 0 || d.exams.length > 0);
  if (busy.length === 0) return <EmptyNote>Nothing scheduled in these two weeks.</EmptyNote>;
  return (
    <ol className="space-y-4">
      {busy.map((day) => (
        <li key={day.date} className="grid gap-x-5 gap-y-1.5 sm:grid-cols-[7.5rem_minmax(0,1fr)]">
          <div className="sm:pt-2">
            <div
              className={cx(
                "text-[0.8125rem] font-semibold",
                day.date === today && "text-brand-ink",
              )}
            >
              {day.date === today ? "Today" : formatDay(day.date, { weekday: "long" })}
            </div>
            <div className="nums text-[0.7rem] text-fg-subtle">
              {formatDay(day.date, { month: "short", day: "numeric" })}
            </div>
          </div>
          <ul className="card divided overflow-hidden">
            {agendaEntries(day, tz).map((entry) => {
              if (entry.kind === "exam") {
                const e = entry.exam;
                const course = examCourse(semester, e);
                const label = (
                  <>
                    {e.examType}
                    {e.deferral?.status === "submitted" && " (tentative)"} exam{" "}
                    <span className="text-fg-subtle">
                      · {e.delivery === "online" ? "Online" : (e.location ?? "Room TBA")}
                      {e.rows ? ` · Rows ${e.rows}` : ""}
                    </span>
                  </>
                );
                return (
                  <li key={e.id} className="flex items-center gap-3 bg-warn-soft/60 px-3.5 py-2">
                    <span className="nums w-[4.4rem] flex-none text-[0.75rem] font-semibold text-warn">
                      {e.deferral?.timeTba ? "TBA" : clockLabel(e.startTime)}
                    </span>
                    {course ? (
                      <Link
                        to="/courses/$courseId"
                        params={{ courseId: course.id }}
                        className="min-w-0 flex-1 truncate text-[0.8125rem] font-medium hover:text-brand-ink"
                      >
                        {label}
                      </Link>
                    ) : (
                      <span className="min-w-0 flex-1 truncate text-[0.8125rem] font-medium">
                        {label}
                      </span>
                    )}
                    <CourseTag course={course} code={e.courseCode} />
                  </li>
                );
              }
              if (entry.kind === "due") {
                const a = entry.assessment;
                const u = classifyUrgency(a, now, tz);
                return (
                  <li
                    key={a.id}
                    className={cx(
                      "group flex items-center gap-3 px-3.5 py-2",
                      (isDone(a) || u.missed || a.state === "missed") && "opacity-55",
                    )}
                  >
                    <span className="nums w-[4.4rem] flex-none text-[0.75rem] font-medium">
                      {a.due && !a.due.dateOnly
                        ? dueLabel(a.due, now, a.due.tz).split(" · ")[1]
                        : "Due"}
                    </span>
                    <Link
                      to="/courses/$courseId"
                      params={{ courseId: a.courseId }}
                      className="min-w-0 flex-1 truncate text-[0.8125rem] font-medium hover:text-brand-ink"
                    >
                      {a.title}
                    </Link>
                    <CourseTag course={courses.get(a.courseId)} />
                    {isDone(a) ? (
                      <HandInTag assessment={a} />
                    ) : (
                      <UrgencyTag urgency={u.status} daysUntil={u.daysUntil} />
                    )}
                    {!isDone(a) && !u.missed && a.state !== "missed" && a.submittable !== false && (
                      <SubmitButton assessment={a} />
                    )}
                  </li>
                );
              }
              const m = entry.meeting;
              const course = courses.get(m.courseId);
              const meetingLabel = (
                <>
                  <span className="font-mono text-[0.68rem]">{MEETING_KIND_SHORT[m.kind]}</span>
                  {m.location && <span className="text-fg-subtle"> · {m.location}</span>}
                </>
              );
              return (
                <li key={m.id} className="flex items-center gap-3 px-3.5 py-2 text-[0.8125rem]">
                  <span className="nums w-[4.4rem] flex-none text-[0.75rem] text-fg-subtle">
                    {clockLabel(m.startTime)}
                  </span>
                  {course ? (
                    <Link
                      to="/courses/$courseId"
                      params={{ courseId: course.id }}
                      className="min-w-0 flex-1 truncate text-fg-muted hover:text-brand-ink"
                    >
                      {meetingLabel}
                    </Link>
                  ) : (
                    <span className="min-w-0 flex-1 truncate text-fg-muted">{meetingLabel}</span>
                  )}
                  <CourseTag course={course} code={m.courseCode} />
                </li>
              );
            })}
          </ul>
        </li>
      ))}
    </ol>
  );
}

// ── Upcoming crunch & exam conflicts ─────────────────────────────────────────
const LEVEL_STYLE: Readonly<
  Record<
    WorkloadWeekBucket["level"],
    { readonly label: string; readonly chip: string; readonly bar: string }
  >
> = {
  light: { label: "Light", chip: "bg-surface-2 text-fg-subtle", bar: "bg-line-strong" },
  moderate: { label: "Moderate", chip: "bg-info-soft text-info", bar: "bg-info" },
  heavy: { label: "Heavy", chip: "bg-warn-soft text-warn", bar: "bg-warn" },
  crunch: { label: "Crunch", chip: "bg-bad-soft text-bad", bar: "bg-bad" },
};

/** The coming weeks in one sentence, plus any exam conflicts. Nothing when every week is light. */
function WorkloadLine() {
  const semester = useSemester();
  const now = useNow();
  const { settings } = useHayzen();
  const tz = settings?.timezone ?? "America/Toronto";
  const weeks = useMemo(() => computeWorkloadHeatmap(semester, now, tz, 4), [semester, now, tz]);
  const conflicts = useUpcomingExamConflicts();
  const note = workloadNote(
    weeks,
    (a, b) =>
      `${formatDay(a, { month: "short", day: "numeric" })} – ${formatDay(b, { month: "short", day: "numeric" })}`,
  );
  if (!note && conflicts.length === 0) return null;
  const style = note ? LEVEL_STYLE[note.level] : null;
  return (
    <div className="mb-6 space-y-2">
      {note && style && (
        <p className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-[0.875rem]">
          <span className={cx("chip flex-none self-center", style.chip)}>{style.label}</span>
          <span>{note.now}</span>
          {note.later && <span className="text-fg-muted">{note.later}</span>}
        </p>
      )}
      {conflicts.length > 0 && <ExamConflictList conflicts={conflicts} />}
    </div>
  );
}

// ── Official exam schedule ───────────────────────────────────────────────────
function ExamSchedule({ today }: { readonly today: IsoDate }) {
  const semester = useSemester();
  const exams = useMemo(
    () =>
      [...(semester.exams ?? [])].sort(
        (a, b) => a.date.localeCompare(b.date) || a.startTime.localeCompare(b.startTime),
      ),
    [semester.exams],
  );
  return (
    <Section
      title={
        exams.some((e) => e.deferral)
          ? "Exam schedule including local changes"
          : "Official exam schedule"
      }
      icon={<Timer size={13} />}
      aside={
        exams.length > 0 ? (
          <span className="nums">
            {exams.length} exam{exams.length === 1 ? "" : "s"}
          </span>
        ) : undefined
      }
    >
      {exams.length === 0 ? (
        <EmptyNote>
          Your official exam schedule appears here once it's published in your SIS and synced.
        </EmptyNote>
      ) : (
        <div className="card overflow-x-auto">
          <table className="w-full min-w-[760px] border-collapse text-[0.78rem]">
            <thead>
              <tr className="border-b border-line text-left">
                {["Course", "Date", "Time", "Duration", "Location", "Rows", "Mode", ""].map((h) => (
                  <th
                    key={h}
                    className="eyebrow whitespace-nowrap px-3 py-2 text-[0.6rem] font-semibold first:pl-4"
                  >
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {exams.map((e) => {
                const days = daysBetween(today, e.date);
                const past = days < 0;
                const course = examCourse(semester, e);
                return (
                  <tr
                    key={e.id}
                    className={cx(
                      "border-b border-line last:border-b-0 hover:bg-hover",
                      past && "opacity-45",
                    )}
                  >
                    <td className="py-2 pl-4 pr-3">
                      <div className="flex items-center gap-2">
                        <CourseTag course={course} code={e.courseCode} />
                        <span className="text-[0.68rem] text-fg-subtle">
                          {e.examType}
                          {e.deferral?.status === "submitted" && " (tentative)"}
                          {e.section ? ` · ${e.section}` : ""}
                          {e.alternate ? " · Alternate" : ""}
                        </span>
                      </div>
                      <div className="mt-0.5 max-w-[16rem] truncate text-[0.72rem] text-fg-muted">
                        {e.title}
                      </div>
                    </td>
                    <td className="nums whitespace-nowrap px-3 py-2 font-medium">
                      {formatDay(e.date, { weekday: "short", month: "short", day: "numeric" })}
                    </td>
                    <td className="nums whitespace-nowrap px-3 py-2 text-fg-muted">
                      {e.deferral?.timeTba
                        ? "TBA"
                        : clockLabel(e.startTime) + "–" + clockLabel(e.endTime)}
                    </td>
                    <td className="nums whitespace-nowrap px-3 py-2 text-fg-muted">
                      {durationLabel(e.durationMinutes) ?? "—"}
                    </td>
                    <td className="px-3 py-2">
                      {e.location ? (
                        <span className="inline-flex items-center gap-1 font-medium">
                          <MapPin size={11} className="text-fg-subtle" /> {e.location}
                        </span>
                      ) : (
                        <span className="text-fg-subtle">TBA</span>
                      )}
                    </td>
                    <td className="nums whitespace-nowrap px-3 py-2 font-mono text-fg-muted">
                      {e.rows ?? "—"}
                    </td>
                    <td className="px-3 py-2">
                      {e.delivery === "online" ? (
                        <span className="chip bg-info-soft text-info">Online</span>
                      ) : e.delivery === "tba" ? (
                        <span className="chip bg-surface-2 text-fg-muted">TBA</span>
                      ) : (
                        <span className="chip bg-surface-2 text-fg-muted">In person</span>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-right">
                      <div className="flex items-center justify-end gap-1.5">
                        {e.sourceIds[0] && <SourceChip sourceId={e.sourceIds[0]} label="Source" />}
                        {!past && (
                          <span
                            className={cx(
                              "chip",
                              days <= 7 ? "bg-warn-soft text-warn" : "bg-surface-2 text-fg-muted",
                            )}
                          >
                            {countdownLabel(days)}
                          </span>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Section>
  );
}

export type CalendarView = "week" | "month" | "agenda";

const CALENDAR_VIEWS: ReadonlyArray<readonly [CalendarView, string]> = [
  ["week", "Week"],
  ["month", "Month"],
  ["agenda", "Agenda"],
];

/** WAI-ARIA tablist arrow/Home/End navigation for the Week / Month / Agenda switch. */
export function nextCalendarTabView(current: CalendarView, key: string): CalendarView | null {
  const index = CALENDAR_VIEWS.findIndex(([v]) => v === current);
  if (index === -1) return null;
  if (key === "ArrowRight") return CALENDAR_VIEWS[(index + 1) % CALENDAR_VIEWS.length]![0];
  if (key === "ArrowLeft")
    return CALENDAR_VIEWS[(index - 1 + CALENDAR_VIEWS.length) % CALENDAR_VIEWS.length]![0];
  if (key === "Home") return CALENDAR_VIEWS[0]![0];
  if (key === "End") return CALENDAR_VIEWS[CALENDAR_VIEWS.length - 1]![0];
  return null;
}

const OFFSET_STORAGE_PREFIX = "hayzen.calendar.offset.";
const MAX_STORED_OFFSET = 520;

export function readCalendarOffset(
  view: CalendarView,
  storage: Pick<Storage, "getItem"> | undefined = typeof sessionStorage === "undefined"
    ? undefined
    : sessionStorage,
): number {
  if (!storage) return 0;
  try {
    const raw = storage.getItem(`${OFFSET_STORAGE_PREFIX}${view}`);
    if (raw === null) return 0;
    const n = Number(raw);
    return Number.isInteger(n) && Math.abs(n) <= MAX_STORED_OFFSET ? n : 0;
  } catch {
    return 0;
  }
}

export function writeCalendarOffset(
  view: CalendarView,
  offset: number,
  storage: Pick<Storage, "setItem" | "removeItem"> | undefined = typeof sessionStorage ===
  "undefined"
    ? undefined
    : sessionStorage,
): void {
  if (!storage) return;
  try {
    const key = `${OFFSET_STORAGE_PREFIX}${view}`;
    if (offset === 0) storage.removeItem(key);
    else storage.setItem(key, String(offset));
  } catch {
    // Private mode or full storage; navigation still works in memory.
  }
}

export default function CalendarPage() {
  const semester = useSemester();
  const now = useNow();
  const { settings } = useHayzen();
  const search = useSearch({ from: "/calendar" });
  const navigate = useNavigate({ from: "/calendar" });
  const view: CalendarView = search.view ?? "week";
  const today = getLocalParts(now, settings?.timezone ?? "America/Toronto").date;
  const monday = addCalendarDays(today, -WEEK_ORDER.indexOf(weekdayOf(today)));
  const [offsets, setOffsets] = useState<Record<CalendarView, number>>(() => ({
    week: readCalendarOffset("week"),
    month: readCalendarOffset("month"),
    agenda: readCalendarOffset("agenda"),
  }));
  const offset = offsets[view];
  const updateOffset = (targetView: CalendarView, next: number | ((prev: number) => number)) => {
    setOffsets((prev) => {
      const value = typeof next === "function" ? next(prev[targetView]) : next;
      writeCalendarOffset(targetView, value);
      return prev[targetView] === value ? prev : { ...prev, [targetView]: value };
    });
  };
  const first = monthStart(today, offset);
  const start =
    view === "week"
      ? addCalendarDays(monday, offset * 7)
      : view === "month"
        ? first
        : addCalendarDays(today, offset * 14);
  const weekPlan = useMemo(() => planDays(semester, start, 7), [semester, start]);
  const end =
    view === "week"
      ? addCalendarDays(start, hasWeekendItems(weekPlan) ? 6 : 4)
      : view === "month"
        ? addCalendarDays(monthStart(first, 1), -1)
        : addCalendarDays(start, 13);
  const courses = useMemo(
    () => new Map<string, Course>(semester.courses.map((c) => [c.id, c])),
    [semester.courses],
  );
  const { exportCalendar, exporting } = useCalendarExport();
  const tabRefs = useRef<Partial<Record<CalendarView, HTMLButtonElement | null>>>({});

  const setView = (v: CalendarView) => {
    updateOffset(v, 0);
    void navigate({ search: { view: v } });
  };
  const pickWeek = (date: IsoDate) => {
    updateOffset("week", Math.floor(daysBetween(monday, date) / 7));
    void navigate({ search: { view: "week" } });
  };

  return (
    <div className="enter">
      <PageHeader
        title="Calendar"
        note={
          <span className="nums">
            {view === "month"
              ? formatDay(first, { month: "long", year: "numeric" })
              : `${formatDay(start, { month: "short", day: "numeric" })} – ${formatDay(end, { month: "short", day: "numeric", year: "numeric" })}`}
          </span>
        }
        actions={
          <>
            <div
              role="tablist"
              aria-label="Schedule view"
              className="flex rounded-md border border-line bg-surface p-0.5"
            >
              {CALENDAR_VIEWS.map(([v, label]) => (
                <button
                  key={v}
                  ref={(el) => {
                    tabRefs.current[v] = el;
                  }}
                  role="tab"
                  type="button"
                  aria-selected={view === v}
                  tabIndex={view === v ? 0 : -1}
                  onClick={() => setView(v)}
                  onKeyDown={(e) => {
                    const next = nextCalendarTabView(v, e.key);
                    if (!next) return;
                    e.preventDefault();
                    setView(next);
                    tabRefs.current[next]?.focus();
                  }}
                  className={cx(
                    "rounded px-2.5 py-1 text-[0.75rem] font-medium transition-colors",
                    view === v ? "bg-surface-3 text-fg" : "text-fg-subtle hover:text-fg",
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="flex items-center rounded-lg border border-border bg-card p-0.5">
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label="Earlier"
                onClick={() => updateOffset(view, (o) => o - 1)}
              >
                <ChevronLeft />
              </Button>
              <Button
                size="xs"
                variant="ghost"
                disabled={offset === 0}
                onClick={() => updateOffset(view, 0)}
              >
                <CalendarDays />{" "}
                {view === "week" ? "This week" : view === "month" ? "This month" : "Today"}
              </Button>
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label="Later"
                onClick={() => updateOffset(view, (o) => o + 1)}
              >
                <ChevronRight />
              </Button>
            </div>
            {exportCalendar && (
              <Button
                size="sm"
                variant="outline"
                disabled={exporting}
                onClick={exportCalendar}
                title="Classes, exams and open deadlines as an RFC 5545 .ics file for Google, Apple or Outlook Calendar"
              >
                <CalendarPlus /> {exporting ? "Exporting…" : "Add to calendar"}
              </Button>
            )}
          </>
        }
      />
      <WorkloadLine />
      <Section
        title={
          view === "week"
            ? "Weekly timetable"
            : view === "month"
              ? "Deadlines and exams"
              : "Two weeks"
        }
      >
        {view === "week" ? (
          <Timetable
            semester={semester}
            now={now}
            tz={settings?.timezone ?? "America/Toronto"}
            start={start}
            today={today}
            courses={courses}
            onOpenCourse={(courseId) =>
              void navigate({ to: "/courses/$courseId", params: { courseId } })
            }
          />
        ) : view === "month" ? (
          <MonthGrid
            semester={semester}
            first={first}
            today={today}
            courses={courses}
            onPickWeek={pickWeek}
            onOpenCourse={(courseId) =>
              void navigate({ to: "/courses/$courseId", params: { courseId } })
            }
          />
        ) : (
          <Agenda start={start} today={today} courses={courses} />
        )}
      </Section>
      <ExamSchedule today={today} />
    </div>
  );
}
