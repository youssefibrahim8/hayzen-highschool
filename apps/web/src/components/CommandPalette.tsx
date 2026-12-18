import { Dialog } from "@base-ui/react/dialog";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import {
  BookOpen,
  CalendarClock,
  CalendarPlus,
  CornerDownLeft,
  GraduationCap,
  Inbox,
  Keyboard,
  Layers,
  ListChecks,
  MessageSquare,
  Moon,
  Palette,
  PanelLeft,
  PanelRight,
  Pencil,
  Pin,
  PinOff,
  Plug,
  RefreshCw,
  Search,
  Settings,
  Sparkles,
  SquarePen,
  Sun,
  SunMoon,
  Library,
  X,
} from "lucide-react";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import { Button } from "~/components/ui/button";
import { Kbd, KbdGroup } from "~/components/ui/kbd";
import { useRestoreFocusOnUnmount } from "~/lib/focus";
import { MOD_KEY } from "~/components/bits";
import { cx, relativeTime } from "~/lib/format";
import { NAV_SHORTCUTS } from "~/lib/shortcuts";
import { THEME_PRESETS } from "~/lib/themes";
import { galleryEntries, installThemePatch, stockPalettePatch } from "~/lib/themePacks";
import { useCalendarExportOptional } from "~/lib/calendarExport";
import { useHayzen, useNow, useStudy, useUi } from "~/state/store";

interface Command {
  readonly id: string;
  readonly group: "Best match" | "Ask" | "Actions" | "Go to" | "Courses" | "Threads" | "Appearance";
  readonly label: string;
  readonly hint?: string | undefined;
  readonly icon: ReactNode;
  readonly keywords?: string;
  readonly run: () => void;
}

const GROUP_ORDER: ReadonlyArray<Command["group"]> = [
  "Best match",
  "Ask",
  "Actions",
  "Go to",
  "Courses",
  "Threads",
  "Appearance",
];

function score(cmd: Command, q: string): number {
  if (!q) return 1;
  const hay = `${cmd.label} ${cmd.keywords ?? ""} ${cmd.hint ?? ""}`.toLowerCase();
  const needle = q.toLowerCase().trim();
  if (hay.startsWith(needle)) return 3;
  if (cmd.label.toLowerCase().includes(needle)) return 2;
  return needle.split(/\s+/).every((w) => hay.includes(w)) ? 1 : 0;
}

