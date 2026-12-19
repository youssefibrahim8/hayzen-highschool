import { NOTEBOOK_MIME_TYPE } from "@hayzen/contracts/protocol";
import type { CourseId, CourseMaterial, MaterialId } from "@hayzen/contracts";
import type { MaterialCategory, OrganizedMaterialGroup } from "@hayzen/core";
import {
  BookOpen,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  ClipboardList,
  CloudDownload,
  FileImage,
  FileText,
  FlaskConical,
  Folder,
  FolderOpen,
  GraduationCap,
  Headphones,
  Loader2,
  NotebookPen,
  Presentation,
  Search,
  Upload,
  X,
  type LucideIcon,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { Button } from "~/components/ui/button";
import { Collapsible, CollapsiblePanel } from "~/components/ui/collapsible";
import { cx } from "~/lib/format";
import { formatBytes, materialContextItem, setDragContext } from "~/lib/studyContext";
import { useHayzen, useStudy } from "~/state/store";

export function MaterialIcon({
  material,
  className,
}: {
  readonly material: Pick<CourseMaterial, "mimeType">;
  readonly className?: string;
}) {
  const cls = cx("size-3.5 shrink-0", className);
  if (material.mimeType.startsWith("image/")) return <FileImage className={cls} />;
  if (material.mimeType.startsWith("audio/")) return <Headphones className={cls} />;
  if (material.mimeType === NOTEBOOK_MIME_TYPE) return <NotebookPen className={cls} />;
  return <FileText className={cls} />;
}

export function materialMeta(m: CourseMaterial): string {
  if (m.mimeType === "application/vnd.hayzen.link") return "Opens in browser";
  const parts: string[] = [];
  if (m.downloadState === "metadata") parts.push("Not downloaded");
  else if (m.downloadState === "downloading") parts.push("Downloading…");
  else if (m.downloadState === "error") parts.push("Download failed");
  if (m.pageCount > 0) parts.push(`${m.pageCount} page${m.pageCount === 1 ? "" : "s"}`);
  if (m.byteSize > 0) parts.push(formatBytes(m.byteSize));
  return parts.join(" · ");
}

/** Last segment of a Brightspace module path ("SYSC 2310 / Week 3 / Slides" → "Slides"). */
function moduleLeaf(modulePath: string | undefined): string | null {
  const parts = (modulePath ?? "").split(/\s*\/\s*/).filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1]! : null;
}

export function materialSubtitle(material: CourseMaterial, hideModulePath = false): string {
  const leaf = hideModulePath ? null : moduleLeaf(material.modulePath);
  const titleKey = material.title.trim().toLowerCase();
  const fileName =
    material.mimeType === NOTEBOOK_MIME_TYPE || material.fileName.trim().toLowerCase() === titleKey
      ? null
      : material.fileName;
  return [leaf, fileName, materialMeta(material) || null].filter(Boolean).join(" · ");
}

/**
 * A material row: click opens it in the Side View, drag attaches it to the AI composer.
 * Outside a folder it names the file's module; inside one, `hideModulePath` keeps it from repeating the folder.
 */
export function MaterialRow({
  material,
  className,
  trailing,
  hideModulePath = false,
}: {
  readonly material: CourseMaterial;
  readonly className?: string;
  readonly trailing?: ReactNode;
  readonly hideModulePath?: boolean;
}) {
  const { openMaterialTab, sideView } = useStudy();
  const { semester } = useHayzen();
  const course = semester?.courses.find((c) => c.id === material.courseId);
  const active = sideView.open && sideView.activeTabId === `material:${material.id}`;
  return (
    <div
      role="button"
      tabIndex={0}
      draggable
      onDragStart={(e) => setDragContext(e, materialContextItem(material, course))}
      onClick={() => openMaterialTab(material.id as MaterialId)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          openMaterialTab(material.id as MaterialId);
        }
      }}
      title={`${material.title}\n${material.modulePath ? `${material.modulePath}\n` : ""}Drag onto the composer to ask about it`}
      className={cx(
        "group/mat flex min-w-0 cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-left outline-none transition-colors hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        active && "bg-accent",
        className,
      )}
    >
      <span className="grid size-7 shrink-0 place-items-center rounded-md border border-border/70 bg-card text-muted-foreground">
        {material.downloadState === "metadata" &&
        material.mimeType !== "application/vnd.hayzen.link" ? (
          <CloudDownload className="size-3.5" />
        ) : (
          <MaterialIcon material={material} />
        )}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[0.8125rem] font-medium text-foreground">
          {material.title}
        </span>
        <span className="block truncate text-xs text-muted-foreground">
          {materialSubtitle(material, hideModulePath)}
        </span>
      </span>
      {trailing}
    </div>
  );
}

