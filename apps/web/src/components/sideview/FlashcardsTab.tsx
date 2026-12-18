import type { CourseId, Flashcard, FsrsRating } from "@hayzen/contracts";
import { isFlashcardDue, scheduleFlashcardReview } from "@hayzen/core";
import { AlertCircle, ArrowUpRight, Layers, Loader2, PartyPopper, RotateCcw } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { notifyFlashcardsChanged } from "~/lib/flashcardEvents";
import { CourseTag } from "~/components/bits";
import { Button } from "~/components/ui/button";
import { Kbd } from "~/components/ui/kbd";
import { COURSE_COLOR, cx } from "~/lib/format";
import { errorMessage } from "~/rpc/client";
import { useHayzen, useNow, useStudy, type SideTab } from "~/state/store";

const RATINGS: ReadonlyArray<{
  readonly rating: FsrsRating;
  readonly label: string;
  readonly className: string;
}> = [
  { rating: 1, label: "Again", className: "text-red-600 dark:text-red-400" },
  { rating: 2, label: "Hard", className: "text-amber-700 dark:text-amber-400" },
  { rating: 3, label: "Good", className: "text-emerald-700 dark:text-emerald-400" },
  { rating: 4, label: "Easy", className: "text-blue-700 dark:text-blue-400" },
];

function intervalLabel(fromMs: number, dueIso: string): string {
  const dueMs = Date.parse(dueIso);
  if (!Number.isFinite(dueMs)) return "soon";
  const mins = Math.max(1, Math.round((dueMs - fromMs) / 60_000));
  if (mins < 60) return `${mins}m`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.round(hours / 24);
  if (days < 31) return `${days}d`;
  const months = Math.round(days / 30);
  return months < 12 ? `${months}mo` : `${(days / 365).toFixed(1)}y`;
}

function isTypingTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return Boolean(
    el &&
    (el.isContentEditable ||
      el.tagName === "INPUT" ||
      el.tagName === "TEXTAREA" ||
      el.tagName === "SELECT"),
  );
}

