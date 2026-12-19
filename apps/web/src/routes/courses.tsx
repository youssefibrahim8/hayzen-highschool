import {
  classifyUrgency,
  dueSortKeyMs,
  evaluateCourseGrades,
  getLocalParts,
  universityLetterGrade,
} from "@hayzen/core";
import { Link } from "@tanstack/react-router";
import type { Course, MaterialSearchHit, MaterialsMeaningSearch } from "@hayzen/contracts";
import { Loader2, MapPin, MessageSquareText, Plus, Search, Timer, X } from "lucide-react";
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { CourseTag, EmptyNote, PageHeader, Progress, UrgencyTag } from "~/components/bits";
import { TermBrowser } from "~/components/TermBrowser";
import { Button } from "~/components/ui/button";
import {
  COURSE_COLOR,
  countdownLabel,
  cx,
  daysBetween,
  formatDay,
  MEETING_KIND_SHORT,
  pct,
  WEEK_ORDER,
  clockLabel,
  dueLabel,
} from "~/lib/format";
import { examCourse } from "~/lib/schedule";
import { courseContextItem, setDragContext } from "~/lib/studyContext";
import { errorMessage } from "~/rpc/client";
import { useHayzen, useNow, useSemester, useStudy, useUi } from "~/state/store";

/** FTS5 snippets mark matched terms with [brackets]; render them as highlights. */
function Snippet({ text }: { readonly text: string }): ReactNode {
  const parts = text.split(/\[([^\]\n]{1,120})\]/g);
  return parts.map((part, i) =>
    i % 2 === 1 ? (
      <mark key={i} className="rounded-[3px] bg-brand-soft px-0.5 text-brand-ink">
        {part}
      </mark>
    ) : (
      <Fragment key={i}>{part}</Fragment>
    ),
  );
}

type SearchState =
  | { readonly status: "idle" }
  | { readonly status: "loading"; readonly query: string; readonly meaning?: boolean }
  | {
      readonly status: "done";
      readonly query: string;
      readonly hits: ReadonlyArray<MaterialSearchHit>;
      readonly meaning?: MaterialsMeaningSearch;
    }
  | { readonly status: "error"; readonly query: string; readonly message: string };

const meaningFallback = {
  unavailable:
    "Couldn’t reach Ollama with nomic-embed-text:v1.5 installed. Showing keyword matches.",
  busy: "Ollama is still finishing another search. Showing keyword matches.",
  empty: "No downloaded text to search by meaning. Showing keyword matches.",
};

