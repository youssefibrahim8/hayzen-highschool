// Desktop auto-update orchestration. Mirrors the behaviour of t3code
// apps/desktop/src/updates/DesktopUpdates.ts (MIT) without the Effect runtime:
// check 15s after launch, every hour, and 15s after the computer wakes; downloads and installs
// only when the student asks; never offers a downgrade.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { app, BrowserWindow, ipcMain, powerMonitor } from "electron";
import type {
  DesktopUpdateActionResult,
  DesktopUpdateChannel,
  DesktopUpdateState,
} from "@hayzen/contracts";
import {
  buildChannelOf,
  createInitialState,
  feedChannelOf,
  getDisabledReason,
  onChannelChange,
  onCheckFailure,
  onCheckStart,
  onDownloadComplete,
  onDownloadFailure,
  onDownloadProgress,
  onDownloadStart,
  onInstallFailure,
  onNoUpdate,
  onUpdateAvailable,
  parseChannel,
  parseGithubFeed,
  redactMessage,
  releaseUrlFor,
  shouldBroadcastProgress,
} from "./state.js";
import type { UpdaterEngine } from "./engine.js";

const STARTUP_DELAY_MS = 15_000;
const POLL_INTERVAL_MS = 60 * 60_000;
const RETRY_DELAY_MS = 2 * 60_000;
const STATE_CHANNEL = "hayzen:updateState";
const SETTINGS_FILE = "update-settings.json";

/** Build facts the packaging script writes into the staged package.json. */
interface HayzenBuildInfo {
  readonly channel?: unknown;
  /** False for an unsigned macOS build: Squirrel.Mac refuses to install those in place. */
  readonly macSigned?: unknown;
}

function readBuildInfo(): HayzenBuildInfo {
  try {
    const pkg = JSON.parse(readFileSync(join(app.getAppPath(), "package.json"), "utf8")) as {
      hayzenBuild?: HayzenBuildInfo;
    };
    return pkg.hayzenBuild ?? {};
  } catch {
    return {};
  }
}

export interface UpdateControllerOptions {
  readonly dataDir: string;
  /** Flush and stop everything that writes to disk before the installer replaces the app. */
  readonly beforeInstall: () => Promise<void>;
  /** Undo `beforeInstall` when the installer could not be started. */
  readonly afterInstallFailed: () => Promise<void>;
  readonly openExternal: (url: string) => Promise<void>;
}

