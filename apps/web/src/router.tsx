import {
  createHashHistory,
  createRootRoute,
  createRoute,
  createRouter,
  lazyRouteComponent,
  redirect,
} from "@tanstack/react-router";
import { AppShell } from "./AppShell";
import { NotFound } from "./routes/not-found";

export interface AssistantSearch {
  readonly thread?: string;
  readonly q?: string;
  readonly send?: boolean;
}

function assistantSearch(s: Record<string, unknown>): AssistantSearch {
  return {
    ...(typeof s.thread === "string" ? { thread: s.thread } : {}),
    ...(typeof s.q === "string" ? { q: s.q } : {}),
    ...(s.send === true || s.send === "true" || s.send === 1 ? { send: true } : {}),
  };
}

const rootRoute = createRootRoute({ component: AppShell });

// Plan is home: the day at a glance. Older builds kept chats at `/`, so `#/?thread=…` still opens Ask.
const todayRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  validateSearch: (s: Record<string, unknown>) => ({
    ...assistantSearch(s),
    ...(s.tour === true || s.tour === "true" ? { tour: true } : {}),
  }),
  beforeLoad: ({ search }) => {
    if (search.thread || search.q) throw redirect({ to: "/ask", search });
  },
  component: lazyRouteComponent(() => import("./routes/today")),
});

const assistantRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/ask",
  validateSearch: assistantSearch,
  component: lazyRouteComponent(() => import("./routes/assistant")),
});

// Study: the desk. Its library lives in the sidebar.
const studyRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/study",
  component: lazyRouteComponent(() => import("./routes/study")),
});

// Notifications and old links name `/today`.
const todayRedirectRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/today",
  beforeLoad: () => {
    throw redirect({ to: "/", search: {} });
  },
});

const calendarRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/calendar",
  validateSearch: (s: Record<string, unknown>): { view?: "week" | "month" | "agenda" } =>
    s.view === "week" || s.view === "month" || s.view === "agenda" ? { view: s.view } : {},
  component: lazyRouteComponent(() => import("./routes/calendar")),
});

const coursesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/courses",
  component: lazyRouteComponent(() => import("./routes/courses")),
});

const courseDetailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/courses/$courseId",
  component: lazyRouteComponent(() => import("./routes/course-detail")),
});

const degreeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/degree",
  component: lazyRouteComponent(() => import("./routes/degree")),
});

const inboxRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/inbox",
  validateSearch: (s: Record<string, unknown>): { change?: string } =>
    typeof s.change === "string" ? { change: s.change } : {},
  component: lazyRouteComponent(() => import("./routes/inbox")),
});

const settingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/settings",
  component: lazyRouteComponent(() => import("./routes/settings")),
});

// First-run setup. AppShell renders it without the workspace chrome.
const welcomeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/welcome",
  component: lazyRouteComponent(() => import("./routes/welcome")),
});

const routeTree = rootRoute.addChildren([
  todayRoute,
  assistantRoute,
  studyRoute,
  todayRedirectRoute,
  calendarRoute,
  coursesRoute,
  courseDetailRoute,
  degreeRoute,
  inboxRoute,
  settingsRoute,
  welcomeRoute,
]);

// Hash history: works identically under `app://hayzen`, `vite dev` and a file preview.
export const router = createRouter({
  routeTree,
  history: createHashHistory(),
  defaultPreload: "intent",
  defaultNotFoundComponent: NotFound,
  scrollRestoration: true,
  scrollToTopSelectors: ["#main"],
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
