import type { ThreadId } from "@hayzen/contracts";
import { getUniversity, schoolLevel } from "@hayzen/core";
import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import {
  ArrowDownToLine,
  BookOpen,
  CalendarClock,
  ChevronRight,
  GraduationCap,
  Inbox,
  Library,
  LogIn,
  MessageSquare,
  PanelLeftClose,
  Pencil,
  Pin,
  PinOff,
  RefreshCw,
  RotateCw,
  Search,
  Settings,
  SquarePen,
  Sun,
  Trash2,
  WifiOff,
  X,
} from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { Button, buttonVariants } from "~/components/ui/button";
import { Kbd, KbdGroup } from "~/components/ui/kbd";
import { ALL_PROVIDERS, CONNECTION_WORD, lastSyncAt, overallState, PROVIDER_LABEL, connectionOf, stateDot } from "~/lib/connections";
import { cx, relativeTime } from "~/lib/format";
import { primaryUpdateAction, shouldShowUpdatePill } from "~/lib/updates";
import { useDesktopUpdate } from "~/lib/useDesktopUpdate";
import { errorMessage } from "~/rpc/client";
import { useHayzen, useNow, useStudy, useUi } from "~/state/store";
import { MOD_KEY } from "./bits";

type NavPath = "/" | "/today" | "/calendar" | "/courses" | "/degree" | "/inbox";

export const NAV: ReadonlyArray<{ readonly to: NavPath; readonly label: string; readonly icon: ReactNode }> = [
  { to: "/", label: "Assistant", icon: <MessageSquare /> },
  { to: "/today", label: "Today", icon: <Sun /> },
  { to: "/calendar", label: "Schedule & Exams", icon: <CalendarClock /> },
  { to: "/courses", label: "Courses & Grades", icon: <BookOpen /> },
  { to: "/degree", label: "Degree & Transcript", icon: <GraduationCap /> },
  { to: "/inbox", label: "Inbox", icon: <Inbox /> },
];

// Row styling from t3code apps/web/src/components/ui/sidebar.tsx sidebarMenuButtonVariants (MIT).
const ROW =
  "group relative flex h-8 w-full cursor-pointer items-center gap-(--sidebar-control-gap) overflow-hidden rounded-(--control-radius) px-(--sidebar-row-content-inset) py-1.5 text-left text-sm font-medium text-sidebar-muted-foreground/80 outline-hidden ring-ring transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset active:bg-sidebar-row-active [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-(--sidebar-icon-color) hover:[&>svg]:text-sidebar-foreground";
const ROW_ACTIVE =
  "bg-sidebar-row-selected font-medium text-sidebar-foreground [&>svg]:text-sidebar-foreground";
const GROUP_LABEL = "px-(--sidebar-row-content-inset) text-xs font-medium text-sidebar-muted-foreground/70";

function closeOnNarrow(setSidebarOpen: (o: boolean) => void) {
  if (typeof window !== "undefined" && window.innerWidth < 768) setSidebarOpen(false);
}

function InboxBadge() {
  const { semester } = useHayzen();
  const count = semester?.changes.filter((c) => c.status === "pending").length ?? 0;
  if (count === 0) return null;
  return (
    <span className="ml-auto inline-flex h-4.5 min-w-4.5 items-center justify-center rounded-full bg-primary px-1.5 text-2xs font-semibold tabular-nums text-primary-foreground" aria-label={`${count} pending`}>
      {count}
    </span>
  );
}

/** Opens the Side View on the student's library + flashcard deck. */
function StudyRow() {
  const { sideView, setSideViewOpen, materials } = useStudy();
  const { setSidebarOpen } = useUi();
  const open = sideView.open;
  return (
    <button
      type="button"
      aria-pressed={open}
      onClick={() => {
        setSideViewOpen(!open);
        closeOnNarrow(setSidebarOpen);
      }}
      className={cx(ROW, open && ROW_ACTIVE)}
      title={`${open ? "Close" : "Open"} the Side View (${MOD_KEY}+J)`}
    >
      <Library />
      Materials & flashcards
      {materials.length > 0 && <span className="ml-auto text-2xs tabular-nums text-sidebar-muted-foreground/70">{materials.length}</span>}
    </button>
  );
}

const BUCKET_LABEL = "px-(--sidebar-row-content-inset) pb-0.5 text-2xs font-medium text-sidebar-muted-foreground/60";
const FILTER_MIN_THREADS = 6;
const DAY_MS = 86_400_000;

