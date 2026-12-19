import type {
  Assessment,
  ClassMeeting,
  Course,
  CourseId,
  ExamEvent,
  IsoDate,
  SemesterView,
} from "@hayzen/contracts";
import {
  addCalendarDays,
  classifyUrgency,
  clockToMinutes,
  dueCalendarDate,
  dueSortKeyMs,
  getLocalParts,
} from "@hayzen/core";
import { useMemo, type CSSProperties, type ReactNode } from "react";
import {
  COURSE_COLOR,
  cx,
  MEETING_KIND_SHORT,
  meetingOccursOn,
  WEEK_ORDER,
  weekdayOf,
  clockLabel,
  dueLabel,
  submittedLabel,
} from "~/lib/format";
import { monthWeeks } from "~/lib/month";
import { examCourse } from "~/lib/schedule";

export interface DayPlan {
  readonly date: IsoDate;
  readonly meetings: ReadonlyArray<ClassMeeting>;
  readonly due: ReadonlyArray<Assessment>;
  readonly exams: ReadonlyArray<ExamEvent>;
}

export type AgendaEntry =
  | { readonly kind: "exam"; readonly exam: ExamEvent; readonly sortMin: number }
  | { readonly kind: "due"; readonly assessment: Assessment; readonly sortMin: number }
  | { readonly kind: "meeting"; readonly meeting: ClassMeeting; readonly sortMin: number };

const AGENDA_KIND_ORDER: Readonly<Record<AgendaEntry["kind"], number>> = {
  exam: 0,
  due: 1,
  meeting: 2,
};

/** Merge a day's exams, deadlines, and class meetings into one chronological list. */
export function agendaEntries(day: DayPlan, tz: string): AgendaEntry[] {
  const items: AgendaEntry[] = [
    ...day.exams.map((exam): AgendaEntry => ({
      kind: "exam",
      exam,
      sortMin: exam.deferral?.timeTba ? -1 : clockToMinutes(exam.startTime),
    })),
    ...day.due.map((assessment): AgendaEntry => {
      const due = assessment.due;
      const sortMin =
        due && !due.dateOnly && due.instant
          ? getLocalParts(new Date(due.instant), due.tz || tz).minutesOfDay
          : 24 * 60;
      return { kind: "due", assessment, sortMin };
    }),
    ...day.meetings.map((meeting): AgendaEntry => ({
      kind: "meeting",
      meeting,
      sortMin: clockToMinutes(meeting.startTime),
    })),
  ];
  return items.sort(
    (a, b) => a.sortMin - b.sortMin || AGENDA_KIND_ORDER[a.kind] - AGENDA_KIND_ORDER[b.kind],
  );
}

/** Each day from `start`: its classes, deadlines and exams, in time order. */
export function planDays(semester: SemesterView, start: IsoDate, days: number): DayPlan[] {
  const dueByDate = new Map<string, Assessment[]>();
  for (const a of semester.assessments) {
    if (!a.due || a.state === "excused") continue;
    const d = dueCalendarDate(a.due);
    const list = dueByDate.get(d) ?? [];
    list.push(a);
    dueByDate.set(d, list);
  }
  return Array.from({ length: days }, (_, i) => {
    const date = addCalendarDays(start, i);
    return {
      date,
      meetings: semester.meetings
        .filter((m) => meetingOccursOn(m, date))
        .sort((a, b) => clockToMinutes(a.startTime) - clockToMinutes(b.startTime)),
      due: (dueByDate.get(date) ?? []).sort((a, b) => dueSortKeyMs(a.due) - dueSortKeyMs(b.due)),
      exams: (semester.exams ?? []).filter((e) => e.date === date),
    };
  });
}

export function isDone(a: Assessment): boolean {
  return a.state === "submitted" || a.state === "graded" || a.score !== null;
}

/** Saturday/Sunday columns appear only when something happens then (classes, exams or deadlines). */
export function hasWeekendItems(plan: ReadonlyArray<DayPlan>): boolean {
  return plan.slice(5).some((d) => d.meetings.length > 0 || d.exams.length > 0 || d.due.length > 0);
}

// ── Weekly timetable ─────────────────────────────────────────────────────────
const HOUR_PX = 44;
const DAY_START = 8;
const DAY_END = 21;
const TIME_COL_PX = 52;
const DAY_COL_MIN_PX = 124;

/** "9 AM" or "09:00", following the student's clock setting. */
function hourLabel(h: number): string {
  const label = clockLabel(`${String(h).padStart(2, "0")}:00`);
  return /[AP]M/.test(label) ? label.replace(":00", "") : label;
}

