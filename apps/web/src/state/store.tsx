import { HayzenRpcError } from "@hayzen/contracts/protocol";
import type {
  AnnotationOp,
  AssessmentId,
  AppSettings,
  AppSettingsPatch,
  ChatContextItem,
  ChatThread,
  Connection,
  CourseId,
  CourseMaterial,
  MaterialId,
  RpcInput,
  RpcOutput,
  SemesterView,
  SourceId,
  SyncProgressEvent,
  TaskId,
  ThemePack,
  ThreadId,
  UniversityId,
} from "@hayzen/contracts";
import { themePackMode, validateThemePack } from "@hayzen/core";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  detectEndpointResolver,
  errorMessage,
  LiveRpcClient,
  type RpcTransport,
  type TransportStatus,
  type UnaryMethodName,
} from "~/rpc/client";
import { askStreams } from "./askStreams";
import { setClockFormat } from "~/lib/format";
import { contextItemKey, MAX_CONTEXT_ITEMS, readFilePayload } from "~/lib/studyContext";
import {
  activeThemePack,
  cacheThemePack,
  paintThemePack,
  readCachedThemePack,
} from "~/lib/themeRuntime";
import { ensureThemeLayers, startThemeEffects } from "~/lib/themeEffects";

export interface HayzenStore {
  readonly transport: RpcTransport;
  readonly mode: "live" | "offline";
  readonly status: TransportStatus;
  /** True once at least one semester snapshot has loaded (it stays visible while reconnecting). */
  readonly semester: SemesterView | null;
  readonly loadError: string | null;
  readonly settings: AppSettings | null;
  readonly refresh: () => Promise<void>;
  /** Call a mutating method, then refresh the semester read model. */
  readonly mutate: <M extends UnaryMethodName>(
    method: M,
    input?: RpcInput<M>,
  ) => Promise<RpcOutput<M>>;
  readonly updateSettings: (patch: AppSettingsPatch) => Promise<void>;
  readonly retry: () => void;
  /** Recent Ask Hayzen threads, shared by the sidebar, palette and assistant. */
  readonly threads: ReadonlyArray<ChatThread>;
  readonly reloadThreads: () => void;
  readonly deleteThread: (threadId: ThreadId) => Promise<void>;
  readonly renameThread: (threadId: ThreadId, title: string) => Promise<void>;
  readonly pinThread: (threadId: ThreadId, pinned: boolean) => Promise<void>;
  /** One click: sync every platform of the student's university (auto-prompts sign-in once if SSO expired). */
  readonly syncAll: () => Promise<SyncSummary>;
  /** One click: open university sign-in and immediately sync all platforms once authenticated. */
  readonly signInAndSync: (universityId?: UniversityId) => Promise<SyncSummary | null>;
  readonly syncing: boolean;
  readonly lastSync: SyncOutcome | null;
}

export interface SyncProgressStore {
  readonly syncProgress: SyncProgressEvent | null;
  readonly syncLog: ReadonlyArray<SyncLogEntry>;
}

export interface SyncLogEntry {
  readonly id: number;
  readonly at: number;
  readonly platform?: SyncProgressEvent["platform"];
  readonly phase: SyncProgressEvent["phase"];
  readonly message: string;
}

export interface SyncSummary {
  readonly coursesSynced: number;
  readonly meetingsSynced: number | null;
  readonly examsSynced: number | null;
  readonly changesProposed: number;
  readonly scope: "university" | "brightspace";
  readonly connections?: ReadonlyArray<Connection>;
}

export type SyncOutcome =
  | { readonly ok: true; readonly summary: SyncSummary; readonly at: number }
  | { readonly ok: false; readonly message: string; readonly at: number };

/** Which editor dialog is open: a new item when no id is given, otherwise that item. */
export type EditorRequest =
  | { readonly kind: "task"; readonly taskId?: TaskId; readonly courseId?: CourseId }
  | {
      readonly kind: "assessment";
      readonly assessmentId?: AssessmentId;
      readonly courseId?: CourseId;
    }
  | { readonly kind: "course"; readonly courseId: CourseId };

export type ResolvedTheme = "dark" | "light";
export type ThemePreference = "dark" | "light" | "system";

/** Legacy `"paper"` is treated as light. */
export function themePreference(theme: AppSettings["theme"] | undefined): ThemePreference {
  if (theme === "paper") return "light";
  return theme ?? "dark";
}

const THEME_CACHE_KEY = "hayzen.theme";
const APPEARANCE_CACHE_KEY = "hayzen.appearance";

/** Palette, contrast and text size: everything about the look except light/dark. */
export interface Appearance {
  readonly themeId: AppSettings["themeId"];
  readonly contrast: AppSettings["contrast"];
  readonly textSize: AppSettings["textSize"];
}
const DEFAULT_APPEARANCE: Appearance = {
  themeId: "hayzen",
  contrast: "standard",
  textSize: "default",
};

function systemTheme(): ResolvedTheme {
  return typeof window !== "undefined" &&
    window.matchMedia?.("(prefers-color-scheme: light)").matches
    ? "light"
    : "dark";
}

/** The validated theme pack being painted, if any, and the last preference and palette applied. */
let activePack: ThemePack | null = null;
let lastPref: ThemePreference = "dark";
let lastAppearance: Appearance = DEFAULT_APPEARANCE;

/**
 * Applies light/dark to <html> and caches it so the next launch paints in the right colours.
 * A theme pack with only one appearance forces it (the student's preference is still what's cached).
 */
export function applyTheme(pref: ThemePreference): ResolvedTheme {
  lastPref = pref;
  const preferred = pref === "system" ? systemTheme() : pref;
  const resolved = activePack ? themePackMode(activePack, preferred) : preferred;
  const root = document.documentElement;
  root.dataset.theme = resolved;
  root.classList.toggle("dark", resolved === "dark");
  paintThemePack(root as unknown as Parameters<typeof paintThemePack>[0], activePack, resolved);
  void window.hayzen?.setTitleBarTheme?.(resolved === "dark").catch(() => undefined);
  try {
    localStorage.setItem(THEME_CACHE_KEY, pref);
  } catch {
    // storage unavailable: theme still applies for this session
  }
  return resolved;
}

function applyPalette(): void {
  const root = document.documentElement;
  // Never set data-theme-id: t3code.css maps html[data-theme-id] to --app-theme-* vars Hayzen does not define.
  delete root.dataset.themeId;
  if (activePack) root.dataset.palette = "pack";
  else if (lastAppearance.themeId === "hayzen" || lastAppearance.themeId === "classic")
    delete root.dataset.palette;
  else root.dataset.palette = lastAppearance.themeId;
  // The folder look (styles/themes.css, the `folder:` variant) belongs to the stock palette only.
  root.toggleAttribute("data-folder", !activePack && lastAppearance.themeId === "hayzen");
}

