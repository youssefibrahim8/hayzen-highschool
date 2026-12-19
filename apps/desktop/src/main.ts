import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { extname, isAbsolute, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";
import {
  app,
  BrowserWindow,
  ipcMain,
  Menu,
  nativeTheme,
  net,
  Notification,
  protocol,
  shell,
  type IpcMainInvokeEvent,
} from "electron";
import {
  NOTIFICATION_ROUTE_PATTERN,
  PROTOCOL_VERSION,
  UniversityIdSchema,
  type DesktopNotice,
  type HayzenDesktopBootstrap,
} from "@hayzen/contracts";
import {
  companionTlsFromEnv,
  createServer,
  resolveGoogleOAuthClient,
  type HayzenServerInstance,
} from "@hayzen/server";
import { createStudyBrowser } from "./study-browser.js";
import { createElectronBrightspaceBridge } from "./browser-session.js";
import { createElectronSafeStorage, electronSessionCookieCipher } from "./safe-storage.js";
import { createSessionCookieVault } from "./session-cookie-vault.js";
import {
  isTrustedRendererOrigin,
  parseWindowBounds,
  resolveAppProtocolPath,
  validateExternalHttpUrl,
  type WindowBounds,
} from "./security.js";
import { startUpdateController } from "./updates/controller.js";

/** Injected by scripts/build.mjs (`define`); empty strings when the build had no Google client. */
declare const __HAYZEN_GOOGLE_CLIENT_ID__: string;
declare const __HAYZEN_GOOGLE_CLIENT_SECRET__: string;

const currentDir = __dirname;
const bootStartMs = performance.now();

// Installed builds are named "Hayzen", which would move userData away from the documented
// `<appData>/@hayzen/desktop` folder that dev builds use. Pin it so an install keeps the same
// hayzen-data/ (and so the single-instance lock stops dev and installed builds sharing one SQLite file).
// HAYZEN_USER_DATA_DIR points smoke tests of a packaged build at a throwaway folder instead.
const userDataOverride = process.env.HAYZEN_USER_DATA_DIR;
app.setPath(
  "userData",
  userDataOverride && isAbsolute(userDataOverride)
    ? userDataOverride
    : join(app.getPath("appData"), "@hayzen", "desktop"),
);

// Trim unused Chromium background subsystems (spare idle renderer, BFCache DOM snapshots,
// Cast discovery, Chrome cloud hints/translate) without affecting GPU rendering, SSO, or media.
app.commandLine.appendSwitch(
  "disable-features",
  "SpareRendererForSitePerProcess,BackForwardCache,MediaRouter,OptimizationHints,Translate",
);

// Register stable app://hayzen origin before app.whenReady() so WS Origin checks are strict
protocol.registerSchemesAsPrivileged([
  {
    scheme: "app",
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
    },
  },
]);

const MIME_BY_EXT: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

// Frameless title bar, adapted from t3code apps/desktop/src/window/DesktopWindow.ts:56-98, 336-357.
// The renderer draws the bar; Windows/Linux keep native caption buttons via the overlay.
const TITLEBAR_HEIGHT = 40;
const TITLEBAR_COLOR = "#01000000"; // #00000000 does not work correctly on Linux
const TITLEBAR_LIGHT_SYMBOL_COLOR = "#1f2937";
const TITLEBAR_DARK_SYMBOL_COLOR = "#f8fafc";
const MACOS_TOPBAR_HEIGHT = 48;
const MACOS_WINDOW_BUTTON_RADIUS = 6;

function titleBarOverlay(dark: boolean) {
  return {
    color: TITLEBAR_COLOR,
    height: TITLEBAR_HEIGHT,
    symbolColor: dark ? TITLEBAR_DARK_SYMBOL_COLOR : TITLEBAR_LIGHT_SYMBOL_COLOR,
  };
}

function titleBarOptions(dark: boolean): Electron.BrowserWindowConstructorOptions {
  if (process.platform === "darwin") {
    return {
      titleBarStyle: "hiddenInset",
      trafficLightPosition: { x: 16, y: MACOS_TOPBAR_HEIGHT / 2 - MACOS_WINDOW_BUTTON_RADIUS },
    };
  }
  return { titleBarStyle: "hidden", titleBarOverlay: titleBarOverlay(dark) };
}

const isDev = Boolean(process.env.HAYZEN_DEV_URL);
const devUrl = process.env.HAYZEN_DEV_URL;