/**
 * Side-by-side columns for overlapping blocks in one day, like any calendar app:
 * each block gets a column and the number of columns its overlap cluster needs.
 */
export function overlapColumns(
  blocks: ReadonlyArray<{ readonly key: string; readonly start: number; readonly end: number }>,
): ReadonlyMap<string, { readonly col: number; readonly cols: number }> {
  const out = new Map<string, { col: number; cols: number }>();
  const sorted = [...blocks].sort((a, b) => a.start - b.start || b.end - a.end);
  let cluster: Array<{ key: string; col: number }> = [];
  let clusterEnd = -Infinity;
  let colEnds: number[] = [];
  const flush = () => {
    for (const c of cluster) out.set(c.key, { col: c.col, cols: colEnds.length });
    cluster = [];
    colEnds = [];
  };
  for (const b of sorted) {
    if (b.start >= clusterEnd) flush();
    let col = colEnds.findIndex((end) => end <= b.start);
    if (col === -1) col = colEnds.push(b.end) - 1;
    else colEnds[col] = b.end;
    cluster.push({ key: b.key, col });
    clusterEnd = Math.max(clusterEnd === -Infinity ? b.end : clusterEnd, b.end);
  }
  flush();
  return out;
}

function columnStyle(
  slot: { readonly col: number; readonly cols: number } | undefined,
): { left: string; width: string } | undefined {
  if (!slot || slot.cols <= 1) return undefined;
  return {
    left: `calc(${(slot.col / slot.cols) * 100}% + 2px)`,
    width: `calc(${100 / slot.cols}% - 4px)`,
  };
}

export interface GridProps {
  readonly semester: SemesterView;
  readonly now: Date;
  readonly tz: string;
  readonly today: IsoDate;
  readonly courses: ReadonlyMap<string, Course>;
}

