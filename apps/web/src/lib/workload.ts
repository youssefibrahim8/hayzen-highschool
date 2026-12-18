import type { WorkloadWeekBucket } from "@hayzen/core";

export interface WorkloadNote {
  readonly level: WorkloadWeekBucket["level"];
  /** The next seven days, in words. */
  readonly now: string;
  /** The heaviest later week, when one is heavy or a crunch. */
  readonly later: string | null;
}

function load(w: WorkloadWeekBucket): string {
  const due = w.items.length - w.examCount;
  const parts = [
    due > 0 ? `${due} deadline${due === 1 ? "" : "s"}` : null,
    w.examCount > 0 ? `${w.examCount} exam${w.examCount === 1 ? "" : "s"}` : null,
  ].filter(Boolean);
  if (parts.length === 0) return "nothing due";
  const weight = w.totalWeight > 0 ? `, worth ${Math.round(w.totalWeight)}% of your grades` : "";
  return `${parts.join(" and ")}${weight}`;
}

/**
 * One sentence about the coming weeks from `computeWorkloadHeatmap`: the next seven days, plus the
 * heaviest later week if it's heavy or a crunch. Null when every week is light or moderate.
 */
export function workloadNote(
  weeks: ReadonlyArray<WorkloadWeekBucket>,
  range: (from: string, to: string) => string,
): WorkloadNote | null {
  const [first, ...rest] = weeks;
  if (!first) return null;
  const heavy = (w: WorkloadWeekBucket) => w.level === "heavy" || w.level === "crunch";
  const rank = { light: 0, moderate: 1, heavy: 2, crunch: 3 } as const;
  const peak = rest
    .filter(heavy)
    .sort((a, b) => rank[b.level] - rank[a.level] || b.totalWeight - a.totalWeight)[0];
  if (!heavy(first) && !peak) return null;
  return {
    level: first.level,
    now: `Next 7 days: ${load(first)}.`,
    later: peak
      ? `${peak.level === "crunch" ? "Crunch" : "Heavy"} ${range(peak.weekStart, peak.weekEnd)}: ${load(peak)}.`
      : null,
  };
}
