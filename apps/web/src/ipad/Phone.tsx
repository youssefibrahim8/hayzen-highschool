import type { SemesterView } from "@hayzen/contracts";
import {
  addCalendarDays,
  classifyUrgency,
  dueSortKeyMs,
  evaluateCourseGrades,
  getLocalParts,
  type DayEntry,
  buildDayTimeline,
} from "@hayzen/core";
import { BookOpen, CalendarDays, Sparkles, type LucideIcon } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { HayzenMark } from "~/components/HayzenMark";
import { COURSE_COLOR, cx, dueLabel, formatDay } from "~/lib/format";
import { findNextClass } from "~/lib/schedule";
import { todayLead } from "~/lib/todayLead";
import { errorMessage, type LiveRpcClient } from "~/rpc/client";
import { AskPanel } from "./AskPanel";
import { ChangeRow } from "./TodayList";
import { clockOf, useClock } from "./classMode";
import { Mascot } from "~/components/Mascot";

type Tab = "today" | "courses" | "ask";

const TABS: ReadonlyArray<{ readonly id: Tab; readonly label: string; readonly icon: LucideIcon }> =
  [
    { id: "today", label: "Today", icon: CalendarDays },
    { id: "courses", label: "Courses", icon: BookOpen },
    { id: "ask", label: "Ask", icon: Sparkles },
  ];

const PHONE_QUERY = "(max-width: 700px)";

/** True on a phone-sized screen, following rotation and window resizes. */
export function usePhone(): boolean {
  const [phone, setPhone] = useState(() => window.matchMedia(PHONE_QUERY).matches);
  useEffect(() => {
    const query = window.matchMedia(PHONE_QUERY);
    const onChange = () => setPhone(query.matches);
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);
  return phone;
}

/** The phone: what's next, how each course stands, and Ask. Writing on pages stays on the iPad. */
export function PhoneApp({ transport }: { readonly transport: LiveRpcClient }) {
  const [tab, setTab] = useState<Tab>("today");
  const [semester, setSemester] = useState<SemesterView | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const load = () =>
      transport.call("semester.get").then(
        (s) => {
          setSemester(s);
          setError(null);
        },
        (err) => setError(errorMessage(err)),
      );
    void load();
    return transport.subscribe("semester.subscribe", {}, () => void load());
  }, [transport]);

  return (
    <div className="flex h-full flex-col bg-background text-foreground">
      {tab === "ask" ? (
        <div className="relative min-h-0 flex-1">
          <AskPanel
            full
            transport={transport}
            selection={null}
            onSelectionUsed={() => undefined}
            onOpenMaterial={() => undefined}
            onClose={() => setTab("today")}
          />
        </div>
      ) : (
        <main className="hz-safe-top min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-8">
          {!semester ? (
            <p className="pt-16 text-center text-sm text-muted-foreground">{error ?? "Loading…"}</p>
          ) : tab === "today" ? (
            <TodayTab semester={semester} transport={transport} />
          ) : (
            <CoursesTab semester={semester} />
          )}
        </main>
      )}
      <nav
        aria-label="Tabs"
        className="hz-safe-bottom flex flex-none border-t border-border bg-background"
      >
        {TABS.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            aria-current={tab === id ? "page" : undefined}
            className={cx(
              "flex h-14 flex-1 cursor-pointer flex-col items-center justify-center gap-0.5 text-[0.7rem]",
              tab === id ? "text-foreground" : "text-muted-foreground",
            )}
          >
            <Icon className="size-5" />
            {label}
          </button>
        ))}
      </nav>
    </div>
  );
}

function TodayTab({
  semester,
  transport,
}: {
  readonly semester: SemesterView;
  readonly transport: LiveRpcClient;
}) {
  const changes = semester.changes.filter((c) => c.status === "pending");
  const now = useClock();
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const local = getLocalParts(now, tz);
  const tomorrow = addCalendarDays(local.date, 1);
  const today = useMemo(
    () => buildDayTimeline(semester, local.date, now, tz),
    [semester, local.date, now, tz],
  );
  const next = useMemo(
    () => buildDayTimeline(semester, tomorrow, now, tz),
    [semester, tomorrow, now, tz],
  );
  const lead = todayLead({
    next: findNextClass(semester, now, tz),
    today,
    nowMin: local.minutesOfDay,
    clock: clockOf,
    dayName: (d) => formatDay(d, { weekday: "long" }),
  });
  return (
    <>
      <header className="pb-5 pt-6">
        <HayzenMark className="mb-5 h-5 w-6" />
        <p className="text-xs text-muted-foreground">
          {formatDay(local.date, { weekday: "long", month: "long", day: "numeric" })}
        </p>
        <h1 className="mt-1 font-display text-[1.6rem] font-bold leading-tight">
          {lead.headline}
          {lead.place && <span className="text-muted-foreground"> in {lead.place}.</span>}
        </h1>
        {lead.follow && <p className="mt-1.5 text-sm text-muted-foreground">{lead.follow}</p>}
      </header>
      {changes.length > 0 && (
        <section className="mt-2">
          <h2 className="mb-1 text-xs font-medium text-muted-foreground">Needs your OK</h2>
          <ul className="divide-y divide-border/70">
            {changes.slice(0, 3).map((c) => (
              <ChangeRow
                key={c.id}
                change={c}
                course={semester.courses.find((x) => x.id === c.courseId)}
                transport={transport}
                label={false}
              />
            ))}
          </ul>
        </section>
      )}
      <DayList title="Today" entries={today} isToday />
      <DayList title="Tomorrow" entries={next} isToday={false} />
    </>
  );
}

