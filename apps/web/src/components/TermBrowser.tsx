import type { ArchivedTerm, CourseMaterial, RpcOutput, SemesterView } from "@hayzen/contracts";
import { evaluateCourseGrades } from "@hayzen/core";
import { useEffect, useState, type ReactNode } from "react";
import { CourseTag, EmptyNote, PageHeader } from "~/components/bits";
import { Button } from "~/components/ui/button";
import { pct } from "~/lib/format";
import { errorMessage } from "~/rpc/client";
import { useHayzen } from "~/state/store";

export function TermBrowser({ revision, children }: { revision: number; children: ReactNode }) {
  const { transport } = useHayzen();
  const [terms, setTerms] = useState<ArchivedTerm[]>([]);
  const [selected, setSelected] = useState("");
  const [failure, setFailure] = useState("");

  useEffect(() => {
    let valid = true;
    transport.call("terms.list", {}).then(
      (rows) => {
        if (!valid) return;
        setTerms(rows);
        setFailure("");
        setSelected((cur) => (rows.some((t) => t.id === cur) ? cur : ""));
      },
      (e) => {
        if (valid) setFailure(errorMessage(e));
      },
    );
    return () => {
      valid = false;
    };
  }, [transport, revision]);

  return (
    <>
      {failure && (
        <p role="status" className="mb-3 text-[0.75rem] text-fg-muted">
          Could not list past terms: {failure}
        </p>
      )}
      {terms.length > 0 && (
        <label className="mb-4 flex flex-wrap items-center gap-2 text-[0.8125rem] text-fg-muted">
          Viewing term
          <select
            className="rounded border border-line bg-surface px-2 py-1 text-fg"
            value={selected}
            onChange={(e) => setSelected(e.target.value)}
          >
            <option value="">Current semester</option>
            {terms.map((t) => (
              <option key={t.id} value={t.id}>
                {t.label} · archive
              </option>
            ))}
          </select>
        </label>
      )}
      {selected ? <ArchivedCourses key={selected} termId={selected} /> : children}
    </>
  );
}

function ArchivedCourses({ termId }: { termId: string }) {
  const { transport } = useHayzen();
  const [data, setData] = useState<[SemesterView, RpcOutput<"terms.study">] | null>(null);
  const [failure, setFailure] = useState("");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let valid = true;
    setData(null);
    setFailure("");
    Promise.all([
      transport.call("terms.read", { termId }),
      transport.call("terms.study", { termId }),
    ]).then(
      (res) => {
        if (valid) setData(res);
      },
      (e) => {
        if (valid) setFailure(errorMessage(e));
      },
    );
    return () => {
      valid = false;
    };
  }, [termId, transport, attempt]);

  if (failure) {
    return (
      <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-bad">
        <span>Could not open the archive: {failure}</span>
        <Button size="sm" variant="outline" onClick={() => setAttempt((n) => n + 1)}>
          Retry
        </Button>
      </div>
    );
  }
  if (!data)
    return (
      <p role="status" className="text-sm text-fg-muted">
        Opening archived semester…
      </p>
    );

  const [sem, study] = data;
  const courseCodeById = new Map(sem.courses.map((c) => [c.id, c.code]));
  const materialCourseById = new Map(study.materials.map((m) => [m.id, m.courseId]));

  return (
    <section className="enter space-y-4">
      <div>
        <span className="eyebrow">Read-only archive</span>
        <PageHeader
          title={sem.termLabel}
          note="Browsing this term doesn't change Today, notifications or your next sync."
        />
      </div>
      {sem.courses.length === 0 && <EmptyNote>No courses were recorded in this term.</EmptyNote>}
      {sem.courses.map((course) => {
        const assessments = sem.assessments.filter((a) => a.courseId === course.id);
        const grade = evaluateCourseGrades(course, assessments).summary.currentPercent;
        const materials = study.materials.filter((m) => m.courseId === course.id);
        const flashcards = study.flashcards.filter(
          (c) =>
            c.courseId === course.id ||
            (c.materialId ? materialCourseById.get(c.materialId) === course.id : false),
        );
        return (
          <details key={course.id} className="card px-4 py-3">
            <summary className="flex cursor-pointer flex-wrap items-center gap-2 font-medium">
              <CourseTag course={course} />
              <span>{course.name}</span>
              {grade !== null && <span className="nums text-fg-muted">({pct(grade)})</span>}
            </summary>
            {assessments.length > 0 && (
              <>
                <h2 className="eyebrow mt-4">Assessments</h2>
                <ul className="my-1">
                  {assessments.map((a) => (
                    <li
                      key={a.id}
                      className="flex justify-between gap-3 border-b border-line py-1 text-sm"
                    >
                      <span>{a.title}</span>
                      <span className="nums">{a.score === null ? "Not graded" : pct(a.score)}</span>
                    </li>
                  ))}
                </ul>
              </>
            )}
            {course.syllabus && (
              <details className="mt-3 text-sm">
                <summary className="cursor-pointer font-medium">Course outline</summary>
                <ul className="mt-1 space-y-1">
                  {course.syllabus.facts.map((f, i) => (
                    <li key={`${f.topic}:${f.page}:${i}`}>
                      <strong>{f.topic}:</strong> {f.detail} (p. {f.page})
                    </li>
                  ))}
                </ul>
              </details>
            )}
            {materials.length > 0 && (
              <>
                <h2 className="eyebrow mt-3">Materials &amp; notes</h2>
                {materials.map((m) => (
                  <ArchiveMaterial key={m.id} termId={termId} material={m} />
                ))}
              </>
            )}
            {flashcards.length > 0 && (
              <>
                <h2 className="eyebrow mt-3">Flashcards</h2>
                {flashcards.map((c) => (
                  <details key={c.id} className="my-1 text-sm">
                    <summary className="cursor-pointer">{c.front}</summary>
                    <p className="mt-1 text-fg-muted">{c.back}</p>
                  </details>
                ))}
              </>
            )}
          </details>
        );
      })}
      {(sem.tasks.length > 0 || sem.exams.length > 0 || sem.meetings.length > 0) && (
        <details className="card px-4 py-3 text-sm">
          <summary className="cursor-pointer font-medium">Archived schedule and tasks</summary>
          <div className="mt-2 space-y-1 text-fg-muted">
            {sem.exams.map((e) => (
              <p key={e.id}>
                {e.date} · {e.courseCode} · {e.title}
              </p>
            ))}
            {sem.meetings.map((m) => (
              <p key={m.id}>
                {m.day} {m.startTime}–{m.endTime} ·{" "}
                {m.courseCode || courseCodeById.get(m.courseId) || m.kind}
              </p>
            ))}
            {sem.tasks.map((t) => (
              <p key={t.id}>
                {t.done ? "Completed" : "Open at rollover"} · {t.title}
              </p>
            ))}
          </div>
        </details>
      )}
    </section>
  );
}

