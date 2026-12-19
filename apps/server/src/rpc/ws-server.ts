import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
  createServer as createHttpServer,
  type IncomingMessage,
  type OutgoingHttpHeaders,
  type Server,
  type ServerResponse,
} from "node:http";
import { createServer as createHttpsServer, type Server as HttpsServer } from "node:https";
import { TLSSocket } from "node:tls";
import { WebSocketServer, type WebSocket } from "ws";
import {
  AiProviderIdSchema,
  ConnectionProviderSchema,
  HayzenRpcError,
  PROTOCOL_VERSION,
  RPC_METHODS,
  RpcClientFrameSchema,
  type AnnotationOp,
  type DeskView,
  type ConnectionProvider,
  type RpcMethodName,
  type RpcErrorCode,
  type RpcServerFrame,
  type UniversityId,
} from "@hayzen/contracts";
import type { AiService, BrightspaceBridge, SemesterStore, SecretStore } from "../interfaces.js";
import {
  getUniversity,
  isBrightspaceLms,
  listUniversitySummaries,
  semesterCalendarFile,
} from "@hayzen/core";
import { syncUniversityAll } from "../connectors/university-sync.js";
import type { BrightspaceService } from "../brightspace/sync.js";
import type { ClassroomService } from "../classroom/service.js";
import { handleMcpHttpRequest } from "../mcp/mcp-http.js";
import { getMcpToolDescriptors } from "../tools/registry.js";
import { resolveBlobPath, serveBlobHttpRange } from "../materials/blob-store.js";
import { searchMaterialsByMeaning } from "../materials/meaning-search.js";
import {
  createNotebook,
  deleteFolder,
  deleteNotebook,
  saveFolder,
  updateNotebook,
} from "../materials/notebooks.js";
import {
  downloadBrightspaceMaterial,
  importLocalMaterial,
  prefetchBrightspacePdfs,
  wipeWithMaterialWritesStopped,
} from "../materials/service.js";
import {
  DEFAULT_LAN_PORT,
  LAN_MARKER_FILE,
  createPairingService,
  listRankedLanAddresses,
  type LanAddressKind,
  type PairedDevice,
  type PairingService,
} from "../sync/pairing.js";
import { handleCompanionApp } from "../sync/companion-app.js";
import {
  COMPANION_TLS_SETUP_ERROR,
  loadCompanionTls,
  type CompanionTlsConfig,
} from "../sync/companion-tls.js";
import type { NotificationScheduler } from "../notifications/scheduler.js";
import { createBackgroundSync } from "../sync/background-sync.js";

function safeEquals(a: string, b: string): boolean {
  const ba = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
}

/** Who is calling: the desktop renderer (launch token) or a paired companion device (device token). */
type Principal =
  | { readonly kind: "desktop" }
  | { readonly kind: "device"; readonly device: PairedDevice };

/**
 * Least privilege for paired companions: study surfaces only (materials, notebooks and folders, annotations, flashcards, live semester).
 * Settings, AI providers, MCP config, sync, wipe/export and Inbox approvals stay desktop-only.
 */
const PAIRED_DEVICE_RPC_METHODS: ReadonlySet<RpcMethodName> = new Set<RpcMethodName>([
  "server.hello",
  "semester.get",
  "semester.subscribe",
  "materials.list",
  "materials.get",
  "materials.download",
  "materials.readPages",
  "materials.search",
  "notebooks.create",
  "notebooks.update",
  "notebooks.offlineBinding",
  "notebooks.offlineSnapshot",
  "notebooks.replayOfflineInk",
  "notebooks.pages.edit",
  "notebooks.pages.snapshot",
  "notebooks.delete",
  "folders.list",
  "folders.save",
  "folders.delete",
  "annotations.list",
  "annotations.upsert",
  "annotations.delete",
  "annotations.subscribe",
  "flashcards.list",
  "flashcards.create",
  "flashcards.review",
  "desk.update",
  "desk.subscribe",
  // Ask about a lasso selection. The device spends the desktop's AI and continues only threads it started.
  "chat.send",
  "chat.cancel",
  "study.record",
]);

const MAX_JSON_BODY_BYTES = 16 * 1024;
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);
const TLS_PAIRING_MARKER = "https\n";
const TLS_PAIRING_LISTEN_ERROR =
  "Secure pairing is off. The configured network address or port is not available.";

const HTTP_STATUS_BY_CODE: Record<RpcErrorCode, number> = {
  Invalid: 400,
  Unauthorized: 401,
  NotFound: 404,
  Conflict: 409,
  Unavailable: 503,
  Internal: 500,
};

function presentedTokenOf(req: IncomingMessage, url: URL): string {
  const auth = req.headers.authorization;
  if (auth?.startsWith("Bearer ")) return auth.slice(7).trim();
  return url.searchParams.get("token") ?? "";
}

async function readSmallJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = chunk as Buffer;
    total += buf.byteLength;
    if (total > MAX_JSON_BODY_BYTES) throw new HayzenRpcError("Invalid", "Request body too large.");
    chunks.push(buf);
  }
  if (total === 0) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HayzenRpcError("Invalid", "Request body must be JSON.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new HayzenRpcError("Invalid", "Request body must be a JSON object.");
  }
  return parsed as Record<string, unknown>;
}

export interface RpcServerDeps {
  readonly analytics?: import("../analytics.js").Analytics;
  readonly version: string;
  readonly dataDir?: string | undefined;
  readonly store: SemesterStore;
  readonly secrets: SecretStore;
  readonly brightspace: BrightspaceService;
  /** Google Classroom (official API). Optional so tests and older embedders keep working. */
  readonly classroom?: ClassroomService | undefined;
  readonly bridge: BrightspaceBridge | null;
  readonly ai: AiService;
  readonly port?: number | undefined;
  readonly token?: string | undefined;
  readonly allowedOrigins?: ReadonlyArray<string> | undefined;
  /**
   * Interface to bind for the primary RPC server. Defaults to loopback (`127.0.0.1`).
   * Desktop keeps the primary server on loopback and opts into a dedicated LAN listener via `lanEnabled`.
   */
  readonly host?: string | undefined;
  /** Start the companion-only LAN listener (`0.0.0.0`) on startup. */
  readonly lanEnabled?: boolean | undefined;
  /** Preferred port for the LAN listener (defaults to 47821, falls back to ephemeral if busy). */
  readonly lanPort?: number | undefined;
  /** Advanced, explicitly configured direct TLS for the companion-only listener. */
  readonly companionTls?: CompanionTlsConfig | undefined;
  readonly pairing?: PairingService | undefined;
  /** Built `apps/web` output holding `ipad.html`; served at `/ipad/` for paired tablets. */
  readonly companionAppDir?: string | undefined;
  /** Present only when the desktop attached a notifier. */
  readonly notifications?: NotificationScheduler | undefined;
}

export interface StartedRpcServer {
  readonly port: number;
  readonly wsUrl: string;
  readonly httpUrl: string;
  readonly token: string;
  readonly pairing: PairingService;
  readonly getLanPort: () => number | null;
  readonly isLanEnabled: () => boolean;
  readonly close: () => Promise<void>;
}

const DEFAULT_ALLOWED_ORIGINS = ["app://hayzen", "http://localhost:5173", "http://127.0.0.1:5173"];

const MCP_TOKEN_KEY = "hayzen:mcp_token";

