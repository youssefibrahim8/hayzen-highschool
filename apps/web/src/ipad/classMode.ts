import type { CourseId, CourseMaterial } from "@hayzen/contracts";
import { clockToMinutes, type TodayMeeting } from "@hayzen/core";
import { useEffect, useState } from "react";
import { isWritable } from "./Library";

/** How early before a class the bar shows up. */
export const CLASS_LEAD_MINUTES = 15;

export type ClassBar =
  | { readonly kind: "now"; readonly class: TodayMeeting; readonly minutesLeft: number }
  | { readonly kind: "soon"; readonly class: TodayMeeting; readonly startsIn: number };

/** The class the iPad should be ready for: the one in progress, or the next one starting within the lead time. */
export function classBar(
  next: TodayMeeting | null,
  minutesOfDay: number,
  lead = CLASS_LEAD_MINUTES,
): ClassBar | null {
  if (!next?.course) return null;
  if (next.status === "in_progress")
    return {
      kind: "now",
      class: next,
      minutesLeft: Math.max(0, clockToMinutes(next.meeting.endTime) - minutesOfDay),
    };
  if (next.status !== "upcoming") return null;
  const startsIn = clockToMinutes(next.meeting.startTime) - minutesOfDay;
  return startsIn <= lead ? { kind: "soon", class: next, startsIn } : null;
}

/** Title of the notebook a class writes into today, matching "New notebook"'s default. */
export function todaysNotebookTitle(now: Date): string {
  return `${now.toLocaleDateString(undefined, { month: "short", day: "numeric" })} notes`;
}

/** What to put side by side for a class: the newest lecture file you can write on, and today's notebook if it exists. */
export function classMaterials(
  materials: ReadonlyArray<CourseMaterial>,
  courseId: CourseId,
  notebookTitle: string,
): { readonly lecture: CourseMaterial | null; readonly notebook: CourseMaterial | null } {
  const mine = materials.filter((m) => m.courseId === courseId);
  const lecture =
    mine
      .filter((m) => m.sourceKind !== "notebook" && isWritable(m))
      .toSorted((a, b) => b.createdAt.localeCompare(a.createdAt))[0] ?? null;
  const notebook =
    mine.find((m) => m.sourceKind === "notebook" && m.title === notebookTitle) ?? null;
  return { lecture, notebook };
}

/**
 * What the empty desk offers: recent notebooks and the newest lecture files, for one class or,
 * with no class, across all of them.
 */
export function deskShelf(
  materials: ReadonlyArray<CourseMaterial>,
  courseId: CourseId | null,
  limit = 5,
): {
  readonly notes: ReadonlyArray<CourseMaterial>;
  readonly lectures: ReadonlyArray<CourseMaterial>;
} {
  const mine = courseId ? materials.filter((m) => m.courseId === courseId) : materials;
  return {
    notes: mine
      .filter((m) => m.sourceKind === "notebook")
      .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, limit),
    lectures: mine
      .filter((m) => m.sourceKind !== "notebook" && isWritable(m))
      .toSorted((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit),
  };
}

/** "1:05 PM" for minutes of the local day. */
export function clockOf(minutes: number): string {
  const h = Math.floor(minutes / 60) % 24;
  const m = minutes % 60;
  return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}

/** The current time, refreshed every 30 seconds: enough for a minutes-left label. */
export function useClock(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(id);
  }, []);
  return now;
}