/** A week of classes and exams on an hour grid, with that week's deadlines along the top. */
export function Timetable({
  semester,
  now,
  tz,
  start,
  today,
  courses,
  onOpenCourse,
}: GridProps & { readonly start: IsoDate; readonly onOpenCourse?: (courseId: CourseId) => void }) {
  const plan = useMemo(() => planDays(semester, start, 7), [semester, start]);
  const local = getLocalParts(now, tz);
  const blocks = plan.flatMap((d) => [
    ...d.meetings.map((m) => [m.startTime, m.endTime] as const),
    ...d.exams.filter((e) => !e.deferral?.timeTba).map((e) => [e.startTime, e.endTime] as const),
  ]);
  const firstHour = Math.min(DAY_START, ...blocks.map(([s]) => Math.floor(clockToMinutes(s) / 60)));
  const lastHour = Math.max(DAY_END, ...blocks.map(([, e]) => Math.ceil(clockToMinutes(e) / 60)));
  const hours = Array.from({ length: lastHour - firstHour }, (_, i) => firstHour + i);
  const days = hasWeekendItems(plan) ? plan : plan.slice(0, 5);
  const anyDue = days.some((d) => d.due.length > 0 || d.exams.some((e) => e.deferral?.timeTba));

  return (
    <div className="card overflow-x-auto">
      <div
        style={{
          display: "grid",
          minWidth: `${TIME_COL_PX + days.length * DAY_COL_MIN_PX}px`,
          gridTemplateColumns: `3.25rem repeat(${days.length}, minmax(0, 1fr))`,
        }}
      >
        <div className="sticky left-0 z-10 border-b border-r border-line bg-surface" />
        {days.map((d) => (
          <div
            key={d.date}
            className={cx(
              "flex items-baseline gap-1.5 border-b border-l border-line px-2.5 py-2",
              d.date === today && "bg-brand-soft",
            )}
          >
            <span
              className={cx(
                "text-[0.72rem] font-medium uppercase tracking-wide",
                d.date === today ? "text-brand-ink" : "text-fg-subtle",
              )}
            >
              {weekdayOf(d.date)}
            </span>
            <span
              className={cx(
                "nums text-[0.95rem] font-semibold",
                d.date === today && "text-brand-ink",
              )}
            >
              {Number(d.date.slice(8))}
            </span>
          </div>
        ))}

        {anyDue && (
          <>
            <div className="eyebrow sticky left-0 z-10 border-b border-r border-line bg-surface px-1.5 py-1.5 text-[0.58rem]">
              Due
            </div>
            {days.map((d) => (
              <div key={d.date} className="min-h-8 space-y-1 border-b border-l border-line p-1">
                {d.exams
                  .filter((e) => e.deferral?.timeTba)
                  .map((e) => {
                    const course = examCourse(semester, e);
                    return (
                      <DueChip
                        key={e.id}
                        onClick={onOpenCourse && course ? () => onOpenCourse(course.id) : undefined}
                        title={`${e.courseCode} ${e.deferral?.status === "submitted" ? "Tentative exam" : "Exam"} · time TBA`}
                        className="block truncate rounded border-l-2 border-warn bg-warn-soft px-1.5 py-0.5 text-xs text-warn"
                      >
                        {e.courseCode} ·{" "}
                        {e.deferral?.status === "submitted" ? "Tentative exam" : "Exam"} · time TBA
                      </DueChip>
                    );
                  })}
                {d.due.map((a) => {
                  const course = courses.get(a.courseId);
                  const u = classifyUrgency(a, now, tz);
                  const handedIn = submittedLabel(a, tz);
                  return (
                    <DueChip
                      key={a.id}
                      onClick={onOpenCourse && (() => onOpenCourse(a.courseId))}
                      title={`${course?.code ?? ""} ${a.title} · ${dueLabel(a.due, now, a.due?.tz)}${handedIn ? ` · ${handedIn}` : ""}`}
                      className={cx(
                        "block truncate rounded border-l-2 px-1.5 py-0.5 text-[0.68rem] leading-tight",
                        isDone(a)
                          ? "border-fg-subtle bg-surface-2 text-fg-subtle line-through"
                          : u.missed || a.state === "missed"
                            ? "border-line-strong bg-surface-2 text-fg-subtle opacity-70"
                            : u.status === "overdue" || u.status === "due_today"
                              ? "border-bad bg-bad-soft text-bad"
                              : u.status === "due_soon"
                                ? "border-warn bg-warn-soft text-warn"
                                : "border-line-strong bg-surface-2 text-fg-muted",
                      )}
                    >
                      <span className="font-mono font-semibold">{course?.code}</span> {a.title}
                    </DueChip>
                  );
                })}
              </div>
            ))}
          </>
        )}

        <div
          className="sticky left-0 z-10 border-r border-line bg-surface"
          style={{ height: hours.length * HOUR_PX }}
        >
          {hours.map((h, i) => (
            <span
              key={h}
              className="nums absolute right-1.5 -translate-y-1/2 font-mono text-[0.6rem] text-fg-subtle"
              style={{ top: i * HOUR_PX }}
            >
              {i === 0 ? "" : hourLabel(h)}
            </span>
          ))}
        </div>
        {days.map((d) => {
          const timedExams = d.exams.filter((e) => !e.deferral?.timeTba);
          const slots = overlapColumns([
            ...d.meetings.map((m) => ({
              key: m.id,
              start: clockToMinutes(m.startTime),
              end: clockToMinutes(m.endTime),
            })),
            ...timedExams.map((e) => ({
              key: e.id,
              start: clockToMinutes(e.startTime),
              end: clockToMinutes(e.endTime),
            })),
          ]);
          return (
            <div
              key={d.date}
              className={cx(
                "relative border-l border-line",
                d.date === today && "bg-brand-soft/40",
              )}
              style={{ height: hours.length * HOUR_PX }}
            >
              {hours.map((h, i) => (
                <div
                  key={h}
                  className="absolute inset-x-0 border-t border-line"
                  style={{ top: i * HOUR_PX }}
                />
              ))}
              {d.meetings.map((m) => {
                const course = courses.get(m.courseId);
                const top = ((clockToMinutes(m.startTime) - firstHour * 60) / 60) * HOUR_PX;
                const height = Math.max(
                  22,
                  ((clockToMinutes(m.endTime) - clockToMinutes(m.startTime)) / 60) * HOUR_PX - 2,
                );
                const color = course ? COURSE_COLOR[course.color] : null;
                return (
                  <CalendarBlock
                    key={m.id}
                    onClick={onOpenCourse && course ? () => onOpenCourse(course.id) : undefined}
                    className={cx(
                      "absolute inset-x-1 overflow-hidden rounded-md border-l-[3px] px-1.5 py-1 text-[0.68rem] leading-tight",
                      color ? `${color.soft} ${color.text}` : "bg-surface-2 text-fg-muted",
                    )}
                    style={{
                      top: top + 1,
                      height,
                      borderLeftColor: "currentColor",
                      ...columnStyle(slots.get(m.id)),
                    }}
                    title={`${course?.code ?? m.courseCode ?? ""} ${m.kind} ${clockLabel(m.startTime)}–${clockLabel(m.endTime)}${m.location ? ` · ${m.location}` : ""}${m.instructor ? ` · ${m.instructor}` : ""}`}
                  >
                    <span className="flex flex-wrap items-center gap-x-1 gap-y-0.5">
                      <span className="whitespace-nowrap font-mono font-bold">
                        {course?.code ?? m.courseCode}
                      </span>
                      <span className="flex-none rounded bg-black/10 px-1 font-mono text-[0.56rem] font-semibold dark:bg-white/10">
                        {MEETING_KIND_SHORT[m.kind]}
                      </span>
                    </span>
                    {height > 34 && m.location && (
                      <span className="mt-0.5 block truncate text-fg">{m.location}</span>
                    )}
                    {height > 52 && m.instructor && (
                      <span className="block truncate text-fg-muted">{m.instructor}</span>
                    )}
                  </CalendarBlock>
                );
              })}
              {timedExams.map((e) => {
                const course = examCourse(semester, e);
                const top = ((clockToMinutes(e.startTime) - firstHour * 60) / 60) * HOUR_PX;
                const height = Math.max(
                  26,
                  ((clockToMinutes(e.endTime) - clockToMinutes(e.startTime)) / 60) * HOUR_PX - 2,
                );
                return (
                  <CalendarBlock
                    key={e.id}
                    onClick={onOpenCourse && course ? () => onOpenCourse(course.id) : undefined}
                    className="absolute inset-x-1 z-[5] overflow-hidden rounded-md border border-warn/50 bg-warn-soft px-1.5 py-1 text-[0.68rem] leading-tight text-warn [background-image:repeating-linear-gradient(135deg,transparent_0_6px,color-mix(in_srgb,var(--warn)_10%,transparent)_6px_12px)]"
                    style={{ top: top + 1, height, ...columnStyle(slots.get(e.id)) }}
                    title={`${e.courseCode} ${e.examType} exam ${clockLabel(e.startTime)}–${clockLabel(e.endTime)}${e.location ? ` · ${e.location}` : ""}${e.rows ? ` · Rows ${e.rows}` : ""}`}
                  >
                    <span className="flex flex-wrap items-center gap-x-1 gap-y-0.5">
                      <span className="whitespace-nowrap font-mono font-bold">{e.courseCode}</span>
                      <span className="flex-none rounded bg-warn px-1 text-[0.56rem] font-bold text-bg">
                        {e.deferral?.status === "submitted" ? "TENTATIVE" : "EXAM"}
                      </span>
                    </span>
                    {height > 34 && (
                      <span className="mt-0.5 block truncate text-fg">
                        {e.delivery === "online" ? "Online" : (e.location ?? "Room TBA")}
                      </span>
                    )}
                    {height > 52 && e.rows && (
                      <span className="block truncate text-fg-muted">Rows {e.rows}</span>
                    )}
                  </CalendarBlock>
                );
              })}
              {d.date === today &&
                local.minutesOfDay >= firstHour * 60 &&
                local.minutesOfDay <= lastHour * 60 && (
                  <div
                    className="absolute inset-x-0 z-10 h-px bg-bad"
                    style={{ top: ((local.minutesOfDay - firstHour * 60) / 60) * HOUR_PX }}
                    aria-label="Now"
                  >
                    <span className="absolute -left-1 -top-[3px] size-[7px] rounded-full bg-bad" />
                  </div>
                )}
            </div>
          );
        })}
      </div>
      {semester.meetings.length === 0 && (
        <p className="border-t border-line px-4 py-3 text-[0.75rem] text-fg-subtle">
          No class meetings yet. Your SIS timetable fills this grid after you connect and sync.
        </p>
      )}
    </div>
  );
}