type BucketKey = "today" | "yesterday" | "week" | "older";
const BUCKET_ORDER: ReadonlyArray<{ readonly key: BucketKey; readonly label: string }> = [
  { key: "today", label: "Today" },
  { key: "yesterday", label: "Yesterday" },
  { key: "week", label: "Previous 7 days" },
  { key: "older", label: "Older" },
];

/** Recency buckets on the student's local calendar; empty buckets are dropped. */
function bucketThreads<T extends { readonly updatedAt: string }>(threads: ReadonlyArray<T>, now: Date) {
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const keyOf = (iso: string): BucketKey => {
    const t = Date.parse(iso);
    if (!Number.isFinite(t) || t < midnight - 7 * DAY_MS) return "older";
    if (t >= midnight) return "today";
    if (t >= midnight - DAY_MS) return "yesterday";
    return "week";
  };
  const groups = new Map<BucketKey, T[]>();
  for (const t of threads) {
    const k = keyOf(t.updatedAt);
    groups.set(k, [...(groups.get(k) ?? []), t]);
  }
  return BUCKET_ORDER.flatMap((b) => {
    const list = groups.get(b.key);
    return list && list.length > 0 ? [{ ...b, threads: list }] : [];
  });
}

function ThreadList() {
  const { threads, deleteThread, renameThread, pinThread } = useHayzen();
  const [editing, setEditing] = useState<ThreadId | null>(null);
  // Deleting a thread takes a second click within three seconds.
  const [armedDelete, setArmedDelete] = useState<ThreadId | null>(null);
  useEffect(() => {
    if (!armedDelete) return;
    const t = window.setTimeout(() => setArmedDelete(null), 3000);
    return () => window.clearTimeout(t);
  }, [armedDelete]);
  const { setSidebarOpen, renameThreadRequest } = useUi();
  const now = useNow();
  const navigate = useNavigate();
  const location = useRouterState({ select: (s) => s.location });
  const activeThread = location.pathname === "/" ? (location.search as { thread?: string }).thread : undefined;
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  // null = follow the default (collapse a long Older bucket when newer chats exist).
  const [olderOpenPref, setOlderOpenPref] = useState<boolean | null>(null);

  // Command Palette "Rename current chat" opens inline editing on that sidebar row.
  useEffect(() => {
    if (!renameThreadRequest) return;
    if (!threads.some((t) => t.id === renameThreadRequest.threadId)) return;
    setQuery("");
    setOlderOpenPref(true);
    setEditing(renameThreadRequest.threadId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [renameThreadRequest]);

  const remove = async (id: ThreadId) => {
    setError(null);
    try {
      await deleteThread(id);
      if (activeThread === id) void navigate({ to: "/", search: {} });
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  const togglePin = (id: ThreadId, currentlyPinned: boolean) => {
    setError(null);
    pinThread(id, !currentlyPinned).catch((e: unknown) => setError(errorMessage(e)));
  };

  const showFilter = threads.length >= FILTER_MIN_THREADS;
  const q = showFilter ? query.trim().toLowerCase() : "";
  const filtering = q.length > 0;
  const visible = filtering ? threads.filter((t) => (t.title || "Untitled thread").toLowerCase().includes(q)) : threads;
  const pinned = visible.filter((t) => Boolean(t.pinnedAt));
  const unpinned = visible.filter((t) => !t.pinnedAt);
  const buckets: ReadonlyArray<{ readonly key: "pinned" | BucketKey; readonly label: string; readonly threads: ReadonlyArray<(typeof threads)[number]> }> = [
    ...(pinned.length > 0 ? [{ key: "pinned" as const, label: "Pinned", threads: pinned }] : []),
    ...bucketThreads(unpinned, now),
  ];
  const older = buckets.find((b) => b.key === "older");
  const hasNewer = buckets.some((b) => b.key !== "older");
  const activeInOlder = older?.threads.some((t) => t.id === activeThread) ?? false;
  const olderDefaultOpen = !hasNewer || (older?.threads.length ?? 0) <= 4 || activeInOlder;
  const olderOpen = filtering || (olderOpenPref ?? olderDefaultOpen);

  const rename = (id: ThreadId, title: string) => {
    setEditing(null);
    setError(null);
    const current = threads.find((x) => x.id === id)?.title;
    if (!title.trim() || title.trim() === current) return;
    renameThread(id, title).catch((e: unknown) => setError(errorMessage(e)));
  };

  const row = (t: (typeof threads)[number]) => {
    const active = t.id === activeThread;
    const isPinned = Boolean(t.pinnedAt);
    if (editing === t.id) {
      return (
        <li key={t.id} data-sidebar-row="true" className="relative">
          <input
            autoFocus
            aria-label="Thread name"
            defaultValue={t.title}
            maxLength={80}
            onFocus={(e) => e.currentTarget.select()}
            onBlur={(e) => {
              if (e.currentTarget.dataset.cancelled === "true") setEditing(null);
              else rename(t.id, e.currentTarget.value);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") e.currentTarget.blur();
              if (e.key === "Escape") {
                e.currentTarget.dataset.cancelled = "true";
                e.currentTarget.blur();
              }
            }}
            className={cx(ROW, "w-full bg-sidebar-control-surface font-normal outline-none ring-1 ring-ring")}
          />
        </li>
      );
    }
    const armed = armedDelete === t.id;
    return (
      <li key={t.id} data-sidebar-row="true" className="group/thread relative">
        <Link
          to="/"
          search={{ thread: t.id }}
          aria-current={active ? "page" : undefined}
          onClick={() => closeOnNarrow(setSidebarOpen)}
          onDoubleClick={(e) => {
            e.preventDefault();
            setEditing(t.id);
          }}
          className={cx(ROW, "pr-14 font-normal group-hover/thread:pr-20 group-focus-within/thread:pr-20", active && ROW_ACTIVE)}
          title={t.title}
        >
          <span className="min-w-0 flex-1">
            <span className="block truncate">{t.title || "Untitled thread"}</span>
          </span>
          <span className={cx("flex-none text-2xs tabular-nums text-sidebar-muted-foreground/60 group-hover/thread:opacity-0 group-focus-within/thread:opacity-0", armed && "opacity-0")}>
            {relativeTime(t.updatedAt, now).replace(" ago", "")}
          </span>
        </Link>
        <span
          className={cx(
            "absolute right-1 top-1/2 flex -translate-y-1/2 items-center opacity-0 transition-opacity focus-within:opacity-100 group-hover/thread:opacity-100",
            armed && "opacity-100",
          )}
        >
          {!armed && (
            <>
              <button
                type="button"
                aria-label={isPinned ? `Unpin thread "${t.title}"` : `Pin thread "${t.title}"`}
                aria-pressed={isPinned}
                title={isPinned ? "Unpin thread" : "Pin to top"}
                onClick={() => togglePin(t.id, isPinned)}
                className="flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                {isPinned ? <PinOff className="size-3.5" /> : <Pin className="size-3.5" />}
              </button>
              <button
                type="button"
                aria-label={`Rename thread "${t.title}"`}
                title="Rename (or double-click)"
                onClick={() => setEditing(t.id)}
                className="flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                <Pencil className="size-3.5" />
              </button>
            </>
          )}
          <button
            type="button"
            aria-label={armed ? `Confirm deleting thread "${t.title}"` : `Delete thread "${t.title}"`}
            title={armed ? "Click again to delete" : "Delete thread"}
            onClick={() => (armed ? void remove(t.id) : setArmedDelete(t.id))}
            className={cx(
              "flex h-6 cursor-pointer items-center justify-center gap-1 rounded-md hover:bg-accent",
              armed ? "bg-bad-soft px-1.5 text-2xs font-medium text-bad" : "w-6 text-muted-foreground hover:text-destructive-foreground",
            )}
          >
            <Trash2 className="size-3.5" />
            {armed && "Delete?"}
          </button>
        </span>
      </li>
    );
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center justify-between pb-1 pt-4 pr-(--sidebar-row-content-inset)">
        <span className={GROUP_LABEL}>Threads</span>
        {threads.length > 0 && <span className="text-2xs tabular-nums text-sidebar-muted-foreground/70">{filtering ? `${visible.length}/${threads.length}` : threads.length}</span>}
      </div>
      {showFilter && (
        <div className="relative mb-1 flex-none">
          <Search aria-hidden className="pointer-events-none absolute left-2 top-1/2 size-3 -translate-y-1/2 text-sidebar-muted-foreground/60" />
          <input
            type="search"
            data-sidebar-filter="true"
            value={query}
            maxLength={120}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") setQuery("");
              if (e.key === "Enter" && visible.length > 0) {
                e.preventDefault();
                void navigate({ to: "/", search: { thread: visible[0]!.id } });
                closeOnNarrow(setSidebarOpen);
              }
            }}
            placeholder="Filter chats…"
            aria-label="Filter chats"
            className="h-7 w-full rounded-md bg-sidebar-control-surface pl-6.5 pr-6 text-xs text-sidebar-foreground outline-none ring-1 ring-sidebar-border transition-shadow placeholder:text-sidebar-muted-foreground/60 focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-search-cancel-button]:hidden"
          />
          {query && (
            <button
              type="button"
              aria-label="Clear filter"
              onClick={() => setQuery("")}
              className="absolute right-1 top-1/2 flex size-5 -translate-y-1/2 cursor-pointer items-center justify-center rounded text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
            >
              <X className="size-3" />
            </button>
          )}
        </div>
      )}
      <div className="-mx-1 min-h-0 flex-1 overflow-y-auto px-1 pb-2">
        {threads.length === 0 && <p className="px-(--sidebar-row-content-inset) py-1.5 text-xs text-sidebar-muted-foreground/70">Conversations with Hayzen appear here.</p>}
        {filtering && visible.length === 0 && (
          <p className="px-(--sidebar-row-content-inset) py-1.5 text-xs text-sidebar-muted-foreground/70">No chats match “{query.trim()}”.</p>
        )}
        {buckets.map((b) => {
          const collapsible = b.key === "older" && hasNewer && !filtering;
          const open = b.key !== "older" || olderOpen;
          return (
            <div key={b.key} className="pt-2 first:pt-0.5">
              {collapsible ? (
                <button
                  type="button"
                  aria-expanded={open}
                  onClick={() => setOlderOpenPref(!open)}
                  className={cx(BUCKET_LABEL, "flex w-full cursor-pointer items-center gap-1 rounded-md hover:text-sidebar-foreground")}
                >
                  <ChevronRight aria-hidden className={cx("size-3 transition-transform", open && "rotate-90")} />
                  {b.label}
                  <span className="ml-auto tabular-nums">{b.threads.length}</span>
                </button>
              ) : (
                <p className={BUCKET_LABEL}>{b.label}</p>
              )}
              {open && <ul className="space-y-px">{b.threads.map(row)}</ul>}
            </div>
          );
        })}
      </div>
      {error &&<p className="mx-2 mb-2 rounded-md bg-error-surface px-2 py-1 text-xs text-destructive-foreground">{error}</p>}
    </div>
  );
}

/** Shows only while an update is on offer, downloading, ready, or a step failed; one click does the next step. */
function UpdatePill() {
  const { state, run, error } = useDesktopUpdate();
  const { syncing } = useHayzen();
  if (!shouldShowUpdatePill(state)) return null;

  const action = primaryUpdateAction(state);
  const downloading = state.status === "downloading";
  const pct = Math.round(state.downloadPercent ?? 0);
  // Restarting mid-sync would cut the sync off; the pill waits for it to finish.
  const blockedBySync = action === "install" && syncing;
  const failed = state.errorContext !== null || error !== null;
  const version = state.downloadedVersion ?? state.availableVersion;

  let label: string;
  if (downloading) label = `Downloading update… ${pct}%`;
  else if (state.status === "downloaded") label = state.errorContext === "install" ? "Retry update" : "Restart to update";
  else if (failed) label = "Download failed · Retry";
  else label = "Update available";

  return (
    <button
      type="button"
      disabled={downloading || blockedBySync || action === "none"}
      onClick={() => void run(action)}
      // The version lives in the tooltip: prerelease versions are long enough to truncate the action label.
      title={blockedBySync ? "Finish syncing first" : (error ?? state.message ?? (version ? `Hayzen ${version}` : undefined))}
      className={cx(
        "relative flex w-full cursor-pointer items-center gap-2 overflow-hidden rounded-lg px-2.5 py-1.5 text-left text-xs font-medium ring-1 transition-colors disabled:cursor-default [&>svg]:size-3.5 [&>svg]:shrink-0",
        failed
          ? "bg-warning-surface text-warning-foreground ring-warning/25"
          : "bg-primary/10 text-primary ring-primary/20 hover:bg-primary/15 disabled:hover:bg-primary/10",
      )}
    >
      {state.status === "downloaded" ? <RotateCw /> : <ArrowDownToLine />}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {downloading && (
        <span aria-hidden className="absolute inset-x-0 bottom-0 h-0.5 bg-primary/15">
          <span className="block h-full bg-primary transition-[width] duration-300" style={{ width: `${pct}%` }} />
        </span>
      )}
    </button>
  );
}

/** Bottom card: active university, platform health, and the one action that makes sense right now. */
function UniversityBar() {
  const { semester, settings, syncAll, signInAndSync, syncing, lastSync, syncProgress, mode, status, retry } = useHayzen();
  const { setConnectOpen, setSidebarOpen } = useUi();
  const now = useNow();
  const uni = getUniversity(settings?.universityId ?? semester?.universityId ?? "carleton");
  const connections = semester?.connections;
  const state = syncing ? "syncing" : overallState(connections);
  const last = lastSyncAt(connections);
  const progress = state === "syncing" && syncProgress && syncProgress.total > 0 ? `${syncProgress.done}/${syncProgress.total}` : null;
  // Nothing can sync until the student signs in, so offer the sign-in rather than a Sync button that can only fail.
  const needsSignIn = !syncing && (state === "disconnected" || state === "needs_reauth" || state === "waiting_for_signin");

  let line: string;
  if (state === "syncing") line = progress ? `Syncing ${progress}` : "Syncing…";
  else if (state === "waiting_for_signin") line = "Waiting for sign-in…";
  else if (state === "needs_reauth") line = "Sign-in needed";
  else if (state === "error") line = "Sync problem";
  else if (lastSync && !lastSync.ok && now.getTime() - lastSync.at < 120_000) line = "Sync incomplete";
  else if (last && state !== "disconnected") line = `Synced ${relativeTime(last, now)}`;
  else line = CONNECTION_WORD[state];

  return (
    <div className="flex flex-col gap-2 px-(--sidebar-content-inset) pt-1 pb-(--sidebar-content-inset)">
      <UpdatePill />
      {mode === "offline" && (
        <div className="rounded-lg border border-dashed border-sidebar-border px-2.5 py-1.5 text-xs leading-snug text-sidebar-muted-foreground">
          <span className="flex items-center gap-1.5 font-medium text-sidebar-foreground">
            <WifiOff className="size-3" /> Offline preview
          </span>
          No Hayzen server running. Demo data only; nothing is saved.
        </div>
      )}
      {mode === "live" && status.kind !== "open" && (
        <div className="rounded-lg bg-warning-surface px-2.5 py-1.5 text-xs leading-snug text-warning-foreground" role="status">
          <span className="flex items-center gap-1.5 font-medium">
            <span className="size-1.5 animate-pulse rounded-full bg-warning" />
            {status.kind === "reconnecting" || status.kind === "connecting" ? "Reconnecting…" : "Can't reach Hayzen"}
          </span>
          Showing your last loaded copy.{" "}
          <button type="button" className="cursor-pointer font-semibold underline underline-offset-2" onClick={retry}>
            Retry
          </button>
        </div>
      )}
      <div className="rounded-lg bg-sidebar-control-surface p-1 ring-1 ring-sidebar-border">
        <button
          type="button"
          onClick={() => setConnectOpen(true)}
          className="flex w-full cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 text-left transition-colors hover:bg-sidebar-row-hover"
          title="Manage school connection"
        >
          <span className="grid size-6 flex-none place-items-center rounded-md bg-primary/12 text-2xs font-bold text-primary">
            {uni.shortName.slice(0, 2).toUpperCase()}
          </span>
          <span className="min-w-0 flex-1 leading-tight">
            <span className="block truncate text-sm font-medium text-sidebar-foreground">{uni.shortName}</span>
            <span className="block truncate text-xs tabular-nums text-sidebar-muted-foreground">{line}</span>
          </span>
          <span className="flex flex-none items-center gap-1" aria-hidden>
            {ALL_PROVIDERS.map((p) => {
              const c = connectionOf(connections, p);
              if (!c && (p !== "brightspace" || !uni.lms)) return null;
              return <span key={p} title={`${PROVIDER_LABEL[p].name}: ${CONNECTION_WORD[c?.state ?? "disconnected"]}`} className={cx("size-1.5 rounded-full", stateDot(c?.state))} />;
            })}
          </span>
        </button>
        <div className="mt-1 flex items-center gap-1">
          {needsSignIn ? (
            <Button
              size="sm"
              className="flex-1"
              disabled={mode === "offline"}
              onClick={() => {
                if (state === "needs_reauth") {
                  void signInAndSync(uni.id).catch(() => setConnectOpen(true));
                } else {
                  setConnectOpen(true);
                }
              }}
            >
              <LogIn />
              {state === "needs_reauth" ? "Sign in & sync" : `Connect ${uni.shortName}`}
            </Button>
          ) : (
            <Button
              size="sm"
              variant="ghost"
              className="flex-1 justify-start"
              disabled={syncing || mode === "offline"}
              onClick={() => void syncAll().catch(() => undefined)}
              title={mode === "offline" ? "Syncing needs the Hayzen desktop app" : "Sync every connected platform"}
            >
              <RefreshCw className={syncing ? "animate-spin" : ""} />
              {syncing ? "Syncing…" : "Sync now"}
            </Button>
          )}
          <Link
            to="/settings"
            onClick={() => closeOnNarrow(setSidebarOpen)}
            className={buttonVariants({ size: "icon-sm", variant: "ghost" })}
            activeProps={{ "aria-current": "page", className: "bg-accent" }}
            aria-label="Settings"
            title="Settings"
          >
            <Settings />
          </Link>
        </div>
      </div>
    </div>
  );
}

export function Sidebar() {
  const { sidebarOpen, setSidebarOpen, setPaletteOpen, requestNewChat } = useUi();
  const { settings, semester } = useHayzen();
  const navigate = useNavigate();
  // High schools have no transcript or degree audit in Hayzen, so the Degree page would always be empty.
  const highSchool = schoolLevel(getUniversity(settings?.universityId ?? semester?.universityId ?? "carleton")) === "secondary";
  const nav = highSchool ? NAV.filter((item) => item.to !== "/degree") : NAV;

  const newChat = () => {
    requestNewChat();
    void navigate({ to: "/", search: {} });
    closeOnNarrow(setSidebarOpen);
  };

  return (
    <>
      {sidebarOpen && (
        <div className="fixed inset-0 z-30 bg-black/40 md:hidden" aria-hidden onClick={() => setSidebarOpen(false)} />
      )}
      <nav
        aria-label="Main"
        data-open={sidebarOpen}
        className={cx(
          "z-40 flex h-full w-[var(--sidebar-width)] flex-none flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground",
          "fixed inset-y-0 left-0 transition-transform duration-200 ease-[var(--ease-out-soft)] md:static md:transition-none",
          sidebarOpen ? "translate-x-0" : "-translate-x-full md:hidden",
        )}
      >
        <div className="drag-region flex h-(--titlebar-h) flex-none items-center gap-2 pl-(--titlebar-pad-left) pr-3">
          <img src="./icon.png" alt="" width={20} height={20} className="size-5 rounded-[5px]" />
          <span className="text-sm font-semibold tracking-tight">Hayzen</span>
          <Button size="icon-sm" variant="ghost" className="ml-auto" onClick={() => setSidebarOpen(false)} aria-label="Collapse sidebar" title={`Collapse sidebar (${MOD_KEY}+B)`}>
            <PanelLeftClose />
          </Button>
        </div>

        <div className="flex flex-none flex-col gap-0.5 px-(--sidebar-content-inset)">
          <button type="button" onClick={newChat} className={cx(ROW, "text-sidebar-foreground")}>
            <SquarePen /> New chat
          </button>
          <button type="button" onClick={() => setPaletteOpen(true)} className={ROW}>
            <Search /> Search
            <KbdGroup className="ml-auto">
              <Kbd>{MOD_KEY}</Kbd>
              <Kbd>K</Kbd>
            </KbdGroup>
          </button>
        </div>

        <div className="mx-(--sidebar-content-inset) my-2 h-px flex-none bg-sidebar-border" />

        <ul className="flex flex-none flex-col gap-0.5 px-(--sidebar-content-inset)">
          {nav.map((item) => (
            <li key={item.to}>
              <Link
                to={item.to}
                activeOptions={{ exact: item.to === "/", includeSearch: false }}
                onClick={() => closeOnNarrow(setSidebarOpen)}
                className={ROW}
                activeProps={{ className: ROW_ACTIVE, "aria-current": "page" }}
              >
                {item.icon}
                {item.label}
                {item.to === "/inbox" && <InboxBadge />}
              </Link>
            </li>
          ))}
          <li>
            <StudyRow />
          </li>
        </ul>

        <div className="flex min-h-0 flex-1 flex-col px-(--sidebar-content-inset)">
          <ThreadList />
        </div>

        <UniversityBar />
      </nav>
    </>
  );
}
