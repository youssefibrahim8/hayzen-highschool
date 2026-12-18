// Pure update state transitions. Adapted from t3code apps/desktop/src/updates/updateMachine.ts (MIT).
// No Electron imports here so the rules stay unit-testable.
import type { DesktopUpdateChannel, DesktopUpdateState } from "@hayzen/contracts";

/** Nightly builds are versioned `X.Y.Z-nightly.YYYYMMDD.RUN` by the release workflow. */
const NIGHTLY_VERSION = /^\d+\.\d+\.\d+-nightly\.\d{8}\.\d+$/;

export function buildChannelOf(version: string): DesktopUpdateChannel {
  return NIGHTLY_VERSION.test(version) ? "nightly" : "stable";
}

/** The electron-updater channel file each track reads: `latest*.yml` or `nightly*.yml`. */
export function feedChannelOf(channel: DesktopUpdateChannel): "latest" | "nightly" {
  return channel === "nightly" ? "nightly" : "latest";
}

export function parseChannel(raw: unknown): DesktopUpdateChannel | null {
  return raw === "stable" || raw === "nightly" ? raw : null;
}

export function getDisabledReason(args: {
  readonly isPackaged: boolean;
  readonly hasFeedConfig: boolean;
  readonly disabledByEnv: boolean;
  readonly platform: NodeJS.Platform;
  readonly isAppImage: boolean;
  readonly isDeb: boolean;
}): string | null {
  if (!args.isPackaged) return "Updates are only available in installed builds of Hayzen.";
  if (!args.hasFeedConfig) return "This build has no update feed, so it can't update itself.";
  if (args.disabledByEnv)
    return "Updates are turned off by the HAYZEN_DISABLE_AUTO_UPDATE setting.";
  if (args.platform === "linux" && !args.isAppImage && !args.isDeb) {
    return "On Linux, automatic updates need the AppImage or .deb install.";
  }
  return null;
}

export function createInitialState(args: {
  readonly currentVersion: string;
  readonly channel: DesktopUpdateChannel;
  readonly disabledReason: string | null;
  readonly manualInstall: boolean;
}): DesktopUpdateState {
  const enabled = args.disabledReason === null;
  return {
    enabled,
    status: enabled ? "idle" : "disabled",
    channel: args.channel,
    currentVersion: args.currentVersion,
    availableVersion: null,
    downloadedVersion: null,
    downloadPercent: null,
    checkedAt: null,
    message: args.disabledReason,
    errorContext: null,
    canRetry: false,
    manualInstall: args.manualInstall,
    releaseUrl: null,
  };
}

export function onCheckStart(s: DesktopUpdateState): DesktopUpdateState {
  return { ...s, status: "checking", message: null, errorContext: null, canRetry: false };
}

export function onUpdateAvailable(
  s: DesktopUpdateState,
  version: string,
  releaseUrl: string | null,
  at: string,
): DesktopUpdateState {
  // A finished download of this same version stays installable.
  if (s.status === "downloaded" && s.downloadedVersion === version) return { ...s, checkedAt: at };
  return {
    ...s,
    status: "available",
    availableVersion: version,
    downloadedVersion: null,
    downloadPercent: null,
    checkedAt: at,
    message: null,
    errorContext: null,
    canRetry: false,
    releaseUrl,
  };
}

export function onNoUpdate(s: DesktopUpdateState, at: string): DesktopUpdateState {
  return {
    ...s,
    status: "up-to-date",
    availableVersion: null,
    downloadedVersion: null,
    downloadPercent: null,
    checkedAt: at,
    message: null,
    errorContext: null,
    canRetry: false,
    releaseUrl: null,
  };
}

export function onCheckFailure(
  s: DesktopUpdateState,
  message: string,
  at: string,
): DesktopUpdateState {
  return { ...s, status: "error", message, checkedAt: at, errorContext: "check", canRetry: true };
}

