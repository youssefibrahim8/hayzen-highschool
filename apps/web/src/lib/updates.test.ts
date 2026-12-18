import type { DesktopUpdateState } from "@hayzen/contracts";
import { describe, expect, it } from "vitest";
import { primaryUpdateAction, shouldShowUpdatePill, updateStatusLine } from "./updates";

const state = (patch: Partial<DesktopUpdateState> = {}): DesktopUpdateState => ({
  enabled: true,
  status: "idle",
  channel: "stable",
  currentVersion: "2.0.0",
  availableVersion: null,
  downloadedVersion: null,
  downloadPercent: null,
  checkedAt: null,
  message: null,
  errorContext: null,
  canRetry: false,
  manualInstall: false,
  releaseUrl: null,
  ...patch,
});

describe("primaryUpdateAction", () => {
  it("offers the one next step", () => {
    expect(primaryUpdateAction(state())).toBe("check");
    expect(primaryUpdateAction(state({ status: "available", availableVersion: "2.0.1" }))).toBe(
      "download",
    );
    expect(primaryUpdateAction(state({ status: "downloading" }))).toBe("none");
    expect(primaryUpdateAction(state({ status: "downloaded" }))).toBe("install");
    expect(primaryUpdateAction(state({ status: "error", errorContext: "check" }))).toBe("check");
    expect(primaryUpdateAction(state({ enabled: false, status: "disabled" }))).toBe("none");
  });

  it("sends builds that can't self-install to the release page", () => {
    expect(primaryUpdateAction(state({ status: "available", manualInstall: true }))).toBe(
      "open-release",
    );
  });
});

describe("shouldShowUpdatePill", () => {
  it("stays out of the sidebar unless there is something to act on", () => {
    expect(shouldShowUpdatePill(null)).toBe(false);
    expect(shouldShowUpdatePill(state())).toBe(false);
    expect(shouldShowUpdatePill(state({ status: "up-to-date" }))).toBe(false);
    // A background check failing (e.g. offline) is not worth a sidebar alert.
    expect(shouldShowUpdatePill(state({ status: "error", errorContext: "check" }))).toBe(false);
    expect(shouldShowUpdatePill(state({ status: "available" }))).toBe(true);
    expect(shouldShowUpdatePill(state({ status: "downloading" }))).toBe(true);
    expect(shouldShowUpdatePill(state({ status: "downloaded" }))).toBe(true);
  });
});

describe("updateStatusLine", () => {
  it("describes each state plainly", () => {
    expect(updateStatusLine(state({ status: "up-to-date" }), "2 min ago")).toBe(
      "You're up to date. Checked 2 min ago.",
    );
    expect(
      updateStatusLine(
        state({ status: "downloading", availableVersion: "2.0.1", downloadPercent: 42.4 }),
        null,
      ),
    ).toBe("Downloading 2.0.1… 42%");
    expect(
      updateStatusLine(state({ enabled: false, status: "disabled", message: "Dev build." }), null),
    ).toBe("Dev build.");
    expect(
      updateStatusLine(
        state({ status: "available", errorContext: "download", message: "Download failed: x" }),
        null,
      ),
    ).toBe("Download failed: x");
  });
});
