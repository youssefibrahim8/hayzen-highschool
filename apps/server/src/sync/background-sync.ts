import { getLocalParts, inQuietHours, getUniversity } from "@hayzen/core";
import type { SemesterStore } from "../interfaces.js";

const TICK_MS = 60_000;
const REFRESH_EVERY_MS = 30 * 60_000;
const RETRY_AFTER_ERROR_MS = 2 * 60 * 60_000;

export interface BackgroundSync {
  readonly check: () => Promise<void>;
  readonly close: () => void;
}

/**
 * Opt-in LMS refresh while the desktop app is open: one unref'd minute tick that runs the normal
 * sync when the last attempt is old enough. Wall-clock due times make a wake from sleep catch up
 * on the next tick instead of replaying missed ones. Only a connected (or errored, slower)
 * connection is refreshed, so `needs_reauth` stops it until the student signs in again.
 */
export function createBackgroundSync(opts: {
  readonly store: Pick<SemesterStore, "getSettings" | "getOrigin" | "getConnection">;
  /** Zero-window cookie check that marks a lost session `needs_reauth` before any sync window opens. */
  readonly reconcile: () => Promise<void>;
  readonly refresh: () => Promise<void>;
  readonly now?: () => Date;
  readonly autoStart?: boolean;
}): BackgroundSync {
  const now = opts.now ?? (() => new Date());
  let closed = false;
  let running: Promise<void> | null = null;

  const isDue = async (): Promise<boolean> => {
    const settings = await opts.store.getSettings();
    if (!settings.backgroundSync || (await opts.store.getOrigin()) !== "real") return false;
    const driver = getUniversity(settings.universityId).lms?.driver;
    if (driver && driver !== "brightspace_d2l") return false;
    const time = now();
    const { quietHours, quietStart, quietEnd } = settings.notifications;
    const minutes = getLocalParts(time, settings.timezone).minutesOfDay;
    if (quietHours && inQuietHours(minutes, quietStart, quietEnd)) return false;
    const conn = await opts.store.getConnection();
    if (conn.universityId !== settings.universityId || !conn.lastSuccessAt) return false;
    if (conn.state !== "connected" && conn.state !== "error") return false;
    const wait = conn.state === "error" ? RETRY_AFTER_ERROR_MS : REFRESH_EVERY_MS;
    if (!(time.getTime() >= Date.parse(conn.lastAttemptAt ?? conn.lastSuccessAt) + wait))
      return false;
    await opts.reconcile();
    const current = await opts.store.getConnection();
    return (
      current.universityId === conn.universityId &&
      current.state === conn.state &&
      current.lastAttemptAt === conn.lastAttemptAt
    );
  };

  const check = (): Promise<void> => {
    running ??= isDue()
      .then((due) => (due && !closed ? opts.refresh() : undefined))
      .catch(() => undefined)
      .finally(() => {
        running = null;
      });
    return running;
  };

  const tick = opts.autoStart === false ? undefined : setInterval(() => void check(), TICK_MS);
  tick?.unref?.();
  return {
    check,
    close: () => {
      closed = true;
      clearInterval(tick);
    },
  };
}