/** Search slides, PDFs and notes; a hit opens that exact page. */
function MaterialsSearch() {
  const semester = useSemester();
  const { transport, mode } = useHayzen();
  const { materials, materialsLoaded, openMaterialTab } = useStudy();
  const [query, setQuery] = useState("");
  const [state, setState] = useState<SearchState>({ status: "idle" });
  const seq = useRef(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const courses = useMemo(
    () => new Map(semester.courses.map((c) => [c.id, c])),
    [semester.courses],
  );
  const materialById = useMemo(() => new Map(materials.map((m) => [m.id, m])), [materials]);

  useEffect(() => {
    const q = query.trim();
    const id = ++seq.current;
    if (q.length < 2) {
      setState({ status: "idle" });
      return;
    }
    const timer = setTimeout(() => {
      if (id !== seq.current) return;
      setState({ status: "loading", query: q });
      transport.call("materials.search", { query: q.slice(0, 300), limit: 8 }).then(
        (hits) => id === seq.current && setState({ status: "done", query: q, hits }),
        (e) =>
          id === seq.current && setState({ status: "error", query: q, message: errorMessage(e) }),
      );
    }, 250);
    return () => clearTimeout(timer);
  }, [query, transport]);

  async function searchByMeaning() {
    const q = query.trim();
    const id = ++seq.current;
    setState({ status: "loading", query: q, meaning: true });
    try {
      const meaning = await transport.call("materials.searchByMeaning", { query: q, limit: 8 });
      if (id === seq.current) setState({ status: "done", query: q, hits: meaning.hits, meaning });
    } catch (e) {
      if (id === seq.current) setState({ status: "error", query: q, message: errorMessage(e) });
    }
  }
  const { meaning } = state.status === "done" ? state : {};

  if (!materialsLoaded || materials.length === 0) return null;
  const hits = state.status === "done" ? state.hits : [];
  // Group by course in best-rank order; a single-course result stays one plain list.
  const groupMap = new Map<
    string,
    { key: string; course: Course | undefined; hits: MaterialSearchHit[] }
  >();
  for (const hit of hits) {
    const key = hit.courseId ?? "__none__";
    const g = groupMap.get(key) ?? {
      key,
      course: hit.courseId ? courses.get(hit.courseId) : undefined,
      hits: [],
    };
    g.hits.push(hit);
    groupMap.set(key, g);
  }
  const groups = [...groupMap.values()];
  const grouped = groups.length > 1;

  return (
    <div className="mb-6">
      <div className="card flex items-center gap-2 px-3 focus-within:border-line-strong">
        {state.status === "loading" ? (
          <Loader2 size={14} className="flex-none animate-spin text-fg-subtle" />
        ) : (
          <Search size={14} className="flex-none text-fg-subtle" />
        )}
        <input
          ref={inputRef}
          type="search"
          value={query}
          maxLength={300}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") setQuery("");
          }}
          placeholder="Search across all slides, PDFs & notes…"
          aria-label="Search course materials"
          className="h-9 min-w-0 flex-1 bg-transparent text-[0.8125rem] outline-none placeholder:text-fg-subtle focus-visible:outline-none [&::-webkit-search-cancel-button]:hidden"
        />
        {query && (
          <button
            type="button"
            aria-label="Clear search"
            onClick={() => {
              setQuery("");
              inputRef.current?.focus();
            }}
            className="btn btn-ghost btn-icon size-6 flex-none"
          >
            <X size={13} />
          </button>
        )}
      </div>
      {mode === "live" && query.trim().length >= 2 && (
        <button
          type="button"
          onClick={() => void searchByMeaning()}
          disabled={state.status === "loading" && state.meaning}
          title="Uses an embedding model in Ollama on this computer"
          className="mt-1.5 rounded px-1 text-[0.75rem] text-fg-muted underline underline-offset-2 hover:text-fg disabled:no-underline"
        >
          Search by meaning
        </button>
      )}
      <div role="status" className="px-1 text-[0.75rem] text-fg-subtle">
        {state.status === "loading" && state.meaning && "Looking for related passages…"}
        {meaning?.mode === "lexical" && meaningFallback[meaning.reason]}
        {meaning?.mode === "hybrid" &&
          meaning.limited &&
          "Meaning search covered a sample of pages; keyword matches cover everything."}
      </div>
      {state.status === "error" && <p className="mt-2 text-[0.75rem] text-bad">{state.message}</p>}
      {state.status === "done" && hits.length === 0 && (
        <p className="mt-2 px-1 text-[0.75rem] text-fg-subtle">
          No passages match “{state.query}”. Files that are only listed (not downloaded yet) aren't
          searchable until you open them once.
        </p>
      )}
      {groups.length > 0 && (
        <ul className="card divided mt-2 overflow-hidden" aria-label="Material search results">
          {groups.map((g) => (
            <Fragment key={g.key}>
              {grouped && (
                <li className="flex items-center gap-2 bg-surface-2/60 px-3.5 py-1.5">
                  {g.course ? (
                    <CourseTag course={g.course} className="flex-none" />
                  ) : (
                    <span className="eyebrow text-[0.6rem]">Other materials</span>
                  )}
                  {g.course && (
                    <span className="min-w-0 truncate text-[0.72rem] font-medium text-fg-muted">
                      {g.course.name}
                    </span>
                  )}
                  <span className="nums ml-auto flex-none text-[0.68rem] text-fg-subtle">
                    {g.hits.length} match{g.hits.length === 1 ? "" : "es"}
                  </span>
                </li>
              )}
              {g.hits.map((hit) => (
                <li key={`${hit.materialId}:${hit.pageNumber}`}>
                  <button
                    type="button"
                    onClick={() => openMaterialTab(hit.materialId, hit.pageNumber)}
                    title="Open this page in the Side View"
                    className="group block w-full cursor-pointer px-3.5 py-2 text-left transition-colors hover:bg-hover focus-visible:bg-hover"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      {!grouped && <CourseTag course={g.course} className="flex-none" />}
                      <span className="min-w-0 truncate text-[0.8125rem] font-medium group-hover:text-brand-ink">
                        {hit.title || materialById.get(hit.materialId)?.fileName}
                      </span>
                      <span className="nums ml-auto flex-none font-mono text-[0.68rem] text-fg-subtle">
                        p.{hit.pageNumber}
                      </span>
                    </div>
                    {hit.heading && (
                      <p className="mt-0.5 truncate text-[0.72rem] font-medium text-fg-muted">
                        {hit.heading}
                      </p>
                    )}
                    <p className="mt-0.5 line-clamp-2 text-[0.75rem] leading-relaxed text-fg-muted">
                      <Snippet text={hit.snippet} />
                    </p>
                  </button>
                </li>
              ))}
            </Fragment>
          ))}
        </ul>
      )}
    </div>
  );
}