/** Applies palette, contrast and text size (styles/themes.css) and caches them for the next launch. */
export function applyAppearance(a: Appearance): void {
  const root = document.documentElement;
  lastAppearance = a;
  applyPalette();
  root.dataset.contrast = a.contrast;
  root.dataset.textSize = a.textSize;
  try {
    localStorage.setItem(APPEARANCE_CACHE_KEY, JSON.stringify(a));
  } catch {
    // ignore
  }
}

/**
 * Paints a theme pack over the palette (null switches back to the stock palette). The pack is
 * validated again here and cached so the next launch paints it before React mounts.
 */
export function applyThemePack(pack: ThemePack | null): void {
  const checked = pack ? validateThemePack(pack) : null;
  activePack = checked?.ok ? checked.pack : null;
  cacheThemePack(activePack);
  applyPalette();
  applyTheme(lastPref);
  if (activePack) startThemeEffects();
}

/** Called before first render: paint with the cached preference (dark by default). */
export function bootTheme(): void {
  // The desktop window is frameless: the renderer draws the title bar around the native controls.
  if (window.hayzen) {
    const mac = /Macintosh|Mac OS X/.test(navigator.userAgent);
    document.documentElement.classList.add(mac ? "desktop-mac" : "desktop-overlay");
  }
  let pref: ThemePreference = "dark";
  let appearance: Appearance = DEFAULT_APPEARANCE;
  try {
    const cached = localStorage.getItem(THEME_CACHE_KEY);
    if (cached === "light" || cached === "dark" || cached === "system") pref = cached;
    const raw = localStorage.getItem(APPEARANCE_CACHE_KEY);
    if (raw) appearance = { ...DEFAULT_APPEARANCE, ...(JSON.parse(raw) as Partial<Appearance>) };
  } catch {
    // ignore
  }
  activePack = readCachedThemePack();
  if (activePack) ensureThemeLayers();
  applyAppearance(appearance);
  applyTheme(pref);
  if (activePack) startThemeEffects();
}

function readFlag(key: string, fallback: boolean): boolean {
  try {
    const v = localStorage.getItem(key);
    return v === null ? fallback : v === "1";
  } catch {
    return fallback;
  }
}

function writeFlag(key: string, value: boolean): void {
  try {
    localStorage.setItem(key, value ? "1" : "0");
  } catch {
    // ignore
  }
}

export interface UiStore {
  /** The source shown by the active Side View evidence tab, if any. */
  readonly evidenceId: SourceId | null;
  /** Opens (or focuses) an evidence tab in the Side View. */
  readonly openEvidence: (id: SourceId) => void;
  readonly closeEvidence: () => void;
  readonly connectOpen: boolean;
  readonly setConnectOpen: (open: boolean) => void;
  /** The task / assessment / course editor, new or existing. */
  readonly addDialog: EditorRequest | null;
  readonly setAddDialog: (which: "task" | "assessment" | EditorRequest | null) => void;
  readonly sidebarOpen: boolean;
  readonly setSidebarOpen: (open: boolean) => void;
  readonly toggleSidebar: () => void;
  readonly paletteOpen: boolean;
  readonly setPaletteOpen: (open: boolean) => void;
  /** Bumped whenever "New chat" is requested from anywhere, so the assistant can reset and focus. */
  readonly newChatNonce: number;
  readonly requestNewChat: () => void;
  /** Asks the sidebar to open inline rename for a thread (e.g. from the Command Palette). */
  readonly renameThreadRequest: { readonly threadId: ThreadId; readonly nonce: number } | null;
  readonly requestRenameThread: (threadId: ThreadId) => void;
}

// ── Study workspace: materials, Side View tabs, composer context ──────────────
export type SideTabKind = "browser" | "material" | "flashcards" | "evidence";

export interface SideTab {
  readonly id: string;
  readonly kind: SideTabKind;
  readonly universityId?: UniversityId | undefined;
  readonly url?: string | undefined;
  readonly title: string;
  readonly materialId?: MaterialId;
  readonly pageNumber?: number;
  readonly sourceId?: SourceId;
  /** Flashcards tab: optional course filter it was opened with. */
  readonly courseId?: CourseId;
}

export interface WindowRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/** A Side View tab torn off into a window over the app. Its tab stays in the strip. */
export interface FloatingWindow {
  readonly rect: WindowRect;
  readonly minimized: boolean;
  /** Stacking order: higher is in front. */
  readonly z: number;
  /** Snapped to half or all of the app: the size to go back to when dragged away. */
  readonly restore?: WindowRect | undefined;
  /** Snapped windows fill their spot as the layout changes; `rect` is only where they were last drawn. */
  readonly snapped?: "left" | "fill" | undefined;
  /** If maximized from a left-snapped pane, clicking Restore returns it to `"left"` instead of floating. */
  readonly restoreSnapped?: "left" | undefined;
}

export interface SideViewState {
  readonly open: boolean;
  readonly maximized: boolean;
  readonly width: number;
  readonly tabs: ReadonlyArray<SideTab>;
  /** The tab shown in the Side View itself; never a floating one. */
  readonly activeTabId: string | null;
  readonly windows: Readonly<Record<string, FloatingWindow>>;
}

export interface ImportResult {
  readonly imported: ReadonlyArray<CourseMaterial>;
  readonly errors: ReadonlyArray<string>;
}

export interface StudyStore {
  readonly materials: ReadonlyArray<CourseMaterial>;
  readonly materialsLoaded: boolean;
  readonly reloadMaterials: () => Promise<void>;
  /** Imports OS files through `materials.import` (UTF-8 for text, base64 for binary). */
  readonly importFiles: (files: ReadonlyArray<File>, courseId?: CourseId) => Promise<ImportResult>;
  /** Authenticated byte-range URL for a stored blob, or null when it isn't reachable. */
  readonly fileUrl: (sha256: string) => string | null;