export function CommandPalette({
  shortcutsOpen,
  setShortcutsOpen,
}: {
  readonly shortcutsOpen: boolean;
  readonly setShortcutsOpen: (open: boolean) => void;
}) {
  const {
    paletteOpen,
    setPaletteOpen,
    toggleSidebar,
    requestNewChat,
    requestRenameThread,
    setConnectOpen,
    setAddDialog,
  } = useUi();
  const { semester, threads, pinThread, syncAll, mode, updateSettings, settings } = useHayzen();
  const { toggleSideView, openFlashcardsTab } = useStudy();
  const now = useNow();
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  useRestoreFocusOnUnmount();
  const listRef = useRef<HTMLDivElement>(null);
  const exportCalendar = useCalendarExportOptional();

  const activeThread = useRouterState({
    select: (s) =>
      s.location.pathname === "/ask"
        ? (s.location.search as { thread?: string }).thread
        : undefined,
  });

  useEffect(() => {
    if (paletteOpen) {
      setQuery("");
      setIndex(0);
    }
  }, [paletteOpen]);

  const anyConnected = Boolean(semester?.connections.some((c) => c.state === "connected"));
  const currentThread = activeThread ? threads.find((t) => t.id === activeThread) : undefined;

  const commands = useMemo<Command[]>(() => {
    const close = () => setPaletteOpen(false);
    const go = (fn: () => void) => () => {
      close();
      fn();
    };
    const list: Command[] = [
      {
        id: "new-chat",
        group: "Actions",
        label: "New chat",
        hint: `${MOD_KEY} N`,
        icon: <SquarePen className="size-4" />,
        keywords: "thread conversation ask",
        run: go(() => {
          requestNewChat();
          void navigate({ to: "/ask", search: {} });
        }),
      },
      ...(currentThread
        ? [
            {
              id: "pin-current-thread",
              group: "Actions" as const,
              label: currentThread.pinnedAt ? "Unpin current chat" : "Pin current chat",
              hint: currentThread.title,
              icon: currentThread.pinnedAt ? (
                <PinOff className="size-4" />
              ) : (
                <Pin className="size-4" />
              ),
              keywords: "pin unpin bookmark thread current",
              run: go(
                () =>
                  void pinThread(currentThread.id, !currentThread.pinnedAt).catch(() => undefined),
              ),
            },
            {
              id: "rename-current-thread",
              group: "Actions" as const,
              label: "Rename current chat",
              hint: currentThread.title,
              icon: <Pencil className="size-4" />,
              keywords: "rename edit title thread current",
              run: go(() => requestRenameThread(currentThread.id)),
            },
          ]
        : []),
      ...(mode === "live" && anyConnected
        ? [
            {
              id: "sync",
              group: "Actions" as const,
              label: "Sync all platforms",
              hint: "Brightspace · SIS · Audit",
              icon: <RefreshCw className="size-4" />,
              keywords: "refresh brightspace banner university",
              run: go(() => void syncAll().catch(() => undefined)),
            },
          ]
        : []),
      {
        id: "connect",
        group: "Actions",
        label: "Manage school connection",
        icon: <Plug className="size-4" />,
        keywords: "sso sign in brightspace sis audit",
        run: go(() => setConnectOpen(true)),
      },
      {
        id: "add-task",
        group: "Actions",
        label: "Add task",
        icon: <ListChecks className="size-4" />,
        keywords: "todo new",
        run: go(() => setAddDialog("task")),
      },
      ...((semester?.courses.length ?? 0) > 0
        ? [
            {
              id: "add-assessment",
              group: "Actions" as const,
              label: "Add assessment",
              icon: <BookOpen className="size-4" />,
              keywords: "assignment exam quiz new",
              run: go(() => setAddDialog("assessment")),
            },
          ]
        : []),
      {
        id: "toggle-sidebar",
        group: "Actions",
        label: "Toggle sidebar",
        hint: `${MOD_KEY} B`,
        icon: <PanelLeft className="size-4" />,
        run: go(toggleSidebar),
      },
      {
        id: "toggle-side-view",
        group: "Actions",
        label: "Toggle Side View",
        hint: `${MOD_KEY} J`,
        icon: <PanelRight className="size-4" />,
        keywords: "materials files pdf notes evidence panel right",
        run: go(toggleSideView),
      },
      {
        id: "review-flashcards",
        group: "Actions",
        label: "Review flashcards",
        icon: <Layers className="size-4" />,
        keywords: "fsrs study deck spaced repetition",
        run: go(() => openFlashcardsTab()),
      },
      ...(exportCalendar
        ? [
            {
              id: "export-ics",
              group: "Actions" as const,
              label: "Add semester to my calendar (.ics)",
              icon: <CalendarPlus className="size-4" />,
              keywords: "google apple outlook ical export subscribe timetable",
              run: go(exportCalendar),
            },
          ]
        : []),
      {
        id: "shortcuts",
        group: "Actions",
        label: "Keyboard shortcuts",
        hint: `${MOD_KEY} /`,
        icon: <Keyboard className="size-4" />,
        keywords: "keys hotkeys help",
        run: go(() => setShortcutsOpen(true)),
      },
      {
        id: "nav-today",
        group: "Go to",
        label: "Today",
        hint: `${MOD_KEY} 1`,
        icon: <Sun className="size-4" />,
        keywords: "home plan due next class",
        run: go(() => void navigate({ to: "/", search: {} })),
      },
      {
        id: "nav-study",
        group: "Go to",
        label: "Study",
        hint: `${MOD_KEY} 2`,
        icon: <Library className="size-4" />,
        keywords: "desk materials lecture notes slides library",
        run: go(() => void navigate({ to: "/study" })),
      },
      {
        id: "nav-assistant",
        group: "Go to",
        label: "Ask",
        hint: `${MOD_KEY} 3`,
        icon: <MessageSquare className="size-4" />,
        keywords: "ai chat assistant jobs",
        run: go(() => void navigate({ to: "/ask", search: {} })),
      },
      {
        id: "nav-calendar",
        group: "Go to",
        label: "Calendar",
        hint: `${MOD_KEY} 4`,
        icon: <CalendarClock className="size-4" />,
        keywords: "schedule timetable exam week month",
        run: go(() => void navigate({ to: "/calendar" })),
      },
      {
        id: "nav-courses",
        group: "Go to",
        label: "Courses & Grades",
        hint: `${MOD_KEY} 5`,
        icon: <BookOpen className="size-4" />,
        keywords: "grades simulator",
        run: go(() => void navigate({ to: "/courses" })),
      },
      {
        id: "nav-degree",
        group: "Go to",
        label: "Degree & Transcript",
        hint: `${MOD_KEY} 6`,
        icon: <GraduationCap className="size-4" />,
        keywords: "cgpa gpa audit transcript program",
        run: go(() => void navigate({ to: "/degree" })),
      },
      {
        id: "nav-inbox",
        group: "Go to",
        label: "Inbox",
        hint: `${MOD_KEY} 7`,
        icon: <Inbox className="size-4" />,
        keywords: "changes approve review",
        run: go(() => void navigate({ to: "/inbox", search: {} })),
      },
      {
        id: "nav-settings",
        group: "Go to",
        label: "Settings",
        hint: `${MOD_KEY} ,`,
        icon: <Settings className="size-4" />,
        keywords: "providers ai mcp data",
        run: go(() => void navigate({ to: "/settings" })),
      },
    ];
    for (const c of semester?.courses ?? []) {
      list.push({
        id: `course-${c.id}`,
        group: "Courses",
        label: `${c.code} · ${c.name}`,
        icon: <BookOpen className="size-4" />,
        keywords: c.instructor ?? "",
        run: go(() => void navigate({ to: "/courses/$courseId", params: { courseId: c.id } })),
      });
    }
    for (const t of threads) {
      list.push({
        id: `thread-${t.id}`,
        group: "Threads",
        label: t.title || "Untitled thread",
        hint: relativeTime(t.updatedAt, now),
        icon: t.pinnedAt ? <Pin className="size-4" /> : <MessageSquare className="size-4" />,
        ...(t.pinnedAt ? { keywords: "pinned" } : {}),
        run: go(() => void navigate({ to: "/ask", search: { thread: t.id } })),
      });
    }
    const theme = settings?.theme === "paper" ? "light" : settings?.theme;
    const setTheme = (t: "dark" | "light" | "system") =>
      go(() => void updateSettings({ theme: t }).catch(() => undefined));
    list.push(
      {
        id: "theme-dark",
        group: "Appearance",
        label: "Dark mode",
        hint: theme === "dark" ? "Current" : undefined,
        icon: <Moon className="size-4" />,
        keywords: "appearance theme",
        run: setTheme("dark"),
      },
      {
        id: "theme-light",
        group: "Appearance",
        label: "Light mode",
        hint: theme === "light" ? "Current" : undefined,
        icon: <Sun className="size-4" />,
        keywords: "appearance theme",
        run: setTheme("light"),
      },
      {
        id: "theme-system",
        group: "Appearance",
        label: "Match system mode",
        hint: theme === "system" ? "Current" : undefined,
        icon: <SunMoon className="size-4" />,
        keywords: "appearance theme auto",
        run: setTheme("system"),
      },
    );
    for (const t of THEME_PRESETS) {
      list.push({
        id: `palette-${t.id}`,
        group: "Appearance",
        label: `${t.label} theme`,
        hint:
          !settings?.themePackId && (settings?.themeId ?? "hayzen") === t.id
            ? "Current"
            : undefined,
        icon: <Palette className="size-4" />,
        keywords: "appearance palette colour color",
        run: go(() => void updateSettings(stockPalettePatch(t.id)).catch(() => undefined)),
      });
    }
    // Theme packs: gallery and imported themes. Choosing one installs it if needed and uses it.
    if (settings) {
      for (const e of galleryEntries(settings)) {
        list.push({
          id: `theme-pack-${e.pack.id}`,
          group: "Appearance",
          label: `${e.pack.name} theme`,
          hint: e.active ? "Current" : e.installed ? undefined : "Install",
          icon: <Palette className="size-4" />,
          keywords: `appearance theme pack gallery ${(e.pack.tags ?? []).join(" ")}`,
          run: go(() => {
            try {
              void updateSettings(installThemePatch(settings, e.pack)).catch(() => undefined);
            } catch {
              // the theme list is full: Settings → Appearance explains and offers Remove
            }
          }),
        });
      }
    }
    return list;
  }, [
    semester?.courses,
    threads,
    currentThread,
    pinThread,
    requestRenameThread,
    now,
    mode,
    anyConnected,
    settings,
    exportCalendar,
    navigate,
    requestNewChat,
    setConnectOpen,
    setAddDialog,
    setPaletteOpen,
    syncAll,
    toggleSidebar,
    toggleSideView,
    openFlashcardsTab,
    updateSettings,
  ]);

  const results = useMemo(() => {
    const q = query.trim();
    const scored = commands
      .map((c) => ({ c, s: score(c, q) }))
      .filter((x) => x.s > 0)
      .sort(
        (a, b) =>
          (q ? b.s - a.s : 0) || GROUP_ORDER.indexOf(a.c.group) - GROUP_ORDER.indexOf(b.c.group),
      );
    const out: Command[] = [];
    // A command whose name starts with what was typed ("Calendar", "Add task") runs on Enter;
    // anything else is a question for Hayzen.
    const needle = q.toLowerCase();
    const best = q
      ? scored
          .filter((x) => x.c.label.toLowerCase().startsWith(needle))
          .sort(
            (a, b) =>
              a.c.label.length - b.c.label.length ||
              GROUP_ORDER.indexOf(a.c.group) - GROUP_ORDER.indexOf(b.c.group),
          )[0]?.c
      : undefined;
    if (best) out.push({ ...best, group: "Best match" });
    if (q) {
      out.push({
        id: "ask",
        group: "Ask",
        label: `Ask Hayzen: “${q}”`,
        icon: <Sparkles className="size-4" />,
        run: () => {
          setPaletteOpen(false);
          void navigate({ to: "/ask", search: { q, send: true } });
        },
      });
    }
    let threadCount = 0;
    const limited = q
      ? scored.slice(0, 24)
      : scored.filter((x) => x.c.group !== "Threads" || threadCount++ < 6);
    const grouped = [...limited].sort(
      (a, b) =>
        GROUP_ORDER.indexOf(a.c.group) - GROUP_ORDER.indexOf(b.c.group) || (q ? b.s - a.s : 0),
    );
    out.push(...grouped.filter((x) => x.c !== best).map((x) => x.c));
    return out;
  }, [commands, query, navigate, setPaletteOpen]);

  useEffect(() => setIndex(0), [query]);
  useEffect(() => {
    listRef.current?.querySelector(`[data-index="${index}"]`)?.scrollIntoView({ block: "nearest" });
  }, [index]);

  const onKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setIndex((i) => Math.max(0, Math.min(results.length - 1, i + 1)));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setIndex((i) => Math.max(0, i - 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      results[index]?.run();
    }
  };

  let lastGroup: string | null = null;

  return (
    <>
      <ShortcutsDialog open={shortcutsOpen} onOpenChange={setShortcutsOpen} />
      <Dialog.Root open={paletteOpen} onOpenChange={setPaletteOpen}>
        <Dialog.Portal>
          <Dialog.Backdrop className="fixed inset-0 z-50 bg-black/50 backdrop-blur-[2px] transition-opacity duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0" />
          <Dialog.Popup
            aria-label="Command palette"
            className="fixed left-1/2 top-[14vh] z-50 flex max-h-[min(560px,72vh)] w-[min(640px,calc(100vw-2rem))] -translate-x-1/2 flex-col overflow-hidden rounded-2xl border border-border bg-popover text-popover-foreground shadow-lg/20 outline-none"
          >
            <div className="flex items-center gap-2.5 border-b border-border/70 px-3.5">
              <Search className="size-4 flex-none text-muted-foreground" />
              <input
                autoFocus
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={onKeyDown}
                placeholder="Jump to a view, course or thread — or ask Hayzen…"
                aria-label="Search commands"
                className="h-12 min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
              />
              <Kbd>Esc</Kbd>
            </div>

            <div
              ref={listRef}
              className="min-h-0 flex-1 overflow-y-auto p-1.5"
              role="listbox"
              aria-label="Commands"
            >
              {results.length === 0 && (
                <p className="px-3 py-6 text-center text-sm text-muted-foreground">No matches.</p>
              )}
              {results.map((cmd, i) => {
                const header = cmd.group !== lastGroup ? cmd.group : null;
                lastGroup = cmd.group;
                const selected = i === index;
                return (
                  <div key={cmd.id}>
                    {header && (
                      <div className="px-2.5 pb-1 pt-2.5 text-[0.65rem] font-semibold uppercase tracking-wider text-muted-foreground">
                        {header}
                      </div>
                    )}
                    <button
                      type="button"
                      role="option"
                      data-index={i}
                      aria-selected={selected}
                      onMouseMove={() => setIndex(i)}
                      onClick={cmd.run}
                      className={cx(
                        "flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm transition-colors",
                        selected ? "bg-accent text-accent-foreground" : "text-foreground/90",
                        cmd.group === "Ask" && "text-primary",
                      )}
                    >
                      <span
                        className={cx(
                          "flex-none",
                          cmd.group === "Ask" ? "text-primary" : "text-muted-foreground",
                        )}
                      >
                        {cmd.icon}
                      </span>
                      <span className="min-w-0 flex-1 truncate">{cmd.label}</span>
                      {cmd.hint && (
                        <span className="flex-none text-xs tabular-nums text-muted-foreground">
                          {cmd.hint}
                        </span>
                      )}
                      {selected && (
                        <CornerDownLeft className="size-3.5 flex-none text-muted-foreground" />
                      )}
                    </button>
                  </div>
                );
              })}
            </div>

            <div className="flex items-center gap-3 border-t border-border/70 bg-muted/30 px-3.5 py-2 text-[0.7rem] text-muted-foreground">
              <span className="flex items-center gap-1">
                <KbdGroup>
                  <Kbd>↑</Kbd>
                  <Kbd>↓</Kbd>
                </KbdGroup>
                navigate
              </span>
              <span className="flex items-center gap-1">
                <Kbd>↵</Kbd> run
              </span>
              <span className="ml-auto">Type a question to ask Hayzen</span>
            </div>
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  );
}

