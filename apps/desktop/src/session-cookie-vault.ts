import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Cookie, CookiesSetDetails } from "electron";

/**
 * Brightspace (`d2lSessionVal`) and university SSO cookies carry no expiry, and Electron never
 * writes expiry-less cookies to its on-disk store, so every restart used to sign the student out.
 * The vault keeps an OS-encrypted copy of those cookies and puts them back on the next launch.
 */
export interface SavedCookie {
  readonly name: string;
  readonly value: string;
  readonly domain: string;
  readonly hostOnly: boolean;
  readonly path: string;
  readonly secure: boolean;
  readonly httpOnly: boolean;
  readonly sameSite: Cookie["sameSite"];
}

export interface SessionCookieCipher {
  readonly isAvailable: () => boolean;
  readonly encrypt: (plain: string) => Buffer;
  readonly decrypt: (data: Buffer) => string;
}

export interface SessionCookieVault {
  readonly load: (key: string) => SavedCookie[];
  readonly save: (key: string, cookies: readonly SavedCookie[]) => void;
  readonly clear: (key: string) => void;
}

interface Snapshot {
  readonly v: 1;
  readonly savedAt: number;
  readonly cookies: SavedCookie[];
}

/** University SSO sessions rarely outlive a working day, so older snapshots are dropped unread. */
export const SESSION_SNAPSHOT_MAX_AGE_MS = 12 * 60 * 60 * 1000;

export function pickSessionCookies(cookies: readonly Cookie[]): SavedCookie[] {
  const picked: SavedCookie[] = [];
  for (const c of cookies) {
    if (c.expirationDate !== undefined || !c.value || !c.domain) continue;
    picked.push({
      name: c.name,
      value: c.value,
      domain: c.domain,
      hostOnly: c.hostOnly === true,
      path: c.path || "/",
      secure: c.secure === true,
      httpOnly: c.httpOnly === true,
      sameSite: c.sameSite,
    });
  }
  return picked;
}

/** Restored cookies stay expiry-less, so Chromium still keeps them in memory only. */
export function toCookieSetDetails(c: SavedCookie): CookiesSetDetails {
  const host = c.domain.replace(/^\./, "");
  return {
    url: `${c.secure ? "https" : "http"}://${host}${c.path}`,
    name: c.name,
    value: c.value,
    path: c.path,
    secure: c.secure,
    httpOnly: c.httpOnly,
    sameSite: c.sameSite,
    // Host-only cookies (and __Host- ones) must be set without a domain or Chromium widens or rejects them.
    ...(c.hostOnly ? {} : { domain: c.domain }),
  };
}

function isSavedCookie(raw: unknown): raw is SavedCookie {
  if (!raw || typeof raw !== "object") return false;
  const c = raw as Record<string, unknown>;
  return (
    typeof c.name === "string" &&
    typeof c.value === "string" &&
    typeof c.domain === "string" &&
    typeof c.path === "string" &&
    typeof c.hostOnly === "boolean" &&
    typeof c.secure === "boolean" &&
    typeof c.httpOnly === "boolean" &&
    (c.sameSite === "unspecified" ||
      c.sameSite === "no_restriction" ||
      c.sameSite === "lax" ||
      c.sameSite === "strict")
  );
}

export function createSessionCookieVault(
  dir: string,
  cipher: SessionCookieCipher,
  now: () => number = Date.now,
): SessionCookieVault {
  const fileFor = (key: string) =>
    join(dir, `university-session-${key.replace(/[^a-z0-9_-]/gi, "_")}.enc`);

  const clear = (key: string) => {
    rmSync(fileFor(key), { force: true });
  };

  return {
    load(key) {
      const file = fileFor(key);
      if (!existsSync(file)) return [];
      try {
        if (!cipher.isAvailable()) return [];
        const snap = JSON.parse(cipher.decrypt(readFileSync(file))) as Partial<Snapshot>;
        const age = now() - (snap.savedAt ?? 0);
        if (
          snap.v !== 1 ||
          !Array.isArray(snap.cookies) ||
          age < 0 ||
          age > SESSION_SNAPSHOT_MAX_AGE_MS
        ) {
          clear(key);
          return [];
        }
        return snap.cookies.filter(isSavedCookie);
      } catch {
        clear(key);
        return [];
      }
    },

    save(key, cookies) {
      if (cookies.length === 0) {
        clear(key);
        return;
      }
      // Never write session cookies in plaintext: without OS encryption the student just signs in again.
      if (!cipher.isAvailable()) return;
      const file = fileFor(key);
      const snap: Snapshot = { v: 1, savedAt: now(), cookies: [...cookies] };
      const tmp = `${file}.${randomBytes(6).toString("hex")}.tmp`;
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      try {
        writeFileSync(tmp, cipher.encrypt(JSON.stringify(snap)), { mode: 0o600 });
        renameSync(tmp, file);
      } catch (err) {
        rmSync(tmp, { force: true });
        throw err;
      }
    },

    clear,
  };
}