function DayList({
  title,
  entries,
  isToday,
}: {
  readonly title: string;
  readonly entries: ReadonlyArray<DayEntry>;
  readonly isToday: boolean;
}) {
  const shown = entries.filter((e) => !(e.kind === "class" && e.status === "done"));
  return (
    <section className="mt-4">
      <h2 className="mb-1 text-xs font-medium text-muted-foreground">{title}</h2>
      {shown.length === 0 ? (
        <p className="flex items-center gap-3 py-2 text-sm text-muted-foreground">
          {isToday && <Mascot pose="zen" className="size-16 flex-none" />} Nothing scheduled.
        </p>
      ) : (
        <ul className="divide-y divide-border/70">
          {shown.map((e) => (
            <li
              key={
                e.kind === "class"
                  ? e.meeting.id
                  : e.kind === "due"
                    ? e.assessment.id
                    : `free-${e.startMin}`
              }
              className="flex items-baseline gap-3 py-2.5 text-sm"
            >
              <span className="w-16 flex-none tabular-nums text-muted-foreground">
                {e.kind === "due"
                  ? e.atMin === null
                    ? ""
                    : clockOf(e.atMin)
                  : clockOf(e.startMin)}
              </span>
              <EntryBody entry={e} isToday={isToday} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function EntryBody({ entry: e, isToday }: { readonly entry: DayEntry; readonly isToday: boolean }) {
  if (e.kind === "free")
    return <span className="text-muted-foreground">Free until {clockOf(e.endMin)}</span>;
  const color = e.course ? COURSE_COLOR[e.course.color] : null;
  const code = e.course && (
    <span className={cx("font-mono text-[0.8rem] font-semibold", color?.text)}>
      {e.course.code}
    </span>
  );
  if (e.kind === "class") {
    return (
      <span className="min-w-0">
        {code} {e.meeting.kind}
        {e.status === "in_progress" && <span className="text-foreground"> · now</span>}
        {e.meeting.location && (
          <span className="block truncate text-xs text-muted-foreground">{e.meeting.location}</span>
        )}
      </span>
    );
  }
  return (
    <span className="min-w-0">
      <span
        className={cx(
          "font-medium",
          isToday ? "text-destructive-foreground" : "text-amber-600 dark:text-amber-400",
        )}
      >
        Due
      </span>{" "}
      {code} {e.assessment.title}
    </span>
  );
}

function CoursesTab({ semester }: { readonly semester: SemesterView }) {
  const now = useClock();
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const rows = useMemo(
    () =>
      semester.courses.map((course) => {
        const items = semester.assessments.filter((a) => a.courseId === course.id);
        const percent = evaluateCourseGrades(course, items).summary.currentPercent;
        const next = items
          .filter(
            (a) =>
              a.score === null &&
              (a.state === "upcoming" || a.state === "missing") &&
              Boolean(a.due) &&
              !classifyUrgency(a, now, tz).missed,
          )
          .sort((a, b) => dueSortKeyMs(a.due) - dueSortKeyMs(b.due))[0];
        return { course, percent, next };
      }),
    [semester, now, tz],
  );
  return (
    <>
      <h1 className="pb-4 pt-6 font-display text-[1.6rem] font-bold">Courses</h1>
      <ul className="divide-y divide-border/70">
        {rows.map(({ course, percent, next }) => (
          <li key={course.id} className="flex gap-3 py-3">
            <span
              aria-hidden
              className={cx("mt-1 h-9 w-1 flex-none rounded-full", COURSE_COLOR[course.color].bar)}
            />
            <div className="min-w-0 flex-1">
              <p className="flex items-baseline gap-2">
                <span
                  className={cx(
                    "font-mono text-[0.85rem] font-semibold",
                    COURSE_COLOR[course.color].text,
                  )}
                >
                  {course.code}
                </span>
                <span className="min-w-0 flex-1 truncate text-sm">{course.name}</span>
                {percent !== null && (
                  <span className="flex-none text-sm tabular-nums">{percent.toFixed(1)}%</span>
                )}
              </p>
              <p className="mt-0.5 truncate text-xs text-muted-foreground">
                {next ? `Next: ${next.title} · ${dueLabel(next.due, now, tz)}` : "Nothing due"}
              </p>
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}