let mainWindow: BrowserWindow | null = null;
let serverInstance: HayzenServerInstance | null = null;

// Windows attributes toasts to the AppUserModelId; installers register "ca.hayzen.desktop" (the
// electron-builder appId) on the Start Menu shortcut. Dev runs use the exe path so toasts still show.
// Same idea as t3code apps/desktop/src/app/DesktopAppIdentity.ts.
if (process.platform === "win32")
  app.setAppUserModelId(app.isPackaged ? "ca.hayzen.desktop" : process.execPath);

/**
 * Notifications still on screen. Electron drops click handlers of a garbage-collected
 * Notification, so each one is held until it closes; capped so dismissed toasts can't pile up.
 */
const liveNotifications = new Set<Notification>();
const MAX_LIVE_NOTIFICATIONS = 12;

async function focusAndNavigate(route: string): Promise<void> {
  if (!NOTIFICATION_ROUTE_PATTERN.test(route)) return;
  let win = mainWindow;
  if (!win || win.isDestroyed()) {
    win = await createMainWindow();
    mainWindow = win;
  }
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  const target = win;
  const send = () => {
    if (!target.isDestroyed()) target.webContents.send("hayzen:navigate", route);
  };
  if (target.webContents.isLoading()) target.webContents.once("did-finish-load", send);
  else send();
}

/** Desktop notifier handed to the server's scheduler. Text arrives lock-screen safe from core. */
function showNotice(notice: DesktopNotice): boolean {
  if (!Notification.isSupported() || !NOTIFICATION_ROUTE_PATTERN.test(notice.route)) return false;
  const icon = resolveIconPath();
  const n = new Notification({
    title: notice.title.slice(0, 120),
    body: notice.body.slice(0, 240),
    ...(icon ? { icon } : {}),
  });
  const release = () => liveNotifications.delete(n);
  n.on("click", () => {
    release();
    void focusAndNavigate(notice.route);
  });
  n.on("close", release);
  n.on("failed", release);
  liveNotifications.add(n);
  while (liveNotifications.size > MAX_LIVE_NOTIFICATIONS) {
    const oldest = liveNotifications.values().next().value;
    if (!oldest) break;
    liveNotifications.delete(oldest);
  }
  n.show();
  return true;
}

function getDataDir(): string {
  const dir = join(app.getPath("userData"), "hayzen-data");
  mkdirSync(dir, { recursive: true });
  return dir;
}

function getBoundsPath(): string {
  return join(getDataDir(), "window-bounds.json");
}

function loadBounds(): WindowBounds {
  try {
    return parseWindowBounds(readFileSync(getBoundsPath(), "utf8"));
  } catch {
    return { width: 1240, height: 820 };
  }
}

function resolveWebDistDir(): string {
  // Packaged vs workspace layout
  const packaged = join(process.resourcesPath, "web-dist");
  if (existsSync(join(packaged, "index.html"))) return packaged;
  return resolve(currentDir, "../../web/dist");
}

function resolveIconPath(): string | undefined {
  const ext = process.platform === "win32" ? "icon.ico" : "icon.png";
  const candidates = [
    join(process.resourcesPath, ext),
    resolve(currentDir, "../resources", ext),
    resolve(currentDir, "../resources/icon.png"),
  ];
  return candidates.find((p) => existsSync(p));
}

function registerAppProtocol(): void {
  const webDist = resolve(resolveWebDistDir());
  protocol.handle("app", (request) => {
    const resolved = resolveAppProtocolPath(webDist, request.url);
    if (!resolved.ok) {
      return new Response(resolved.message, { status: resolved.status });
    }
    const resolvedPath = resolved.filePath;
    const ext = extname(resolvedPath).toLowerCase();
    const mime = MIME_BY_EXT[ext] ?? "application/octet-stream";
    return net.fetch(pathToFileURL(resolvedPath).href).then((res) => {
      const headers: Record<string, string> = { "content-type": mime };
      if (ext === ".html") {
        headers["content-security-policy"] =
          "default-src 'self' app://hayzen; script-src 'self' app://hayzen; style-src 'self' 'unsafe-inline' app://hayzen; font-src 'self' app://hayzen; img-src 'self' data: blob: http://127.0.0.1:* app://hayzen; media-src blob:; frame-src 'self' blob: http://127.0.0.1:*; object-src 'self' blob: http://127.0.0.1:*; connect-src ws://127.0.0.1:* http://127.0.0.1:*;";
      } else if (request.url.includes("/assets/")) {
        headers["cache-control"] = "public, max-age=31536000, immutable";
      }
      return new Response(res.body, {
        status: 200,
        headers,
      });
    });
  });
}