/** Hidden file input + button: imports into `courseId` (if any) and opens the first file. */
export function ImportButton({
  courseId,
  label = "Import",
  size = "xs",
  variant = "outline",
  className,
  onError,
}: {
  readonly courseId?: CourseId;
  readonly label?: string;
  readonly size?: "xs" | "sm";
  readonly variant?: "outline" | "ghost";
  readonly className?: string;
  readonly onError?: (message: string | null) => void;
}) {
  const { importFiles, openMaterialTab } = useStudy();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  return (
    <>
      <input
        ref={input}
        type="file"
        multiple
        hidden
        accept=".pdf,.md,.markdown,.txt,.csv,.json,.tex,.png,.jpg,.jpeg,.gif,.webp,.docx,.pptx"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = "";
          if (files.length === 0) return;
          setBusy(true);
          onError?.(null);
          void importFiles(files, courseId)
            .then((res) => {
              const first = res.imported[0];
              if (first) openMaterialTab(first.id);
              if (res.errors.length > 0) onError?.(res.errors.join(" "));
            })
            .finally(() => setBusy(false));
        }}
      />
      <Button
        size={size}
        variant={variant}
        className={className}
        disabled={busy}
        onClick={() => input.current?.click()}
      >
        {busy ? <Loader2 className="animate-spin" /> : <Upload />}
        {label}
      </Button>
    </>
  );
}

// ── Organized library: shared grouping mode, toolbar and collapsible folders ──

export type MaterialGroupMode = "folder" | "category";

const GROUP_MODE_KEY = "hayzen.materials.groupMode";
const groupModeListeners = new Set<() => void>();

function readGroupMode(): MaterialGroupMode {
  try {
    return localStorage.getItem(GROUP_MODE_KEY) === "category" ? "category" : "folder";
  } catch {
    return "folder";
  }
}

let groupModeCache: MaterialGroupMode | null = null;

function subscribeGroupMode(listener: () => void): () => void {
  groupModeListeners.add(listener);
  return () => groupModeListeners.delete(listener);
}

function getGroupMode(): MaterialGroupMode {
  groupModeCache ??= readGroupMode();
  return groupModeCache;
}

/** Folders vs. Type, remembered across reloads and shared by the course page and the Side View. */
export function useMaterialGroupMode(): readonly [
  MaterialGroupMode,
  (mode: MaterialGroupMode) => void,
] {
  const mode = useSyncExternalStore(subscribeGroupMode, getGroupMode, () => "folder" as const);
  const setMode = useCallback((next: MaterialGroupMode) => {
    groupModeCache = next;
    try {
      localStorage.setItem(GROUP_MODE_KEY, next);
    } catch {
      // ignore
    }
    for (const listener of groupModeListeners) listener();
  }, []);
  return [mode, setMode] as const;
}

/** Case-insensitive match on title, file name and module path. */
export function materialMatches(
  m: Pick<CourseMaterial, "title" | "fileName" | "modulePath">,
  query: string,
): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return `${m.title}\n${m.fileName}\n${m.modulePath ?? ""}`.toLowerCase().includes(q);
}

/**
 * Open/closed state for a list of collapsible groups. Untouched groups follow `defaultOpen`;
 * while `forceOpen` (e.g. filtering) every group shows so matches are never hidden.
 */
export function useGroupOpenState(
  defaultOpen: (id: string, index: number) => boolean,
  forceOpen = false,
) {
  const [overrides, setOverrides] = useState<Readonly<Record<string, boolean>>>({});
  // Toggles made while filtering live apart, so clearing the filter restores the student's own layout.
  const [filterOverrides, setFilterOverrides] = useState<Readonly<Record<string, boolean>>>({});
  useEffect(() => {
    if (!forceOpen) setFilterOverrides({});
  }, [forceOpen]);
  const current = forceOpen ? filterOverrides : overrides;
  const setCurrent = forceOpen ? setFilterOverrides : setOverrides;
  const isOpen = (id: string, index: number) =>
    current[id] ?? (forceOpen || defaultOpen(id, index));
  const toggle = (id: string, index: number) =>
    setCurrent((o) => ({ ...o, [id]: !(o[id] ?? (forceOpen || defaultOpen(id, index))) }));
  const setAll = (ids: ReadonlyArray<string>, open: boolean) =>
    setCurrent(Object.fromEntries(ids.map((id) => [id, open])));
  const reset = () => setCurrent({});
  return { isOpen, toggle, setAll, reset };
}

/** Smart default: everything open when there are few groups, otherwise just the first two. */
export function defaultGroupOpen(total: number): (id: string, index: number) => boolean {
  return (_id, index) => total <= 3 || index < 2;
}

const CATEGORY_ICON: Readonly<Record<MaterialCategory, LucideIcon>> = {
  syllabus: BookOpen,
  lectures: Presentation,
  labs: FlaskConical,
  assignments: ClipboardList,
  exams: GraduationCap,
  other: Folder,
};

