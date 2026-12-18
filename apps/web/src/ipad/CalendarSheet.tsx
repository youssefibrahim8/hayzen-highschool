import type { Course, IsoDate, SemesterView } from "@hayzen/contracts";
import { addCalendarDays, getLocalParts } from "@hayzen/core";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { useMemo, useState } from "react";
import { MonthGrid, Timetable } from "~/components/CalendarGrids";
import { cx, daysBetween, formatDay, WEEK_ORDER, weekdayOf } from "~/lib/format";
import { monthStart } from "~/lib/month";

/** The desktop's week and month calendar, read-only, over the iPad's desk. */
export function CalendarSheet({
  semester,
  now,
  tz,
  onClose,
}: {
  readonly semester: SemesterView;
  readonly now: Date;
  readonly tz: string;
  readonly onClose: () => void;
}) {
  const [view, setView] = useState<"week" | "month">("week");
  const [offset, setOffset] = useState(0);
  const today = getLocalParts(now, tz).date;
  const monday = addCalendarDays(today, -WEEK_ORDER.indexOf(weekdayOf(today)));
  const start: IsoDate = addCalendarDays(monday, offset * 7);
  const first = monthStart(today, offset);
  const courses = useMemo(
    () => new Map<string, Course>(semester.courses.map((c) => [c.id, c])),
    [semester.courses],
  );
  const pick = (v: "week" | "month") => {
    setView(v);
    setOffset(0);
  };

  return (
    <div className="hz-safe-top absolute inset-0 z-40 flex flex-col bg-background">
      <div className="flex h-16 flex-none items-center gap-3 border-b-[1.5px] border-border px-5">
        <h2 className="font-display text-2xl font-bold">Calendar</h2>
        <span className="text-sm text-muted-foreground tabular-nums">
          {view === "month"
            ? formatDay(first, { month: "long", year: "numeric" })
            : `Week of ${formatDay(start, { month: "short", day: "numeric" })}`}
        </span>
        <span className="flex-1" />
        <div
          role="tablist"
          aria-label="Calendar view"
          className="flex rounded-[11px] border-[1.5px] border-border p-0.5"
        >
          {(["week", "month"] as const).map((v) => (
            <button
              key={v}
              role="tab"
              type="button"
              aria-selected={view === v}
              onClick={() => pick(v)}
              className={cx(
                "h-8 cursor-pointer rounded-lg px-3.5 text-sm font-medium capitalize",
                view === v ? "bg-(--surface-raised) text-foreground" : "text-muted-foreground",
              )}
            >
              {v}
            </button>
          ))}
        </div>
        <div className="flex items-center">
          <button
            type="button"
            aria-label="Earlier"
            onClick={() => setOffset((o) => o - 1)}
            className="grid size-9 cursor-pointer place-items-center rounded-lg text-muted-foreground hover:bg-accent"
          >
            <ChevronLeft className="size-5" />
          </button>
          <button
            type="button"
            disabled={offset === 0}
            onClick={() => setOffset(0)}
            className="h-9 cursor-pointer rounded-lg px-3 text-sm font-medium disabled:cursor-default disabled:text-muted-foreground"
          >
            {view === "week" ? "This week" : "This month"}
          </button>
          <button
            type="button"
            aria-label="Later"
            onClick={() => setOffset((o) => o + 1)}
            className="grid size-9 cursor-pointer place-items-center rounded-lg text-muted-foreground hover:bg-accent"
          >
            <ChevronRight className="size-5" />
          </button>
        </div>
        <button
          type="button"
          aria-label="Close calendar"
          onClick={onClose}
          className="grid size-10 cursor-pointer place-items-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <X className="size-5" />
        </button>
      </div>
      <div className="hz-desk min-h-0 flex-1 overflow-auto p-5">
        {view === "week" ? (
          <Timetable
            semester={semester}
            now={now}
            tz={tz}
            start={start}
            today={today}
            courses={courses}
          />
        ) : (
          <MonthGrid
            semester={semester}
            first={first}
            today={today}
            courses={courses}
            onPickWeek={(date) => {
              setView("week");
              setOffset(Math.floor(daysBetween(monday, date) / 7));
            }}
          />
        )}
      </div>
    </div>
  );
}
