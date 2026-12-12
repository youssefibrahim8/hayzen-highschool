import type { IsoDate } from "@hayzen/contracts";
import { addCalendarDays } from "@hayzen/core";
import { WEEK_ORDER, weekdayOf } from "./format";

/** The first of the month `offset` months after the month containing `date`. */
export function monthStart(date: IsoDate, offset = 0): IsoDate {
  const [y, m] = date.split("-").map(Number);
  const index = (y ?? 1970) * 12 + ((m ?? 1) - 1) + offset;
  const year = Math.floor(index / 12);
  const month = (index % 12) + 1;
  return `${year}-${String(month).padStart(2, "0")}-01` as IsoDate;
}

/** Whole weeks (Monday first) covering the month that starts at `first`: 4 to 6 rows of 7 dates. */
export function monthWeeks(first: IsoDate): ReadonlyArray<ReadonlyArray<IsoDate>> {
  const gridStart = addCalendarDays(first, -WEEK_ORDER.indexOf(weekdayOf(first)));
  const nextMonth = monthStart(first, 1);
  const weeks: IsoDate[][] = [];
  for (let start = gridStart; start < nextMonth; start = addCalendarDays(start, 7)) {
    weeks.push(Array.from({ length: 7 }, (_, i) => addCalendarDays(start, i)));
  }
  return weeks;
}