export function categoryIcon(category: MaterialCategory): LucideIcon {
  return CATEGORY_ICON[category];
}

/** Compact segmented control (aria-pressed buttons) in the T3 muted style. */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
  className,
}: {
  readonly value: T;
  readonly options: ReadonlyArray<{ readonly value: T; readonly label: string }>;
  readonly onChange: (value: T) => void;
  readonly label: string;
  readonly className?: string;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className={cx(
        "inline-flex shrink-0 items-center gap-0.5 rounded-md bg-input/40 p-0.5",
        className,
      )}
    >
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={value === o.value}
          onClick={() => onChange(o.value)}
          className={cx(
            "h-5.5 cursor-pointer rounded-[5px] px-2 text-[0.7rem] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70",
            value === o.value
              ? "bg-background text-foreground shadow-xs/5"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

const MODE_OPTIONS = [
  { value: "folder", label: "Folders" },
  { value: "category", label: "Type" },
] as const satisfies ReadonlyArray<{ value: MaterialGroupMode; label: string }>;

/** Filter input + Folders/Type toggle (+ optional Expand/Collapse all) above an organized file list. */
export function MaterialsToolbar({
  query,
  onQuery,
  mode,
  onMode,
  placeholder = "Filter files…",
  allOpen,
  onToggleAll,
  className,
}: {
  readonly query: string;
  readonly onQuery: (query: string) => void;
  readonly mode: MaterialGroupMode;
  readonly onMode: (mode: MaterialGroupMode) => void;
  readonly placeholder?: string;
  /** When set, shows an Expand all / Collapse all control reflecting this state. */
  readonly allOpen?: boolean | undefined;
  readonly onToggleAll?: (() => void) | undefined;
  readonly className?: string;
}) {
  return (
    <div className={cx("flex items-center gap-1.5", className)}>
      <label className="relative flex h-7 min-w-0 flex-1 items-center rounded-md border border-input bg-background transition-shadow focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/24 dark:bg-input/32">
        <Search
          aria-hidden
          className="pointer-events-none ml-2 size-3.5 shrink-0 text-muted-foreground"
        />
        <input
          type="search"
          value={query}
          onChange={(e) => onQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape" && query) {
              e.stopPropagation();
              onQuery("");
            }
          }}
          placeholder={placeholder}
          aria-label={placeholder.replace(/…$/, "")}
          className="h-full min-w-0 flex-1 bg-transparent px-1.5 text-xs outline-none placeholder:text-placeholder [&::-webkit-search-cancel-button]:appearance-none"
        />
        {query && (
          <button
            type="button"
            onClick={() => onQuery("")}
            aria-label="Clear filter"
            className="mr-1 grid size-5 cursor-pointer place-items-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <X className="size-3" />
          </button>
        )}
      </label>
      <Segmented value={mode} options={MODE_OPTIONS} onChange={onMode} label="Group files by" />
      {onToggleAll && allOpen !== undefined && (
        <Button
          size="icon-xs"
          variant="ghost-muted"
          onClick={onToggleAll}
          aria-label={allOpen ? "Collapse all" : "Expand all"}
          title={allOpen ? "Collapse all" : "Expand all"}
        >
          {allOpen ? <ChevronsDownUp /> : <ChevronsUpDown />}
        </Button>
      )}
    </div>
  );
}

/** A collapsible folder (or category) of material rows with a chevron, icon, label and count pill. */
export function MaterialFolder({
  group,
  mode,
  open,
  onToggle,
  dense = false,
}: {
  readonly group: OrganizedMaterialGroup<CourseMaterial>;
  readonly mode: MaterialGroupMode;
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly dense?: boolean;
}) {
  const Icon = mode === "folder" ? (open ? FolderOpen : Folder) : categoryIcon(group.category);
  return (
    <Collapsible open={open}>
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        title={group.label}
        className={cx(
          "group/folder flex w-full cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-left text-xs outline-none transition-colors hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          dense ? "h-6.5" : "h-7",
        )}
      >
        <ChevronRight
          aria-hidden
          className={cx(
            "size-3 shrink-0 text-muted-foreground transition-transform duration-150 motion-reduce:transition-none",
            open && "rotate-90",
          )}
        />
        <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate font-medium text-foreground/90">
          {group.label}
        </span>
        <span className="shrink-0 rounded-full bg-muted px-1.5 py-px text-[0.65rem] font-medium tabular-nums leading-tight text-muted-foreground">
          {group.items.length}
        </span>
      </button>
      <CollapsiblePanel>
        <div className="ml-[0.8rem] space-y-px border-l border-border/60 py-0.5 pl-1.5">
          {group.items.map((m) => (
            <MaterialRow key={m.id} material={m} hideModulePath={mode === "folder"} />
          ))}
        </div>
      </CollapsiblePanel>
    </Collapsible>
  );
}