  readonly sideView: SideViewState;
  readonly setSideViewOpen: (open: boolean) => void;
  readonly toggleSideView: () => void;
  readonly setSideViewMaximized: (maximized: boolean) => void;
  readonly setSideViewWidth: (width: number) => void;
  /** `reveal: false` only moves an already-open tab's page, without raising or restoring its window (iPad follow). */
  readonly openBrowser: (url?: string, universityId?: UniversityId) => void;
  readonly openMaterialTab: (
    materialId: MaterialId,
    pageNumber?: number,
    options?: { readonly reveal?: boolean },
  ) => void;
  readonly openFlashcardsTab: (courseId?: CourseId) => void;
  readonly openEvidenceTab: (sourceId: SourceId) => void;
  readonly activateTab: (id: string | null) => void;
  readonly closeTab: (id: string) => void;
  readonly setTabPage: (id: string, pageNumber: number) => void;
  /** Tears a tab off into a window at `rect`, in front. */
  readonly floatTab: (id: string, rect: WindowRect) => void;
  /** Puts a floating tab back in the Side View, as the shown tab. */
  readonly dockTab: (id: string) => void;
  readonly setWindowRect: (
    id: string,
    rect: WindowRect,
    restore?: WindowRect,
    snapped?: "left" | "fill",
    restoreSnapped?: "left",
  ) => void;
  readonly setWindowMinimized: (id: string, minimized: boolean) => void;
  /** Brings a window to the front, restoring it if minimized. */
  readonly raiseWindow: (id: string) => void;

  readonly composerContext: ReadonlyArray<ChatContextItem>;
  /** Adds a chip (de-duplicated, capped at the contract's 12). Returns false when it was full. */
  readonly addContextItem: (item: ChatContextItem) => boolean;
  readonly removeContextItem: (key: string) => void;
  readonly clearContextItems: () => void;
  /** Bumped to ask the assistant composer to take focus (e.g. after "Attach page to AI"). */
  readonly composerFocusNonce: number;
  readonly requestComposerFocus: () => void;

  /** Live annotation ops from `annotations.subscribe` (AI tools, paired iPads, other windows). */
  readonly onAnnotationOp: (listener: (op: AnnotationOp) => void) => () => void;
  /** Bumped each time the live connection (re)opens, so open viewers refetch anything they missed. */
  readonly annotationEpoch: number;
}

export const ASK_DRAFT_STORAGE_KEY = "hayzen:ask-draft";
export const SIDE_VIEW_MIN_WIDTH = 320;
export const SIDE_VIEW_DEFAULT_WIDTH = 460;
export const SIDE_VIEW_MAX_WIDTH = 1200;
export const SIDE_VIEW_MIN_MAIN_WIDTH = 420;
/** Matches `--sidebar-width` in `styles/theme.css` (static beside the desk at `md:` >= 768px). */
export const SIDEBAR_DOCKED_WIDTH = 248;
/** Breakpoint (`lg:`) where Side View docks beside `<main>` instead of using the full-screen overlay. */
export const SIDE_VIEW_DOCK_BREAKPOINT = 1024;
const SIDE_VIEW_WIDTH_KEY = "hayzen.sideView.width";

const topZ = (windows: Readonly<Record<string, FloatingWindow>>) =>
  Object.values(windows).reduce((z, w) => Math.max(z, w.z), 0);

/** The docked tab to show after the one at `index` leaves the Side View. */
function nextDocked(
  tabs: ReadonlyArray<SideTab>,
  windows: Readonly<Record<string, FloatingWindow>>,
  index: number,
): string | null {
  const after = tabs.slice(index).find((t) => !windows[t.id]);
  const before = tabs
    .slice(0, index)
    .reverse()
    .find((t) => !windows[t.id]);
  return (after ?? before)?.id ?? null;
}

export interface SideViewClampOptions {
  readonly viewportWidth?: number | undefined;
  readonly sidebarOpen?: boolean | undefined;
}

function clampStoredSideViewWidth(width: number): number {
  return Math.round(Math.min(SIDE_VIEW_MAX_WIDTH, Math.max(SIDE_VIEW_MIN_WIDTH, width)));
}

export function clampSideViewWidth(width: number, opts?: SideViewClampOptions): number {
  const viewportWidth =
    opts && "viewportWidth" in opts
      ? opts.viewportWidth
      : typeof window === "undefined"
        ? undefined
        : window.innerWidth;
  if (viewportWidth === undefined || viewportWidth < SIDE_VIEW_DOCK_BREAKPOINT) {
    return clampStoredSideViewWidth(width);
  }
  const available = viewportWidth - (opts?.sidebarOpen ? SIDEBAR_DOCKED_WIDTH : 0);
  const max = Math.min(
    SIDE_VIEW_MAX_WIDTH,
    Math.max(SIDE_VIEW_MIN_WIDTH, available - SIDE_VIEW_MIN_MAIN_WIDTH),
  );
  return Math.round(Math.min(max, Math.max(SIDE_VIEW_MIN_WIDTH, width)));
}

function readWidth(): number {
  try {
    const v = Number(localStorage.getItem(SIDE_VIEW_WIDTH_KEY));
    return Number.isFinite(v) && v > 0 ? clampStoredSideViewWidth(v) : SIDE_VIEW_DEFAULT_WIDTH;
  } catch {
    return SIDE_VIEW_DEFAULT_WIDTH;
  }
}