/** FSRS review deck inside the Side View. Ratings go through `flashcards.review`; the server owns scheduling. */
export function FlashcardsTab({
  tab,
  active,
}: {
  readonly tab: SideTab;
  readonly active: boolean;
}) {
  const { transport, semester, status, mode } = useHayzen();
  const { openMaterialTab } = useStudy();
  const now = useNow();
  const [cards, setCards] = useState<ReadonlyArray<Flashcard> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [courseFilter, setCourseFilter] = useState<CourseId | null>(tab.courseId ?? null);
  const [revealed, setRevealed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [reviewedThisSession, setReviewed] = useState(0);
  const [clock, setClock] = useState(() => Date.now());

  useEffect(() => {
    if (tab.courseId) setCourseFilter(tab.courseId);
  }, [tab.courseId]);

  const aliveRef = useRef(true);
  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  const connected = mode === "offline" || status.kind === "open";
  const load = useCallback(() => {
    setError(null);
    transport.call("flashcards.list", {}).then(
      (list) => aliveRef.current && setCards(list),
      (e) => aliveRef.current && setError(errorMessage(e)),
    );
  }, [transport]);
  useEffect(() => {
    if (connected) load();
  }, [connected, load]);
  // Learning steps are minutes long: re-check what's due whenever the app clock ticks.
  useEffect(() => setClock(Date.now()), [now]);

  const courseIds = useMemo(
    () =>
      Array.from(
        new Set((cards ?? []).map((c) => c.courseId).filter((id): id is CourseId => Boolean(id))),
      ),
    [cards],
  );
  const scoped = useMemo(
    () => (cards ?? []).filter((c) => !courseFilter || c.courseId === courseFilter),
    [cards, courseFilter],
  );
  const due = useMemo(
    () =>
      scoped
        .filter((c) => isFlashcardDue(c, new Date(clock)))
        .sort((a, b) => a.dueAt.localeCompare(b.dueAt)),
    [scoped, clock],
  );
  const current = due[0] ?? null;
  const nextUp = useMemo(
    () =>
      [...scoped]
        .filter((c) => !isFlashcardDue(c, new Date(clock)))
        .sort((a, b) => a.dueAt.localeCompare(b.dueAt))[0],
    [scoped, clock],
  );

  useEffect(() => setRevealed(false), [current?.id]);

  const preview = useMemo(() => {
    if (!current) return null;
    const at = new Date(clock);
    return RATINGS.map((r) => ({
      ...r,
      interval: intervalLabel(at.getTime(), scheduleFlashcardReview(current, r.rating, at).dueAt),
    }));
  }, [current, clock]);

  const rate = useCallback(
    async (rating: FsrsRating) => {
      if (!current || busy) return;
      setBusy(true);
      setError(null);
      try {
        const next = await transport.call("flashcards.review", { id: current.id, rating });
        setCards((list) => (list ?? []).map((c) => (c.id === next.id ? next : c)));
        setReviewed((n) => n + 1);
        setClock(Date.now());
        notifyFlashcardsChanged();
      } catch (err) {
        setError(errorMessage(err));
      } finally {
        setBusy(false);
      }
    },
    [current, busy, transport],
  );

  useEffect(() => {
    if (!active || !current) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || isTypingTarget(e.target))
        return;
      if (!revealed && (e.key === " " || e.key === "Enter")) {
        e.preventDefault();
        setRevealed(true);
      } else if (revealed && /^[1-4]$/.test(e.key)) {
        e.preventDefault();
        void rate(Number(e.key) as FsrsRating);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, current, revealed, rate]);

  const course = current?.courseId
    ? semester?.courses.find((c) => c.id === current.courseId)
    : undefined;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-10 flex-none flex-wrap items-center gap-1.5 border-b border-border/70 px-3 py-1.5">
        <Layers className="size-3.5 text-muted-foreground" />
        <span className="text-[0.8125rem] font-medium">Review</span>
        <span className="text-xs tabular-nums text-muted-foreground">
          {cards === null
            ? "…"
            : `${due.length} due · ${scoped.length} card${scoped.length === 1 ? "" : "s"}`}
          {reviewedThisSession > 0 ? ` · ${reviewedThisSession} done` : ""}
        </span>
        {courseIds.length > 1 && (
          <div
            role="radiogroup"
            aria-label="Course"
            className="ml-auto flex flex-wrap items-center gap-1"
          >
            <button
              type="button"
              role="radio"
              aria-checked={courseFilter === null}
              onClick={() => setCourseFilter(null)}
              className={cx(
                "h-5 cursor-pointer rounded-md px-1.5 text-xs transition-colors",
                courseFilter === null
                  ? "bg-accent text-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              All
            </button>
            {courseIds.map((id) => {
              const c = semester?.courses.find((x) => x.id === id);
              return (
                <button
                  key={id}
                  type="button"
                  role="radio"
                  aria-checked={courseFilter === id}
                  onClick={() => setCourseFilter(id)}
                  className={cx(
                    "flex h-5 cursor-pointer items-center gap-1 rounded-md px-1.5 font-mono text-xs transition-colors",
                    courseFilter === id
                      ? "bg-accent text-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  <span
                    aria-hidden
                    className={cx(
                      "size-1.5 rounded-full",
                      c ? COURSE_COLOR[c.color].bar : "bg-muted-foreground",
                    )}
                  />
                  {c?.code ?? "Course"}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {error && (
        <p className="flex flex-none items-center gap-1.5 border-b border-border/70 bg-error-surface px-3 py-1.5 text-xs text-destructive-foreground">
          <AlertCircle className="size-3.5 shrink-0" /> {error}
          <button type="button" className="ml-auto cursor-pointer hover:underline" onClick={load}>
            Retry
          </button>
        </p>
      )}

      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-4">
        {cards === null && !error ? (
          <div className="m-auto flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" /> Loading deck…
          </div>
        ) : scoped.length === 0 ? (
          <div className="m-auto max-w-xs text-center">
            <Layers className="mx-auto mb-2 size-5 text-muted-foreground" />
            <p className="text-sm font-medium">No flashcards yet</p>
            <p className="mt-1 text-xs text-muted-foreground">
              Ask Hayzen to “make flashcards from my Confused highlights” and they land here, linked
              to their source page.
            </p>
          </div>
        ) : !current ? (
          <div className="m-auto max-w-xs text-center">
            <PartyPopper className="mx-auto mb-2 size-5 text-success" />
            <p className="text-sm font-medium">All caught up</p>
            <p className="mt-1 text-xs text-muted-foreground">
              {nextUp
                ? `Next card is due in ${intervalLabel(clock, nextUp.dueAt)}.`
                : "Nothing scheduled."}
            </p>
          </div>
        ) : (
          <div className="mx-auto flex w-full max-w-xl flex-1 flex-col">
            <div className="flex items-center gap-1.5 pb-2 text-xs text-muted-foreground">
              <CourseTag course={course} />
              <span className="capitalize">{current.state}</span>
              {current.reps > 0 && (
                <span className="tabular-nums">
                  · {current.reps} review{current.reps === 1 ? "" : "s"}
                </span>
              )}
              {current.materialId && (
                <button
                  type="button"
                  onClick={() =>
                    current.materialId && openMaterialTab(current.materialId, current.pageNumber)
                  }
                  className="ml-auto inline-flex cursor-pointer items-center gap-0.5 hover:text-foreground"
                >
                  Open source page{current.pageNumber ? ` ${current.pageNumber}` : ""}{" "}
                  <ArrowUpRight className="size-3" />
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={() => setRevealed((r) => !r)}
              aria-label={revealed ? "Hide answer" : "Show answer"}
              className="group flex min-h-48 flex-1 cursor-pointer flex-col rounded-xl border border-border bg-card p-5 text-left shadow-xs/5 transition-colors hover:border-border/100 hover:bg-card/80"
            >
              <p className="text-[0.95rem] font-medium leading-relaxed text-foreground">
                {current.front}
              </p>
              {revealed ? (
                <>
                  <div className="my-4 h-px bg-border" />
                  <p className="enter whitespace-pre-line text-[0.875rem] leading-relaxed text-foreground/85">
                    {current.back}
                  </p>
                </>
              ) : (
                <span className="mt-auto pt-6 text-xs text-muted-foreground">
                  Click or press <Kbd>Space</Kbd> to reveal
                </span>
              )}
            </button>
            {current.tags.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1">
                {current.tags.map((t) => (
                  <span
                    key={t}
                    className="rounded bg-muted/60 px-1.5 py-0.5 text-[0.68rem] text-muted-foreground"
                  >
                    {t}
                  </span>
                ))}
              </div>
            )}
            <div className="mt-4 grid grid-cols-4 gap-1.5">
              {revealed && preview ? (
                preview.map((r) => (
                  <Button
                    key={r.rating}
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    onClick={() => void rate(r.rating)}
                    className="h-auto flex-col gap-0 py-1.5"
                  >
                    <span className={cx("text-xs font-semibold", r.className)}>{r.label}</span>
                    <span className="text-[0.68rem] font-normal tabular-nums text-muted-foreground">
                      {r.interval} · {r.rating}
                    </span>
                  </Button>
                ))
              ) : (
                <Button className="col-span-4" size="sm" onClick={() => setRevealed(true)}>
                  <RotateCcw /> Show answer
                </Button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
