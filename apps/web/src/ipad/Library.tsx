import type { Course, CourseId, CourseMaterial, FolderId, NoteFolder } from "@hayzen/contracts";
import { organizeCourseMaterials } from "@hayzen/core";
import {
  ChevronRight,
  CloudDownload,
  Ellipsis,
  FileText,
  Folder,
  FolderPlus,
  Image as ImageIcon,
  Loader2,
  NotebookPen,
  Plus,
  Search,
  X,
} from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { COURSE_COLOR, cx } from "~/lib/format";

/** What the iPad can open and write on. Slides and docs still open on the desktop. */
export function isWritable(m: CourseMaterial): boolean {
  return (
    m.sourceKind === "notebook" ||
    m.mimeType === "application/pdf" ||
    m.mimeType.startsWith("image/")
  );
}

export function needsDownload(m: CourseMaterial): boolean {
  return (
    m.sourceKind !== "notebook" &&
    !m.sha256 &&
    (m.downloadState === "metadata" || m.downloadState === "error")
  );
}

export interface LibraryActions {
  readonly onOpen: (m: CourseMaterial) => void;
  readonly onNewNotebook: (courseId: CourseId | undefined, folderId: FolderId | undefined) => void;
  readonly onNewFolder: (courseId: CourseId | undefined) => void;
  readonly onEditNotebook: (m: CourseMaterial) => void;
  readonly onEditFolder: (f: NoteFolder) => void;
}

/**
 * The library drawer: classes first, because that's how a student looks for their notes. Each class
 * holds its notebooks and folders, then its course files grouped the way the desktop groups them.
 */