export async function startRpcServer(deps: RpcServerDeps): Promise<StartedRpcServer> {
  const token = deps.token ?? randomBytes(32).toString("hex");
  const allowedOrigins = new Set(deps.allowedOrigins ?? DEFAULT_ALLOWED_ORIGINS);

  const getOrCreateMcpToken = async (): Promise<string> => {
    const existing = await deps.secrets.get(MCP_TOKEN_KEY);
    if (existing) return existing;
    const fresh = `hzn_mcp_${randomBytes(24).toString("hex")}`;
    await deps.secrets.set(MCP_TOKEN_KEY, fresh);
    return fresh;
  };

  const pairing = deps.pairing ?? createPairingService({ dataDir: deps.dataDir });
  const listenHost = deps.host ?? "127.0.0.1";
  const lanMarker = deps.dataDir ? join(deps.dataDir, LAN_MARKER_FILE) : null;
  let tlsRequired = deps.companionTls !== undefined;
  if (!tlsRequired && lanMarker) {
    try {
      // Existing compatibility opt-ins use an empty file. Unknown content fails closed.
      tlsRequired = readFileSync(lanMarker, "utf8").length !== 0;
    } catch (err) {
      // A missing marker is normal; an unreadable marker must not activate plaintext.
      tlsRequired = (err as NodeJS.ErrnoException).code !== "ENOENT";
    }
  }
  if (tlsRequired && !LOOPBACK_HOSTS.has(listenHost)) {
    throw new HayzenRpcError(
      "Conflict",
      "Secure pairing requires the primary server to stay loopback-only.",
    );
  }
  /** Open sockets per paired device so revocation or disabling LAN disconnects them immediately. */
  const deviceSockets = new Map<string, Set<WebSocket>>();
  /** Sockets whose device was revoked, rotated or cut off: no further frames are dispatched while the close handshake runs. */
  const droppedSockets = new WeakSet<WebSocket>();
  const dropSocket = (ws: WebSocket, code: number, reason: string) => {
    droppedSockets.add(ws);
    ws.close(code, reason);
    setTimeout(() => ws.terminate(), 1_000).unref();
  };
  /** Conversations each paired device started; it may continue or stop those and no others. */
  const deviceThreads = new Map<string, Set<string>>();
  const socketPrincipals = new WeakMap<WebSocket, Principal>();

  type ListenerSurface = "loopback" | "lan";

  let boundPort = 0;
  let lanServer: Server | HttpsServer | null = null;
  let tlsTarget: Omit<LanTarget, "url"> | null = null;
  let lanTransportError: string | null = null;
  let lanBoundPort = 0;
  let lanTransition: Promise<void> = Promise.resolve();

  const lanActive = (): boolean => !LOOPBACK_HOSTS.has(listenHost) || lanServer !== null;
  const activeLanPort = (): number =>
    lanServer ? lanBoundPort : !LOOPBACK_HOSTS.has(listenHost) ? boundPort : 0;

  const authenticateFor = (surface: ListenerSurface, presented: string): Principal | null => {
    if (!presented) return null;
    // The desktop launch token is strictly loopback-only; LAN clients must authenticate with a paired device token.
    if (surface === "loopback" && safeEquals(presented, token)) return { kind: "desktop" };
    const device = pairing.verifyDeviceToken(presented);
    return device ? { kind: "device", device } : null;
  };

  interface LanTarget {
    readonly address: string;
    readonly label: string;
    readonly kind: LanAddressKind;
    readonly url: string;
  }

  let cachedLanAddrs: { at: number; list: ReturnType<typeof listRankedLanAddresses> } | null = null;
  const getLanAddresses = () => {
    const now = Date.now();
    if (cachedLanAddrs && now - cachedLanAddrs.at < 5_000) return cachedLanAddrs.list;
    const list = listRankedLanAddresses();
    cachedLanAddrs = { at: now, list };
    return list;
  };

  const secureLanUrl = () =>
    tlsTarget && lanBoundPort ? new URL(`https://${tlsTarget.address}:${lanBoundPort}`) : null;

  const matchesSecureAuthority = (req: IncomingMessage): boolean => {
    const lan = secureLanUrl();
    return lan !== null && req.headers.host?.toLowerCase() === lan.host;
  };

  const rankedLanTargets = (): LanTarget[] => {
    if (!lanActive()) return [];
    const port = activeLanPort();
    if (!port) return [];
    if (tlsRequired) {
      const url = secureLanUrl();
      return tlsTarget && url ? [{ ...tlsTarget, url: url.origin }] : [];
    }
    if (lanServer || listenHost === "0.0.0.0" || listenHost === "::") {
      return getLanAddresses().map((entry) => ({
        ...entry,
        url: `http://${entry.address}:${port}`,
      }));
    }
    const hostFmt = listenHost.includes(":") ? `[${listenHost}]` : listenHost;
    return [{ address: listenHost, label: "LAN", kind: "other", url: `http://${hostFmt}:${port}` }];
  };

  type CachedBlobMeta = {
    readonly blobPath: string;
    readonly mimeType: string;
    readonly size: number;
  };
  const blobMetaCache = new Map<string, CachedBlobMeta>();
  const wireSemesterCache: { key: string; value: unknown } = { key: "", value: null };
  let cacheEpoch = 0;
  const unsubCache = deps.store.subscribe(() => {
    cacheEpoch += 1;
    blobMetaCache.clear();
    wireSemesterCache.key = "";
    wireSemesterCache.value = null;
  });

  const lanUrls = (): string[] => rankedLanTargets().map((t) => t.url);

  const sendJson = (req: IncomingMessage, res: ServerResponse, status: number, body: unknown) => {
    const headers: OutgoingHttpHeaders = {
      "content-type": "application/json",
      "cache-control": "no-store",
      ...corsHeadersFor(req),
    };
    res.writeHead(status, headers);
    res.end(JSON.stringify(body));
  };

  const isOwnServerOrigin = (origin: string, req: IncomingMessage): boolean => {
    if (!boundPort) return false;
    const host = req.headers.host;
    if (!host) return false;
    if (origin !== `http://${host}` && origin !== `https://${host}`) return false;
    if (host === `127.0.0.1:${boundPort}` || host === `localhost:${boundPort}`) return true;
    if (
      lanBoundPort &&
      (host === `127.0.0.1:${lanBoundPort}` || host === `localhost:${lanBoundPort}`)
    ) {
      return true;
    }
    return lanUrls().some((u) => u === `http://${host}`);
  };

  const isTrustedBrowserOrigin = (origin: string, req: IncomingMessage): boolean => {
    if (req.socket instanceof TLSSocket) {
      const lan = secureLanUrl();
      return matchesSecureAuthority(req) && origin === lan?.origin;
    }
    return allowedOrigins.has(origin) || isOwnServerOrigin(origin, req);
  };

  const corsHeadersFor = (req: IncomingMessage): OutgoingHttpHeaders => {
    const origin = req.headers.origin;
    return origin && isTrustedBrowserOrigin(origin, req)
      ? { "access-control-allow-origin": origin, vary: "Origin" }
      : {};
  };

  const listenOn = (srv: Server | HttpsServer, port: number, host: string): Promise<number> =>
    new Promise<number>((resolve, reject) => {
      const onError = (err: Error) => {
        srv.off("listening", onListening);
        reject(err);
      };
      const onListening = () => {
        srv.off("error", onError);
        const addr = srv.address();
        resolve(typeof addr === "object" && addr ? addr.port : 0);
      };
      srv.once("error", onError);
      srv.once("listening", onListening);
      srv.listen(port, host);
    });

  const startLanListener = async (): Promise<void> => {
    if (lanServer || !LOOPBACK_HOSTS.has(listenHost)) return;
    const preferred = deps.lanPort ?? DEFAULT_LAN_PORT;
    if (tlsRequired) {
      try {
        if (!deps.companionTls) throw new Error(COMPANION_TLS_SETUP_ERROR);
        const tls = loadCompanionTls(deps.companionTls);
        const srv = createHttpsServer(tls.options, (req, res) => {
          if (!matchesSecureAuthority(req)) {
            res.writeHead(421).end();
            return;
          }
          handleHttpRequest(req, res, "lan");
        });
        srv.on("upgrade", (req, socket, head) => {
          if (!matchesSecureAuthority(req)) {
            socket.destroy();
            return;
          }
          handleUpgrade(req, socket, head, "lan");
        });
        try {
          lanBoundPort = await listenOn(srv, preferred, tls.bindAddress);
        } catch {
          throw new Error(TLS_PAIRING_LISTEN_ERROR);
        }
        tlsTarget = { address: tls.hostname, label: "Secure Wi-Fi", kind: "other" };
        lanServer = srv;
        lanTransportError = null;
      } catch (err) {
        lanTransportError =
          err instanceof Error && err.message === TLS_PAIRING_LISTEN_ERROR
            ? TLS_PAIRING_LISTEN_ERROR
            : COMPANION_TLS_SETUP_ERROR;
        throw new HayzenRpcError("Unavailable", lanTransportError);
      }
      return;
    }
    const srv = createHttpServer((req, res) => handleHttpRequest(req, res, "lan"));
    srv.on("upgrade", (req, socket, head) => handleUpgrade(req, socket, head, "lan"));
    try {
      lanBoundPort = await listenOn(srv, preferred, "0.0.0.0");
      lanServer = srv;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (deps.lanPort === undefined && (code === "EADDRINUSE" || code === "EACCES")) {
        lanBoundPort = await listenOn(srv, 0, "0.0.0.0");
        lanServer = srv;
        return;
      }
      throw err;
    }
  };

  const stopLanListener = async (closeDeviceSockets = true): Promise<void> => {
    if (closeDeviceSockets) {
      for (const sockets of deviceSockets.values()) {
        for (const ws of sockets) dropSocket(ws, 1001, "Wi-Fi pairing disabled");
      }
      deviceSockets.clear();
    }
    const srv = lanServer;
    lanServer = null;
    lanBoundPort = 0;
    tlsTarget = null;
    if (!srv) return;
    srv.closeAllConnections?.();
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  };

  const saveLanMarker = (value: string): void => {
    if (!lanMarker || !deps.dataDir) return;
    mkdirSync(deps.dataDir, { recursive: true });
    const temp = `${lanMarker}.${randomBytes(8).toString("hex")}.tmp`;
    try {
      writeFileSync(temp, value, { encoding: "utf8", mode: 0o600, flag: "wx" });
      renameSync(temp, lanMarker);
    } finally {
      rmSync(temp, { force: true });
    }
  };

  const enableLan = async (): Promise<void> => {
    if (tlsRequired) {
      try {
        // Record HTTPS-only intent before binding, including a failed configuration attempt.
        saveLanMarker(TLS_PAIRING_MARKER);
      } catch {
        lanTransportError =
          "Secure pairing is off. Hayzen could not save its local pairing preference.";
        throw new HayzenRpcError("Unavailable", lanTransportError);
      }
    }
    await startLanListener();
    if (!tlsRequired) saveLanMarker("");
  };

  const setLanEnabled = (enabled: boolean): Promise<void> => {
    const next = lanTransition.then(async () => {
      if (enabled) {
        await enableLan();
      } else {
        if (!LOOPBACK_HOSTS.has(listenHost)) {
          throw new HayzenRpcError(
            "Conflict",
            "Server was started with an explicit non-loopback host.",
          );
        }
        await stopLanListener(true);
        if (lanMarker) rmSync(lanMarker, { force: true });
        tlsRequired = deps.companionTls !== undefined;
        lanTransportError = null;
      }
    });
    lanTransition = next.catch(() => undefined);
    return next;
  };

  const lanStatusPayload = () => {
    const targets = rankedLanTargets();
    return {
      lanEnabled: lanActive(),
      lanTransport: tlsRequired ? "https" : "http",
      lanTransportError,
      lanPort: activeLanPort() || null,
      lanUrls: targets.map((t) => t.url),
      lanTargets: targets,
    };
  };

  /** Pairing and device management routes. Returns false when the path isn't ours. */
  const handlePairingRoutes = (
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
    surface: ListenerSurface,
  ): boolean => {
    const path = url.pathname;
    const isDeviceItem = path.startsWith("/devices/");
    if (
      ![
        "/pair/grant",
        "/pair/redeem",
        "/pair/install",
        "/pair/status",
        "/pair/lan",
        "/devices",
      ].includes(path) &&
      !isDeviceItem
    ) {
      return false;
    }

    // Desktop-only administration routes are never exposed on the LAN listener.
    if (
      surface === "lan" &&
      (path === "/pair/grant" ||
        path === "/pair/status" ||
        path === "/pair/lan" ||
        path === "/devices" ||
        isDeviceItem)
    ) {
      sendJson(req, res, 403, { error: "Desktop only" });
      return true;
    }

    // Browsers from unknown origins never reach these routes (CSRF / DNS-rebinding defense in depth).
    const origin = req.headers.origin;
    if (origin && !isTrustedBrowserOrigin(origin, req)) {
      sendJson(req, res, 403, { error: "Forbidden origin" });
      return true;
    }
    if (req.method === "OPTIONS") {
      res.writeHead(204, {
        ...corsHeadersFor(req),
        "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
        "access-control-allow-headers": "authorization, content-type",
        "access-control-max-age": "600",
      });
      res.end();
      return true;
    }

    const route = `${req.method ?? "GET"} ${isDeviceItem ? "/devices/:id" : path}`;
    const principal =
      route === "POST /pair/redeem" ? null : authenticateFor(surface, presentedTokenOf(req, url));
    const requireDesktop = () => {
      if (principal?.kind !== "desktop") throw new HayzenRpcError("Unauthorized", "Unauthorized");
    };

    const run = async (): Promise<unknown> => {
      switch (route) {
        case "GET /pair/status":
          requireDesktop();
          return lanStatusPayload();
        case "POST /pair/lan": {
          requireDesktop();
          const body = await readSmallJsonBody(req);
          if (typeof body.enabled !== "boolean") {
            throw new HayzenRpcError("Invalid", "enabled must be a boolean.");
          }
          await setLanEnabled(body.enabled);
          return lanStatusPayload();
        }
        case "POST /pair/grant": {
          requireDesktop();
          if (tlsRequired && !tlsTarget) {
            throw new HayzenRpcError(
              "Unavailable",
              lanTransportError ?? "Turn on secure pairing in Settings first.",
            );
          }
          const grant = pairing.createPairingGrant();
          const targets = rankedLanTargets();
          const urls = targets.map((t) => t.url);
          const qr = new URLSearchParams({ v: "1", code: grant.code });
          for (const u of urls) qr.append("url", u);
          return {
            code: grant.code,
            expiresAt: grant.expiresAt,
            lanEnabled: lanActive(),
            lanPort: activeLanPort() || null,
            lanUrls: urls,
            ipadUrls: urls.map((u) => `${u}/ipad?code=${encodeURIComponent(grant.code)}`),
            lanTargets: targets.map((t) => ({
              ...t,
              ipadUrl: `${t.url}/ipad?code=${encodeURIComponent(grant.code)}`,
            })),
            qrPayload: `hayzen://pair?${qr.toString()}`,
          };
        }
        case "POST /pair/install": {
          if (principal?.kind !== "device")
            throw new HayzenRpcError(
              "Unauthorized",
              "Only a paired device can ask for an install link.",
            );
          const ticket = pairing.createInstallTicket(principal.device.deviceId);
          return { ticket: ticket.code, expiresAt: ticket.expiresAt };
        }
        case "POST /pair/redeem": {
          const body = await readSmallJsonBody(req);
          if (typeof body.installTicket === "string") {
            const redeemed = pairing.redeemInstallTicket(body.installTicket);
            // The Safari copy's token just stopped working; drop its sockets with it.
            for (const ws of deviceSockets.get(redeemed.deviceId) ?? [])
              dropSocket(ws, 4401, "Moved to the Home Screen app");
            deviceSockets.delete(redeemed.deviceId);
            return { ...redeemed, wsPath: "/rpc", filesPath: "/files" };
          }
          const code = typeof body.code === "string" ? body.code : "";
          const deviceName = typeof body.deviceName === "string" ? body.deviceName : "";
          const platform = typeof body.platform === "string" ? body.platform : "other";
          const redeemed = pairing.redeemPairingGrant(code, deviceName, platform);
          return { ...redeemed, wsPath: "/rpc", filesPath: "/files" };
        }
        case "GET /devices":
          requireDesktop();
          return { devices: pairing.listDevices() };
        case "DELETE /devices/:id": {
          requireDesktop();
          let deviceId: string;
          try {
            deviceId = decodeURIComponent(path.slice("/devices/".length));
          } catch {
            throw new HayzenRpcError("Invalid", "Malformed device id.");
          }
          const revoked = pairing.revokeDevice(deviceId);
          if (!revoked) throw new HayzenRpcError("NotFound", `Device ${deviceId} not found.`);
          for (const ws of deviceSockets.get(deviceId) ?? [])
            dropSocket(ws, 4401, "Device revoked");
          deviceSockets.delete(deviceId);
          deviceThreads.delete(deviceId);
          return { revoked: true };
        }
        default:
          throw new HayzenRpcError("NotFound", "Not found");
      }
    };

    void run().then(
      (result) => sendJson(req, res, 200, result),
      (err: unknown) => {
        if (res.headersSent) return;
        const code: RpcErrorCode = err instanceof HayzenRpcError ? err.code : "Internal";
        const message = err instanceof Error ? err.message : "Internal error";
        sendJson(req, res, HTTP_STATUS_BY_CODE[code], { error: message, code });
      },
    );
    return true;
  };

  const handleHttpRequest = (
    req: IncomingMessage,
    res: ServerResponse,
    surface: ListenerSurface,
  ) => {
    let url: URL;
    try {
      url = new URL(req.url ?? "/", "http://127.0.0.1");
    } catch {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Malformed request URL" }));
      return;
    }
    if (handlePairingRoutes(req, res, url, surface)) return;
    if (handleCompanionApp(req, res, url, deps.companionAppDir)) return;
    if (url.pathname === "/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, protocolVersion: PROTOCOL_VERSION }));
      return;
    }
    if (url.pathname === "/mcp") {
      if (surface === "lan") {
        res.writeHead(403, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "MCP is loopback only" }));
        return;
      }
      const origin = req.headers.origin;
      if (origin && !isTrustedBrowserOrigin(origin, req)) {
        res.writeHead(403, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "Forbidden origin" }));
        return;
      }
      void handleMcpHttpRequest(req, res, {
        store: deps.store,
        getToken: getOrCreateMcpToken,
      }).catch((err) => {
        if (!res.headersSent) {
          res.writeHead(500, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: err instanceof Error ? err.message : "MCP error" }));
        }
      });
      return;
    }
    if (url.pathname.startsWith("/files/") && (req.method === "GET" || req.method === "HEAD")) {
      const origin = req.headers.origin;
      const trustedOrigin = origin ? isTrustedBrowserOrigin(origin, req) : false;
      if (origin && !trustedOrigin) {
        res.writeHead(403, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "Forbidden origin" }));
        return;
      }
      const filePrincipal = authenticateFor(surface, presentedTokenOf(req, url));
      if (!filePrincipal) {
        res.writeHead(401, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "Unauthorized" }));
        return;
      }
      const sha256 = url.pathname.slice("/files/".length).trim();
      const corsOrigin = trustedOrigin ? origin : undefined;
      const cacheKey = filePrincipal.kind + ":" + sha256;
      const cached = blobMetaCache.get(cacheKey);
      if (cached) {
        serveBlobHttpRange(req, res, cached.blobPath, cached.mimeType, corsOrigin, cached.size);
        return;
      }
      const blobPath = deps.dataDir ? resolveBlobPath(deps.dataDir, sha256) : null;
      if (!blobPath) {
        res.writeHead(404);
        res.end();
        return;
      }
      const reqEpoch = cacheEpoch;
      void deps.store
        .getMaterialBySha256(sha256)
        .then(
          (mat) =>
            mat ??
            (filePrincipal.kind === "desktop" ? deps.store.archivedBlobReference(sha256) : null),
        )
        .then((mat) => {
          if (!mat) {
            res.writeHead(404);
            res.end();
            return;
          }
          let size: number | undefined;
          try {
            size = statSync(blobPath).size;
            if (reqEpoch === cacheEpoch) {
              if (blobMetaCache.size >= 128) blobMetaCache.clear();
              blobMetaCache.set(cacheKey, { blobPath, mimeType: mat.mimeType, size });
            }
          } catch {
            // Serve path will return 404 if file disappeared
          }
          serveBlobHttpRange(req, res, blobPath, mat.mimeType, corsOrigin, size);
        })
        .catch(() => {
          if (!res.headersSent) {
            res.writeHead(500);
            res.end();
          }
        });
      return;
    }
    res.writeHead(404);
    res.end();
  };

  const httpServer: Server = createHttpServer((req, res) =>
    handleHttpRequest(req, res, "loopback"),
  );

  const wss = new WebSocketServer({
    noServer: true,
    perMessageDeflate: false,
    maxPayload: 28 * 1024 * 1024,
  });

  // One cancellable background run (opt-in LMS refresh, then PDF prefetch) per server instance;
  // stopped on sign-in, disconnect, demo load, wipe, close, or a manual sync.
  let activePrefetch: { controller: AbortController; done: Promise<void> } | null = null;
  const cancelPrefetch = (): Promise<void> => {
    const cur = activePrefetch;
    if (!cur) return Promise.resolve();
    cur.controller.abort();
    return cur.done;
  };
  const schedulePrefetch = (requested: UniversityId | undefined, refresh = false): void => {
    const { store, bridge, dataDir, brightspace } = deps;
    if (!dataDir && !refresh) return;
    const prev = cancelPrefetch();
    const controller = new AbortController();
    const run: { controller: AbortController; done: Promise<void> } = {
      controller,
      done: Promise.resolve(),
    };
    run.done = (async () => {
      await prev;
      if (controller.signal.aborted) return;
      try {
        const universityId = requested ?? (await store.getSettings()).universityId;
        if (controller.signal.aborted) return;
        if (refresh) {
          const sync = () => brightspace.syncNow(universityId, controller.signal);
          await (brightspace.runExclusiveOperation?.(sync) ?? sync());
        }
        if (dataDir && isBrightspaceLms(getUniversity(universityId))) {
          await prefetchBrightspacePdfs(dataDir, store, bridge, universityId, controller.signal);
        }
      } catch {
        // Prefetch is a bonus; any file can still be downloaded on open.
      } finally {
        if (activePrefetch === run) activePrefetch = null;
      }
    })();
    activePrefetch = run;
  };

  const isOriginAllowed = (req: IncomingMessage): boolean => {
    const origin = req.headers.origin;
    if (!origin) return true; // Non-browser local clients (e.g. unit tests) that already hold the launch token
    return isTrustedBrowserOrigin(origin, req);
  };

  const handleUpgrade = (
    req: IncomingMessage,
    socket: Parameters<Server["emit"]>[2],
    head: Buffer,
    surface: ListenerSurface,
  ) => {
    const sock = socket as import("node:stream").Duplex;
    let url: URL;
    try {
      url = new URL(req.url ?? "/", "http://127.0.0.1");
    } catch {
      sock.write("HTTP/1.1 400 Bad Request\r\n\r\n");
      sock.destroy();
      return;
    }
    if (url.pathname !== "/rpc") {
      sock.write("HTTP/1.1 404 Not Found\r\n\r\n");
      sock.destroy();
      return;
    }
    if (!isOriginAllowed(req)) {
      sock.write("HTTP/1.1 403 Forbidden\r\n\r\n");
      sock.destroy();
      return;
    }
    const principal = authenticateFor(surface, presentedTokenOf(req, url));
    if (!principal) {
      sock.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
      sock.destroy();
      return;
    }
    wss.handleUpgrade(req, sock, head, (ws) => {
      // A malformed frame (unmasked, oversized, bad UTF-8) emits "error"; unhandled, it would crash the process.
      ws.on("error", () => ws.terminate());
      socketPrincipals.set(ws, principal);
      if (principal.kind === "device") {
        const set = deviceSockets.get(principal.device.deviceId) ?? new Set<WebSocket>();
        set.add(ws);
        deviceSockets.set(principal.device.deviceId, set);
        ws.once("close", () => {
          set.delete(ws);
          if (set.size === 0 && deviceSockets.get(principal.device.deviceId) === set) {
            deviceSockets.delete(principal.device.deviceId);
          }
        });
      }
      wss.emit("connection", ws, req);
    });
  };

  httpServer.on("upgrade", (req, socket, head) => handleUpgrade(req, socket, head, "loopback"));

  const sendFrame = (ws: WebSocket, frame: RpcServerFrame) => {
    if (ws.readyState === ws.OPEN) {
      ws.send(JSON.stringify(frame));
    }
  };

  wss.on("connection", (ws) => {
    const activeStreams = new Map<string, () => void>();
    const principal: Principal = socketPrincipals.get(ws) ?? { kind: "desktop" };

    ws.on("close", () => {
      for (const cancel of activeStreams.values()) cancel();
      activeStreams.clear();
    });

    ws.on("message", async (raw) => {
      if (droppedSockets.has(ws)) return;
      let json: unknown;
      try {
        json = JSON.parse(String(raw));
      } catch {
        return;
      }
      const parsedFrame = RpcClientFrameSchema.safeParse(json);
      if (!parsedFrame.success) return;

      const frame = parsedFrame.data;
      if (frame.type === "cancel") {
        const cancel = activeStreams.get(frame.id);
        if (cancel) {
          activeStreams.delete(frame.id);
          cancel();
        }
        return;
      }

      const methodName = frame.method as RpcMethodName;
      // Own keys only: "toString" or "__proto__" would otherwise resolve to Object.prototype members.
      const def = Object.hasOwn(RPC_METHODS, methodName) ? RPC_METHODS[methodName] : undefined;
      if (!def) {
        sendFrame(ws, {
          type: "response",
          id: frame.id,
          ok: false,
          error: { code: "NotFound", message: `Unknown RPC method: ${frame.method}` },
        });
        return;
      }

      if (principal.kind === "device" && !PAIRED_DEVICE_RPC_METHODS.has(methodName)) {
        sendFrame(ws, {
          type: "response",
          id: frame.id,
          ok: false,
          error: {
            code: "Unauthorized",
            message: `${methodName} is only available on the Hayzen desktop app.`,
          },
        });
        return;
      }

      const parsedInput = def.input.safeParse(frame.params ?? {});
      if (!parsedInput.success) {
        sendFrame(ws, {
          type: "response",
          id: frame.id,
          ok: false,
          error: {
            code: "Invalid",
            message: `Invalid params for ${methodName}`,
            details: parsedInput.error.issues,
          },
        });
        return;
      }

      const input = parsedInput.data as Record<string, unknown>;
      if (
        principal.kind === "device" &&
        (methodName === "annotations.upsert" || methodName === "annotations.delete")
      ) {
        // Attribute every annotation op to the verified device, never a client-claimed id.
        input.deviceId = principal.device.deviceId;
        if (methodName === "annotations.upsert") {
          // Paired devices can only author student annotations, never spoof the AI layer.
          input.layer = "student";
          if (input.kind === "ai_note") input.kind = "note";
        }
      }
      if (
        principal.kind === "device" &&
        (methodName === "chat.send" ||
          methodName === "chat.cancel" ||
          methodName === "study.record")
      ) {
        const own = deviceThreads.get(principal.device.deviceId);
        if (input.threadId !== undefined && !own?.has(String(input.threadId))) {
          sendFrame(ws, {
            type: "response",
            id: frame.id,
            ok: false,
            error: {
              code: "Unauthorized",
              message: "A paired device can only continue conversations it started.",
            },
          });
          return;
        }
        // Editing history and choosing a provider stay on the desktop.
        delete input.replaceFromMessageId;
        delete input.providerId;
        delete input.model;
      }
      // Reuse `brightspace.connect` for per-platform sign-in without changing RPC_METHODS contracts:
      // if the caller supplies `platform: "brightspace" | "banner_sis" | "uachieve_audit"`, validate and forward it.
      if (
        methodName === "brightspace.connect" &&
        frame.params &&
        typeof frame.params === "object" &&
        "platform" in frame.params &&
        (frame.params as Record<string, unknown>).platform !== undefined
      ) {
        const parsedPlatform = ConnectionProviderSchema.safeParse(
          (frame.params as Record<string, unknown>).platform,
        );
        if (!parsedPlatform.success) {
          sendFrame(ws, {
            type: "response",
            id: frame.id,
            ok: false,
            error: {
              code: "Invalid",
              message: `Invalid platform for ${methodName}`,
              details: parsedPlatform.error.issues,
            },
          });
          return;
        }
        input.platform = parsedPlatform.data;
      }

      // ── Streaming Methods ──────────────────────────────────────────────────
      if (def.kind === "stream") {
        // Cancel any prior stream sharing this frame.id to prevent leaked subscriptions.
        const priorCancel = activeStreams.get(frame.id);
        if (priorCancel) {
          activeStreams.delete(frame.id);
          priorCancel();
        }

        if (methodName === "semester.subscribe") {
          const unsub = deps.store.subscribe((event) => {
            sendFrame(ws, { type: "event", id: frame.id, event });
          });
          activeStreams.set(frame.id, () => {
            unsub();
            sendFrame(ws, { type: "stream-end", id: frame.id });
          });
          sendFrame(ws, { type: "response", id: frame.id, ok: true, result: { subscribed: true } });
          return;
        }

        if (methodName === "desk.subscribe") {
          // Every other screen's view: a device never hears its own moves echoed back.
          const self = principal.kind === "device" ? principal.device.deviceId : "desktop";
          const send = (view: DeskView) => {
            if (view.deviceId !== self) sendFrame(ws, { type: "event", id: frame.id, event: view });
          };
          const unsub = pairing.subscribeDeskViews(send);
          activeStreams.set(frame.id, () => {
            unsub();
            sendFrame(ws, { type: "stream-end", id: frame.id });
          });
          sendFrame(ws, { type: "response", id: frame.id, ok: true, result: { subscribed: true } });
          for (const view of pairing.getDeskViews()) send(view);
          return;
        }

        if (methodName === "sync.progress") {
          const unsub = deps.brightspace.subscribeProgress((event) => {
            sendFrame(ws, { type: "event", id: frame.id, event });
          });
          activeStreams.set(frame.id, () => {
            unsub();
            sendFrame(ws, { type: "stream-end", id: frame.id });
          });
          sendFrame(ws, { type: "response", id: frame.id, ok: true, result: { subscribed: true } });
          return;
        }

        if (methodName === "annotations.subscribe") {
          const matFilter = input.materialId as string | undefined;
          const sinceSeq = typeof input.sinceSeq === "number" ? input.sinceSeq : undefined;
          let cancelled = false;
          let catchingUp = sinceSeq !== undefined;
          const buffered: AnnotationOp[] = [];
          let lastSentSeq = sinceSeq ?? -1;

          const emitOp = (op: AnnotationOp) => {
            if (cancelled || op.seq <= lastSentSeq) return;
            lastSentSeq = op.seq;
            sendFrame(ws, { type: "event", id: frame.id, event: op });
          };

          const unsub = deps.store.subscribeAnnotations((op) => {
            if (cancelled) return;
            if (matFilter && op.materialId !== matFilter) return;
            if (catchingUp) {
              buffered.push(op);
              return;
            }
            emitOp(op);
          });
          const cancel = () => {
            if (cancelled) return;
            cancelled = true;
            unsub();
            sendFrame(ws, { type: "stream-end", id: frame.id });
          };
          activeStreams.set(frame.id, cancel);
          sendFrame(ws, { type: "response", id: frame.id, ok: true, result: { subscribed: true } });
          if (sinceSeq !== undefined) {
            try {
              const catchup = await deps.store.listAnnotationOps(sinceSeq, matFilter as never);
              if (!cancelled) {
                for (const op of catchup) emitOp(op);
                buffered.sort((a, b) => a.seq - b.seq);
                for (const op of buffered) emitOp(op);
                buffered.length = 0;
                catchingUp = false;
              }
            } catch {
              if (activeStreams.get(frame.id) === cancel) {
                activeStreams.delete(frame.id);
              }
              cancel();
            }
          }
          return;
        }

        if (methodName === "chat.send") {
          const ac = new AbortController();
          const cancel = () => ac.abort();
          activeStreams.set(frame.id, cancel);
          sendFrame(ws, { type: "response", id: frame.id, ok: true, result: { started: true } });
          try {
            const stream = deps.ai.streamChat(input as never, ac.signal, {
              browser: principal.kind === "desktop",
            });
            for await (const event of stream) {
              if (ac.signal.aborted) break;
              if (principal.kind === "device" && !event.threadId.startsWith("thr_unsaved_")) {
                const own = deviceThreads.get(principal.device.deviceId) ?? new Set<string>();
                own.add(event.threadId);
                deviceThreads.set(principal.device.deviceId, own);
              }
              sendFrame(ws, { type: "event", id: frame.id, event });
            }
          } catch (err) {
            sendFrame(ws, {
              type: "event",
              id: frame.id,
              event: {
                type: "error",
                threadId: String(input.threadId ?? "unknown"),
                code: err instanceof HayzenRpcError ? err.code : "Internal",
                message: err instanceof Error ? err.message : "Chat failed.",
              },
            });
          } finally {
            if (activeStreams.get(frame.id) === cancel) {
              activeStreams.delete(frame.id);
            }
            sendFrame(ws, { type: "stream-end", id: frame.id });
          }
          return;
        }
      }

      if (principal.kind === "device") deps.analytics?.paired();

      if (methodName === "desk.update") {
        // Identity comes from the verified token, never from the request.
        const view = pairing.updateDeskView({
          deviceId: principal.kind === "device" ? principal.device.deviceId : "desktop",
          deviceName: principal.kind === "device" ? principal.device.deviceName : "Desktop",
          panes: input.panes,
        });
        sendFrame(ws, { type: "response", id: frame.id, ok: true, result: view });
        return;
      }

      // ── Unary Methods (thin dispatch over service methods) ────────────────
      try {
        const started = performance.now();
        const result = await dispatchUnary(methodName, input, {
          deps,
          principal,
          boundPort,
          getOrCreateMcpToken,
          pairing,
          deviceSockets,
          dropSocket,
          cancelPrefetch,
          schedulePrefetch,
          wireSemesterCache,
        });
        if (
          deps.analytics?.enabled &&
          (methodName === "university.syncAll" || methodName === "brightspace.syncNow")
        ) {
          const outcome = result as {
            connection?: import("@hayzen/contracts").Connection;
            connections?: import("@hayzen/contracts").Connection[];
          };
          const links = outcome.connection ? [outcome.connection] : (outcome.connections ?? []);
          const id = input.universityId ?? links[0]?.universityId;
          deps.analytics.sync(
            id,
            links.filter((link) => link.universityId === id),
            performance.now() - started,
          );
        }
        sendFrame(ws, { type: "response", id: frame.id, ok: true, result });
      } catch (err) {
        deps.analytics?.error();
        if (err instanceof HayzenRpcError) {
          sendFrame(ws, { type: "response", id: frame.id, ok: false, error: err.toJSON() });
        } else {
          sendFrame(ws, {
            type: "response",
            id: frame.id,
            ok: false,
            error: {
              code: "Internal",
              message: err instanceof Error ? err.message : String(err),
            },
          });
        }
      }
    });
  });

  boundPort = await listenOn(httpServer, deps.port ?? 0, listenHost);
  if (deps.lanEnabled && LOOPBACK_HOSTS.has(listenHost)) {
    if (tlsRequired) {
      // Keep the desktop and Settings reachable if the configured TLS listener cannot start.
      await enableLan().catch(() => undefined);
    } else {
      await startLanListener();
    }
  }

  const backgroundSync = deps.bridge
    ? createBackgroundSync({
        store: deps.store,
        reconcile: () => deps.brightspace.reconcileSessionState(),
        refresh: () => {
          schedulePrefetch(undefined, true);
          return activePrefetch?.done ?? Promise.resolve();
        },
      })
    : undefined;

  const httpUrl = `http://127.0.0.1:${boundPort}`;
  const wsUrl = `ws://127.0.0.1:${boundPort}/rpc`;

  return {
    port: boundPort,
    httpUrl,
    wsUrl,
    token,
    pairing,
    getLanPort: () => activeLanPort() || null,
    isLanEnabled: lanActive,
    async close() {
      backgroundSync?.close();
      unsubCache();
      blobMetaCache.clear();
      await cancelPrefetch();
      await lanTransition;
      // Upgraded sockets keep http.Server.close() waiting, so end them before closing either listener.
      for (const client of wss.clients) client.terminate();
      await stopLanListener(false);
      httpServer.closeAllConnections?.();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    },
  };
}

