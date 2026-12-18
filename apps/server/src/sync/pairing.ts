import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { networkInterfaces, type NetworkInterfaceInfo } from "node:os";
import { join } from "node:path";
import { DeskViewSchema, HayzenRpcError, type DeskView } from "@hayzen/contracts";

/**
 * Device pairing + live presence for the iPad companion.
 *
 * Pairing flow (design adapted from T3 Code's `PairingGrantStore`, MIT):
 *  1. Desktop (holding the launch token) mints a short-lived, single-use grant and shows it as a QR code.
 *  2. The iPad scans it and redeems the code once → receives a long-lived random `deviceToken`.
 *  3. Only `sha256(deviceToken)` is persisted (`paired-devices.json`, atomic temp+rename, mode 0o600).
 *     Verification hashes the presented token and compares against every stored hash with `timingSafeEqual`.
 *
 * Everything here is in-process and file-backed: no daemon, no extra SQLite connection.
 */

export const PAIRING_GRANT_TTL_MS = 5 * 60 * 1000;
/** Long enough to read the "Add to Home Screen" steps and do them; short enough to not linger. */
export const INSTALL_TICKET_TTL_MS = 60 * 60 * 1000;
export const MAX_ACTIVE_GRANTS = 8;
/** Pairing codes are typed by hand on the iPad, so they are short: six digits. */
export const PAIRING_CODE_DIGITS = 6;
const PAIRING_CODE_RE = new RegExp(`^[0-9]{${PAIRING_CODE_DIGITS}}$`);
/**
 * A six-digit code is guessable, so wrong guesses are capped: after this many, every outstanding code
 * is burned and the student shows a fresh QR code. Worst case an attacker on the same Wi-Fi gets
 * MAX_FAILED_REDEEMS * MAX_ACTIVE_GRANTS chances in a million per QR code the student shows.
 */
export const MAX_FAILED_REDEEMS = 5;
export const MAX_PAIRED_DEVICES = 32;
/** Desk views older than this are treated as gone (iPad backgrounded / walked away). */
export const CURSOR_STALE_MS = 2 * 60 * 1000;
/** Preferred stable LAN port so an iPad Home Screen bookmark survives Desktop restarts. */
export const DEFAULT_LAN_PORT = 47821;
/** Marker file in `dataDir` recording that the student opted into local Wi-Fi pairing. */
export const LAN_MARKER_FILE = "lan-pairing.enabled";
const LAST_SEEN_PERSIST_INTERVAL_MS = 60 * 1000;
const DEVICES_FILE = "paired-devices.json";

export const DEVICE_PLATFORMS = [
  "ipados",
  "ios",
  "android",
  "macos",
  "windows",
  "linux",
  "web",
  "other",
] as const;
export type DevicePlatform = (typeof DEVICE_PLATFORMS)[number];

export interface PairingGrant {
  readonly code: string;
  readonly expiresAt: string;
}

export interface RedeemedDevice {
  readonly deviceId: string;
  readonly deviceToken: string;
  readonly deviceName: string;
  readonly platform: DevicePlatform;
}

/** Public device view — never contains token material. */
export interface PairedDevice {
  readonly deviceId: string;
  readonly deviceName: string;
  readonly platform: DevicePlatform;
  readonly pairedAt: string;
  readonly lastSeenAt: string;
}

export type DeskViewListener = (view: DeskView) => void;

interface StoredDevice extends PairedDevice {
  readonly tokenHash: string;
}

interface DevicesFile {
  readonly version: 1;
  readonly devices: ReadonlyArray<StoredDevice>;
}

export interface PairingServiceOptions {
  /** Directory for `paired-devices.json`. When omitted, pairings live in memory only. */
  readonly dataDir?: string | undefined;
  readonly grantTtlMs?: number | undefined;
  /** Injectable clock (ms since epoch) for deterministic tests. */
  readonly now?: (() => number) | undefined;
}

