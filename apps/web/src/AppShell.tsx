import { Outlet, useNavigate, useRouterState } from "@tanstack/react-router";
import { AlertTriangle, Loader2, PanelLeftOpen, PanelRight, PanelRightClose, RefreshCw, Search } from "lucide-react";
import { AddDialogs } from "./components/AddDialogs";
import { MOD_KEY } from "./components/bits";
import { CommandPalette } from "./components/CommandPalette";
import { ConnectSheet } from "./components/ConnectSheet";
import { DemoBanner } from "./components/DemoBanner";
import { DropOverlay } from "./components/DropOverlay";
import { Sidebar } from "./components/Sidebar";
import { SideView } from "./components/sideview/SideView";
import { Toaster } from "./components/Toaster";
import { Badge } from "./components/ui/badge";
import { Button } from "./components/ui/button";
import { Kbd, KbdGroup } from "./components/ui/kbd";
import { useEffect, useRef, useState } from "react";
import { PROVIDER_LABEL } from "./lib/connections";
import { cx } from "./lib/format";
import { parseNotificationRoute } from "./lib/notifications";
import { resolveFirstRun, type FirstRunDecision } from "./lib/onboarding";
import { useHayzen, useStudy, useUi } from "./state/store";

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
    if (persist) void updateSettings({ onboardingCompletedAt: new Date().toISOString() }).catch(() => undefined);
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
  } else if (status.kind === "unauthorized") {
    title = "This window isn't authorized";
    body = status.message;
    problem = true;
  } else if (status.kind === "unconfigured") {
    title = "No Hayzen server to talk to";
    body = "Open Hayzen from the desktop app, or set VITE_HAYZEN_WS_URL and VITE_HAYZEN_TOKEN for a standalone web build.";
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
      <div className="card w-full max-w-sm px-7 py-6 text-center">
        <img src="./icon.png" alt="" width={36} height={36} className="mx-auto mb-3 size-9 rounded-[9px]" />
        <h1 className="text-[0.95rem] font-semibold tracking-tight">{title}</h1>
        {body && <p className="mt-1.5 text-[0.8125rem] text-fg-muted">{body}</p>}
        <div className="mt-5 flex justify-center">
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
  [/^\/$/, "Assistant"],
  [/^\/today/, "Today"],
  [/^\/calendar/, "Schedule & Exams"],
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
      title={`${open ? "Close" : "Open"} Side View — materials, flashcards & evidence (${MOD_KEY}+J)`}
      className="flex-none"
    >
      {open ? <PanelRightClose /> : <PanelRight />}
    </Button>
  );
}

function TopBar() {
  const { sidebarOpen, setSidebarOpen, setPaletteOpen } = useUi();
  const { semester, threads } = useHayzen();
  const location = useRouterState({ select: (s) => s.location });
  let title = TITLES.find(([re]) => re.test(location.pathname))?.[1] ?? "Hayzen";
  if (location.pathname.startsWith("/courses/")) {
    const id = location.pathname.split("/")[2];
    const course = semester?.courses.find((c) => c.id === id);
    if (course) title = `${course.code} · ${course.name}`;
  }
  if (location.pathname === "/") {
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
        "drag-region flex h-(--titlebar-h) flex-none items-center gap-2 border-b border-line pl-3 pr-(--titlebar-pad-right)",
        !sidebarOpen && "pl-(--titlebar-pad-left)",
      )}
    >
      {!sidebarOpen && (
        <Button size="icon-sm" variant="ghost" onClick={() => setSidebarOpen(true)} aria-label="Open sidebar" title={`Open sidebar (${MOD_KEY}+B)`}>
          <PanelLeftOpen />
        </Button>
      )}
      <h1 className="min-w-0 truncate text-sm font-medium text-foreground">{title}</h1>
      {semester?.termLabel && location.pathname !== "/" && (
        <Badge variant="outline" size="sm" className="hidden sm:inline-flex">{semester.termLabel}</Badge>
      )}
      <button
        type="button"
        onClick={() => setPaletteOpen(true)}
        className="ml-auto flex h-7 w-[min(260px,40vw)] cursor-pointer items-center gap-2 rounded-(--control-radius) border border-input bg-popover px-2 text-sm text-muted-foreground shadow-xs/5 transition-colors hover:bg-accent/50 hover:text-foreground sm:text-xs dark:bg-input/32"
      >
        <Search className="size-3.5" />
        <span className="truncate">Search or ask…</span>
        <KbdGroup className="ml-auto">
          <Kbd>{MOD_KEY}</Kbd>
          <Kbd>K</Kbd>
        </KbdGroup>
      </button>
      <SideViewToggle />
    </header>
  );
}

/** Persistent slim progress bar visible across the workspace whenever sync runs minimized. */
function SyncBanner() {
  const { syncing, syncProgress } = useHayzen();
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
          <div className="h-full bg-primary transition-[width] duration-300" style={{ width: `${pct}%` }} />
        )}
      </div>
    </div>
  );
}

export function AppShell() {
  const { semester } = useHayzen();
  const { sideView } = useStudy();
  const location = useRouterState({ select: (s) => s.location.pathname });
  const navigate = useNavigate();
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
  const isAssistant = location === "/";
  const sideMaximized = sideView.open && sideView.maximized;
  return (
    <div className="hz-stage flex h-full bg-bg">
      <Sidebar />
      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar />
        <SyncBanner />
        <DemoBanner />
        <div className="flex min-h-0 flex-1">
          <main
            id="main"
            className={cx("min-h-0 min-w-0 flex-1", isAssistant ? "flex flex-col overflow-hidden" : "overflow-y-auto", sideMaximized && "lg:hidden")}
          >
            {isAssistant ? (
              <Outlet />
            ) : (
              <div className="mx-auto w-full max-w-[1120px] px-5 pb-16 pt-7 md:px-8">
                <Outlet />
              </div>
            )}
          </main>
          <SideView />
        </div>
      </div>
      <CommandPalette />
      <ConnectSheet />
      <AddDialogs />
      <DropOverlay />
      <Toaster />
    </div>
  );
}