async function createMainWindow(): Promise<BrowserWindow> {
  const bounds = loadBounds();
  const icon = resolveIconPath();

  const win = new BrowserWindow({
    width: bounds.width,
    height: bounds.height,
    ...(bounds.x !== undefined && bounds.y !== undefined ? { x: bounds.x, y: bounds.y } : {}),
    minWidth: 820,
    minHeight: 580,
    show: false,
    title: "Hayzen",
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#0c0c0e" : "#ffffff",
    ...titleBarOptions(nativeTheme.shouldUseDarkColors),
    ...(icon ? { icon } : {}),
    webPreferences: {
      preload: join(currentDir, "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });

  if (bounds.maximized) win.maximize();

  // Persist bounds with 500ms debounce (exact t3code DesktopWindow pattern)
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  const scheduleBoundsSave = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      if (win.isDestroyed()) return;
      const b = win.getNormalBounds();
      const next: WindowBounds = {
        width: b.width,
        height: b.height,
        x: b.x,
        y: b.y,
        maximized: win.isMaximized(),
      };
      try {
        writeFileSync(getBoundsPath(), JSON.stringify(next));
      } catch {
        // Non-fatal
      }
    }, 500);
  };

  win.on("resize", scheduleBoundsSave);
  win.on("move", scheduleBoundsSave);
  win.on("closed", () => {
    clearTimeout(saveTimer);
    mainWindow = null;
  });

  const isTrustedRendererUrl = (candidate: string): boolean =>
    isTrustedRendererOrigin(candidate, isDev ? devUrl : undefined);

  // Allow opted-in microphone use strictly for our own renderer origin; deny everything else.
  // Notifications come from the main process (showNotice), so the renderer never needs that permission.
  win.webContents.session.setPermissionRequestHandler((_wc, permission, callback, details) => {
    const reqUrl = details.requestingUrl || "";
    if (!isTrustedRendererUrl(reqUrl)) {
      callback(false);
      return;
    }
    if (permission === "media") {
      const mediaTypes = (details as { mediaTypes?: string[] }).mediaTypes;
      const audioOnly = !mediaTypes || mediaTypes.every((t) => t === "audio");
      callback(audioOnly);
      return;
    }
    callback(false);
  });

  // Never allow untrusted navigation or popups inside the app renderer
  win.webContents.on("will-navigate", (evt, navUrl) => {
    if (!isTrustedRendererUrl(navUrl)) {
      evt.preventDefault();
      if (/^https?:\/\//i.test(navUrl)) {
        void shell.openExternal(navUrl);
      }
    }
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      void shell.openExternal(url);
    }
    return { action: "deny" };
  });

  win.webContents.on("console-message", (_evt, level, message) => {
    if (level >= 2) console.error(`[renderer:${level}] ${message}`);
  });

  win.once("ready-to-show", () => {
    const readyToShowMs = Math.round(performance.now() - bootStartMs);
    win.show();
    if (process.env.HAYZEN_BENCHMARK_EXIT === "1") {
      setTimeout(async () => {
        const result = await win.webContents
          .executeJavaScript(`
          new Promise(resolve => {
            const deadline = Date.now() + 15_000;
            function check() {
              if (document.querySelector("main#main")?.childElementCount) return resolve("ready");
              const error = document.querySelector('[data-boot][role="alert"]');
              if (error) return resolve(error.dataset.boot);
              if (Date.now() >= deadline) return resolve("timeout");
              setTimeout(check, 100);
            }
            check();
          })
        `)
          .catch(() => "renderer failed");
        if (result !== "ready") {
          console.error(`Hayzen did not reach setup or the workspace (${result}).`);
          app.exit(1);
          return;
        }
        // Dev-only visual check: HAYZEN_CAPTURE_PNG=<file> [HAYZEN_CAPTURE_ROUTE=/settings]
        const capturePath = process.env.HAYZEN_CAPTURE_PNG;
        if (capturePath && !win.isDestroyed()) {
          const route = process.env.HAYZEN_CAPTURE_ROUTE;
          if (route) {
            await win.webContents.executeJavaScript(`location.hash = ${JSON.stringify(route)};`);
            await new Promise((r) => setTimeout(r, 900));
          }
          const image = await win.webContents.capturePage();
          writeFileSync(capturePath, image.toPNG());
        }
        const mem = process.memoryUsage();
        const metrics = app.getAppMetrics();
        const totalWorkingSetMb =
          Math.round(
            (metrics.reduce((sum, p) => sum + (p.memory.workingSetSize ?? 0), 0) / 1024) * 10,
          ) / 10;
        console.log(
          JSON.stringify({
            event: "hayzen-ready",
            readyToShowMs,
            mainRssMb: Math.round((mem.rss / 1024 / 1024) * 10) / 10,
            mainHeapMb: Math.round((mem.heapUsed / 1024 / 1024) * 10) / 10,
            totalProcessCount: metrics.length,
            totalWorkingSetMb,
            processes: metrics.map((p) => ({
              type: p.type,
              mb: Math.round(((p.memory.workingSetSize ?? 0) / 1024) * 10) / 10,
            })),
          }),
        );
        app.quit();
      }, 1200);
    }
  });

  if (isDev && devUrl) {
    await win.loadURL(devUrl);
  } else {
    await win.loadURL("app://hayzen/");
  }

  return win;
}