export interface PairingService {
  readonly createPairingGrant: () => PairingGrant;
  readonly redeemPairingGrant: (
    code: string,
    deviceName: string,
    platform: string,
  ) => RedeemedDevice;
  /**
   * iOS gives a Home Screen web app its own storage, separate from Safari, so the token Safari
   * redeemed is invisible to the installed app. A paired device mints a one-time install ticket that
   * rides in the Home Screen start URL; the installed app redeems it for a fresh token on first launch.
   */
  readonly createInstallTicket: (deviceId: string) => PairingGrant;
  /** Rotates the device's token (the Safari copy stops working) and returns the new one. Single-use. */
  readonly redeemInstallTicket: (ticket: string) => RedeemedDevice;
  readonly verifyDeviceToken: (token: string) => PairedDevice | null;
  readonly listDevices: () => ReadonlyArray<PairedDevice>;
  readonly revokeDevice: (deviceId: string) => boolean;
  /** What a screen has open (the desk link). Identity comes from the caller's verified token. */
  readonly updateDeskView: (input: {
    readonly deviceId: string;
    readonly deviceName: string;
    readonly panes: unknown;
  }) => DeskView;
  readonly getDeskViews: () => ReadonlyArray<DeskView>;
  readonly subscribeDeskViews: (listener: DeskViewListener) => () => void;
}

const sha256 = (value: string): Buffer => createHash("sha256").update(value, "utf8").digest();

function normalizePlatform(raw: string): DevicePlatform {
  const lower = raw.trim().toLowerCase();
  return (DEVICE_PLATFORMS as ReadonlyArray<string>).includes(lower)
    ? (lower as DevicePlatform)
    : "other";
}

function normalizeDeviceName(raw: string): string {
  // Strip control characters; device names are rendered in the desktop UI.
  const clean = raw
    .replace(/\p{Cc}/gu, "")
    .trim()
    .slice(0, 80);
  if (!clean) throw new HayzenRpcError("Invalid", "Device name is required.");
  return clean;
}

function isStoredDevice(value: unknown): value is StoredDevice {
  if (!value || typeof value !== "object") return false;
  const d = value as Record<string, unknown>;
  return (
    typeof d.deviceId === "string" &&
    typeof d.deviceName === "string" &&
    typeof d.platform === "string" &&
    typeof d.tokenHash === "string" &&
    /^[a-f0-9]{64}$/.test(d.tokenHash) &&
    typeof d.pairedAt === "string" &&
    typeof d.lastSeenAt === "string"
  );
}

function toPublic(d: StoredDevice): PairedDevice {
  return {
    deviceId: d.deviceId,
    deviceName: d.deviceName,
    platform: d.platform,
    pairedAt: d.pairedAt,
    lastSeenAt: d.lastSeenAt,
  };
}

