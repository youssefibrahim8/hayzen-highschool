import type { Change, Course, SemesterView } from "@hayzen/contracts";
import type { DayEntry } from "@hayzen/core";
import { useState } from "react";
import { COURSE_COLOR, cx } from "~/lib/format";
import { errorMessage, type LiveRpcClient } from "~/rpc/client";
import { clockOf } from "./classMode";
import { Mascot } from "~/components/Mascot";

/** The rest of today, then the changes waiting for an OK, for the top of the library. */
export function TodayList({
  transport,
  semester,
  today,
  nowMin,
  changes,
}: {
  readonly transport: LiveRpcClient;
  readonly semester: SemesterView;
  readonly today: ReadonlyArray<DayEntry>;
  readonly nowMin: number;
  readonly changes: ReadonlyArray<Change>;
}) {
  const rest = today.filter((e) =>
    e.kind === "class"
      ? e.status !== "done"
      : e.kind === "due" && (e.atMin === null || e.atMin >= nowMin),
  );
  return (
    <section className="px-2 text-sm">
      <p className="pt-1 text-[0.68rem] font-medium tracking-wide text-muted-foreground/80 uppercase">
        Today
      </p>
      {rest.length + changes.length === 0 && (
        <p className="flex items-center gap-3 py-2 text-muted-foreground">
          <Mascot pose="zen" className="size-14 flex-none" /> Nothing else today.
        </p>
      )}
      <ul className="divide-y divide-border/70">
        {rest.map((e) => (
          <li
            key={
              e.kind === "class" ? e.meeting.id : e.kind === "due" ? e.assessment.id : e.startMin
            }
            className="flex items-baseline gap-3 py-2"
          >
            <span
              className={cx(
                "w-14 flex-none text-xs tabular-nums",
                e.kind === "due" ? "text-destructive-foreground" : "text-muted-foreground",
              )}
            >
              {e.kind === "due"
                ? e.atMin === null
                  ? "Today"
                  : clockOf(e.atMin)
                : e.kind === "class" && e.status === "in_progress"
                  ? "Now"
                  : e.kind === "class"
                    ? clockOf(e.startMin)
                    : ""}
            </span>
            <span className="min-w-0 flex-1">
              {e.kind === "class" && (
                <>
                  <Code course={e.course} /> {e.meeting.kind}
                  {e.meeting.location ? ` · ${e.meeting.location}` : ""}
                </>
              )}
              {e.kind === "due" && (
                <>
                  <Code course={e.course} /> {e.assessment.title} due
                </>
              )}
            </span>
          </li>
        ))}
        {changes.slice(0, 3).map((c) => (
          <ChangeRow
            key={c.id}
            change={c}
            course={semester.courses.find((x) => x.id === c.courseId)}
            transport={transport}
          />
        ))}
      </ul>
      {changes.length > 3 && (
        <p className="pt-2 text-xs text-muted-foreground">
          {changes.length - 3} more on your computer's Inbox.
        </p>
      )}
    </section>
  );
}

function Code({ course }: { readonly course: Course | undefined }) {
  if (!course) return null;
  return (
    <span className={cx("font-mono text-xs font-bold", COURSE_COLOR[course.color].text)}>
      {course.code}
    </span>
  );
}

/** One change waiting for an OK, with Update and Keep current. */
export function ChangeRow({
  change,
  course,
  transport,
  label = true,
}: {
  readonly change: Change;
  readonly course: Course | undefined;
  readonly transport: LiveRpcClient;
  readonly label?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const act = async (method: "change.approve" | "change.dismiss") => {
    setBusy(true);
    setError(null);
    try {
      await transport.call(method, { id: change.id });
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };
  const isNew = change.field === "new_assessment" || change.field === "new_task";
  return (
    <li className="flex gap-3 py-2">
      {label && <span className="w-14 flex-none text-xs text-muted-foreground">Needs OK</span>}
      <div className="min-w-0 flex-1">
        <p>
          <Code course={course} /> {change.entityTitle}
        </p>
        <p className="mt-0.5 text-xs text-muted-foreground tabular-nums">
          {isNew ? (
            change.newDisplay
          ) : (
            <>
              <span className="line-through">{change.oldDisplay || "none"}</span> →{" "}
              <span className="font-medium text-foreground">{change.newDisplay}</span>
            </>
          )}
        </p>
        <div className="mt-2 flex gap-1.5">
          <button
            type="button"
            disabled={busy}
            onClick={() => void act("change.approve")}
            className="h-8 cursor-pointer rounded-lg bg-(--button) px-3 text-xs font-semibold text-(--button-foreground) ring-1 ring-(--button-edge) disabled:opacity-60"
          >
            {isNew ? "Add" : "Update"}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void act("change.dismiss")}
            className="h-8 cursor-pointer rounded-lg px-3 text-xs font-medium text-muted-foreground hover:bg-accent disabled:opacity-60"
          >
            {isNew ? "Skip" : "Keep current"}
          </button>
        </div>
        {error && <p className="mt-1 text-xs text-destructive-foreground">{error}</p>}
      </div>
    </li>
  );
}