// Single-instance lock (prevents duplicate SQLite writers or wasted RAM)
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    registerAppProtocol();
    // The renderer owns the title bar; macOS keeps its standard app menu for Cmd shortcuts.
    if (process.platform !== "darwin") Menu.setApplicationMenu(null);

    const dataDir = getDataDir();
    const workerCandidate = join(currentDir, "sqlite-worker.cjs");
    const workerScriptPath = existsSync(workerCandidate) ? workerCandidate : undefined;
    const secrets = createElectronSafeStorage(dataDir);
    const bridge = createElectronBrightspaceBridge(
      () => mainWindow,
      createSessionCookieVault(dataDir, electronSessionCookieCipher),
    );

    const studyBrowser = createStudyBrowser(() => mainWindow, bridge.getReadySession);
    app.on("browser-window-created", (_event, win) => {
      win.webContents.on("did-start-navigation", (_event, _url, inplace, main) => {
        if (main && !inplace && mainWindow === win) studyBrowser.reset();
      });
      win.once("closed", () => {
        if (!mainWindow || win === mainWindow) studyBrowser.reset();
      });
    });
    const allowedOrigins = ["app://hayzen"];
    if (isDev) {
      allowedOrigins.push("http://localhost:5173", "http://127.0.0.1:5173");
      if (devUrl) {
        try {
          const devOrigin = new URL(devUrl).origin;
          if (!allowedOrigins.includes(devOrigin)) allowedOrigins.push(devOrigin);
        } catch {
          // ignore invalid devUrl
        }
      }
    }

    const startServer = () => {
      const lanEnabled =
        process.env.HAYZEN_ALLOW_LAN === "1" || existsSync(join(dataDir, "lan-pairing.enabled"));
      return createServer({
        analyticsVersion: app.isPackaged ? app.getVersion() : undefined,
        lanEnabled,
        companionTls: companionTlsFromEnv(process.env),
        researchBrowser: studyBrowser.research,
        dataDir,
        workerScriptPath,
        secrets,
        bridge,
        openExternal: async (url) => {
          if (typeof url === "string" && /^https?:\/\//i.test(url)) {
            await shell.openExternal(url);
          }
        },
        allowedOrigins,
        notifier: { show: showNotice },
        // A runtime env var wins (handy for local testing); otherwise use the client baked in at build.
        googleOAuthClient: resolveGoogleOAuthClient({
          HAYZEN_GOOGLE_CLIENT_ID:
            process.env.HAYZEN_GOOGLE_CLIENT_ID || __HAYZEN_GOOGLE_CLIENT_ID__,
          HAYZEN_GOOGLE_CLIENT_SECRET:
            process.env.HAYZEN_GOOGLE_CLIENT_SECRET || __HAYZEN_GOOGLE_CLIENT_SECRET__,
        }),
        companionAppDir: resolve(resolveWebDistDir()),
      });
    };
    let serverPromise: Promise<HayzenServerInstance> | null = null;
    const launchServer = () => {
      const p = startServer().then((srv) => {
        serverInstance = srv;
        return srv;
      });
      serverPromise = p;
      return p;
    };
    const ensureServer = async (): Promise<HayzenServerInstance> => {
      if (serverInstance) return serverInstance;
      if (serverPromise) return await serverPromise;
      throw new Error("Local server is temporarily unavailable.");
    };

    // Start the SQLite worker + WS server concurrently with BrowserWindow creation so Chromium
    // loads HTML/CSS/JS while SQLite initializes instead of waiting serially.
    const initialServer = launchServer();

    startUpdateController({
      dataDir,
      // Close SQLite and the RPC server before the installer replaces the app files.
      beforeInstall: async () => {
        const srv =
          serverInstance ?? (serverPromise ? await serverPromise.catch(() => null) : null);
        serverInstance = null;
        serverPromise = null;
        await srv?.close();
      },
      // The renderer re-runs bootstrap on reconnect, so a fresh server is picked up transparently.
      afterInstallFailed: async () => {
        if (!serverInstance && !serverPromise) await launchServer();
      },
      openExternal: async (url) => {
        if (/^https:\/\//i.test(url)) await shell.openExternal(url);
      },
    });

    const assertTrustedSender = (evt: IpcMainInvokeEvent): void => {
      const senderUrl = evt.senderFrame?.url ?? evt.sender.getURL();
      if (!isTrustedRendererOrigin(senderUrl, isDev ? devUrl : undefined)) {
        throw new Error("Unauthorized IPC sender.");
      }
    };

    ipcMain.handle("hayzen:browser", (evt, command: unknown) => {
      assertTrustedSender(evt);
      if (evt.sender !== mainWindow?.webContents) throw new Error("Unknown browser host");
      return studyBrowser.command(command);
    });
    ipcMain.handle("hayzen:bootstrap", async (evt): Promise<HayzenDesktopBootstrap> => {
      assertTrustedSender(evt);
      const srv = await ensureServer();
      return {
        wsUrl: srv.wsUrl,
        token: srv.token,
        protocolVersion: PROTOCOL_VERSION,
        platform: process.platform,
      };
    });

    ipcMain.handle("hayzen:openBrightspace", async (evt, rawUniversityId?: unknown) => {
      assertTrustedSender(evt);
      const srv = await ensureServer();
      let universityId: string;
      if (rawUniversityId !== undefined && rawUniversityId !== null) {
        const parsed = UniversityIdSchema.safeParse(rawUniversityId);
        if (!parsed.success) {
          throw new Error("Invalid university identifier.");
        }
        universityId = parsed.data;
      } else {
        const settings = await srv.store.getSettings();
        universityId = settings.universityId;
      }
      await bridge.openSignInWindow(universityId);
    });

    ipcMain.handle("hayzen:openExternal", async (evt, rawUrl: unknown) => {
      assertTrustedSender(evt);
      const safeUrl = validateExternalHttpUrl(rawUrl);
      if (safeUrl) {
        await shell.openExternal(safeUrl);
      }
    });

    ipcMain.handle("hayzen:showDataFolder", async (evt) => {
      assertTrustedSender(evt);
      await shell.openPath(dataDir);
    });

    ipcMain.handle("hayzen:setTitleBarTheme", (evt, dark: unknown) => {
      assertTrustedSender(evt);
      const win = BrowserWindow.fromWebContents(evt.sender);
      if (!win || win.isDestroyed() || typeof dark !== "boolean") return;
      win.setBackgroundColor(dark ? "#0c0c0e" : "#ffffff");
      if (process.platform !== "darwin") win.setTitleBarOverlay(titleBarOverlay(dark));
    });

    ipcMain.handle("hayzen:getMemoryUsage", (evt) => {
      assertTrustedSender(evt);
      const mem = process.memoryUsage();
      return {
        rssMb: Math.round((mem.rss / 1024 / 1024) * 10) / 10,
        heapUsedMb: Math.round((mem.heapUsed / 1024 / 1024) * 10) / 10,
      };
    });

    const [win] = await Promise.all([createMainWindow(), initialServer.catch(() => null)]);
    mainWindow = win;

    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        void createMainWindow().then((w) => {
          mainWindow = w;
        });
      }
    });
  });

  app.on("before-quit", () => {
    const srv = serverInstance;
    serverInstance = null;
    if (srv) {
      void srv.close();
    }
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") {
      app.quit();
    }
  });
}