export default function CoursesPage() {
  const semester = useSemester();
  return (
    <TermBrowser key={`${semester.origin}:${semester.universityId}`} revision={semester.revision}>
      <LiveCourses />
    </TermBrowser>
  );
}

function LiveCourses() {
  const semester = useSemester();
  const now = useNow();
  const { settings, mode } = useHayzen();
  const { setAddDialog, setConnectOpen } = useUi();
  const tz = settings?.timezone ?? "America/Toronto";
  const today = getLocalParts(now, tz).date;

  const cards = useMemo(
    () =>
      semester.courses.map((course) => {
        const items = semester.assessments.filter((a) => a.courseId === course.id);
        const grades = evaluateCourseGrades(course, items);
        const next = items
          .filter(
            (a) =>
              a.score === null &&
              (a.state === "upcoming" || a.state === "missing") &&
              Boolean(a.due) &&
              !classifyUrgency(a, now, tz).missed,
          )
          .sort((a, b) => dueSortKeyMs(a.due) - dueSortKeyMs(b.due))[0];
        const exam = (semester.exams ?? [])
          .filter((e) => e.date >= today && examCourse(semester, e)?.id === course.id)
          .sort((a, b) => a.date.localeCompare(b.date))[0];
        const meetings = semester.meetings
          .filter((m) => m.courseId === course.id)
          .sort(
            (a, b) =>
              WEEK_ORDER.indexOf(a.day) - WEEK_ORDER.indexOf(b.day) ||
              a.startTime.localeCompare(b.startTime),
          );
        return { course, grades, next, exam, meetings, count: items.length };
      }),
    [semester, today, now, tz],
  );

  return (
    <div className="enter">
      <PageHeader
        title="Courses & Grades"
        note={semester.termLabel || undefined}
        actions={
          semester.courses.length > 0 ? (
            <Button size="sm" variant="outline" onClick={() => setAddDialog("assessment")}>
              <Plus /> Assessment
            </Button>
          ) : undefined
        }
      />
      <MaterialsSearch />
      {cards.length === 0 ? (
        <EmptyNote
          action={
            mode === "live" ? (
              <Button size="sm" onClick={() => setConnectOpen(true)}>
                Connect your school
              </Button>
            ) : undefined
          }
        >
          Courses appear here after your first sync.
        </EmptyNote>
      ) : (
        <div className="@container">
          <ul className="grid gap-3 @[640px]:grid-cols-2">
            {cards.map(({ course, grades, next, exam, meetings, count }) => {
              const s = grades.summary;
              const current = s.currentPercent;
              const urgency = next ? classifyUrgency(next, now, tz) : null;
              const unreadFeedback = course.lmsUpdates?.unreadFeedback ?? 0;
              const days = Array.from(new Set(meetings.map((m) => m.day)));
              return (
                <li key={course.id} className="min-w-0">
                  <Link
                    to="/courses/$courseId"
                    params={{ courseId: course.id }}
                    draggable
                    onDragStart={(e) => setDragContext(e, courseContextItem(course))}
                    title={`Open ${course.code} · drag onto the composer to ask about it`}
                    className="card group relative flex h-full flex-col overflow-hidden transition-colors hover:border-line-strong hover:bg-surface-2/40"
                  >
                    <span
                      aria-hidden
                      className={cx(
                        "absolute inset-y-0 left-0 w-[3px]",
                        COURSE_COLOR[course.color].bar,
                      )}
                    />
                    <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2 px-4 pb-3 pt-3.5">
                      <div className="min-w-[min(100%,9rem)] flex-1">
                        <CourseTag course={course} />
                        <h2
                          title={course.name}
                          className="mt-1.5 line-clamp-2 text-[0.9rem] font-semibold group-hover:text-brand-ink"
                        >
                          {course.name}
                        </h2>
                        <p className="mt-0.5 truncate text-[0.72rem] text-fg-subtle">
                          {course.instructor ?? "Instructor not listed"}
                          {days.length > 0 && (
                            <span className="font-mono">
                              {" "}
                              · {days.join("/")}{" "}
                              {meetings[0] ? clockLabel(meetings[0].startTime) : ""}
                            </span>
                          )}
                        </p>
                      </div>
                      <div className="flex-none text-right">
                        {current === null ? (
                          <span className="text-[0.72rem] text-fg-subtle">No grades yet</span>
                        ) : (
                          <>
                            <div className="nums text-[1.15rem] font-semibold leading-none">
                              {pct(current)}{" "}
                              <span className="text-[0.8rem] text-fg-muted">
                                {universityLetterGrade(current, course.universityId)}
                              </span>
                            </div>
                            <div className="nums mt-1 text-[0.65rem] text-fg-subtle">
                              {pct(s.gradedWeight, 0)} graded
                            </div>
                          </>
                        )}
                      </div>
                    </div>
                    <div className="px-4">
                      <Progress value={s.gradedWeight / 100} tone="accent" className="h-1" />
                    </div>
                    <div className="mt-auto space-y-1.5 px-4 pb-3 pt-3 text-[0.75rem]">
                      {unreadFeedback > 0 && (
                        <p className="flex items-center gap-1.5 font-medium text-brand-ink">
                          <MessageSquareText size={12} aria-hidden /> {unreadFeedback} new feedback
                          on Brightspace
                        </p>
                      )}
                      {next && urgency ? (
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                          <UrgencyTag urgency={urgency.status} daysUntil={urgency.daysUntil} />
                          <span
                            className="min-w-[min(100%,10rem)] flex-1 truncate"
                            title={next.title}
                          >
                            {next.title}
                          </span>
                          <span className="nums flex-none text-fg-subtle">
                            {dueLabel(next.due, now, next.due?.tz)}
                          </span>
                        </div>
                      ) : (
                        <p className="text-fg-subtle">
                          {count === 0 ? "No assessments yet." : "Nothing dated coming up."}
                        </p>
                      )}
                      {exam && (
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-fg-muted">
                          <span className="chip bg-warn-soft text-warn">
                            <Timer size={10} /> {countdownLabel(daysBetween(today, exam.date))}
                          </span>
                          <span className="nums min-w-[min(100%,10rem)] flex-1 truncate">
                            {exam.examType}
                            {exam.deferral?.status === "submitted" ? " (tentative)" : ""} ·{" "}
                            {formatDay(exam.date)}{" "}
                            {exam.deferral?.timeTba ? "Time TBA" : clockLabel(exam.startTime)}
                          </span>
                          {exam.location && (
                            <span className="inline-flex flex-none items-center gap-1 text-fg-subtle">
                              <MapPin size={11} /> {exam.location}
                            </span>
                          )}
                        </div>
                      )}
                      {meetings.length > 0 && !exam && (
                        <div className="flex flex-wrap gap-1">
                          {Array.from(new Set(meetings.map((m) => m.kind))).map((k) => (
                            <span key={k} className="chip bg-surface-2 font-mono text-fg-subtle">
                              {MEETING_KIND_SHORT[k]}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}