function useStudyState(
  transport: RpcTransport,
  ready: boolean,
  semester: SemesterView | null,
  live: boolean,
  sidebarOpen: boolean,
): StudyStore {
  // ── Materials ──
  const [materials, setMaterials] = useState<ReadonlyArray<CourseMaterial>>([]);
  const [materialsLoaded, setMaterialsLoaded] = useState(false);
  const reloadMaterials = useCallback(async () => {
    try {
      const list = await transport.call("materials.list", {});
      setMaterials(list);
    } catch {
      // Older servers without materials: keep the list empty rather than failing the app.
    } finally {
      setMaterialsLoaded(true);
    }
  }, [transport]);
  const revision = semester?.revision;
  const origin = semester?.origin;
  const lastLoadedMaterialsKey = useRef<string | null>(null);
  useEffect(() => {
    lastLoadedMaterialsKey.current = null;
  }, [transport]);
  useEffect(() => {
    if (!ready) {
      lastLoadedMaterialsKey.current = null;
      return;
    }
    // Wait for initial semester to arrive on live connections so we don't fire materials.list twice at boot.
    if (revision === undefined && live) return;
    const key = `${origin ?? "init"}:${revision ?? 0}`;
    if (lastLoadedMaterialsKey.current === key) return;
    lastLoadedMaterialsKey.current = key;
    void reloadMaterials();
  }, [ready, live, revision, origin, reloadMaterials]);

  const importFiles = useCallback(
    async (files: ReadonlyArray<File>, courseId?: CourseId): Promise<ImportResult> => {
      const imported: CourseMaterial[] = [];
      const errors: string[] = [];
      for (const file of files) {
        try {
          const payload = await readFilePayload(file);
          const material = await transport.call("materials.import", {
            ...payload,
            title: file.name.replace(/\.[^.]+$/, "").slice(0, 300) || payload.fileName,
            ...(courseId ? { courseId } : {}),
          });
          imported.push(material);
        } catch (err) {
          errors.push(`${file.name}: ${errorMessage(err)}`);
        }
      }
      if (imported.length > 0) await reloadMaterials();
      return { imported, errors };
    },
    [transport, reloadMaterials],
  );

  const fileUrl = useCallback((sha256: string) => transport.fileUrl(sha256), [transport]);

  // ── Side View ──
  const [sideView, setSideView] = useState<SideViewState>(() => ({
    open: false,
    maximized: false,
    width: readWidth(),
    tabs: [],
    activeTabId: null,
    windows: {},
  }));
  const setSideViewOpen = useCallback(
    (open: boolean) => setSideView((s) => ({ ...s, open, ...(open ? {} : { maximized: false }) })),
    [],
  );
  const toggleSideView = useCallback(
    () => setSideView((s) => ({ ...s, open: !s.open, maximized: s.open ? false : s.maximized })),
    [],
  );
  const setSideViewMaximized = useCallback(
    (maximized: boolean) => setSideView((s) => ({ ...s, maximized, open: true })),
    [],
  );
  const sidebarOpenRef = useRef(sidebarOpen);
  sidebarOpenRef.current = sidebarOpen;
  const setSideViewWidth = useCallback((width: number) => {
    const next = clampSideViewWidth(width, { sidebarOpen: sidebarOpenRef.current });
    setSideView((s) => (s.width === next ? s : { ...s, width: next }));
    try {
      localStorage.setItem(SIDE_VIEW_WIDTH_KEY, String(next));
    } catch {
      // ignore
    }
  }, []);

  const materialsRef = useRef(materials);
  materialsRef.current = materials;
  const semesterRef = useRef(semester);
  semesterRef.current = semester;

  /**
   * Focuses an existing tab matching `match`, or appends `make()`. A floating tab's window comes to
   * the front instead (or, with `reveal: false`, is only patched where it is).
   */
  const upsertTab = useCallback(
    (
      match: (t: SideTab) => boolean,
      make: () => SideTab,
      patch?: Partial<SideTab>,
      reveal = true,
    ) => {
      setSideView((s) => {
        const existing = s.tabs.find(match);
        if (existing) {
          const updated = patch ? ({ ...existing, ...patch } as SideTab) : existing;
          const tabs = patch ? s.tabs.map((t) => (t.id === existing.id ? updated : t)) : s.tabs;
          const win = s.windows[existing.id];
          if (win)
            return {
              ...s,
              tabs,
              windows: reveal
                ? {
                    ...s.windows,
                    [existing.id]: { ...win, minimized: false, z: topZ(s.windows) + 1 },
                  }
                : s.windows,
            };
          return { ...s, open: true, activeTabId: existing.id, tabs };
        }
        const tab = make();
        return { ...s, open: true, activeTabId: tab.id, tabs: [...s.tabs, tab] };
      });
    },
    [],
  );

  const openBrowser = useCallback(
    (url?: string, universityId?: UniversityId) => {
      const id = "browser:" + crypto.randomUUID();
      upsertTab(
        (t) => !!url && t.kind === "browser" && t.url === url && t.universityId === universityId,
        () => ({ id, kind: "browser", title: "Browser", url, universityId }),
      );
    },
    [upsertTab],
  );
  useEffect(
    () =>
      window.hayzen?.onBrowser?.((state) => {
        setSideView((s) => {
          const current = s.tabs.find((t) => t.id === state.id);
          if (!current && state.agent) {
            const tab: SideTab = { id: state.id, kind: "browser", title: state.title };
            return { ...s, open: true, activeTabId: tab.id, tabs: [...s.tabs, tab] };
          }
          if (!current || current.title === state.title) return s;
          return {
            ...s,
            tabs: s.tabs.map((t) => (t === current ? { ...t, title: state.title } : t)),
          };
        });
      }),
    [],
  );
  const openMaterialTab = useCallback(
    (materialId: MaterialId, pageNumber?: number, options?: { readonly reveal?: boolean }) => {
      const mat = materialsRef.current.find((m) => m.id === materialId);
      if (mat?.mimeType === "application/vnd.hayzen.link" && mat.remoteUrl) {
        const universityId = semesterRef.current?.courses.find(
          (c) => c.id === mat.courseId,
        )?.universityId;
        openBrowser(
          mat.remoteUrl,
          new URL(mat.remoteUrl).pathname.startsWith("/d2l/") ? universityId : undefined,
        );
        return;
      }
      upsertTab(
        (t) => t.kind === "material" && t.materialId === materialId,
        () => ({
          id: `material:${materialId}`,
          kind: "material",
          title: mat?.fileName ?? "Material",
          materialId,
          pageNumber: pageNumber ?? 1,
        }),
        pageNumber ? { pageNumber } : undefined,
        options?.reveal ?? true,
      );
    },
    [upsertTab, openBrowser],
  );
  const openFlashcardsTab = useCallback(
    (courseId?: CourseId) => {
      upsertTab(
        (t) => t.kind === "flashcards",
        () => ({
          id: "flashcards",
          kind: "flashcards",
          title: "Flashcards",
          ...(courseId ? { courseId } : {}),
        }),
        courseId ? { courseId } : undefined,
      );
    },
    [upsertTab],
  );
  const openEvidenceTab = useCallback(
    (sourceId: SourceId) => {
      const src = semesterRef.current?.sources.find((x) => x.id === sourceId);
      upsertTab(
        (t) => t.kind === "evidence" && t.sourceId === sourceId,
        () => ({
          id: `evidence:${sourceId}`,
          kind: "evidence",
          title: src?.title ?? "Evidence",
          sourceId,
        }),
      );
    },
    [upsertTab],
  );
  const activateTab = useCallback(
    (id: string | null) =>
      setSideView((s) =>
        id === null || (s.tabs.some((t) => t.id === id) && !s.windows[id])
          ? { ...s, activeTabId: id, open: true }
          : s,
      ),
    [],
  );
  const closeTab = useCallback((id: string) => {
    if (/^(browser|research):/.test(id)) void window.hayzen?.browser?.({ id, action: "close" });
    setSideView((s) => {
      const index = s.tabs.findIndex((t) => t.id === id);
      if (index < 0) return s;
      const tabs = s.tabs.filter((t) => t.id !== id);
      const { [id]: _closed, ...windows } = s.windows;
      const activeTabId = s.activeTabId === id ? nextDocked(tabs, windows, index) : s.activeTabId;
      return {
        ...s,
        tabs,
        windows,
        activeTabId,
        ...(tabs.length === 0 ? { maximized: false } : {}),
      };
    });
  }, []);
  const floatTab = useCallback((id: string, rect: WindowRect) => {
    setSideView((s) => {
      const index = s.tabs.findIndex((t) => t.id === id);
      if (index < 0 || s.windows[id]) return s;
      const windows = { ...s.windows, [id]: { rect, minimized: false, z: topZ(s.windows) + 1 } };
      const activeTabId = s.activeTabId === id ? nextDocked(s.tabs, windows, index) : s.activeTabId;
      return { ...s, windows, activeTabId };
    });
  }, []);
  const dockTab = useCallback((id: string) => {
    setSideView((s) => {
      if (!s.windows[id]) return s;
      const { [id]: _docked, ...windows } = s.windows;
      return { ...s, windows, activeTabId: id, open: true };
    });
  }, []);
  const setWindowRect = useCallback(
    (
      id: string,
      rect: WindowRect,
      restore?: WindowRect,
      snapped?: "left" | "fill",
      restoreSnapped?: "left",
    ) => {
      setSideView((s) => {
        const win = s.windows[id];
        return win
          ? {
              ...s,
              windows: { ...s.windows, [id]: { ...win, rect, restore, snapped, restoreSnapped } },
            }
          : s;
      });
    },
    [],
  );
  const setWindowMinimized = useCallback((id: string, minimized: boolean) => {
    setSideView((s) => {
      const win = s.windows[id];
      if (!win || win.minimized === minimized) return s;
      return {
        ...s,
        windows: {
          ...s.windows,
          [id]: { ...win, minimized, ...(minimized ? {} : { z: topZ(s.windows) + 1 }) },
        },
      };
    });
  }, []);
  const raiseWindow = useCallback((id: string) => {
    setSideView((s) => {
      const win = s.windows[id];
      if (!win) return s;
      const z = topZ(s.windows);
      if (!win.minimized && win.z === z) return s;
      return { ...s, windows: { ...s.windows, [id]: { ...win, minimized: false, z: z + 1 } } };
    });
  }, []);
  const setTabPage = useCallback((id: string, pageNumber: number) => {
    setSideView((s) => ({
      ...s,
      tabs: s.tabs.map((t) =>
        t.id === id && t.pageNumber !== pageNumber ? { ...t, pageNumber } : t,
      ),
    }));
  }, []);

  // Keep material tab titles in sync with renamed / late-loaded materials.
  useEffect(() => {
    setSideView((s) => {
      let changed = false;
      const tabs = s.tabs.map((t) => {
        if (t.kind !== "material") return t;
        const mat = materials.find((m) => m.id === t.materialId);
        if (!mat || mat.fileName === t.title) return t;
        changed = true;
        return { ...t, title: mat.fileName };
      });
      return changed ? { ...s, tabs } : s;
    });
  }, [materials]);

  // ── Composer context chips ──
  const [composerContext, setComposerContext] = useState<ReadonlyArray<ChatContextItem>>([]);
  const contextRef = useRef(composerContext);
  contextRef.current = composerContext;
  const addContextItem = useCallback((item: ChatContextItem): boolean => {
    const key = contextItemKey(item);
    const current = contextRef.current;
    if (current.some((c) => contextItemKey(c) === key)) return true;
    if (current.length >= MAX_CONTEXT_ITEMS) return false;
    const next = [...current, item];
    contextRef.current = next;
    setComposerContext(next);
    return true;
  }, []);
  const removeContextItem = useCallback((key: string) => {
    const next = contextRef.current.filter((x) => contextItemKey(x) !== key);
    contextRef.current = next;
    setComposerContext(next);
  }, []);
  const clearContextItems = useCallback(() => {
    contextRef.current = [];
    setComposerContext([]);
  }, []);
  const [composerFocusNonce, setComposerFocusNonce] = useState(0);
  const requestComposerFocus = useCallback(() => setComposerFocusNonce((n) => n + 1), []);

  // ── Live annotations: one durable subscription fanned out to every open viewer ──
  const annotationListeners = useRef(new Set<(op: AnnotationOp) => void>());
  const onAnnotationOp = useCallback((listener: (op: AnnotationOp) => void) => {
    annotationListeners.current.add(listener);
    return () => {
      annotationListeners.current.delete(listener);
    };
  }, []);
  useEffect(() => {
    return transport.subscribe("annotations.subscribe", {}, (op) => {
      for (const l of annotationListeners.current) l(op);
    });
  }, [transport]);
  const [annotationEpoch, setAnnotationEpoch] = useState(0);
  useEffect(() => {
    if (live) setAnnotationEpoch((n) => n + 1);
  }, [live]);

  return useMemo<StudyStore>(
    () => ({
      materials,
      materialsLoaded,
      reloadMaterials,
      importFiles,
      fileUrl,
      sideView,
      setSideViewOpen,
      toggleSideView,
      setSideViewMaximized,
      setSideViewWidth,
      openBrowser,
      openMaterialTab,
      openFlashcardsTab,
      openEvidenceTab,
      activateTab,
      closeTab,
      setTabPage,
      floatTab,
      dockTab,
      setWindowRect,
      setWindowMinimized,
      raiseWindow,
      composerContext,
      addContextItem,
      removeContextItem,
      clearContextItems,
      composerFocusNonce,
      requestComposerFocus,
      onAnnotationOp,
      annotationEpoch,
    }),
    [
      materials,
      materialsLoaded,
      reloadMaterials,
      importFiles,
      fileUrl,
      sideView,
      setSideViewOpen,
      toggleSideView,
      setSideViewMaximized,
      setSideViewWidth,
      openBrowser,
      openMaterialTab,
      openFlashcardsTab,
      openEvidenceTab,
      activateTab,
      closeTab,
      setTabPage,
      floatTab,
      dockTab,
      setWindowRect,
      setWindowMinimized,
      raiseWindow,
      composerContext,
      addContextItem,
      removeContextItem,
      clearContextItems,
      composerFocusNonce,
      requestComposerFocus,
      onAnnotationOp,
      annotationEpoch,
    ],
  );
}