export function startUpdateController(options: UpdateControllerOptions): void {
  // The dev/start launchers pass the checkout's version; packaged builds fall back to the bundle's.
  const version = process.env.HAYZEN_BUILD_VERSION?.trim() || app.getVersion();
  const buildInfo = readBuildInfo();
  const appUpdateYml = join(process.resourcesPath, "app-update.yml");
  let feedYml = "";
  try {
    if (app.isPackaged && existsSync(appUpdateYml)) feedYml = readFileSync(appUpdateYml, "utf8");
  } catch {
    feedYml = "";
  }
  const feed = parseGithubFeed(feedYml);
  const settingsPath = join(options.dataDir, SETTINGS_FILE);

  const savedChannel = (() => {
    try {
      return parseChannel(
        (JSON.parse(readFileSync(settingsPath, "utf8")) as { channel?: unknown }).channel,
      );
    } catch {
      return null;
    }
  })();
  const buildChannel = parseChannel(buildInfo.channel) ?? buildChannelOf(version);

  const disabledReason = getDisabledReason({
    isPackaged: app.isPackaged,
    // Any electron-updater provider works; only the release-page link needs GitHub.
    hasFeedConfig: /^provider:\s*\S+/m.test(feedYml),
    disabledByEnv: process.env.HAYZEN_DISABLE_AUTO_UPDATE === "1",
    platform: process.platform,
    isAppImage: Boolean(process.env.APPIMAGE),
    // electron-builder drops a `package-type` marker into resources for .deb installs.
    isDeb: process.platform === "linux" && existsSync(join(process.resourcesPath, "package-type")),
  });

  let state: DesktopUpdateState = createInitialState({
    currentVersion: version,
    channel: savedChannel ?? buildChannel,
    disabledReason,
    manualInstall: process.platform === "darwin" && buildInfo.macSigned === false,
  });

  let engine: UpdaterEngine | null = null;
  let busy: "check" | "download" | "install" | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let quitting = false;

  const broadcast = () => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send(STATE_CHANNEL, state);
    }
  };
  const setState = (next: DesktopUpdateState, notify = true) => {
    state = next;
    if (notify) broadcast();
  };
  const now = () => new Date().toISOString();

  const loadEngine = async (): Promise<UpdaterEngine> => {
    if (engine) return engine;
    const { createUpdaterEngine } = await import("./engine.js");
    engine = createUpdaterEngine({
      onAvailable: (v) => setState(onUpdateAvailable(state, v, releaseUrlFor(feed, v), now())),
      onNotAvailable: () => setState(onNoUpdate(state, now())),
      onProgress: (percent) => {
        const notify = shouldBroadcastProgress(state, percent);
        setState(onDownloadProgress(state, percent), notify);
      },
      onDownloaded: (v) => setState(onDownloadComplete(state, v || state.availableVersion || "")),
      // Failures also reject the awaited call; the caller records them with context.
      onError: () => undefined,
    });
    engine.applyChannel(feedChannelOf(state.channel));
    return engine;
  };

  const scheduleRetry = () => {
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = setTimeout(() => {
      retryTimer = null;
      void check("retry");
    }, RETRY_DELAY_MS);
  };

  const result = (accepted: boolean): DesktopUpdateActionResult => ({ accepted, state });

  async function check(_reason: string): Promise<DesktopUpdateActionResult> {
    if (!state.enabled || quitting || busy !== null) return result(false);
    // A downloaded update is already waiting for a restart; re-checking would only discard it.
    if (state.status === "downloaded") return result(false);
    busy = "check";
    setState(onCheckStart(state));
    try {
      const e = await loadEngine();
      // electron-updater emits available/not-available before this resolves.
      await e.check();
      if (state.status === "checking") setState(onNoUpdate(state, now()));
    } catch (err) {
      setState(onCheckFailure(state, `Couldn't check for updates: ${redactMessage(err)}`, now()));
      scheduleRetry();
    } finally {
      busy = null;
    }
    return result(true);
  }

  async function download(): Promise<DesktopUpdateActionResult> {
    if (!state.enabled || quitting || busy !== null || state.status !== "available")
      return result(false);
    if (state.manualInstall) {
      if (state.releaseUrl) await options.openExternal(state.releaseUrl);
      return result(true);
    }
    busy = "download";
    setState(onDownloadStart(state));
    try {
      const e = await loadEngine();
      // Intel builds under Rosetta jump to arm64 packages; a block diff against x64 files can't apply.
      await e.download({ disableDifferential: app.runningUnderARM64Translation });
    } catch (err) {
      setState(onDownloadFailure(state, `Download failed: ${redactMessage(err)}`));
    } finally {
      busy = null;
    }
    return result(true);
  }

  async function install(): Promise<DesktopUpdateActionResult> {
    if (!state.enabled || quitting || busy !== null || state.status !== "downloaded" || !engine)
      return result(false);
    busy = "install";
    quitting = true;
    try {
      await options.beforeInstall();
      engine.quitAndInstall();
      return result(true);
    } catch (err) {
      quitting = false;
      await options.afterInstallFailed().catch(() => undefined);
      setState(onInstallFailure(state, `Couldn't start the installer: ${redactMessage(err)}`));
      return result(true);
    } finally {
      busy = null;
    }
  }

  async function setChannel(channel: DesktopUpdateChannel): Promise<DesktopUpdateState> {
    if (channel === state.channel) return state;
    if (busy !== null)
      throw new Error("Wait for the current update step to finish before switching tracks.");
    try {
      writeFileSync(settingsPath, JSON.stringify({ channel }));
    } catch {
      throw new Error("Couldn't save the update track.");
    }
    setState(onChannelChange(state, channel));
    engine?.applyChannel(feedChannelOf(channel));
    void check("channel");
    return state;
  }

  ipcMain.handle("hayzen:getUpdateState", () => state);
  ipcMain.handle("hayzen:checkForUpdate", () => check("manual"));
  ipcMain.handle("hayzen:downloadUpdate", () => download());
  ipcMain.handle("hayzen:installUpdate", () => install());
  ipcMain.handle("hayzen:setUpdateChannel", (_evt, raw: unknown) => {
    const channel = parseChannel(raw);
    if (!channel) throw new Error("Unknown update track.");
    return setChannel(channel);
  });

  app.on("before-quit", () => {
    quitting = true;
  });

  if (!state.enabled) return;

  const startup = setTimeout(() => void check("startup"), STARTUP_DELAY_MS);
  const poll = setInterval(() => void check("poll"), POLL_INTERVAL_MS);
  let resumeTimer: ReturnType<typeof setTimeout> | null = null;
  powerMonitor.on("resume", () => {
    if (resumeTimer) clearTimeout(resumeTimer);
    resumeTimer = setTimeout(() => void check("resume"), STARTUP_DELAY_MS);
  });
  app.on("will-quit", () => {
    clearTimeout(startup);
    clearInterval(poll);
    if (resumeTimer) clearTimeout(resumeTimer);
    if (retryTimer) clearTimeout(retryTimer);
  });
}
