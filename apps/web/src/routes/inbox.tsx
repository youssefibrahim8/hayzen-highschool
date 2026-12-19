import type { Change, Course } from "@hayzen/contracts";
import { useSearch } from "@tanstack/react-router";
import {
  CheckCheck,
  History as HistoryIcon,
  Inbox as InboxIcon,
  RotateCcw,
  Search,
  Undo2,
} from "lucide-react";
import { useMemo, useState } from "react";
import { CourseTag, InlineError, PageHeader, Section } from "~/components/bits";
import { Mascot } from "~/components/Mascot";
import {
  ChangeCard,
  changeValueLabel,
  FIELD_LABEL,
  STATUS_BADGE,
  useChangeAction,
} from "~/components/ChangeCard";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { relativeTime } from "~/lib/format";
import { toast } from "~/lib/toast";
import { errorMessage } from "~/rpc/client";
import { useHayzen, useNow, useSemester } from "~/state/store";
import { CoursePills } from "./today";

const HISTORY_PREVIEW = 8;
const NO_COURSE = "__none__";

function History({ changes }: { readonly changes: ReadonlyArray<Change> }) {
  const semester = useSemester();
  const now = useNow();
  const { run, busy, error } = useChangeAction();
  const [showAll, setShowAll] = useState(false);
  const [query, setQuery] = useState("");
  if (changes.length === 0) return null;

  const long = changes.length > HISTORY_PREVIEW;
  const q = long ? query.trim().toLowerCase() : "";
  const courseOf = (c: Change) =>
    c.courseId ? semester.courses.find((x) => x.id === c.courseId) : undefined;
  const matches = q
    ? changes.filter((c) =>
        [
          c.entityTitle,
          FIELD_LABEL[c.field],
          c.oldDisplay ?? "",
          c.newDisplay,
          courseOf(c)?.code ?? "",
          STATUS_BADGE[c.status].word,
        ].some((t) => t.toLowerCase().includes(q)),
      )
    : changes;
  // A filter searches everything; otherwise only the latest few until the student asks for more.
  const shown = q || showAll ? matches : matches.slice(0, HISTORY_PREVIEW);

  return (
    <Section
      title="History"
      icon={<HistoryIcon className="size-3.5" />}
      aside={
        <span className="nums">
          {q ? `${matches.length} of ${changes.length}` : changes.length}
        </span>
      }
    >
      {long && (
        <div className="relative mb-2">
          <Search
            size={12}
            aria-hidden
            className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-fg-subtle"
          />
          <input
            type="search"
            value={query}
            maxLength={120}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") setQuery("");
            }}
            placeholder="Filter history…"
            aria-label="Filter history"
            className="field h-7 pl-7 text-[0.75rem] [&::-webkit-search-cancel-button]:hidden"
          />
        </div>
      )}
      {shown.length === 0 ? (
        <p className="px-1 text-[0.75rem] text-fg-subtle">No history matches “{query.trim()}”.</p>
      ) : (
        <ul className="card divided overflow-hidden">
          {shown.map((c) => {
            const course = courseOf(c);
            const s = STATUS_BADGE[c.status];
            return (
              <li
                key={c.id}
                className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3.5 py-2 text-[0.78rem]"
              >
                <Badge variant={s.variant} size="sm" className="w-[4.8rem] justify-center">
                  {s.word}
                </Badge>
                <CourseTag course={course} />
                <span className="min-w-0 flex-1 truncate">
                  <span className="font-medium">{c.entityTitle}</span>
                  <span className="nums font-mono text-[0.7rem] text-muted-foreground">
                    {" "}
                    · {FIELD_LABEL[c.field].toLowerCase()}{" "}
                    {c.oldDisplay ? `${changeValueLabel(c, "old", now)} → ` : ""}
                    {changeValueLabel(c, "new", now)}
                  </span>
                </span>
                <span className="nums text-[0.68rem] text-muted-foreground">
                  {relativeTime(c.resolvedAt ?? c.createdAt, now)}
                </span>
                {(c.status === "approved" || c.status === "dismissed" || c.status === "undone") && (
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={busy !== null}
                    onClick={() => void run(c.id, "change.undo")}
                  >
                    {c.status === "undone" ? (
                      <>
                        <RotateCcw /> Review again
                      </>
                    ) : (
                      <>
                        <Undo2 /> Undo
                      </>
                    )}
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {long && !q && (
        <Button size="xs" variant="ghost" className="mt-1.5" onClick={() => setShowAll(!showAll)}>
          {showAll ? "Show latest 8" : `Show all ${changes.length}`}
        </Button>
      )}
      <InlineError message={error} />
    </Section>
  );
}

/**
 * Approve or dismiss every change on screen in one go. Still an explicit choice by the student,
 * one change at a time on the server, and Undo reverses exactly the ones that went through.
 */
function BulkActions({ changes }: { readonly changes: ReadonlyArray<Change> }) {
  const { mutate } = useHayzen();
  const [busy, setBusy] = useState<"approve" | "dismiss" | null>(null);
  const run = async (kind: "approve" | "dismiss") => {
    setBusy(kind);
    const done: Change["id"][] = [];
    let failure: string | null = null;
    for (const c of changes) {
      try {
        await mutate(kind === "approve" ? "change.approve" : "change.dismiss", { id: c.id });
        done.push(c.id);
      } catch (e) {
        failure = errorMessage(e);
        break;
      }
    }
    setBusy(null);
    const verb = kind === "approve" ? "Approved" : "Dismissed";
    if (done.length > 0) {
      toast({
        message: `${verb} ${done.length} change${done.length === 1 ? "" : "s"}${failure ? ` — stopped: ${failure}` : ""}`,
        ...(failure ? { tone: "error" as const } : {}),
        action: {
          label: "Undo",
          run: async () => {
            for (const id of [...done].reverse()) await mutate("change.undo", { id });
          },
        },
      });
    } else if (failure) {
      toast({ message: failure, tone: "error" });
    }
  };
  return (
    <div className="flex items-center gap-1.5">
      <Button
        size="xs"
        variant="ghost"
        disabled={busy !== null}
        onClick={() => void run("dismiss")}
      >
        {busy === "dismiss" ? "Dismissing…" : `Dismiss ${changes.length}`}
      </Button>
      <Button
        size="xs"
        variant="outline"
        disabled={busy !== null}
        onClick={() => void run("approve")}
      >
        <CheckCheck /> {busy === "approve" ? "Approving…" : `Approve all ${changes.length}`}
      </Button>
    </div>
  );
}

function NeedsReview({
  pending,
  focus,
}: {
  readonly pending: ReadonlyArray<Change>;
  readonly focus: string | undefined;
}) {
  const semester = useSemester();
  const [course, setCourse] = useState<string | null>(null);
  const courseOptions = useMemo(() => {
    const byId = new Map<string, Course>(semester.courses.map((c) => [c.id, c]));
    const m = new Map<string, { id: string; course: Course | undefined; count: number }>();
    for (const c of pending) {
      const id = c.courseId ?? NO_COURSE;
      m.set(id, {
        id,
        course: c.courseId ? byId.get(c.courseId) : undefined,
        count: (m.get(id)?.count ?? 0) + 1,
      });
    }
    return [...m.values()];
  }, [pending, semester.courses]);

  const showPills = pending.length > 3 && courseOptions.length >= 2;
  // A deep link to one change always shows it, whatever course is selected.
  const active =
    showPills && course !== null && courseOptions.some((c) => c.id === course) ? course : null;
  const shown = active
    ? pending.filter((c) => (c.courseId ?? NO_COURSE) === active || c.id === focus)
    : pending;

  return (
    <>
      {(showPills || shown.length >= 2) && (
        <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
          {showPills ? (
            <CoursePills
              courses={courseOptions}
              value={active}
              onChange={setCourse}
              total={pending.length}
            />
          ) : (
            <span />
          )}
          {shown.length >= 2 && <BulkActions changes={shown} />}
        </div>
      )}
      <ul className="space-y-3">
        {shown.map((c) => (
          <li key={c.id}>
            <ChangeCard change={c} focused={c.id === focus} />
          </li>
        ))}
      </ul>
    </>
  );
}

export default function InboxPage() {
  const semester = useSemester();
  const { change: focus } = useSearch({ from: "/inbox" });
  const pending = semester.changes
    .filter((c) => c.status === "pending")
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  const resolved = semester.changes
    .filter((c) => c.status !== "pending")
    .sort(
      (a, b) => Date.parse(b.resolvedAt ?? b.createdAt) - Date.parse(a.resolvedAt ?? a.createdAt),
    );

  return (
    <div className="enter mx-auto max-w-[760px]">
      <PageHeader
        title="Inbox"
        note={
          pending.length > 0
            ? `${pending.length} change${pending.length === 1 ? "" : "s"} waiting. Nothing in your semester changes until you approve it.`
            : "Every change from sync or Hayzen lands here first."
        }
      />
      <Section title="Needs review" icon={<InboxIcon className="size-3.5" />}>
        {pending.length === 0 ? (
          <div className="flex items-center gap-4 py-2">
            <Mascot pose="zen" className="size-24 flex-none" />
            <p className="text-[0.8125rem] text-fg-muted">
              <span className="block font-medium text-foreground">Nothing to review.</span>
              When a sync or Hayzen finds something different, it appears here as a diff for you to
              approve.
            </p>
          </div>
        ) : (
          <NeedsReview pending={pending} focus={focus} />
        )}
      </Section>
      <History changes={resolved} />
    </div>
  );
}