export function onDownloadStart(s: DesktopUpdateState): DesktopUpdateState {
  return {
    ...s,
    status: "downloading",
    downloadPercent: 0,
    message: null,
    errorContext: null,
    canRetry: false,
  };
}

export function onDownloadProgress(s: DesktopUpdateState, percent: number): DesktopUpdateState {
  const clamped = Math.max(0, Math.min(100, Number.isFinite(percent) ? percent : 0));
  return { ...s, status: "downloading", downloadPercent: clamped };
}

/** Progress events fire many times a second; only tell the renderer about each new 10% step. */
export function shouldBroadcastProgress(current: DesktopUpdateState, nextPercent: number): boolean {
  if (current.status !== "downloading" || current.downloadPercent === null) return true;
  return (
    Math.floor(current.downloadPercent / 10) !== Math.floor(nextPercent / 10) || nextPercent >= 100
  );
}

export function onDownloadComplete(s: DesktopUpdateState, version: string): DesktopUpdateState {
  return {
    ...s,
    status: "downloaded",
    availableVersion: version,
    downloadedVersion: version,
    downloadPercent: 100,
    message: null,
    errorContext: null,
    canRetry: false,
  };
}

export function onDownloadFailure(s: DesktopUpdateState, message: string): DesktopUpdateState {
  return {
    ...s,
    status: s.availableVersion ? "available" : "error",
    downloadPercent: null,
    message,
    errorContext: "download",
    canRetry: true,
  };
}

export function onInstallFailure(s: DesktopUpdateState, message: string): DesktopUpdateState {
  return { ...s, status: "downloaded", message, errorContext: "install", canRetry: true };
}

export function onChannelChange(
  s: DesktopUpdateState,
  channel: DesktopUpdateChannel,
): DesktopUpdateState {
  return {
    ...s,
    channel,
    status: s.enabled ? "idle" : "disabled",
    availableVersion: null,
    downloadedVersion: null,
    downloadPercent: null,
    errorContext: null,
    canRetry: false,
    releaseUrl: null,
    message: s.enabled ? null : s.message,
  };
}

/** Keeps updater errors short and free of URLs, tokens and headers before they reach the UI. */
export function redactMessage(raw: unknown): string {
  const text = raw instanceof Error ? raw.message : typeof raw === "string" ? raw : "Unknown error";
  const firstLine = text.split(/[\r\n]/, 1)[0] ?? "";
  return (
    firstLine
      .replace(/\b(?:https?|file):\/\/[^\s"'<>]+/gi, "[url]")
      .replace(/\b(?:Bearer|Basic|token)\s+[^\s,;]+/gi, "[credential]")
      .replace(
        /\b[\w-]*(?:token|password|secret|api[_-]?key)[\w-]*\s*[:=]\s*[^\s,;]+/gi,
        "[credential]",
      )
      .slice(0, 300) || "Unknown error"
  );
}

/** Reads `owner`/`repo` from electron-builder's `app-update.yml` (flat `key: value` lines). */
export function parseGithubFeed(appUpdateYml: string): { owner: string; repo: string } | null {
  const entries: Record<string, string> = {};
  for (const line of appUpdateYml.split(/\r?\n/)) {
    const m = /^(\w+):\s*(.+)$/.exec(line);
    if (m?.[1] && m[2]) entries[m[1]] = m[2].trim().replace(/^['"]|['"]$/g, "");
  }
  if (entries.provider !== "github" || !entries.owner || !entries.repo) return null;
  const safe = /^[A-Za-z0-9_.-]+$/;
  return safe.test(entries.owner) && safe.test(entries.repo)
    ? { owner: entries.owner, repo: entries.repo }
    : null;
}

export function releaseUrlFor(
  feed: { owner: string; repo: string } | null,
  version: string,
): string | null {
  if (!feed || !/^[0-9A-Za-z.+-]+$/.test(version)) return null;
  return `https://github.com/${feed.owner}/${feed.repo}/releases/tag/v${version}`;
}
