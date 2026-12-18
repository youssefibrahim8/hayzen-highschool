import { describe, expect, it } from "vitest";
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
  parseGithubFeed,
  redactMessage,
  releaseUrlFor,
  shouldBroadcastProgress,
} from "./state.js";

const AT = "2026-12-06T12:00:00.000Z";
const base = () =>
  createInitialState({
    currentVersion: "2.0.0",
    channel: "stable",
    disabledReason: null,
    manualInstall: false,
  });

describe("channels", () => {
  it("treats only workflow nightly versions as nightly builds", () => {
    expect(buildChannelOf("2.0.1-nightly.20261206.14")).toBe("nightly");
    expect(buildChannelOf("2.0.0")).toBe("stable");
    expect(buildChannelOf("2.0.0-alpha.3")).toBe("stable");
    expect(buildChannelOf("2.0.1-nightly")).toBe("stable");
  });

  it("maps tracks to electron-updater channel files", () => {
    expect(feedChannelOf("stable")).toBe("latest");
    expect(feedChannelOf("nightly")).toBe("nightly");
  });
});

describe("getDisabledReason", () => {
  const ok = {
    isPackaged: true,
    hasFeedConfig: true,
    disabledByEnv: false,
    platform: "win32" as const,
    isAppImage: false,
    isDeb: false,
  };

  it("enables packaged builds with a feed", () => {
    expect(getDisabledReason(ok)).toBeNull();
  });

  it("disables dev builds, feedless builds, the env switch and loose Linux binaries", () => {
    expect(getDisabledReason({ ...ok, isPackaged: false })).toMatch(/installed builds/);
    expect(getDisabledReason({ ...ok, hasFeedConfig: false })).toMatch(/no update feed/);
    expect(getDisabledReason({ ...ok, disabledByEnv: true })).toMatch(/HAYZEN_DISABLE_AUTO_UPDATE/);
    expect(getDisabledReason({ ...ok, platform: "linux" })).toMatch(/AppImage or \.deb/);
    expect(getDisabledReason({ ...ok, platform: "linux", isAppImage: true })).toBeNull();
    expect(getDisabledReason({ ...ok, platform: "linux", isDeb: true })).toBeNull();
  });

  it("starts disabled with the reason as the message", () => {
    const s = createInitialState({
      currentVersion: "2.0.0",
      channel: "stable",
      disabledReason: "nope",
      manualInstall: false,
    });
    expect(s).toMatchObject({ enabled: false, status: "disabled", message: "nope" });
  });
});

describe("transitions", () => {
  it("walks check → available → download → downloaded", () => {
    let s = onCheckStart(base());
    expect(s.status).toBe("checking");
    s = onUpdateAvailable(s, "2.0.1", "https://example.test/r", AT);
    expect(s).toMatchObject({ status: "available", availableVersion: "2.0.1", checkedAt: AT });
    s = onDownloadStart(s);
    expect(s).toMatchObject({ status: "downloading", downloadPercent: 0 });
    s = onDownloadProgress(s, 140);
    expect(s.downloadPercent).toBe(100);
    s = onDownloadComplete(s, "2.0.1");
    expect(s).toMatchObject({ status: "downloaded", downloadedVersion: "2.0.1" });
  });

  it("keeps a finished download when a later check offers the same version", () => {
    const downloaded = onDownloadComplete(onUpdateAvailable(base(), "2.0.1", null, AT), "2.0.1");
    expect(onUpdateAvailable(downloaded, "2.0.1", null, AT).status).toBe("downloaded");
    expect(onUpdateAvailable(downloaded, "2.0.2", null, AT)).toMatchObject({
      status: "available",
      downloadedVersion: null,
    });
  });

  it("returns to the offer after a failed download so the student can retry", () => {
    const s = onDownloadFailure(
      onDownloadStart(onUpdateAvailable(base(), "2.0.1", null, AT)),
      "Download failed: x",
    );
    expect(s).toMatchObject({
      status: "available",
      errorContext: "download",
      canRetry: true,
      downloadPercent: null,
    });
  });

  it("records check and install failures with their context", () => {
    expect(onCheckFailure(base(), "offline", AT)).toMatchObject({
      status: "error",
      errorContext: "check",
      canRetry: true,
    });
    const downloaded = onDownloadComplete(base(), "2.0.1");
    expect(onInstallFailure(downloaded, "boom")).toMatchObject({
      status: "downloaded",
      errorContext: "install",
    });
  });

  it("clears offers when the track changes or nothing is newer", () => {
    const offered = onUpdateAvailable(base(), "2.0.1", "u", AT);
    expect(onChannelChange(offered, "nightly")).toMatchObject({
      channel: "nightly",
      status: "idle",
      availableVersion: null,
      releaseUrl: null,
    });
    expect(onNoUpdate(offered, AT)).toMatchObject({ status: "up-to-date", availableVersion: null });
  });

  it("broadcasts download progress once per 10% step", () => {
    const s = onDownloadProgress(onDownloadStart(base()), 12);
    expect(shouldBroadcastProgress(s, 18)).toBe(false);
    expect(shouldBroadcastProgress(s, 21)).toBe(true);
    expect(shouldBroadcastProgress(onDownloadProgress(s, 99), 100)).toBe(true);
    expect(shouldBroadcastProgress(base(), 3)).toBe(true);
  });
});

describe("feed + messages", () => {
  it("reads the GitHub feed from app-update.yml", () => {
    const yml =
      "owner: omaribrahim6\nrepo: hayzen\nprovider: github\nreleaseType: release\nchannel: latest\n";
    const feed = parseGithubFeed(yml);
    expect(feed).toEqual({ owner: "omaribrahim6", repo: "hayzen" });
    expect(releaseUrlFor(feed, "2.0.1")).toBe(
      "https://github.com/omaribrahim6/hayzen/releases/tag/v2.0.1",
    );
  });

  it("rejects non-GitHub or malformed feeds", () => {
    expect(parseGithubFeed("provider: generic\nurl: http://x\n")).toBeNull();
    expect(parseGithubFeed("provider: github\nowner: a/b\nrepo: c\n")).toBeNull();
    expect(releaseUrlFor(null, "2.0.1")).toBeNull();
    expect(releaseUrlFor({ owner: "a", repo: "b" }, "1.0.0/../../x y")).toBeNull();
  });

  it("strips URLs, credentials and extra lines from updater errors", () => {
    const msg = redactMessage(
      new Error(
        "HttpError: 404 at https://api.github.com/repos/x?token=abc Authorization: Bearer abc123\nstack…",
      ),
    );
    expect(msg).not.toMatch(/github\.com|abc123|stack/);
    expect(msg).toContain("[url]");
    expect(redactMessage(undefined)).toBe("Unknown error");
  });
});