async function dispatchUnary(
  method: RpcMethodName,
  input: Record<string, unknown>,
  ctx: {
    readonly deps: RpcServerDeps;
    readonly principal: Principal;
    readonly boundPort: number;
    readonly getOrCreateMcpToken: () => Promise<string>;
    readonly pairing: PairingService;
    readonly deviceSockets: Map<string, Set<WebSocket>>;
    readonly dropSocket: (ws: WebSocket, code: number, reason: string) => void;
    readonly cancelPrefetch: () => Promise<void>;
    readonly schedulePrefetch: (requested: UniversityId | undefined) => void;
    readonly wireSemesterCache: { key: string; value: unknown };
  },
): Promise<unknown> {
  const { store, secrets, brightspace, classroom, bridge, ai, version } = ctx.deps;
  const offlineBinding = async () => {
    if (ctx.principal.kind !== "device")
      throw new HayzenRpcError("Unauthorized", "Pin offline notebooks from a paired companion.");
    const workspace = await store.offlineWorkspaceGeneration();
    const binding = createHash("sha256")
      .update(JSON.stringify([workspace, ctx.principal.device.deviceId]))
      .digest("hex");
    return binding;
  };

  switch (method) {
    case "server.hello":
      return {
        version,
        protocolVersion: PROTOCOL_VERSION,
        origin: await store.getOrigin(),
        capabilities: {
          embeddedBrowser: bridge !== null,
          safeStorage: secrets.isEncrypted,
          mcp: true,
        },
      };

    case "terms.list":
      return store.listArchivedTerms();
    case "terms.study":
      return store.getArchivedStudy(input.termId as string);
    case "terms.page":
      return store.getArchivedPage(input as never);
    case "terms.read": {
      const sem = await store.getArchivedSemester(input.termId as string);
      return { ...sem, sources: sem.sources.map(({ fullText: _unused, ...rest }) => rest) };
    }
    case "semester.get": {
      const semester = await store.getSemester();
      ctx.deps.analytics?.campuses(semester.origin, semester.connections);
      const key = `${semester.origin}:${semester.revision}:${semester.universityId}`;
      if (ctx.wireSemesterCache.key === key && ctx.wireSemesterCache.value) {
        return ctx.wireSemesterCache.value;
      }
      // Strip multi-KB `fullText` from sources over the wire; `EvidencePanel` lazy-loads it via `source.get`.
      const slimSources = semester.sources.map((s) => {
        if (s.fullText === undefined) return s;
        const { fullText: _ft, ...rest } = s;
        return rest;
      });
      const wireSemester = { ...semester, sources: slimSources };
      ctx.wireSemesterCache.key = key;
      ctx.wireSemesterCache.value = wireSemester;
      return wireSemester;
    }

    case "course.update":
      return store.updateCourse(input as never);
    case "assessment.create":
      return store.createAssessment(input as never);
    case "assessment.update":
      return store.updateAssessment(input as never);
    case "assessment.delete":
      return { deleted: await store.deleteAssessment(input.id as never) };

    case "task.create":
      return store.createTask(input as never);
    case "task.toggle":
      return store.toggleTask(input.id as never, input.done as boolean | undefined);
    case "task.update":
      return store.updateTask(input as never);
    case "task.delete":
      return { deleted: await store.deleteTask(input.id as never) };

    case "change.approve":
      return store.approveChange(input.id as never);
    case "change.dismiss":
      return store.dismissChange(input.id as never);
    case "change.undo":
      return store.undoChange(input.id as never);

    case "source.get": {
      const src = await store.getSource(input.id as never);
      if (!src) throw new HayzenRpcError("NotFound", `Source ${String(input.id)} not found.`);
      return src;
    }

    case "university.list":
      return listUniversitySummaries();
    case "university.syncAll": {
      // Classroom isn't behind the school's SSO, so it syncs even when the school LMS fails; the
      // school's error still surfaces afterwards so the student sees it.
      await ctx.cancelPrefetch();
      const classroomLinked = classroom ? await classroom.isLinked().catch(() => false) : false;
      let schoolResult: Awaited<ReturnType<typeof syncUniversityAll>> | null = null;
      let schoolError: unknown = null;
      // A Classroom-only student who never signed in to the school LMS shouldn't get a
      // "sign in to Brightspace" error on every sync.
      const bsConn = (await store.getSemester()).connections.find(
        (c) => c.provider === "brightspace",
      );
      const skipSchool = classroomLinked && (!bsConn || bsConn.state === "disconnected");
      if (!skipSchool)
        try {
          schoolResult = await syncUniversityAll({
            store,
            bridge,
            brightspace,
            universityId: input.universityId as never,
            onProgress: brightspace.emitProgress,
          });
        } catch (err) {
          schoolError = err;
        }
      let classroomCourses = 0;
      let classroomChanges = 0;
      if (classroom && classroomLinked) {
        try {
          const gc = await classroom.syncNow();
          classroomCourses = gc.coursesSynced;
          classroomChanges = gc.changesProposed;
        } catch (err) {
          // Only the school's error is rethrown; Classroom's own row already records its failure.
          if (!schoolError && !schoolResult) schoolError = err;
        }
      }
      if (schoolResult) ctx.schedulePrefetch(input.universityId as UniversityId | undefined);
      if (schoolError) throw schoolError;
      const sem = await store.getSemester();
      return {
        connections: sem.connections,
        coursesSynced: (schoolResult?.coursesSynced ?? 0) + classroomCourses,
        meetingsSynced: schoolResult?.meetingsSynced ?? 0,
        examsSynced: schoolResult?.examsSynced ?? 0,
        transcriptCoursesSynced: schoolResult?.transcriptCoursesSynced ?? 0,
        changesProposed: (schoolResult?.changesProposed ?? 0) + classroomChanges,
      };
    }

    case "brightspace.status":
      return brightspace.status();
    case "brightspace.connect":
      await ctx.cancelPrefetch();
      return brightspace.connect(
        input.universityId as never,
        input.platform as ConnectionProvider | undefined,
      );
    case "brightspace.syncNow": {
      await ctx.cancelPrefetch();
      const result = await brightspace.syncNow(input.universityId as never);
      ctx.schedulePrefetch(input.universityId as UniversityId | undefined);
      return result;
    }
    case "brightspace.disconnect":
      await ctx.cancelPrefetch();
      return brightspace.disconnect();

    case "classroom.status":
    case "classroom.connect":
    case "classroom.cancelConnect":
    case "classroom.syncNow":
    case "classroom.disconnect": {
      if (!classroom)
        throw new HayzenRpcError("Unavailable", "Google Classroom isn't available in this build.");
      if (method === "classroom.status") return classroom.status();
      if (method === "classroom.connect") return classroom.connect();
      if (method === "classroom.cancelConnect") return classroom.cancelConnect();
      if (method === "classroom.syncNow") return classroom.syncNow();
      return classroom.disconnect();
    }

    case "demo.load":
      await ctx.cancelPrefetch();
      return store.loadDemo();
    case "demo.clear":
      return store.clearDemo();

    case "ai.providers.list":
      return ai.listProviders();
    case "ai.provider.save":
      return ai.saveProvider(input as never);
    case "ai.provider.test":
      return ai.testProvider(input.id as never);
    case "ai.provider.remove":
      return ai.removeProvider(input.id as never);
    case "ai.chatgpt.status":
      return ai.chatGptStatus();
    case "ai.chatgpt.signIn":
      return ai.chatGptSignIn();
    case "ai.chatgpt.signOut":
      return ai.chatGptSignOut();

    case "chat.threads.list":
      return store.listThreads();
    case "study.record":
      return store.recordStudy(input as never);
    case "chat.thread.get": {
      const detail = await store.getThread(input.threadId as never);
      if (!detail)
        throw new HayzenRpcError("NotFound", `Thread ${String(input.threadId)} not found.`);
      return detail;
    }
    case "chat.cancel":
      return { cancelled: ai.cancelChat(input.threadId as never) };
    case "chat.thread.rename":
      return store.renameThread(input.threadId as never, input.title as string);
    case "chat.thread.pin":
      return store.setThreadPinned(input.threadId as never, Boolean(input.pinned));
    case "chat.thread.delete":
      return { deleted: await store.deleteThread(input.threadId as never) };

    case "settings.get":
      return store.getSettings();
    case "analytics.preview":
      return ctx.deps.analytics?.preview() ?? { available: false, enabled: false, pending: [] };
    case "settings.update": {
      const updated = await store.updateSettings(input as never);
      ctx.wireSemesterCache.key = "";
      ctx.wireSemesterCache.value = null;
      if (input.shareUsage !== undefined) {
        ctx.deps.analytics?.configure(updated.shareUsage);
        if (ctx.deps.analytics?.enabled) {
          const analytics = ctx.deps.analytics;
          void store
            .getSemester()
            .then((s) => analytics.campuses(s.origin, s.connections))
            .catch(() => undefined);
        }
      }
      return updated;
    }

    case "data.export":
      return {
        exportedAt: new Date().toISOString(),
        semester: await store.getSemester(),
        settings: await store.getSettings(),
      };
    case "data.wipeAll": {
      await ctx.cancelPrefetch();
      // Sign out of every connected/configured university too: wiping data must not leave a saved session behind.
      const [{ universityId }, semester] = await Promise.all([
        store.getSettings(),
        store.getSemester(),
      ]);
      const universityIds = new Set<UniversityId>([
        universityId,
        ...semester.connections.map((c) => c.universityId),
      ]);
      for (const uid of universityIds) {
        await bridge?.clearSession(uid).catch(() => undefined);
      }
      ctx.deps.analytics?.configure(false);
      await wipeWithMaterialWritesStopped(store, () => store.wipeAll());
      ctx.deps.notifications?.reset();
      // Revoke all paired devices and close their sockets.
      for (const dev of ctx.pairing.listDevices()) {
        ctx.pairing.revokeDevice(dev.deviceId);
        for (const sock of ctx.deviceSockets.get(dev.deviceId) ?? []) {
          ctx.dropSocket(sock, 4401, "Data wiped");
        }
        ctx.deviceSockets.delete(dev.deviceId);
      }
      // Clear stored secrets (API keys, ChatGPT OAuth, MCP token) without eagerly loading the AI SDK chunk.
      await Promise.all([
        secrets.delete(MCP_TOKEN_KEY).catch(() => undefined),
        secrets.delete("ai:chatgpt_oauth").catch(() => undefined),
        secrets.delete("ai:chatgpt_registration").catch(() => undefined),
        ...AiProviderIdSchema.options.map((pid) =>
          secrets.delete(`ai:key:${pid}`).catch(() => undefined),
        ),
      ]);
      return { wiped: true };
    }

    case "calendar.exportIcs": {
      const [semester, settings] = await Promise.all([store.getSemester(), store.getSettings()]);
      return semesterCalendarFile(semester, { now: new Date(), tz: settings.timezone });
    }
    case "notifications.test":
      return { shown: ctx.deps.notifications?.test() ?? false };

    case "mcp.status": {
      const settings = await store.getSettings();
      const existingToken = await secrets.get(MCP_TOKEN_KEY);
      return {
        enabled: settings.mcpEnabled,
        ...(settings.mcpEnabled ? { endpointUrl: `http://127.0.0.1:${ctx.boundPort}/mcp` } : {}),
        hasToken: existingToken !== null,
        toolCount: getMcpToolDescriptors().length,
      };
    }
    case "mcp.setEnabled": {
      const enabled = Boolean(input.enabled);
      await store.updateSettings({ mcpEnabled: enabled });
      if (enabled) await ctx.getOrCreateMcpToken();
      return {
        enabled,
        ...(enabled ? { endpointUrl: `http://127.0.0.1:${ctx.boundPort}/mcp` } : {}),
        hasToken: (await secrets.get(MCP_TOKEN_KEY)) !== null,
        toolCount: getMcpToolDescriptors().length,
      };
    }
    case "mcp.revealConfig": {
      const token = await ctx.getOrCreateMcpToken();
      const endpointUrl = `http://127.0.0.1:${ctx.boundPort}/mcp`;
      const claudeDesktopConfig = JSON.stringify(
        {
          mcpServers: {
            hayzen: {
              url: endpointUrl,
              headers: { Authorization: `Bearer ${token}` },
            },
          },
        },
        null,
        2,
      );
      return { endpointUrl, token, claudeDesktopConfig };
    }

    case "materials.list":
      return store.listMaterials(input.courseId as never);
    case "materials.get": {
      const mat = await store.getMaterial(input.id as never);
      if (!mat) throw new HayzenRpcError("NotFound", `Material ${String(input.id)} not found.`);
      return mat;
    }
    case "materials.import": {
      if (!ctx.deps.dataDir)
        throw new HayzenRpcError("Unavailable", "Blob storage directory not configured.");
      return importLocalMaterial(ctx.deps.dataDir, store, input as never);
    }
    case "materials.download": {
      if (!ctx.deps.dataDir)
        throw new HayzenRpcError("Unavailable", "Blob storage directory not configured.");
      const settings = await store.getSettings();
      return downloadBrightspaceMaterial(
        ctx.deps.dataDir,
        store,
        bridge,
        settings.universityId,
        input.id as never,
      );
    }
    case "materials.readPages":
      return store.readMaterialPages(
        input.materialId as never,
        input.startPage as number | undefined,
        input.endPage as number | undefined,
      );
    case "materials.search":
      return store.searchMaterials(input as never);
    case "materials.searchByMeaning":
      return searchMaterialsByMeaning(store, input as never);
    case "materials.delete": {
      const existing = await store.getMaterial(input.id as never);
      const deleted = await store.deleteMaterial(input.id as never);
      if (deleted && existing?.sha256 && ctx.deps.dataDir) {
        const stillReferenced = await store.getMaterialBySha256(existing.sha256);
        if (!stillReferenced && !(await store.archivedBlobReference(existing.sha256))) {
          const blobPath = resolveBlobPath(ctx.deps.dataDir, existing.sha256);
          if (blobPath) {
            try {
              rmSync(blobPath, { force: true });
            } catch {
              // Non-fatal
            }
          }
        }
      }
      return { deleted };
    }

    case "lectureAudio.status":
      return store.getLectureAudioStatus(input.materialId as never);
    case "lectureAudio.save":
      return store.saveLectureAudio(input as never);
    case "lectureAudio.playback":
      return store.getLectureAudioPlayback(input.materialId as never, input.id as string);
    case "lectureAudio.delete":
      return store.deleteLectureAudio(input.materialId as never, input.id as string);

    case "notebooks.create":
      return createNotebook(store, input as never);
    case "notebooks.update":
      return updateNotebook(store, input as never);
    case "notebooks.offlineBinding":
      return { binding: await offlineBinding() };
    case "notebooks.offlineSnapshot":
      return {
        binding: await offlineBinding(),
        notebook: await store.offlineNotebookSnapshot(input.id as never),
      };
    case "notebooks.replayOfflineInk": {
      if (input.binding !== (await offlineBinding()))
        throw new HayzenRpcError("Conflict", "This draft belongs to a different paired workspace.");
      return store.replayOfflineInk(input as never);
    }
    case "notebooks.pages.snapshot":
      return store.snapshotNotebook(input as never);
    case "notebooks.pages.edit":
      return store.editNotebookPage(input as never);
    case "notebooks.delete":
      return { deleted: await deleteNotebook(store, input.id as never) };
    case "folders.list":
      return store.listFolders();
    case "folders.save":
      return saveFolder(store, input as never);
    case "folders.delete":
      return { deleted: await deleteFolder(store, input.id as never) };

    case "annotations.list":
      return store.listAnnotations(input as never);
    case "annotations.upsert":
      return store.upsertAnnotation(input as never);
    case "annotations.delete":
      return store.deleteAnnotation(input.id as never, input.deviceId as string | undefined);

    case "flashcards.list":
      return store.listFlashcards(input as never);
    case "flashcards.create":
      return store.createFlashcards((input.cards as never) ?? []);
    case "flashcards.review":
      return store.reviewFlashcard(input.id as never, input.rating as never);
    case "flashcards.delete":
      return { deleted: await store.deleteFlashcard(input.id as never) };

    default:
      throw new HayzenRpcError("NotFound", `Unhandled RPC method: ${method}`);
  }
}
