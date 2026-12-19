import { Outlet, useNavigate, useRouterState } from "@tanstack/react-router";
import {
  AlertTriangle,
  Loader2,
  PanelLeftOpen,
  PanelRight,
  PanelRightClose,
  RefreshCw,
} from "lucide-react";
import {
  lazy,
  Suspense,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import { MOD_KEY } from "./components/bits";
import { Privacy } from "./components/Privacy";
import { DemoBanner } from "./components/DemoBanner";
import { DropOverlay } from "./components/DropOverlay";
import { HayzenMark } from "./components/HayzenMark";
import { ModeSwitch } from "./components/ModeSwitch";
import { Sidebar, SyncStatus } from "./components/Sidebar";
import { Toaster } from "./components/Toaster";
import { Badge } from "./components/ui/badge";
import { Button } from "./components/ui/button";
import { PROVIDER_LABEL } from "./lib/connections";
import { openExternal } from "./lib/external";
import { cx } from "./lib/format";
import { modeOf } from "./lib/modes";
import { parseNotificationRoute } from "./lib/notifications";
import { resolveFirstRun, type FirstRunDecision } from "./lib/onboarding";
import { NAV_SHORTCUTS } from "./lib/shortcuts";
import { useHayzen, useStudy, useSyncProgress, useUi } from "./state/store";

const WorkspaceTour = lazy(() => import("./components/WorkspaceTour"));
const AddDialogs = lazy(() =>
  import("./components/AddDialogs").then((m) => ({ default: m.AddDialogs })),
);
const CommandPalette = lazy(() =>
  import("./components/CommandPalette").then((m) => ({ default: m.CommandPalette })),
);
const ConnectSheet = lazy(() =>
  import("./components/ConnectSheet").then((m) => ({ default: m.ConnectSheet })),
);
const FloatingWindows = lazy(() =>
  import("./components/sideview/FloatingWindows").then((m) => ({ default: m.FloatingWindows })),
);
const SideView = lazy(() =>
  import("./components/sideview/SideView").then((m) => ({ default: m.SideView })),
);

const FIRST_RUN_DECISION_TIMEOUT_MS = 4_000;

/**
 * Decides once per launch whether home opens first-run setup (pattern from t3code's FirstRunGate, MIT).
 * The first settled decision sticks, so syncing midway through setup doesn't yank the page away.
 * It fails open: if settings never load, the app opens normally after a short wait.
 */
function useFirstRun(): FirstRunDecision {
  const { mode, settings, semester, updateSettings } = useHayzen();
  const { decision, persistCompletion } = resolveFirstRun({ mode, settings, semester });
  const latched = useRef<FirstRunDecision | null>(null);
  if (latched.current === null && decision !== "pending") latched.current = decision;
  const [timedOut, setTimedOut] = useState(false);

  useEffect(() => {
    if (decision !== "pending") return;
    const timer = window.setTimeout(() => setTimedOut(true), FIRST_RUN_DECISION_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [decision]);

  // Students who used Hayzen before setup existed never get it later.
  const persist = persistCompletion && latched.current === "app";
  useEffect(() => {
    if (persist)
      void updateSettings({ onboardingCompletedAt: new Date().toISOString() }).catch(
        () => undefined,
      );
  }, [persist, updateSettings]);

  if (settings?.onboardingCompletedAt) return "app";
  return latched.current ?? (timedOut ? "app" : "pending");
}

/** Setup gets the whole window: no sidebar or workspace bars, just a strip to drag the frameless window by. */
function WelcomeShell() {
  return (
    <div className="hz-stage flex h-full flex-col bg-bg">
      <div className="drag-region h-(--titlebar-h) flex-none" />
      <main id="main" className="min-h-0 flex-1 overflow-y-auto">
        <Outlet />
      </main>
    </div>
  );
}

/** Full-page state before the first semester snapshot arrives. Honest about why. */
function Boot() {
  const { status, loadError, retry } = useHayzen();
  let title = "Starting Hayzen…";
  let body: string | null = null;
  let problem = false;
  if (status.kind === "incompatible") {
    title = "Hayzen needs a restart";
    body = `This window and the local server speak different protocol versions (server v${status.serverProtocol}). Quit and reopen Hayzen.`;
    problem = true;
  } else if (status.kind === "startup-error") {
    title = "Hayzen couldn't open your local data";
    body = status.message;
    problem = true;
  } else if (status.kind === "unauthorized") {
    title = "This window isn't authorized";
    body = status.message;
    problem = true;
  } else if (status.kind === "unconfigured") {
    title = "No Hayzen server to talk to";
    body =
      "Open Hayzen from the desktop app, or set VITE_HAYZEN_WS_URL and VITE_HAYZEN_TOKEN for a standalone web build.";
    problem = true;
  } else if (status.kind === "reconnecting") {
    title = "Waiting for the local Hayzen server…";
    body = "It usually starts within a few seconds.";
  } else if (loadError) {
    title = "Couldn't load your semester";
    body = loadError;
    problem = true;
  }
  return (
    <div className="hz-stage grid h-full place-items-center bg-bg p-6">
      <div
        role={problem ? "alert" : "status"}
        data-boot={status.kind}
        className="card w-full max-w-sm px-7 py-6 text-center"
      >
        <HayzenMark className="mx-auto mb-3 h-8 w-9 text-foreground" />
        <h1 className="text-[0.95rem] font-semibold tracking-tight">{title}</h1>
        {body && <p className="mt-1.5 text-[0.8125rem] text-fg-muted">{body}</p>}
        <div className="mt-5 flex justify-center gap-2">
          {status.kind === "startup-error" && (
            <Button onClick={() => openExternal("https://hayzen.ca/#download")}>
              Get the latest version
            </Button>
          )}
          {problem ? (
            <button type="button" className="btn btn-secondary" onClick={retry}>
              <AlertTriangle size={14} /> Try again
            </button>
          ) : (
            <Loader2 className="animate-spin text-fg-subtle" size={18} aria-label="Loading" />
          )}
        </div>
      </div>
    </div>
  );
}

const TITLES: ReadonlyArray<readonly [RegExp, string]> = [
  [/^\/$/, "Today"],
  [/^\/ask/, "Ask"],
  [/^\/study/, "Study"],
  [/^\/calendar/, "Calendar"],
  [/^\/courses\/.+/, "Course"],
  [/^\/courses/, "Courses & Grades"],
  [/^\/degree/, "Degree & Transcript"],
  [/^\/inbox/, "Inbox"],
  [/^\/settings/, "Settings"],
];

function SideViewToggle() {
  const { sideView, toggleSideView } = useStudy();
  const open = sideView.open;
  return (
    <Button
      size="icon-sm"
      variant="ghost"
      data-right-panel-toggle
      onClick={toggleSideView}
      aria-pressed={open}
      aria-label={open ? "Close Side View" : "Open Side View"}
      title={`${open ? "Close" : "Open"} Side View (browser, course materials, notebooks & flashcards) (${MOD_KEY}+J)`}
      className="flex-none"
    >
      {open ? <PanelRightClose /> : <PanelRight />}
    </Button>
  );
}

function TopBar() {
  const { sidebarOpen, setSidebarOpen } = useUi();
  const { semester, threads } = useHayzen();
  const location = useRouterState({ select: (s) => s.location });
  let title = TITLES.find(([re]) => re.test(location.pathname))?.[1] ?? "Hayzen";
  if (location.pathname.startsWith("/courses/")) {
    const id = location.pathname.split("/")[2];
    const course = semester?.courses.find((c) => c.id === id);
    if (course) title = `${course.code} · ${course.name}`;
  }
  if (location.pathname === "/ask") {
    const threadId = (location.search as { thread?: string }).thread;
    const thread = threadId ? threads.find((t) => t.id === threadId) : undefined;
    if (thread) title = thread.title || "Thread";
    else if (!threadId) title = "New chat";
  }

  // The window title (taskbar, Alt+Tab, window switcher) names the page or thread too.
  useEffect(() => {
    document.title = title === "Hayzen" ? "Hayzen" : `${title} · Hayzen`;
  }, [title]);

  return (
    <header
      className={cx(
        "drag-region flex h-(--titlebar-h) flex-none items-center gap-2 border-b border-line pl-3 pr-(--titlebar-pad-right) folder:border-b-[1.5px] folder:border-input",
        !sidebarOpen && "pl-(--titlebar-pad-left)",
      )}
    >
      {!sidebarOpen && (
        <Button
          size="icon-sm"
          variant="ghost"
          data-tour="sidebar"
          onClick={() => setSidebarOpen(true)}
          aria-label="Open sidebar"
          title={`Open sidebar (${MOD_KEY}+B)`}
        >
          <PanelLeftOpen />
        </Button>
      )}
      <ModeSwitch />
      {/* Pages carry their own heading; this one is for screen readers and the window title. */}
      <h1 className="sr-only">{title}</h1>
      <span className="ml-auto" />
      <SyncStatus />
      {modeOf(location.pathname) !== "study" && <SideViewToggle />}
    </header>
  );
}

/** Persistent slim progress bar visible across the workspace whenever sync runs minimized. */
function SyncBanner() {
  const { syncing } = useHayzen();
  const { syncProgress } = useSyncProgress();
  const { connectOpen, setConnectOpen } = useUi();
  if (!syncing || connectOpen) return null;

  const pct =
    syncProgress && syncProgress.total > 0
      ? Math.max(4, Math.min(100, Math.round((syncProgress.done / syncProgress.total) * 100)))
      : null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="relative flex flex-none items-center gap-2.5 border-b border-border/70 bg-card/90 px-4 py-1.5 text-xs"
    >
      <RefreshCw className="size-3.5 flex-none animate-spin text-primary" />
      {syncProgress?.platform && (
        <Badge variant="info" size="sm">
          {PROVIDER_LABEL[syncProgress.platform].name}
        </Badge>
      )}
      <span className="min-w-0 flex-1 truncate text-foreground">
        {syncProgress?.message ?? "Syncing your school…"}
      </span>
      {syncProgress && syncProgress.total > 0 && (
        <span className="flex-none tabular-nums text-muted-foreground">
          {syncProgress.done}/{syncProgress.total}
        </span>
      )}
      <Button size="xs" variant="ghost" onClick={() => setConnectOpen(true)}>
        View progress
      </Button>
      <div className="pointer-events-none absolute inset-x-0 bottom-0 h-0.5 overflow-hidden bg-muted">
        {pct === null ? (
          <div className="h-full w-1/3 bg-primary [animation:hz-indeterminate_1.2s_ease-in-out_infinite]" />
        ) : (
          <div
            className="h-full bg-primary transition-[width] duration-300"
            style={{ width: `${pct}%` }}
          />
        )}
      </div>
    </div>
  );
}

function useGlobalShortcuts(setShortcutsOpen: Dispatch<SetStateAction<boolean>>, enabled: boolean) {
  const { paletteOpen, setPaletteOpen, toggleSidebar, requestNewChat } = useUi();
  const { threads } = useHayzen();
  const { toggleSideView } = useStudy();
  const navigate = useNavigate();
  const activeThread = useRouterState({
    select: (s) =>
      s.location.pathname === "/ask"
        ? (s.location.search as { thread?: string }).thread
        : undefined,
  });
  const inStudy = useRouterState({ select: (s) => modeOf(s.location.pathname) === "study" });

  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (!mod || e.altKey) return;
      const key = e.key.toLowerCase();
      const nav = NAV_SHORTCUTS.find((n) => n.key === key);
      if (key === "k") {
        e.preventDefault();
        setPaletteOpen(!paletteOpen);
      } else if (key === "b" && !e.shiftKey) {
        e.preventDefault();
        toggleSidebar();
      } else if (key === "j" && !e.shiftKey) {
        e.preventDefault();
        // Study is the desk itself; there is no Side View to open there.
        if (!inStudy) toggleSideView();
      } else if (key === "n" && !e.shiftKey) {
        e.preventDefault();
        setPaletteOpen(false);
        requestNewChat();
        void navigate({ to: "/ask", search: {} });
      } else if (key === "," && !e.shiftKey) {
        e.preventDefault();
        setPaletteOpen(false);
        void navigate({ to: "/settings" });
      } else if (key === "/" || (key === "?" && e.shiftKey)) {
        e.preventDefault();
        setPaletteOpen(false);
        setShortcutsOpen((o) => !o);
      } else if (
        e.shiftKey &&
        (e.code === "BracketLeft" || e.code === "BracketRight") &&
        threads.length > 0
      ) {
        e.preventDefault();
        setPaletteOpen(false);
        const at = threads.findIndex((t) => t.id === activeThread);
        const next =
          e.code === "BracketLeft" ? (at <= 0 ? -1 : at - 1) : Math.min(threads.length - 1, at + 1);
        const target = threads[next];
        if (target && target.id !== activeThread)
          void navigate({ to: "/ask", search: { thread: target.id } });
      } else if (nav && !e.shiftKey) {
        e.preventDefault();
        setPaletteOpen(false);
        void navigate({ to: nav.to, search: {} } as never);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    enabled,
    inStudy,
    paletteOpen,
    setPaletteOpen,
    toggleSidebar,
    toggleSideView,
    requestNewChat,
    navigate,
    threads,
    activeThread,
    setShortcutsOpen,
  ]);
}

export function AppShell() {
  const { semester } = useHayzen();
  const { sideView } = useStudy();
  const { paletteOpen, connectOpen, addDialog, setAddDialog } = useUi();
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const location = useRouterState({ select: (s) => s.location.pathname });
  const navigate = useNavigate();
  const touring = useRouterState({
    select: (s) =>
      s.location.pathname === "/" && (s.location.search as { tour?: boolean }).tour === true,
  });
  // Neither setup nor the guided tour should let a shortcut open a second surface.
  useGlobalShortcuts(setShortcutsOpen, location !== "/welcome" && !touring);
  // An editor opened on the old page doesn't follow along to the next one.
  useEffect(() => {
    setAddDialog(null);
  }, [location, setAddDialog]);
  useEffect(() => {
    if (location === "/welcome") document.title = "Welcome · Hayzen";
  }, [location]);
  // Clicking a native desktop notification asks the renderer to open the relevant page.
  useEffect(() => {
    return window.hayzen?.onNavigate?.((route) => {
      const target = parseNotificationRoute(route);
      if (target) void navigate(target);
    });
  }, [navigate]);
  const firstRun = useFirstRun();
  // Setup opens by itself only from home, so a deep link (Settings, a course) always opens as asked.
  const welcomeOwnsHome = firstRun === "welcome" && location === "/";
  useEffect(() => {
    if (welcomeOwnsHome) void navigate({ to: "/welcome", replace: true });
  }, [welcomeOwnsHome, navigate]);

  if (!semester || firstRun === "pending" || welcomeOwnsHome) return <Boot />;
  if (location === "/welcome") return <WelcomeShell />;
  const isAssistant = location === "/ask";
  const isDesk = modeOf(location) === "study";
  const sideMaximized = !isDesk && sideView.open && sideView.maximized;
  const hasFloatingOrSide = sideView.open || Object.keys(sideView.windows).length > 0;
  return (
    <div className="hz-stage flex h-full bg-bg">
      <Sidebar />
      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar />
        <SyncBanner />
        <DemoBanner />
        {location !== "/settings" && <Privacy notice />}
        <div data-desk className="flex min-h-0 flex-1">
          <main
            id="main"
            className={cx(
              "min-h-0 min-w-0 flex-1",
              isAssistant || isDesk ? "flex flex-col overflow-hidden" : "overflow-y-auto",
              sideMaximized && "lg:hidden",
            )}
          >
            {isAssistant || isDesk ? (
              <Outlet />
            ) : (
              <div className="mx-auto w-full max-w-[1120px] px-5 pb-16 pt-7 md:px-8">
                <Outlet />
              </div>
            )}
          </main>
          {!isDesk && sideView.open && (
            <Suspense fallback={null}>
              <SideView />
            </Suspense>
          )}
        </div>
      </div>
      {hasFloatingOrSide && (
        <Suspense fallback={null}>
          <FloatingWindows />
        </Suspense>
      )}
      {(paletteOpen || shortcutsOpen) && (
        <Suspense fallback={null}>
          <CommandPalette shortcutsOpen={shortcutsOpen} setShortcutsOpen={setShortcutsOpen} />
        </Suspense>
      )}
      {connectOpen && (
        <Suspense fallback={null}>
          <ConnectSheet />
        </Suspense>
      )}
      {addDialog !== null && (
        <Suspense fallback={null}>
          <AddDialogs />
        </Suspense>
      )}
      {touring && (
        <Suspense fallback={null}>
          <WorkspaceTour />
        </Suspense>
      )}
      <DropOverlay />
      <Toaster />
    </div>
  );
}
