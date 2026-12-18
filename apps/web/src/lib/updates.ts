// What the update UI shows and which action one click performs.
// Adapted from t3code apps/web/src/components/desktopUpdate.logic.ts (MIT).
import type { DesktopUpdateState } from "@hayzen/contracts";

export type UpdateAction = "check" | "download" | "open-release" | "install" | "none";

/** The single next step for the student, given where the updater is. */
export function primaryUpdateAction(s: DesktopUpdateState): UpdateAction {
  if (!s.enabled) return "none";
  switch (s.status) {
    case "available":
      return s.manualInstall ? "open-release" : "download";
    case "downloaded":
      return "install";
    case "checking":
    case "downloading":
      return "none";
    default:
      return "check";
  }
}

export const ACTION_LABEL: Record<UpdateAction, string> = {
  check: "Check for updates",
  download: "Download update",
  "open-release": "Get the update",
  install: "Restart to update",
  none: "",
};

/** Sidebar shows up only when there is something to do or watch: an offer, a download, or a failed step. */
export function shouldShowUpdatePill(s: DesktopUpdateState | null): s is DesktopUpdateState {
  if (!s?.enabled) return false;
  if (s.status === "available" || s.status === "downloading" || s.status === "downloaded")
    return true;
  return s.status === "error" && s.errorContext !== "check";
}

export function updateStatusLine(s: DesktopUpdateState, checkedAgo: string | null): string {
  if (!s.enabled) return s.message ?? "Updates are off for this build.";
  if (s.message && (s.status === "error" || s.errorContext)) return s.message;
  switch (s.status) {
    case "checking":
      return "Checking for updates…";
    case "available":
      return s.manualInstall
        ? `Version ${s.availableVersion} is out. This build can't install it by itself; download it from the release page.`
        : `Version ${s.availableVersion} is available.`;
    case "downloading":
      return `Downloading ${s.availableVersion ?? "update"}… ${Math.round(s.downloadPercent ?? 0)}%`;
    case "downloaded":
      return `Version ${s.downloadedVersion} is ready. Hayzen restarts to finish installing.`;
    case "up-to-date":
      return checkedAgo ? `You're up to date. Checked ${checkedAgo}.` : "You're up to date.";
    default:
      return "Hayzen checks for updates in the background.";
  }
}