function ArchiveMaterial({ termId, material: m }: { termId: string; material: CourseMaterial }) {
  const { transport } = useHayzen();
  const [open, setOpen] = useState(false);
  const [pageNumber, setPageNumber] = useState(1);
  const [content, setContent] = useState<RpcOutput<"terms.page"> | null>(null);
  const [failure, setFailure] = useState("");

  useEffect(() => {
    if (!open) return;
    let valid = true;
    setContent(null);
    setFailure("");
    transport.call("terms.page", { termId, materialId: m.id, pageNumber }).then(
      (res) => {
        if (valid) setContent(res);
      },
      (e) => {
        if (valid) setFailure(errorMessage(e));
      },
    );
    return () => {
      valid = false;
    };
  }, [open, m.id, pageNumber, termId, transport]);

  const href = m.sha256 ? transport.fileUrl(m.sha256) : null;
  const pageCount = Math.max(1, m.pageCount);

  return (
    <details className="my-2 text-sm" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className="cursor-pointer">{m.title || m.fileName}</summary>
      <div className="mt-2 space-y-2">
        {href && (
          <a download={m.fileName} href={href} referrerPolicy="no-referrer" className="underline">
            Save original file
          </a>
        )}
        {pageCount > 1 && (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={pageNumber <= 1}
              onClick={() => setPageNumber((p) => p - 1)}
            >
              Previous
            </Button>
            <span className="nums text-fg-muted">
              Page {pageNumber} of {pageCount}
            </span>
            <Button
              size="sm"
              variant="outline"
              disabled={pageNumber >= pageCount}
              onClick={() => setPageNumber((p) => p + 1)}
            >
              Next
            </Button>
          </div>
        )}
        {failure ? (
          <p role="alert" className="text-bad">
            {failure}
          </p>
        ) : !content ? (
          <p role="status" className="text-fg-muted">
            Loading page…
          </p>
        ) : (
          <>
            <p className="max-h-64 overflow-auto whitespace-pre-wrap">
              {content.text || "No extracted page text."}
            </p>
            {content.annotations.map((a) => (
              <div key={a.id} className="border-l-2 border-line pl-2">
                <strong>{a.tag}</strong> {a.quote} {a.comment || a.ocrText}
                {a.strokes.length > 0 && (
                  <svg
                    aria-label="Archived handwriting"
                    role="img"
                    viewBox="0 0 1 1"
                    className="my-1 h-40 w-40 bg-white"
                  >
                    {a.strokes.map((s, i) => (
                      <polyline
                        key={i}
                        fill="none"
                        stroke={s.color}
                        strokeWidth={s.width}
                        points={s.points.map((p) => `${p[0]},${p[1]}`).join(" ")}
                      />
                    ))}
                  </svg>
                )}
              </div>
            ))}
          </>
        )}
      </div>
    </details>
  );
}
