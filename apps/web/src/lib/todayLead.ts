import type { ClassMeeting } from "@hayzen/contracts";
import type { DayEntry } from "@hayzen/core";
import { minutesLabel, type NextClassInfo } from "./schedule";

const KIND_WORD: Readonly<Record<ClassMeeting["kind"], string>> = {
  Lecture: "lecture",
  Lab: "lab",
  Tutorial: "tutorial",
  Seminar: "seminar",
  OfficeHours: "office hours",
};

export interface TodayLead {
  /** The one sentence that answers "what's next". */
  readonly headline: string;
  /** Where, when it's a class. */
  readonly place: string | null;
  /** What follows it: the next deadline today and the next free stretch. */
  readonly follow: string | null;
}

export interface TodayLeadInput {
  readonly next: NextClassInfo | null;
  readonly today: ReadonlyArray<DayEntry>;
  readonly nowMin: number;
  /** "10:05 AM" style clock for minutes of the day. */
  readonly clock: (minutes: number) => string;
  /** "Friday" style name for a date that isn't today. */
  readonly dayName: (date: string) => string;
}

function dueWhen(atMin: number | null, clock: (m: number) => string): string {
  if (atMin === null) return "today";
  return atMin >= 17 * 60 ? `tonight at ${clock(atMin)}` : `at ${clock(atMin)}`;
}

/** Plain-language summary of the day for the top of Today. Pure: every fact comes from the inputs. */
export function todayLead({ next, today, nowMin, clock, dayName }: TodayLeadInput): TodayLead {
  const dueLater = today.find(
    (e): e is DayEntry & { kind: "due" } =>
      e.kind === "due" && (e.atMin === null || e.atMin >= nowMin),
  );
  const free = today.find(
    (e): e is DayEntry & { kind: "free" } => e.kind === "free" && e.endMin > nowMin,
  );
  const dueLine = dueLater
    ? `${dueLater.assessment.title} is due ${dueWhen(dueLater.atMin, clock)}`
    : null;
  const freeLine = free
    ? `You're free ${clock(Math.max(free.startMin, nowMin))} to ${clock(free.endMin)}`
    : null;

  if (next && next.status !== "later") {
    const code = next.course?.code ?? next.meeting.courseCode ?? "Class";
    const what = `${code} ${KIND_WORD[next.meeting.kind]}`;
    const headline =
      next.status === "in_progress"
        ? `${what} until ${clock(toMinutes(next.meeting.endTime))}`
        : `${what} ${minutesLabel(next.minutesUntil ?? 0)}`;
    const follow = [dueLine && `After that, ${dueLine}.`, freeLine && `${freeLine}.`]
      .filter(Boolean)
      .join(" ");
    return { headline, place: next.meeting.location ?? null, follow: follow || null };
  }

  const laterClass = next
    ? `Next class: ${next.course?.code ?? next.meeting.courseCode ?? "Class"} ${KIND_WORD[next.meeting.kind]}, ${dayName(next.date)} at ${clock(toMinutes(next.meeting.startTime))}.`
    : null;
  if (dueLine) return { headline: dueLine, place: null, follow: laterClass };
  return {
    headline: next ? "No more classes today" : "Nothing scheduled this week",
    place: null,
    follow: laterClass,
  };
}

function toMinutes(clock: string): number {
  const [h, m] = clock.split(":").map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
}