export function Library({
  courses,
  materials,
  folders,
  activeId,
  downloading,
  onClose,
  top,
  ...actions
}: LibraryActions & {
  readonly courses: ReadonlyArray<Course>;
  readonly materials: ReadonlyArray<CourseMaterial>;
  readonly folders: ReadonlyArray<NoteFolder>;
  readonly activeId: string | null;
  readonly downloading: ReadonlySet<string>;
  readonly onClose: () => void;
  readonly top?: ReactNode;
}) {
  const [query, setQuery] = useState("");
  const active = materials.find((m) => m.id === activeId);
  const [open, setOpen] = useState<ReadonlySet<string>>(
    () => new Set([active?.courseId ?? "", active?.folderId ?? ""].filter(Boolean)),
  );
  const toggle = (id: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const q = query.trim().toLowerCase();
  const byCourse = useMemo(() => {
    const map = new Map<string, { notebooks: CourseMaterial[]; files: CourseMaterial[] }>();
    for (const m of materials) {
      if (q && !`${m.title} ${m.fileName} ${m.modulePath}`.toLowerCase().includes(q)) continue;
      const key = m.courseId ?? "";
      const entry = map.get(key) ?? { notebooks: [], files: [] };
      (m.sourceKind === "notebook" ? entry.notebooks : entry.files).push(m);
      map.set(key, entry);
    }
    for (const entry of map.values())
      entry.notebooks.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return map;
  }, [materials, q]);

  const sections: Array<{ readonly id: string; readonly course: Course | null }> = courses.map(
    (c) => ({ id: c.id, course: c }),
  );
  sections.push({ id: "", course: null });

  return (
    <aside className="hz-safe-top flex h-full w-[min(23rem,88vw)] flex-col border-r border-border bg-background shadow-2xl">
      <div className="flex h-12 flex-none items-center gap-2 px-3">
        <h2 className="flex-1 text-[0.95rem] font-semibold tracking-tight">Library</h2>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close library"
          className="grid size-9 cursor-pointer place-items-center rounded-lg text-muted-foreground hover:bg-accent"
        >
          <X className="size-4.5" />
        </button>
      </div>
      <label className="mx-3 mb-2 flex h-9 flex-none items-center gap-2 rounded-lg bg-muted/70 px-2.5 text-sm">
        <Search className="size-4 text-muted-foreground" />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search notes and files"
          className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-muted-foreground"
        />
      </label>
      <nav className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-6">
        {!q && top}
        {sections.map(({ id, course }) => {
          const { notebooks = [], files = [] } = byCourse.get(id) ?? {};
          const courseFolders = folders.filter((f) => (f.courseId ?? "") === id);
          if (q && notebooks.length === 0 && files.length === 0) return null;
          const expanded = open.has(id) || Boolean(q);
          const color = course ? COURSE_COLOR[course.color] : null;
          const courseId = course?.id;
          return (
            <section key={id || "none"} className="mt-1">
              <button
                type="button"
                onClick={() => toggle(id)}
                aria-expanded={expanded}
                className="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 text-left hover:bg-accent/70"
              >
                <span
                  aria-hidden
                  className={cx(
                    "h-6 w-1 flex-none rounded-full",
                    color ? color.bar : "bg-muted-foreground/40",
                  )}
                />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-mono text-[0.8rem] font-semibold tracking-tight">
                    {course?.code ?? "No class"}
                  </span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {course?.name ?? "Personal notebooks and loose files"}
                  </span>
                </span>
                <ChevronRight
                  className={cx(
                    "size-4 flex-none text-muted-foreground transition-transform",
                    expanded && "rotate-90",
                  )}
                />
              </button>
              {expanded && (
                <div className="mb-2 ml-3.5 border-l border-border/70 pl-2">
                  <div className="mt-1 flex items-center gap-1 px-2 py-1">
                    <p className="flex-1 text-[0.68rem] font-medium uppercase tracking-wide text-muted-foreground/80">
                      Notes
                    </p>
                    <SmallAction
                      icon={FolderPlus}
                      label="New folder"
                      onClick={() => actions.onNewFolder(courseId)}
                    />
                    <SmallAction
                      icon={Plus}
                      label="New notebook"
                      onClick={() => actions.onNewNotebook(courseId, undefined)}
                    />
                  </div>
                  {courseFolders.map((f) => {
                    const inFolder = notebooks.filter((m) => m.folderId === f.id);
                    if (q && inFolder.length === 0) return null;
                    const folderOpen = open.has(f.id) || Boolean(q);
                    return (
                      <div key={f.id}>
                        <Row
                          icon={Folder}
                          label={f.name}
                          meta={String(inFolder.length)}
                          chevron={folderOpen}
                          onClick={() => toggle(f.id)}
                          onMore={() => actions.onEditFolder(f)}
                        />
                        {folderOpen && (
                          <div className="ml-3 border-l border-border/60 pl-1.5">
                            {inFolder.map((m) => (
                              <Row
                                key={m.id}
                                icon={NotebookPen}
                                label={m.title}
                                active={m.id === activeId}
                                onClick={() => actions.onOpen(m)}
                                onMore={() => actions.onEditNotebook(m)}
                              />
                            ))}
                            <Row
                              icon={Plus}
                              label="New notebook here"
                              muted
                              onClick={() => actions.onNewNotebook(courseId, f.id)}
                            />
                          </div>
                        )}
                      </div>
                    );
                  })}
                  {notebooks
                    .filter((m) => !m.folderId || !courseFolders.some((f) => f.id === m.folderId))
                    .map((m) => (
                      <Row
                        key={m.id}
                        icon={NotebookPen}
                        label={m.title}
                        active={m.id === activeId}
                        onClick={() => actions.onOpen(m)}
                        onMore={() => actions.onEditNotebook(m)}
                      />
                    ))}
                  {notebooks.length === 0 && courseFolders.length === 0 && !q && (
                    <Row
                      icon={Plus}
                      label="Start a notebook"
                      muted
                      onClick={() => actions.onNewNotebook(courseId, undefined)}
                    />
                  )}

                  {organizeCourseMaterials(files, {
                    mode: "category",
                    courseCode: course?.code,
                  }).map((group) => (
                    <div key={group.id} className="mt-1.5">
                      <p className="px-2 py-1 text-[0.68rem] font-medium uppercase tracking-wide text-muted-foreground/80">
                        {group.label}
                      </p>
                      {group.items.map((m) => (
                        <FileRow
                          key={m.id}
                          material={m}
                          active={m.id === activeId}
                          downloading={downloading.has(m.id)}
                          onOpen={() => actions.onOpen(m)}
                        />
                      ))}
                    </div>
                  ))}
                </div>
              )}
            </section>
          );
        })}
      </nav>
    </aside>
  );
}

function SmallAction({
  icon: Icon,
  label,
  onClick,
}: {
  readonly icon: typeof Plus;
  readonly label: string;
  readonly onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className="grid size-8 cursor-pointer place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
    >
      <Icon className="size-4" />
    </button>
  );
}

function Row({
  icon: Icon,
  label,
  meta,
  active = false,
  muted = false,
  chevron,
  onClick,
  onMore,
}: {
  readonly icon: typeof Plus;
  readonly label: string;
  readonly meta?: string;
  readonly active?: boolean;
  readonly muted?: boolean;
  readonly chevron?: boolean;
  readonly onClick: () => void;
  readonly onMore?: () => void;
}) {
  return (
    <div
      className={cx(
        "flex min-h-10 items-center rounded-md",
        active ? "bg-primary/12" : "hover:bg-accent/70",
      )}
    >
      <button
        type="button"
        onClick={onClick}
        className={cx(
          "flex min-h-10 min-w-0 flex-1 cursor-pointer items-center gap-2 px-2 text-left text-[0.84rem]",
          muted && "text-muted-foreground",
        )}
      >
        <Icon className="size-4 flex-none text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate">{label}</span>
        {meta && <span className="text-xs tabular-nums text-muted-foreground">{meta}</span>}
        {chevron !== undefined && (
          <ChevronRight
            className={cx(
              "size-3.5 flex-none text-muted-foreground transition-transform",
              chevron && "rotate-90",
            )}
          />
        )}
      </button>
      {onMore && (
        <button
          type="button"
          aria-label={`Edit ${label}`}
          onClick={onMore}
          className="grid size-9 flex-none cursor-pointer place-items-center rounded-md text-muted-foreground hover:text-foreground"
        >
          <Ellipsis className="size-4" />
        </button>
      )}
    </div>
  );
}

function FileRow({
  material: m,
  active,
  downloading,
  onOpen,
}: {
  readonly material: CourseMaterial;
  readonly active: boolean;
  readonly downloading: boolean;
  readonly onOpen: () => void;
}) {
  const writable = isWritable(m);
  const Icon = m.mimeType.startsWith("image/") ? ImageIcon : FileText;
  return (
    <button
      type="button"
      disabled={!writable}
      onClick={onOpen}
      title={writable ? m.title : "Open this file on your computer"}
      className={cx(
        "flex min-h-10 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left text-[0.84rem] disabled:cursor-default disabled:opacity-45",
        active ? "bg-primary/12 text-foreground" : "hover:bg-accent/70",
      )}
    >
      <Icon className="size-4 flex-none text-muted-foreground" />
      <span className="min-w-0 flex-1 truncate">{m.title}</span>
      {downloading ? (
        <Loader2 className="size-3.5 flex-none animate-spin text-muted-foreground" />
      ) : (
        writable &&
        needsDownload(m) && (
          <CloudDownload
            className="size-3.5 flex-none text-muted-foreground"
            aria-label="Downloads when opened"
          />
        )
      )}
    </button>
  );
}