/** Every global shortcut in one sheet (Ctrl/⌘+/). */
function ShortcutsDialog({
  open,
  onOpenChange,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const rows: ReadonlyArray<readonly [string, ReadonlyArray<string>]> = [
    ["Search or ask anything", [MOD_KEY, "K"]],
    ["New chat", [MOD_KEY, "N"]],
    ...NAV_SHORTCUTS.map((n) => [`Go to ${n.label}`, [MOD_KEY, n.key]] as const),
    ["Settings", [MOD_KEY, ","]],
    ["Toggle sidebar", [MOD_KEY, "B"]],
    ["Toggle Side View", [MOD_KEY, "J"]],
    ["Previous chat", [MOD_KEY, "Shift", "["]],
    ["Next chat", [MOD_KEY, "Shift", "]"]],
    ["Send message", ["Enter"]],
    ["New line in a message", ["Shift", "Enter"]],
    ["Quick prompts in composer", ["/"]],
    ["Earlier questions in this chat (empty composer)", ["↑", "↓"]],
    ["Stop the answer", ["Esc"]],
    ["Flashcards: show answer, then rate 1–4", ["Space"]],
    ["This sheet", [MOD_KEY, "/"]],
  ];
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-black/50 backdrop-blur-[2px] transition-opacity duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0" />
        <Dialog.Popup className="fixed left-1/2 top-[12vh] z-50 w-[min(440px,calc(100vw-2rem))] -translate-x-1/2 overflow-hidden rounded-2xl border border-border bg-popover text-popover-foreground shadow-lg/20 outline-none">
          <div className="flex items-center justify-between border-b border-border/70 py-2 pl-4 pr-2">
            <Dialog.Title className="text-sm font-semibold">Keyboard shortcuts</Dialog.Title>
            <Dialog.Close render={<Button size="icon-sm" variant="ghost" aria-label="Close" />}>
              <X />
            </Dialog.Close>
          </div>
          <ul className="max-h-[65vh] divide-y divide-border/50 overflow-y-auto">
            {rows.map(([label, keys]) => (
              <li
                key={label}
                className="flex items-center justify-between gap-4 px-4 py-2 text-[0.8125rem]"
              >
                <span className="text-foreground/90">{label}</span>
                <KbdGroup>
                  {keys.map((k) => (
                    <Kbd key={k}>{k}</Kbd>
                  ))}
                </KbdGroup>
              </li>
            ))}
          </ul>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
