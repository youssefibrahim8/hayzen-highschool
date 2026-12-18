import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DesktopNotice } from "@hayzen/contracts";
import {
  EMPTY_NOTIFICATION_LEDGER,
  parseNotificationLedger,
  planNotifications,
  type NotificationLedger,
} from "@hayzen/core";
import type { SemesterStore } from "../interfaces.js";

/**
 * Shows one notice. Injected by the desktop (Electron `Notification` in the main process); the
 * server stays free of Electron imports. Returns false when the OS can't show notifications.
 */
export interface DesktopNotifier {
  readonly show: (notice: DesktopNotice) => boolean;
}

export interface NotificationScheduler {
  /** Plans and shows whatever is due now; resolves to how many were shown. */
  readonly check: () => Promise<number>;
  /** Sends one sample notification so the student can see the OS lets Hayzen through. */
  readonly test: () => boolean;
  /** Forgets what was sent (data wipe). */
  readonly reset: () => void;
  readonly close: () => void;
}

export const NOTIFICATION_LEDGER_FILE = "notifications-sent.json";
const TICK_MS = 60_000;
const FIRST_CHECK_MS = 8_000;
/** A sync commits several revisions in a row; plan once after they settle. */
const AFTER_CHANGE_MS = 2_000;

/**
 * One unref'd minute timer plus a debounced check after each semester revision (so "new grade"
 * arrives right after a sync). No window, no worker, no daemon: when reminders are off a tick is
 * a single settings read.
 */
export function createNotificationScheduler(opts: {
  readonly store: SemesterStore;
  readonly notifier: DesktopNotifier;
  readonly dataDir?: string | undefined;
  readonly now?: () => Date;
  /** Tests drive `check()` directly. */
  readonly autoStart?: boolean;
}): NotificationScheduler {
  const now = opts.now ?? (() => new Date());
  const file = opts.dataDir ? join(opts.dataDir, NOTIFICATION_LEDGER_FILE) : null;
  let ledger: NotificationLedger | null = null;
  let savedJson = "";
  /** null until the first check; false while reminders are off, so switching them on reseeds grades. */
  let wasEnabled: boolean | null = null;
  let running: Promise<number> | null = null;
  let closed = false;

  const load = (): NotificationLedger => {
    if (ledger) return ledger;
    ledger = EMPTY_NOTIFICATION_LEDGER;
    if (file && existsSync(file)) {
      try {
        ledger = parseNotificationLedger(JSON.parse(readFileSync(file, "utf8")));
      } catch {
        // A corrupt file only costs a re-seed: grades go quiet, deadlines may show once more.
      }
    }
    savedJson = JSON.stringify(ledger);
    return ledger;
  };

  const save = (next: NotificationLedger) => {
    ledger = next;
    const json = JSON.stringify(next);
    if (!file || json === savedJson) return;
    try {
      const tmp = `${file}.tmp`;
      writeFileSync(tmp, json, { mode: 0o600 });
      renameSync(tmp, file);
      savedJson = json;
    } catch {
      // Keep the in-memory ledger; worst case something repeats after a restart.
    }
  };

  let cachedSemester: Awaited<ReturnType<SemesterStore["getSemester"]>> | null = null;
  let semesterDirty = true;

  const runCheck = async (): Promise<number> => {
    const settings = await opts.store.getSettings();
    if (!settings.reminders) {
      wasEnabled = false;
      return 0;
    }
    let current = load();
    if (wasEnabled === false) current = { ...current, knownCourses: [] };
    wasEnabled = true;
    // Demo data never notifies: those deadlines and grades aren't the student's.
    if ((await opts.store.getOrigin()) !== "real") {
      cachedSemester = null;
      semesterDirty = true;
      return 0;
    }
    if (opts.autoStart === false || semesterDirty || !cachedSemester) {
      cachedSemester = await opts.store.getSemester();
      semesterDirty = false;
    }
    const semester = cachedSemester;
    const { notices, ledger: next } = planNotifications({
      semester,
      prefs: settings.notifications,
      now: now(),
      tz: settings.timezone,
      ledger: current,
      hour12: settings.clock !== "24h",
    });
    let shown = 0;
    for (const n of notices) {
      try {
        if (opts.notifier.show(n)) shown += 1;
      } catch {
        // One failed toast never blocks the rest or the ledger.
      }
    }
    save(next);
    return shown;
  };

  const check = (): Promise<number> => {
    if (closed) return Promise.resolve(0);
    running ??= runCheck()
      .catch(() => 0)
      .finally(() => {
        running = null;
      });
    return running;
  };

  const timers: ReturnType<typeof setTimeout>[] = [];
  let debounce: ReturnType<typeof setTimeout> | undefined;
  let unsubscribe: (() => void) | undefined;
  if (opts.autoStart !== false) {
    const first = setTimeout(() => void check(), FIRST_CHECK_MS);
    const tick = setInterval(() => void check(), TICK_MS);
    first.unref?.();
    tick.unref?.();
    timers.push(first, tick);
    unsubscribe = opts.store.subscribe(() => {
      semesterDirty = true;
      clearTimeout(debounce);
      debounce = setTimeout(() => void check(), AFTER_CHANGE_MS);
      debounce.unref?.();
    });
  }

  return {
    check,
    test: () => {
      try {
        return opts.notifier.show({
          key: `test:${now().toISOString()}`,
          kind: "test",
          title: "Hayzen notifications are on",
          body: "Deadlines, exams and new grades will show up like this.",
          route: "/settings",
        });
      } catch {
        return false;
      }
    },
    reset: () => {
      cachedSemester = null;
      semesterDirty = true;
      ledger = EMPTY_NOTIFICATION_LEDGER;
      savedJson = JSON.stringify(ledger);
      wasEnabled = null;
      if (file) rmSync(file, { force: true });
    },
    close: () => {
      closed = true;
      for (const t of timers) clearTimeout(t);
      clearTimeout(debounce);
      unsubscribe?.();
    },
  };
}