export function createPairingService(options: PairingServiceOptions = {}): PairingService {
  const now = options.now ?? Date.now;
  const ttlMs = options.grantTtlMs ?? PAIRING_GRANT_TTL_MS;
  const filePath = options.dataDir ? join(options.dataDir, DEVICES_FILE) : null;

  /** Active grants keyed by sha256(code) hex → expiry (ms). Plaintext codes are never retained. */
  const grants = new Map<string, number>();
  let failedRedeems = 0;
  /** Install tickets keyed by sha256(ticket) hex. Plaintext tickets are never retained. */
  const installTickets = new Map<
    string,
    { readonly deviceId: string; readonly expiresAt: number }
  >();
  const devices = new Map<string, StoredDevice>();
  const lastPersistedSeen = new Map<string, number>();
  const cursors = new Map<string, DeskView>();
  const cursorListeners = new Set<DeskViewListener>();

  if (filePath && existsSync(filePath)) {
    try {
      const parsed = JSON.parse(readFileSync(filePath, "utf8")) as Partial<DevicesFile>;
      for (const d of Array.isArray(parsed.devices) ? parsed.devices : []) {
        if (isStoredDevice(d))
          devices.set(d.deviceId, { ...d, platform: normalizePlatform(d.platform) });
      }
    } catch {
      // Corrupt file: start with no paired devices (they simply re-pair). Never crash startup.
    }
  }

  const persist = () => {
    if (!filePath || !options.dataDir) return;
    mkdirSync(options.dataDir, { recursive: true });
    const body: DevicesFile = { version: 1, devices: [...devices.values()] };
    const tmp = `${filePath}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
    try {
      writeFileSync(tmp, JSON.stringify(body, null, 2), { encoding: "utf8", mode: 0o600 });
      renameSync(tmp, filePath);
    } catch (err) {
      rmSync(tmp, { force: true });
      throw err;
    }
  };

  const pruneGrants = (at: number) => {
    for (const [key, expiresAt] of grants) {
      if (expiresAt <= at) grants.delete(key);
    }
  };

  const isKnownDevice = (deviceId: string) => deviceId === "desktop" || devices.has(deviceId);

  const pruneCursors = (at: number) => {
    for (const [id, c] of cursors) {
      if (at - Date.parse(c.updatedAt) > CURSOR_STALE_MS || !isKnownDevice(id)) cursors.delete(id);
    }
  };

  return {
    createPairingGrant() {
      const at = now();
      pruneGrants(at);
      if (grants.size >= MAX_ACTIVE_GRANTS) {
        // Bound memory: drop the oldest outstanding grant (Map preserves insertion order).
        const oldest = grants.keys().next().value;
        if (oldest !== undefined) grants.delete(oldest);
      }
      let code: string;
      do {
        code = randomInt(0, 10 ** PAIRING_CODE_DIGITS)
          .toString()
          .padStart(PAIRING_CODE_DIGITS, "0");
      } while (grants.has(sha256(code).toString("hex")));
      const expiresAt = at + ttlMs;
      grants.set(sha256(code).toString("hex"), expiresAt);
      return { code, expiresAt: new Date(expiresAt).toISOString() };
    },

    redeemPairingGrant(rawCode, deviceName, platform) {
      // Students may type "123 456" or "123-456".
      const code =
        typeof rawCode === "string" && rawCode.length <= 32 ? rawCode.replace(/[\s-]/g, "") : "";
      if (!PAIRING_CODE_RE.test(code)) {
        throw new HayzenRpcError("Unauthorized", "Invalid or already used pairing code.");
      }
      const key = sha256(code).toString("hex");
      const expiresAt = grants.get(key);
      // Single-use: consume synchronously before any other work so a racing redeem can never reuse it.
      grants.delete(key);
      if (expiresAt === undefined) {
        failedRedeems += 1;
        if (failedRedeems >= MAX_FAILED_REDEEMS) {
          grants.clear();
          failedRedeems = 0;
          throw new HayzenRpcError(
            "Unauthorized",
            "Too many wrong codes. Show a new QR code on your computer.",
          );
        }
        throw new HayzenRpcError("Unauthorized", "Invalid or already used pairing code.");
      }
      failedRedeems = 0;
      if (expiresAt <= now()) {
        throw new HayzenRpcError(
          "Unauthorized",
          "Pairing code expired. Generate a new QR code on the desktop.",
        );
      }
      const name = normalizeDeviceName(deviceName);
      if (devices.size >= MAX_PAIRED_DEVICES) {
        throw new HayzenRpcError(
          "Conflict",
          `At most ${MAX_PAIRED_DEVICES} devices can be paired. Revoke one first.`,
        );
      }

      const deviceId = `dev_${randomBytes(8).toString("hex")}`;
      const deviceToken = `hzd_${randomBytes(32).toString("base64url")}`;
      const stamp = new Date(now()).toISOString();
      const stored: StoredDevice = {
        deviceId,
        deviceName: name,
        platform: normalizePlatform(platform ?? ""),
        tokenHash: sha256(deviceToken).toString("hex"),
        pairedAt: stamp,
        lastSeenAt: stamp,
      };
      devices.set(deviceId, stored);
      try {
        persist();
      } catch (err) {
        devices.delete(deviceId);
        throw new HayzenRpcError(
          "Internal",
          `Could not save paired device: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
      lastPersistedSeen.set(deviceId, now());
      return { deviceId, deviceToken, deviceName: stored.deviceName, platform: stored.platform };
    },

    createInstallTicket(deviceId) {
      if (!devices.has(deviceId)) throw new HayzenRpcError("Unauthorized", "Unknown device.");
      const at = now();
      for (const [key, t] of installTickets) {
        if (t.expiresAt <= at || t.deviceId === deviceId) installTickets.delete(key);
      }
      const ticket = randomBytes(18).toString("base64url");
      const expiresAt = at + INSTALL_TICKET_TTL_MS;
      installTickets.set(sha256(ticket).toString("hex"), { deviceId, expiresAt });
      return { code: ticket, expiresAt: new Date(expiresAt).toISOString() };
    },

    redeemInstallTicket(ticket) {
      if (typeof ticket !== "string" || ticket.length < 8 || ticket.length > 128) {
        throw new HayzenRpcError("Unauthorized", "Invalid or already used install link.");
      }
      const key = sha256(ticket).toString("hex");
      const entry = installTickets.get(key);
      installTickets.delete(key);
      const existing = entry ? devices.get(entry.deviceId) : undefined;
      if (!entry || !existing)
        throw new HayzenRpcError("Unauthorized", "Invalid or already used install link.");
      if (entry.expiresAt <= now()) {
        throw new HayzenRpcError(
          "Unauthorized",
          "This install link expired. Scan a new QR code from the desktop.",
        );
      }
      const deviceToken = `hzd_${randomBytes(32).toString("base64url")}`;
      const rotated: StoredDevice = {
        ...existing,
        tokenHash: sha256(deviceToken).toString("hex"),
        lastSeenAt: new Date(now()).toISOString(),
      };
      devices.set(existing.deviceId, rotated);
      try {
        persist();
      } catch (err) {
        devices.set(existing.deviceId, existing);
        throw new HayzenRpcError(
          "Internal",
          `Could not save paired device: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
      return {
        deviceId: rotated.deviceId,
        deviceToken,
        deviceName: rotated.deviceName,
        platform: rotated.platform,
      };
    },

    verifyDeviceToken(token) {
      if (typeof token !== "string" || !token.startsWith("hzd_") || token.length > 256) return null;
      const presented = sha256(token);
      let match: StoredDevice | null = null;
      // Compare against every stored hash (no early exit) so timing doesn't reveal position or prefix.
      for (const d of devices.values()) {
        const stored = Buffer.from(d.tokenHash, "hex");
        if (stored.length === presented.length && timingSafeEqual(stored, presented)) match = d;
      }
      if (!match) return null;

      const at = now();
      const updated: StoredDevice = { ...match, lastSeenAt: new Date(at).toISOString() };
      devices.set(match.deviceId, updated);
      if (at - (lastPersistedSeen.get(match.deviceId) ?? 0) >= LAST_SEEN_PERSIST_INTERVAL_MS) {
        lastPersistedSeen.set(match.deviceId, at);
        try {
          persist();
        } catch {
          // lastSeenAt is cosmetic; a failed write must never block an authenticated device.
        }
      }
      return toPublic(updated);
    },

    listDevices() {
      return [...devices.values()]
        .map(toPublic)
        .sort(
          (a, b) => a.pairedAt.localeCompare(b.pairedAt) || a.deviceId.localeCompare(b.deviceId),
        );
    },

    revokeDevice(deviceId) {
      const existing = devices.get(deviceId);
      if (!existing) return false;
      devices.delete(deviceId);
      lastPersistedSeen.delete(deviceId);
      cursors.delete(deviceId);
      try {
        persist();
      } catch (err) {
        devices.set(deviceId, existing);
        throw new HayzenRpcError(
          "Internal",
          `Could not revoke device: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
      return true;
    },

    updateDeskView(input) {
      const panes = DeskViewSchema.shape.panes.safeParse(input.panes);
      if (!panes.success)
        throw new HayzenRpcError(
          "Invalid",
          "A desk view needs one or two panes, each with a material and page.",
        );
      const cursor: DeskView = {
        deviceId: input.deviceId,
        deviceName:
          input.deviceName
            .replace(/\p{Cc}/gu, "")
            .trim()
            .slice(0, 80) || input.deviceId,
        panes: panes.data,
        updatedAt: new Date(now()).toISOString(),
      };
      cursors.set(cursor.deviceId, cursor);
      for (const listener of cursorListeners) {
        try {
          listener(cursor);
        } catch {
          // Isolate subscriber errors
        }
      }
      return cursor;
    },

    getDeskViews() {
      pruneCursors(now());
      return [...cursors.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    },

    subscribeDeskViews(listener) {
      cursorListeners.add(listener);
      return () => {
        cursorListeners.delete(listener);
      };
    },
  };
}

export type LanAddressKind = "wifi" | "ethernet" | "vpn" | "virtual" | "other";

export interface RankedLanAddress {
  readonly address: string;
  readonly label: string;
  readonly kind: LanAddressKind;
}

const VIRTUAL_IFACE_RE =
  /wsl|hyper-v|vethernet|docker|\bbr-|\bveth|virtualbox|vbox|vmware|vmnet|npcap|hamachi|loopback/i;
const WIFI_IFACE_RE = /wi-?fi|wlan|wireless|airport|^en0$/i;
const ETHERNET_IFACE_RE = /ethernet|\beth\d|^en\d/i;
const VPN_IFACE_RE = /tailscale|\bwg\d?|wireguard|utun|\btun\d|\btap\d/i;

function isTailscaleIp(address: string): boolean {
  const parts = address.split(".");
  if (parts.length !== 4 || parts[0] !== "100") return false;
  const second = Number(parts[1]);
  return Number.isInteger(second) && second >= 64 && second <= 127;
}

function classifyLanInterface(
  name: string,
  address: string,
): { kind: LanAddressKind; label: string; rank: number } {
  const cleanName = name.replace(/\p{Cc}/gu, "").trim();
  if (VIRTUAL_IFACE_RE.test(cleanName)) {
    return { kind: "virtual", label: cleanName || "Virtual", rank: 3 };
  }
  if (isTailscaleIp(address) || VPN_IFACE_RE.test(cleanName)) {
    return {
      kind: "vpn",
      label: isTailscaleIp(address) ? "Tailscale" : cleanName || "VPN",
      rank: 2,
    };
  }
  if (WIFI_IFACE_RE.test(cleanName)) {
    return { kind: "wifi", label: /^en0$/i.test(cleanName) ? "Wi-Fi" : cleanName, rank: 0 };
  }
  if (ETHERNET_IFACE_RE.test(cleanName)) {
    return { kind: "ethernet", label: cleanName, rank: 1 };
  }
  const rank = address.startsWith("192.168.") || address.startsWith("10.") ? 1 : 2;
  return { kind: "other", label: cleanName || "LAN", rank };
}

/**
 * Private-LAN IPv4 addresses ranked so real Wi-Fi / Ethernet adapters come before VPNs
 * and virtual interfaces (WSL, Hyper-V, Docker, VirtualBox). Used to pick the default QR URL.
 */
export function listRankedLanAddresses(
  interfaces: NodeJS.Dict<ReadonlyArray<NetworkInterfaceInfo>> = networkInterfaces(),
): RankedLanAddress[] {
  const bestByIp = new Map<string, { entry: RankedLanAddress; rank: number }>();
  for (const [name, entries] of Object.entries(interfaces)) {
    for (const info of entries ?? []) {
      // Node 18.0–18.3 reported `family` as the number 4.
      const family = info.family as string | number;
      if (family !== "IPv4" && family !== 4) continue;
      if (info.internal) continue;
      if (info.address.startsWith("127.") || info.address.startsWith("169.254.")) continue;
      const { kind, label, rank } = classifyLanInterface(name, info.address);
      const prev = bestByIp.get(info.address);
      if (!prev || rank < prev.rank) {
        bestByIp.set(info.address, { entry: { address: info.address, label, kind }, rank });
      }
    }
  }
  return [...bestByIp.values()]
    .sort((a, b) => a.rank - b.rank || a.entry.address.localeCompare(b.entry.address))
    .map((x) => x.entry);
}

/**
 * Private-LAN IPv4 addresses the desktop can be reached on (for the QR payload).
 * Excludes loopback, internal adapters, and link-local `169.254.*` (APIPA) addresses.
 */
export function listLanAddresses(
  interfaces: NodeJS.Dict<ReadonlyArray<NetworkInterfaceInfo>> = networkInterfaces(),
): string[] {
  return listRankedLanAddresses(interfaces)
    .map((x) => x.address)
    .sort();
}