// ── Month ────────────────────────────────────────────────────────────────────
const MONTH_CELL_ITEMS = 3;

/** Deadlines and exams on a month grid. Classes repeat every week, so they stay in the timetable. */
export function MonthGrid({
  semester,
  first,
  today,
  courses,
  onPickWeek,
  onOpenCourse,
}: Omit<GridProps, "now" | "tz"> & {
  readonly first: IsoDate;
  readonly onPickWeek: (date: IsoDate) => void;
  readonly onOpenCourse?: (courseId: CourseId) => void;
}) {
  const weeks = useMemo(() => monthWeeks(first), [first]);
  const plan = useMemo(
    () => planDays(semester, weeks[0]![0]!, weeks.length * 7),
    [semester, weeks],
  );
  const byDate = new Map(plan.map((d) => [d.date, d]));
  const month = first.slice(0, 7);
  return (
    <div className="card overflow-x-auto">
      <div className="min-w-[720px]">
        <div className="grid grid-cols-7 border-b border-line bg-surface-2/50 text-[0.6875rem] font-semibold uppercase tracking-wide text-fg-subtle">
          {WEEK_ORDER.map((d) => (
            <div key={d} className="px-2 py-1.5">
              {d}
            </div>
          ))}
        </div>
        {weeks.map((week) => (
          <div key={week[0]} className="grid grid-cols-7 border-b border-line last:border-b-0">
            {week.map((date) => {
              const day = byDate.get(date);
              const items = [
                ...(day?.exams ?? []).map((e) => ({
                  key: e.id,
                  exam: true,
                  code: e.courseCode,
                  label: e.deferral?.status === "submitted" ? "Tentative" : e.examType,
                  course: examCourse(semester, e),
                  done: false,
                })),
                ...(day?.due ?? []).map((a) => ({
                  key: a.id,
                  exam: false,
                  code: courses.get(a.courseId)?.code,
                  label: a.title,
                  course: courses.get(a.courseId),
                  done: isDone(a),
                })),
              ];
              const inMonth = date.startsWith(month);
              return (
                <div
                  key={date}
                  className={cx(
                    "min-h-[6.5rem] border-r border-line p-1.5 last:border-r-0",
                    !inMonth && "bg-surface-2/40",
                  )}
                >
                  <button
                    type="button"
                    onClick={() => onPickWeek(date)}
                    title="Open this week"
                    className={cx(
                      "nums mb-1 grid size-6 cursor-pointer place-items-center rounded-full text-[0.75rem] font-medium hover:bg-hover",
                      date === today
                        ? "bg-brand text-brand-fg hover:bg-brand"
                        : inMonth
                          ? "text-fg"
                          : "text-fg-subtle",
                    )}
                  >
                    {Number(date.slice(8, 10))}
                  </button>
                  <ul className="space-y-0.5">
                    {items.slice(0, MONTH_CELL_ITEMS).map((it) => {
                      const chipTitle = [it.code, it.label].filter(Boolean).join(" ");
                      const chipClass = cx(
                        "block rounded px-1 py-0.5 text-[0.6875rem] leading-snug",
                        it.exam
                          ? "bg-warn-soft font-semibold text-warn"
                          : it.course
                            ? COURSE_COLOR[it.course.color].chip
                            : "bg-surface-2 text-fg-muted",
                        it.done && "line-through opacity-50",
                      );
                      const content = (
                        <span className="line-clamp-2 break-words">
                          {it.code && (
                            <span className="whitespace-nowrap font-mono font-semibold">
                              {it.code}{" "}
                            </span>
                          )}
                          {it.label}
                        </span>
                      );
                      return (
                        <li key={it.key}>
                          {onOpenCourse && it.course ? (
                            <button
                              type="button"
                              onClick={() => onOpenCourse(it.course!.id)}
                              title={chipTitle}
                              className={cx(
                                chipClass,
                                "w-full cursor-pointer text-left transition-[filter] hover:brightness-95 dark:hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                              )}
                            >
                              {content}
                            </button>
                          ) : (
                            <span title={chipTitle} className={chipClass}>
                              {content}
                            </span>
                          )}
                        </li>
                      );
                    })}
                    {items.length > MONTH_CELL_ITEMS && (
                      <li>
                        <button
                          type="button"
                          onClick={() => onPickWeek(date)}
                          className="cursor-pointer px-1 text-[0.6875rem] text-fg-subtle hover:text-brand-ink hover:underline"
                        >
                          +{items.length - MONTH_CELL_ITEMS} more
                        </button>
                      </li>
                    )}
                  </ul>
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}

function CalendarBlock({
  onClick,
  title,
  className,
  style,
  children,
}: {
  readonly onClick: (() => void) | undefined;
  readonly title: string;
  readonly className: string;
  readonly style: CSSProperties;
  readonly children: ReactNode;
}) {
  if (!onClick) {
    return (
      <div title={title} className={className} style={style}>
        {children}
      </div>
    );
  }
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      style={style}
      className={cx(
        className,
        "flex flex-col items-stretch justify-start cursor-pointer text-left transition-[filter] hover:brightness-95 dark:hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
      )}
    >
      {children}
    </button>
  );
}

function DueChip({
  onClick,
  title,
  className,
  children,
}: {
  readonly onClick: (() => void) | undefined;
  readonly title: string;
  readonly className: string;
  readonly children: ReactNode;
}) {
  if (!onClick)
    return (
      <span title={title} className={className}>
        {children}
      </span>
    );
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      className={cx(
        className,
        "w-full cursor-pointer text-left transition-[filter] hover:brightness-95 dark:hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
      )}
    >
      {children}
    </button>
  );
}