const StoreContext = createContext<HayzenStore | null>(null);
const SyncProgressContext = createContext<SyncProgressStore>({ syncProgress: null, syncLog: [] });
const UiContext = createContext<UiStore | null>(null);
const StudyContext = createContext<StudyStore | null>(null);
const NowContext = createContext<Date>(new Date());

/**
 * Isolated 30s clock provider so timer ticks never re-render HayzenProvider or useStudyState,
 * and pause while the window is hidden.
 */
function NowProvider({ children }: { readonly children: ReactNode }) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const tick = () => {
      if (!document.hidden) setNow(new Date());
    };
    const t = setInterval(tick, 30_000);
    const onVisible = () => {
      if (!document.hidden) setNow(new Date());
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);
  return <NowContext.Provider value={now}>{children}</NowContext.Provider>;
}

function createInitialTransport(): RpcTransport {
  const resolver = detectEndpointResolver();
  if (resolver) {
    return new LiveRpcClient(resolver);
  }
  return new LiveRpcClient(() => Promise.reject(new Error("unconfigured")));
}

export function HayzenProvider({ children }: { readonly children: ReactNode }) {
  const [transport, setTransport] = useState<RpcTransport>(createInitialTransport);
  const [status, setStatus] = useState<TransportStatus>(() =>
    transport.mode === "offline" || detectEndpointResolver()
      ? transport.status
      : import.meta.env.DEV
        ? { kind: "connecting", attempt: 0 }
        : { kind: "unconfigured" },
  );
  const [semester, setSemester] = useState<SemesterView | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [syncProgress, setSyncProgress] = useState<SyncProgressEvent | null>(null);
  const [syncLog, setSyncLog] = useState<ReadonlyArray<SyncLogEntry>>([]);
  const syncLogSeq = useRef(0);
  const everOpened = useRef(false);
  const semesterRef = useRef<SemesterView | null>(null);
  semesterRef.current = semester;

  // ── Status tracking (+ dev-only lazy fallback to Offline preview if no server ever answered) ──
  useEffect(() => {
    if (transport.mode === "offline") return;
    let alive = true;
    const loadOffline = () => {
      void import("~/rpc/offline").then(({ OfflinePreviewTransport }) => {
        if (alive) setTransport(new OfflinePreviewTransport());
      });
    };
    const live = transport as LiveRpcClient;
    if (!detectEndpointResolver()) {
      live.stop();
      if (import.meta.env.DEV) loadOffline();
      else setStatus({ kind: "unconfigured" });
      return () => {
        alive = false;
      };
    }
    const off = live.onStatus((s) => {
      if (s.kind === "open") everOpened.current = true;
      if (
        import.meta.env.DEV &&
        !window.hayzen &&
        !everOpened.current &&
        s.kind === "reconnecting"
      ) {
        live.stop();
        loadOffline();
        return;
      }
      setStatus(s);
    });
    live.start();
    return () => {
      alive = false;
      off();
      live.stop();
    };
  }, [transport]);

  // ── Semester read model: coalesced refreshes ──
  const inflight = useRef<Promise<void> | null>(null);
  const again = useRef(false);
  const lastFetchedRevision = useRef<{ revision: number; origin: SemesterView["origin"] } | null>(
    null,
  );
  const refresh = useCallback(
    (hint?: { revision: number; origin: SemesterView["origin"] }): Promise<void> => {
      if (
        hint &&
        lastFetchedRevision.current &&
        lastFetchedRevision.current.revision === hint.revision &&
        lastFetchedRevision.current.origin === hint.origin
      ) {
        return inflight.current ?? Promise.resolve();
      }
      if (inflight.current) {
        again.current = true;
        return inflight.current;
      }
      const run = async (): Promise<void> => {
        do {
          again.current = false;
          try {
            const next = await transport.call("semester.get");
            // Demo and real semesters use separate local chat databases.
            if (semesterRef.current && semesterRef.current.origin !== next.origin)
              askStreams(transport).reset();
            lastFetchedRevision.current = { revision: next.revision, origin: next.origin };
            setSemester((prev) =>
              prev &&
              prev.revision === next.revision &&
              prev.origin === next.origin &&
              !again.current
                ? prev
                : next,
            );
            setLoadError(null);
          } catch (err) {
            setLoadError(errorMessage(err));
          }
        } while (again.current);
      };
      inflight.current = run().finally(() => {
        inflight.current = null;
      });
      return inflight.current;
    },
    [transport],
  );

  const ready = transport.mode === "offline" || status.kind === "open";

  useEffect(() => {
    lastFetchedRevision.current = null;
  }, [transport, ready]);

  useEffect(() => {
    if (!ready) return;
    void refresh();
    transport.call("settings.get").then(setSettings, () => undefined);
  }, [ready, refresh, transport]);

  useEffect(() => {
    const offRevision = transport.subscribe("semester.subscribe", {}, (evt) => {
      const prev = semesterRef.current;
      if (!prev || evt.revision !== prev.revision || evt.origin !== prev.origin) {
        void refresh({ revision: evt.revision, origin: evt.origin });
      }
    });
    const offSync = transport.subscribe("sync.progress", {}, (evt) => {
      setSyncProgress(evt);
      if (evt.message) {
        setSyncLog((prev) => {
          const last = prev[prev.length - 1];
          if (last && last.message === evt.message && last.platform === evt.platform) return prev;
          syncLogSeq.current += 1;
          const entry: SyncLogEntry = {
            id: syncLogSeq.current,
            at: Date.now(),
            ...(evt.platform ? { platform: evt.platform } : {}),
            phase: evt.phase,
            message: evt.message,
          };
          return [...prev.slice(-39), entry];
        });
      }
      if (evt.phase === "done" || evt.phase === "error" || evt.phase === "needs_reauth")
        void refresh();
    });
    return () => {
      offRevision();
      offSync();
    };
  }, [transport, refresh]);

  // Calm mode quiets motion app-wide.
  useEffect(() => {
    document.documentElement.dataset.calm = settings?.calmMode ? "true" : "false";
  }, [settings?.calmMode]);

  // Palette, contrast and text size.
  const themeId = settings?.themeId;
  const contrast = settings?.contrast;
  const textSize = settings?.textSize;
  useEffect(() => {
    if (!themeId || !contrast || !textSize) return;
    applyAppearance({ themeId, contrast, textSize });
  }, [themeId, contrast, textSize]);

  // Theme pack: the installed pack in use, validated, painted over the palette. Waits for settings
  // so the boot cache isn't cleared before they load; repaints only when the pack itself changes.
  const settingsLoaded = settings !== null;
  const installedThemes = settings?.installedThemes;
  const themePackId = settings?.themePackId;
  const themePackJson = useMemo(
    () =>
      settingsLoaded
        ? JSON.stringify(
            activeThemePack({
              installedThemes: installedThemes ?? [],
              themePackId: themePackId ?? null,
            }),
          )
        : null,
    [settingsLoaded, installedThemes, themePackId],
  );
  useEffect(() => {
    if (themePackJson !== null) applyThemePack(JSON.parse(themePackJson) as ThemePack | null);
  }, [themePackJson]);

  // 12/24-hour clock for every time Hayzen prints. Set during render so this pass already uses it.
  if (settings?.clock) setClockFormat(settings.clock);

  // Theme: dark / light / system (legacy "paper" → light). System follows the OS live.
  const pref = settings ? themePreference(settings.theme) : null;
  useEffect(() => {
    if (!pref) return;
    applyTheme(pref);
    if (pref !== "system") return;
    const mq = window.matchMedia("(prefers-color-scheme: light)");
    const onChange = () => applyTheme("system");
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [pref]);

  // ── Threads ──
  const sortThreads = useCallback((list: ReadonlyArray<ChatThread>): ChatThread[] => {
    return [...list].sort((a, b) => {
      const ap = a.pinnedAt ? Date.parse(a.pinnedAt) : 0;
      const bp = b.pinnedAt ? Date.parse(b.pinnedAt) : 0;
      if (ap > 0 !== bp > 0) return bp > 0 ? 1 : -1;
      if (ap !== bp) return bp - ap;
      return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
    });
  }, []);
  const [threads, setThreads] = useState<ReadonlyArray<ChatThread>>([]);
  const reloadThreads = useCallback(() => {
    transport.call("chat.threads.list").then(
      (list) => setThreads(sortThreads(list)),
      () => undefined,
    );
  }, [transport, sortThreads]);
  useEffect(() => {
    if (ready) reloadThreads();
  }, [ready, reloadThreads, semester?.origin]);
  const deleteThread = useCallback(
    async (threadId: ThreadId) => {
      const prev = threads;
      setThreads((t) => t.filter((x) => x.id !== threadId));
      try {
        await transport.call("chat.thread.delete", { threadId });
        askStreams(transport).forget(threadId);
      } catch (err) {
        setThreads(prev);
        throw err;
      } finally {
        reloadThreads();
      }
    },
    [transport, threads, reloadThreads],
  );

  const renameThread = useCallback(
    async (threadId: ThreadId, title: string) => {
      const clean = title.trim().slice(0, 80);
      if (!clean) return;
      setThreads((t) => t.map((x) => (x.id === threadId ? { ...x, title: clean } : x)));
      try {
        await transport.call("chat.thread.rename", { threadId, title: clean });
      } finally {
        reloadThreads();
      }
    },
    [transport, reloadThreads],
  );

  const pinThread = useCallback(
    async (threadId: ThreadId, pinned: boolean) => {
      const pinnedAt = pinned ? new Date().toISOString() : null;
      setThreads((t) => sortThreads(t.map((x) => (x.id === threadId ? { ...x, pinnedAt } : x))));
      try {
        await transport.call("chat.thread.pin", { threadId, pinned });
      } finally {
        reloadThreads();
      }
    },
    [transport, reloadThreads, sortThreads],
  );

  // ── Sync all ──
  const [syncing, setSyncing] = useState(false);
  const [lastSync, setLastSync] = useState<SyncOutcome | null>(null);

  const runSyncOnce = useCallback(async (): Promise<SyncSummary> => {
    try {
      const res = await transport.call("university.syncAll", {});
      return {
        coursesSynced: res.coursesSynced,
        meetingsSynced: res.meetingsSynced,
        examsSynced: res.examsSynced,
        changesProposed: res.changesProposed,
        scope: "university",
        connections: res.connections,
      };
    } catch (err) {
      // Older servers don't know `university.syncAll` yet: fall back to Brightspace-only sync.
      const unknownMethod =
        err instanceof HayzenRpcError &&
        (err.code === "NotFound" || err.code === "Invalid") &&
        /method|university\.syncAll|unknown/i.test(err.message);
      if (!unknownMethod) throw err;
      const res = await transport.call("brightspace.syncNow", {});
      return {
        coursesSynced: res.coursesSynced,
        meetingsSynced: null,
        examsSynced: null,
        changesProposed: res.changesProposed,
        scope: "brightspace",
        connections: [res.connection],
      };
    }
  }, [transport]);

  const syncAll = useCallback(async (): Promise<SyncSummary> => {
    setSyncing(true);
    setSyncProgress(null);
    setSyncLog([]);
    try {
      let summary: SyncSummary;
      try {
        summary = await runSyncOnce();
      } catch (err) {
        const needsReauth = err instanceof HayzenRpcError && err.code === "Unauthorized";
        if (!needsReauth || transport.mode !== "live") throw err;
        // Seamless auto-reauth: if SSO expired mid-session, pop open the university login window once
        // and automatically resume syncing as soon as the student signs in.
        setSyncProgress({
          platform: "brightspace",
          phase: "connecting",
          message: "Session expired — finish signing in to continue syncing…",
          done: 0,
          total: 1,
        });
        const conn = await transport.call(
          "brightspace.connect",
          settings?.universityId ? { universityId: settings.universityId } : {},
        );
        if (conn.state !== "connected") throw err;
        setSyncLog([]);
        summary = await runSyncOnce();
      }
      const failed = (summary.connections ?? []).filter(
        (c) => c.state === "error" || c.state === "needs_reauth",
      );
      const succeeded = (summary.connections ?? []).some((c) => c.state === "connected");
      if (failed.length > 0 && !succeeded) {
        setLastSync({
          ok: false,
          message: failed[0]?.error ?? "Sign in again to finish syncing.",
          at: Date.now(),
        });
      } else {
        setLastSync({ ok: true, summary, at: Date.now() });
      }
      return summary;
    } catch (err) {
      setLastSync({ ok: false, message: errorMessage(err), at: Date.now() });
      throw err;
    } finally {
      setSyncing(false);
      setSyncProgress(null);
      void refresh();
    }
  }, [transport, refresh, runSyncOnce, settings?.universityId]);

  const signInAndSync = useCallback(
    async (universityId?: UniversityId): Promise<SyncSummary | null> => {
      const targetUni = universityId ?? settings?.universityId;
      const conn = await transport.call(
        "brightspace.connect",
        targetUni ? { universityId: targetUni } : {},
      );
      await refresh();
      if (conn.state !== "connected") return null;
      return syncAll();
    },
    [transport, settings?.universityId, refresh, syncAll],
  );

  const mutate = useCallback(
    async <M extends UnaryMethodName>(method: M, input?: RpcInput<M>): Promise<RpcOutput<M>> => {
      if (method === "demo.load" || method === "demo.clear") askStreams(transport).reset();
      const out = await transport.call(method, input);
      void refresh();
      return out;
    },
    [transport, refresh],
  );

  const settingsReqSeq = useRef(0);
  const updateSettings = useCallback(
    async (patch: AppSettingsPatch) => {
      const seq = ++settingsReqSeq.current;
      setSettings((prev) => {
        if (!prev) return prev;
        const next: AppSettings = { ...prev };
        for (const [k, v] of Object.entries(patch))
          if (v !== undefined) (next as Record<string, unknown>)[k] = v;
        return next;
      });
      try {
        const updated = await transport.call("settings.update", patch);
        if (seq === settingsReqSeq.current) setSettings(updated);
      } catch (err) {
        if (seq === settingsReqSeq.current)
          transport.call("settings.get").then(setSettings, () => undefined);
        throw err;
      }
    },
    [transport],
  );

  // The old single "paper" theme is now light mode + the Paper palette.
  const legacyPaper = settings?.theme === "paper";
  useEffect(() => {
    if (legacyPaper)
      void updateSettings({ theme: "light", themeId: "paper" }).catch(() => undefined);
  }, [legacyPaper, updateSettings]);

  const retry = useCallback(() => {
    // An open socket with a failed load needs the load retried, not a reconnect (retryNow is a no-op while open).
    if (transport instanceof LiveRpcClient && transport.status.kind !== "open")
      transport.retryNow();
    else void refresh();
  }, [transport, refresh]);

  const syncProgressValue = useMemo<SyncProgressStore>(
    () => ({ syncProgress, syncLog }),
    [syncProgress, syncLog],
  );

  const value = useMemo<HayzenStore>(
    () => ({
      transport,
      mode: transport.mode,
      status,
      semester,
      loadError,
      settings,
      refresh,
      mutate,
      updateSettings,
      retry,
      threads,
      reloadThreads,
      deleteThread,
      renameThread,
      pinThread,
      syncAll,
      signInAndSync,
      syncing,
      lastSync,
    }),
    [
      transport,
      status,
      semester,
      loadError,
      settings,
      refresh,
      mutate,
      updateSettings,
      retry,
      threads,
      reloadThreads,
      deleteThread,
      renameThread,
      pinThread,
      syncAll,
      signInAndSync,
      syncing,
      lastSync,
    ],
  );

  const [sidebarOpen, setSidebarOpenState] = useState(() =>
    readFlag("hayzen.sidebar", typeof window === "undefined" || window.innerWidth >= 900),
  );

  // ── Study workspace (materials, Side View, composer chips, live annotations) ──
  const study = useStudyState(
    transport,
    ready,
    semester,
    transport.mode === "live" && status.kind === "open",
    sidebarOpen,
  );

  // ── UI-only state ──
  const activeSideTab = study.sideView.open
    ? study.sideView.tabs.find((t) => t.id === study.sideView.activeTabId)
    : undefined;
  const evidenceId = activeSideTab?.kind === "evidence" ? (activeSideTab.sourceId ?? null) : null;
  const { openEvidenceTab, closeTab, clearContextItems } = study;
  const openEvidence = useCallback((id: SourceId) => openEvidenceTab(id), [openEvidenceTab]);
  const closeEvidence = useCallback(() => {
    if (activeSideTab?.kind === "evidence") closeTab(activeSideTab.id);
  }, [activeSideTab, closeTab]);
  const [connectOpen, setConnectOpen] = useState(false);
  const [addDialog, setAddDialogState] = useState<EditorRequest | null>(null);
  const setAddDialog = useCallback(
    (which: "task" | "assessment" | EditorRequest | null) =>
      setAddDialogState(typeof which === "string" ? { kind: which } : which),
    [],
  );
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [newChatNonce, setNewChatNonce] = useState(0);
  const [renameThreadRequest, setRenameThreadRequest] = useState<{
    readonly threadId: ThreadId;
    readonly nonce: number;
  } | null>(null);
  const setSidebarOpen = useCallback((open: boolean) => {
    setSidebarOpenState(open);
    writeFlag("hayzen.sidebar", open);
  }, []);
  const toggleSidebar = useCallback(() => {
    setSidebarOpenState((o) => {
      writeFlag("hayzen.sidebar", !o);
      return !o;
    });
  }, []);
  const requestNewChat = useCallback(() => {
    clearContextItems();
    try {
      sessionStorage.removeItem(ASK_DRAFT_STORAGE_KEY);
    } catch {
      // ignore
    }
    setNewChatNonce((n) => n + 1);
  }, [clearContextItems]);
  const requestRenameThread = useCallback(
    (threadId: ThreadId) => {
      setSidebarOpen(true);
      setRenameThreadRequest((prev) => ({ threadId, nonce: (prev?.nonce ?? 0) + 1 }));
    },
    [setSidebarOpen],
  );
  const ui = useMemo<UiStore>(
    () => ({
      evidenceId,
      openEvidence,
      closeEvidence,
      connectOpen,
      setConnectOpen,
      addDialog,
      setAddDialog,
      sidebarOpen,
      setSidebarOpen,
      toggleSidebar,
      paletteOpen,
      setPaletteOpen,
      newChatNonce,
      requestNewChat,
      renameThreadRequest,
      requestRenameThread,
    }),
    [
      evidenceId,
      openEvidence,
      closeEvidence,
      connectOpen,
      addDialog,
      setAddDialog,
      sidebarOpen,
      setSidebarOpen,
      toggleSidebar,
      paletteOpen,
      newChatNonce,
      requestNewChat,
      renameThreadRequest,
      requestRenameThread,
    ],
  );

  return (
    <StoreContext.Provider value={value}>
      <SyncProgressContext.Provider value={syncProgressValue}>
        <UiContext.Provider value={ui}>
          <StudyContext.Provider value={study}>
            <NowProvider>{children}</NowProvider>
          </StudyContext.Provider>
        </UiContext.Provider>
      </SyncProgressContext.Provider>
    </StoreContext.Provider>
  );
}

export function useHayzen(): HayzenStore {
  const ctx = useContext(StoreContext);
  if (!ctx) throw new Error("useHayzen must be used inside <HayzenProvider>");
  return ctx;
}

export function useSyncProgress(): SyncProgressStore {
  return useContext(SyncProgressContext);
}

export function useUi(): UiStore {
  const ctx = useContext(UiContext);
  if (!ctx) throw new Error("useUi must be used inside <HayzenProvider>");
  return ctx;
}

export function useStudy(): StudyStore {
  const ctx = useContext(StudyContext);
  if (!ctx) throw new Error("useStudy must be used inside <HayzenProvider>");
  return ctx;
}

/** The light/dark appearance actually on screen (System resolved), kept live. */
export function useResolvedTheme(): ResolvedTheme {
  const read = (): ResolvedTheme =>
    document.documentElement.classList.contains("dark") ? "dark" : "light";
  const [theme, setTheme] = useState<ResolvedTheme>(read);
  useEffect(() => {
    const obs = new MutationObserver(() => setTheme(read()));
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => obs.disconnect();
  }, []);
  return theme;
}

export function useNow(): Date {
  return useContext(NowContext);
}

/** The loaded semester. Screens only render once it exists, so this never returns null there. */
export function useSemester(): SemesterView {
  const { semester } = useHayzen();
  if (!semester) throw new Error("Semester not loaded yet");
  return semester;
}
