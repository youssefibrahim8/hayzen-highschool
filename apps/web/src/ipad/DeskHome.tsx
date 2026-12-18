import type { Course, CourseMaterial } from "@hayzen/contracts";
import { FileText, NotebookPen, PanelLeft, Plus, type LucideIcon } from "lucide-react";
import { COURSE_COLOR, cx } from "~/lib/format";
import { deskShelf } from "./classMode";

/**
 * Nothing open yet: the class's recent notebooks and lectures (or, outside class, everything
 * recent) one tap away, instead of an empty desk pointing at the library.
 */
export function DeskHome({
  course,
  courses,
  materials,
  message,
  onOpen,
  onNew,
  onLibrary,
}: {
  readonly course: Course | undefined;
  readonly courses: ReadonlyArray<Course>;
  readonly materials: ReadonlyArray<CourseMaterial>;
  readonly message: string | null;
  readonly onOpen: (m: CourseMaterial) => void;
  readonly onNew: () => void;
  readonly onLibrary: () => void;
}) {
  const shelf = deskShelf(materials, course?.id ?? null);
  const codeOf = (m: CourseMaterial) =>
    course ? undefined : courses.find((c) => c.id === m.courseId);
  return (
    <div className="hz-desk min-h-0 flex-1 overflow-auto">
      <div className="mx-auto w-full max-w-3xl px-8 pt-14 pb-28">
        {course ? (
          <>
            <p className={cx("font-mono text-sm font-bold", COURSE_COLOR[course.color].text)}>
              {course.code}
            </p>
            <h2 className="mt-1 font-display text-[1.9rem] leading-tight font-bold">
              {course.name}
            </h2>
          </>
        ) : (
          <h2 className="font-display text-[1.9rem] leading-tight font-bold">
            Pick up where you left off
          </h2>
        )}
        {message && <p className="mt-2 text-sm text-destructive-foreground">{message}</p>}

        <div className="mt-8 grid gap-8 md:grid-cols-2">
          <Shelf
            title="Notes"
            icon={NotebookPen}
            items={shelf.notes}
            empty="No notebooks yet."
            codeOf={codeOf}
            meta={(m) => shortDate(m.updatedAt)}
            onOpen={onOpen}
          />
          <Shelf
            title="Lectures"
            icon={FileText}
            items={shelf.lectures}
            empty={
              course ? `No ${course.code} files on this computer yet.` : "No lecture files yet."
            }
            codeOf={codeOf}
            meta={(m) => (m.pageCount > 0 ? `${m.pageCount} pages` : "")}
            onOpen={onOpen}
          />
        </div>

        <div className="mt-8 flex gap-2">
          <button
            type="button"
            onClick={onNew}
            className="flex h-10 cursor-pointer items-center gap-2 rounded-[10px] border-[1.5px] border-(--button-edge) bg-(--button) px-4 text-sm font-semibold text-(--button-foreground)"
          >
            <Plus className="size-4" /> New notebook
          </button>
          <button
            type="button"
            onClick={onLibrary}
            className="flex h-10 cursor-pointer items-center gap-2 rounded-[10px] px-4 text-sm font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <PanelLeft className="size-4" /> Library
          </button>
        </div>
      </div>
    </div>
  );
}

function Shelf({
  title,
  icon: Icon,
  items,
  empty,
  codeOf,
  meta,
  onOpen,
}: {
  readonly title: string;
  readonly icon: LucideIcon;
  readonly items: ReadonlyArray<CourseMaterial>;
  readonly empty: string;
  readonly codeOf: (m: CourseMaterial) => Course | undefined;
  readonly meta: (m: CourseMaterial) => string;
  readonly onOpen: (m: CourseMaterial) => void;
}) {
  return (
    <section>
      <h3 className="mb-2 text-xs font-semibold text-muted-foreground">{title}</h3>
      {items.length === 0 ? (
        <p className="text-sm text-muted-foreground">{empty}</p>
      ) : (
        <ul className="overflow-hidden rounded-xl border-[1.5px] border-border bg-card">
          {items.map((m) => {
            const c = codeOf(m);
            return (
              <li key={m.id} className="border-b-[1.5px] border-border last:border-b-0">
                <button
                  type="button"
                  onClick={() => onOpen(m)}
                  className="flex min-h-12 w-full cursor-pointer items-center gap-3 px-3.5 text-left text-sm hover:bg-accent"
                >
                  <Icon className="size-4 flex-none text-muted-foreground" />
                  {c && (
                    <span
                      className={cx(
                        "flex-none font-mono text-xs font-bold",
                        COURSE_COLOR[c.color].text,
                      )}
                    >
                      {c.code}
                    </span>
                  )}
                  <span className="min-w-0 flex-1 truncate font-medium">{m.title}</span>
                  <span className="flex-none text-xs tabular-nums text-muted-foreground">
                    {meta(m)}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function shortDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}
