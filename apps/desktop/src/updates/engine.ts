// Thin wrapper over electron-updater, bundled as its own lazily required chunk (`updater.cjs`) so
// cold start never parses the updater, its YAML parser or its HTTP stack. Loaded only once
// the first update check runs, 15 seconds after launch.
import { autoUpdater } from "electron-updater";

export interface UpdaterEvents {
  readonly onAvailable: (version: string) => void;
  readonly onNotAvailable: () => void;
  readonly onProgress: (percent: number) => void;
  readonly onDownloaded: (version: string) => void;
  readonly onError: (error: unknown) => void;
}

export interface UpdaterEngine {
  /** Points the updater at one track. electron-updater's channel setter silently enables downgrades; this undoes that. */
  readonly applyChannel: (feedChannel: "latest" | "nightly") => void;
  readonly check: () => Promise<void>;
  readonly download: (options: { readonly disableDifferential: boolean }) => Promise<void>;
  readonly quitAndInstall: () => void;
}

export function createUpdaterEngine(events: UpdaterEvents): UpdaterEngine {
  // Same policy as t3code DesktopUpdates.configure: nothing downloads or installs without the student asking.
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = false;
  autoUpdater.logger = null;

  const versionOf = (info: unknown) =>
    typeof info === "object" &&
    info !== null &&
    typeof (info as { version?: unknown }).version === "string"
      ? (info as { version: string }).version
      : "";

  autoUpdater.on("update-available", (info) => events.onAvailable(versionOf(info)));
  autoUpdater.on("update-not-available", () => events.onNotAvailable());
  autoUpdater.on("download-progress", (p) =>
    events.onProgress(typeof p?.percent === "number" ? p.percent : 0),
  );
  autoUpdater.on("update-downloaded", (info) => events.onDownloaded(versionOf(info)));
  autoUpdater.on("error", (err) => events.onError(err));

  return {
    applyChannel(feedChannel) {
      autoUpdater.channel = feedChannel;
      autoUpdater.allowPrerelease = feedChannel === "nightly";
      // An older build may lack migrations this one already ran against the student's database.
      autoUpdater.allowDowngrade = false;
    },
    async check() {
      await autoUpdater.checkForUpdates();
    },
    async download({ disableDifferential }) {
      autoUpdater.disableDifferentialDownload = disableDifferential;
      await autoUpdater.downloadUpdate();
    },
    quitAndInstall() {
      // Silent installer, relaunch afterwards.
      autoUpdater.quitAndInstall(true, true);
    },
  };
}
