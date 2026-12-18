import { HayzenRpcError, PROTOCOL_VERSION, type RpcErrorCode } from "@hayzen/contracts/protocol";
import type {
  RPC_METHODS,
  RpcClientFrame,
  RpcInput,
  RpcMethodName,
  RpcOutput,
  RpcServerFrame,
} from "@hayzen/contracts";

/**
 * Transport health is separate from data freshness:
 *  - `TransportStatus` says whether this window can talk to the local Hayzen server right now.
 *  - Data freshness (last Brightspace sync, semester revision) lives in the semester read model.
 */
export type TransportStatus =
  | { readonly kind: "connecting"; readonly attempt: number }
  | { readonly kind: "open"; readonly serverVersion: string }
  | { readonly kind: "reconnecting"; readonly attempt: number; readonly retryInMs: number }
  | { readonly kind: "incompatible"; readonly serverProtocol: number }
  | { readonly kind: "startup-error"; readonly message: string }
  | { readonly kind: "unauthorized"; readonly message: string }
  | { readonly kind: "unconfigured" }
  | { readonly kind: "closed" };

export interface Endpoint {
  readonly wsUrl: string;
  readonly token: string;
}

export type StreamMethodName = {
  [M in RpcMethodName]: (typeof RPC_METHODS)[M]["kind"] extends "stream" ? M : never;
}[RpcMethodName];
export type UnaryMethodName = Exclude<RpcMethodName, StreamMethodName>;

export interface StreamHandlers<M extends RpcMethodName> {
  readonly onEvent: (event: RpcOutput<M>) => void;
  readonly onEnd?: () => void;
  readonly onError?: (error: HayzenRpcError) => void;
}

/** The single surface every screen talks to. Implemented by the live socket and by Offline preview. */
export interface RpcTransport {
  call<M extends UnaryMethodName>(method: M, input?: RpcInput<M>): Promise<RpcOutput<M>>;
  /** One-shot stream (e.g. `chat.send`). Returns a cancel function that also sends a `cancel` frame. */
  stream<M extends StreamMethodName>(
    method: M,
    input: RpcInput<M>,
    handlers: StreamHandlers<M>,
  ): () => void;
  /** Durable subscription: automatically re-established after every reconnect. */
  subscribe<M extends StreamMethodName>(
    method: M,
    input: RpcInput<M>,
    onEvent: (event: RpcOutput<M>) => void,
  ): () => void;
  onStatus(listener: (status: TransportStatus) => void): () => void;
  /**
   * Authenticated URL for a stored material blob (`/files/<sha256>?token=…` on the local server).
   * Null until the endpoint is known, or when this transport has no bytes for that hash.
   */
  fileUrl(sha256: string): string | null;
  httpOrigin?: () => string | null;
  httpJson?: <T = unknown>(path: string, init?: { method?: string; body?: unknown }) => Promise<T>;
  readonly status: TransportStatus;
  readonly mode: "live" | "offline";
}

interface Pending {
  readonly method: string;
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: HayzenRpcError) => void;
  readonly onEvent?: (event: unknown) => void;
  readonly onEnd?: () => void;
  readonly isStream: boolean;
}

interface Subscription {
  readonly method: StreamMethodName;
  readonly input: unknown;
  readonly onEvent: (event: unknown) => void;
  activeId: string | null;
}

const CALL_TIMEOUT_MS = 30_000;
const PROVIDER_TIMEOUTS: Partial<Record<RpcMethodName, number>> = {
  "ai.providers.list": 5_000,
  "ai.provider.save": 8_000,
  "ai.provider.remove": 8_000,
  "ai.provider.test": 15_000,
  "ai.chatgpt.status": 5_000,
};
/** Calls that wait on the student (sign-in windows) or on a full sync get a much longer budget. */
const LONG_CALL_TIMEOUT_MS = 15 * 60_000;
const LONG_METHODS: ReadonlySet<string> = new Set([
  "brightspace.connect",
  "brightspace.syncNow",
  "university.syncAll",
  "classroom.connect",
  "classroom.syncNow",
  "ai.chatgpt.signIn",
  "data.export",
  "materials.import",
  "materials.download",
]);
const MAX_BACKOFF_MS = 15_000;

function asRpcError(code: RpcErrorCode, message: string): HayzenRpcError {
  return new HayzenRpcError(code, message);
}

function isServerFrame(value: unknown): value is RpcServerFrame {
  if (!value || typeof value !== "object") return false;
  const frame = value as { type?: unknown; id?: unknown };
  return (
    typeof frame.id === "string" &&
    (frame.type === "response" || frame.type === "event" || frame.type === "stream-end")
  );
}

/**
 * Loopback WebSocket client speaking the `RpcClientFrame` / `RpcServerFrame` envelope.
 * - Handshakes with `server.hello` and refuses to run against a different PROTOCOL_VERSION.
 * - Queues calls made while (re)connecting; rejects in-flight calls with `Unavailable` on drop.
 * - Reconnects with capped exponential backoff and re-establishes durable subscriptions.
 */
export class LiveRpcClient implements RpcTransport {
  readonly mode = "live" as const;
  private socket: WebSocket | null = null;
  private seq = 0;
  private attempt = 0;
  private connectEpoch = 0;
  private stopped = false;
  private ready = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly pending = new Map<string, Pending>();
  private readonly queue: Array<{
    readonly run: () => void;
    readonly onUnavailable: (err: HayzenRpcError) => void;
  }> = [];
  private readonly subscriptions = new Set<Subscription>();
  private readonly listeners = new Set<(status: TransportStatus) => void>();
  private _status: TransportStatus = { kind: "connecting", attempt: 0 };
  private endpoint: Endpoint | null = null;

  constructor(private readonly resolveEndpoint: () => Promise<Endpoint>) {}

  get status(): TransportStatus {
    return this._status;
  }

  start(): void {
    if (
      !this.stopped &&
      this.socket &&
      (this.socket.readyState === WebSocket.CONNECTING || this.socket.readyState === WebSocket.OPEN)
    ) {
      return;
    }
    this.stopped = false;
    void this.connect();
  }

  stop(): void {
    this.stopped = true;
    this.connectEpoch += 1;
    this.ready = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    const prev = this.socket;
    this.socket = null;
    if (prev) prev.close(1000, "client stopped");
    this.failInFlight("Connection closed.");
    this.failQueue("Connection closed.");
    for (const sub of this.subscriptions) sub.activeId = null;
    this.setStatus({ kind: "closed" });
  }

  /** Force an immediate reconnect attempt (e.g. a "Retry now" button). */
  retryNow(): void {
    if (this._status.kind === "open") return;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.stopped = false;
    void this.connect();
  }

  onStatus(listener: (status: TransportStatus) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  fileUrl(sha256: string): string | null {
    return this.endpoint ? buildFileUrl(this.endpoint, sha256) : null;
  }

  httpOrigin(): string | null {
    if (!this.endpoint) return null;
    const u = new URL(this.endpoint.wsUrl);
    u.protocol = u.protocol === "wss:" ? "https:" : "http:";
    return u.origin;
  }

  async httpJson<T = unknown>(
    path: string,
    init?: { method?: string; body?: unknown },
  ): Promise<T> {
    if (!this.endpoint)
      throw asRpcError("Unavailable", "Not connected to the local Hayzen server.");
    const origin = this.httpOrigin();
    const res = await fetch(`${origin}${path}`, {
      method: init?.method ?? "GET",
      headers: {
        ...(this.endpoint.token ? { authorization: `Bearer ${this.endpoint.token}` } : {}),
        ...(init?.body !== undefined ? { "content-type": "application/json" } : {}),
      },
      ...(init?.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok)
      throw asRpcError("Internal", (data as { error?: string }).error ?? `HTTP ${res.status}`);
    return data as T;
  }

  private setStatus(status: TransportStatus): void {
    this._status = status;
    for (const l of this.listeners) l(status);
  }

  private get needsRetry(): boolean {
    return (
      this.stopped ||
      this._status.kind === "incompatible" ||
      this._status.kind === "unauthorized" ||
      this._status.kind === "startup-error"
    );
  }

  private nextId(): string {
    this.seq += 1;
    return `c${this.seq.toString(36)}`;
  }

  private async connect(): Promise<void> {
    const epoch = ++this.connectEpoch;
    this.ready = false;
    if (this.socket) {
      const prev = this.socket;
      this.socket = null;
      prev.close(1000, "reconnecting");
    }
    this.setStatus({ kind: "connecting", attempt: this.attempt });
    let endpoint: Endpoint;
    try {
      endpoint = await this.resolveEndpoint();
    } catch {
      if (this.stopped || epoch !== this.connectEpoch) return;
      this.scheduleReconnect();
      return;
    }
    if (this.stopped || epoch !== this.connectEpoch) return;
    this.endpoint = endpoint;

    const url = new URL(endpoint.wsUrl);
    if (endpoint.token) url.searchParams.set("token", endpoint.token);
    let socket: WebSocket;
    try {
      socket = new WebSocket(url.toString());
    } catch {
      if (this.stopped || epoch !== this.connectEpoch) return;
      this.scheduleReconnect();
      return;
    }
    this.socket = socket;

    socket.onopen = () => {
      if (this.socket !== socket || this.stopped || epoch !== this.connectEpoch) {
        socket.close(1000, "stale socket");
        return;
      }
      void this.handshake(socket, epoch);
    };
    socket.onmessage = (msg) => {
      if (this.socket !== socket || typeof msg.data !== "string") return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(msg.data);
      } catch {
        return;
      }
      if (isServerFrame(parsed)) this.handleFrame(parsed);
    };
    socket.onclose = (ev) => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.ready = false;
      this.failInFlight("Lost connection to the local Hayzen server.");
      for (const sub of this.subscriptions) sub.activeId = null;
      if (ev.code === 4401 || ev.code === 1008) {
        const msg = ev.reason || "The server rejected this window's session token.";
        this.failQueue(msg);
        this.setStatus({ kind: "unauthorized", message: msg });
        return;
      }
      if (this.needsRetry) return;
      this.scheduleReconnect();
    };
    socket.onerror = () => {
      // onclose follows; nothing else to do.
    };
  }

  private async handshake(socket: WebSocket, epoch: number): Promise<void> {
    try {
      const hello = await this.rawCall("server.hello", {}, socket);
      if (this.stopped || this.socket !== socket || epoch !== this.connectEpoch) {
        socket.close(1000, "stale handshake");
        return;
      }
      if (hello.protocolVersion !== PROTOCOL_VERSION) {
        this.failQueue("Incompatible server protocol version.");
        this.setStatus({ kind: "incompatible", serverProtocol: hello.protocolVersion });
        socket.close(1000, "protocol mismatch");
        return;
      }
      this.attempt = 0;
      this.ready = true;
      this.setStatus({ kind: "open", serverVersion: hello.version });
      for (const sub of this.subscriptions) this.openSubscription(sub);
      const queued = this.queue.splice(0);
      for (const entry of queued) entry.run();
    } catch (err) {
      if (this.stopped || this.socket !== socket || epoch !== this.connectEpoch) return;
      if (
        err instanceof HayzenRpcError &&
        (err.code === "Unauthorized" || err.code === "Internal")
      ) {
        this.failQueue(err.message);
        this.setStatus({
          kind: err.code === "Unauthorized" ? "unauthorized" : "startup-error",
          message: err.message,
        });
      }
      socket.close(1000, "handshake failed");
    }
  }

  private scheduleReconnect(): void {
    if (this.stopped) return;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.attempt += 1;
    const base = Math.min(MAX_BACKOFF_MS, 400 * 2 ** Math.min(this.attempt, 6));
    const retryInMs = Math.round(base * (0.75 + Math.random() * 0.5));
    this.setStatus({ kind: "reconnecting", attempt: this.attempt, retryInMs });
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect();
    }, retryInMs);
  }

  private failInFlight(message: string): void {
    const err = asRpcError("Unavailable", message);
    for (const [id, p] of this.pending) {
      this.pending.delete(id);
      p.reject(err);
    }
  }

  private failQueue(message: string): void {
    const err = asRpcError("Unavailable", message);
    const queued = this.queue.splice(0);
    for (const entry of queued) entry.onUnavailable(err);
  }

  private handleFrame(frame: RpcServerFrame): void {
    const p = this.pending.get(frame.id);
    if (!p) return;
    switch (frame.type) {
      case "response":
        if (!p.isStream || !frame.ok) this.pending.delete(frame.id);
        if (frame.ok) {
          // Streams may ack with a response before events; unary resolves here.
          if (!p.isStream) p.resolve(frame.result);
        } else {
          p.reject(new HayzenRpcError(frame.error.code, frame.error.message, frame.error.details));
        }
        return;
      case "event":
        p.onEvent?.(frame.event);
        return;
      case "stream-end":
        this.pending.delete(frame.id);
        p.onEnd?.();
        p.resolve(undefined);
        return;
    }
  }

  private send(socket: WebSocket, frame: RpcClientFrame): boolean {
    if (socket.readyState !== WebSocket.OPEN) return false;
    socket.send(JSON.stringify(frame));
    return true;
  }

  private rawCall<M extends RpcMethodName>(
    method: M,
    params: unknown,
    socket: WebSocket,
  ): Promise<RpcOutput<M>> {
    return new Promise<RpcOutput<M>>((resolve, reject) => {
      const id = this.nextId();
      const timer = setTimeout(
        () => {
          if (this.pending.delete(id)) reject(asRpcError("Unavailable", `${method} timed out.`));
        },
        PROVIDER_TIMEOUTS[method] ??
          (LONG_METHODS.has(method) ? LONG_CALL_TIMEOUT_MS : CALL_TIMEOUT_MS),
      );
      this.pending.set(id, {
        method,
        isStream: false,
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v as RpcOutput<M>);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      if (!this.send(socket, { type: "request", id, method, params })) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(asRpcError("Unavailable", "Not connected to the local Hayzen server."));
      }
    });
  }

  private whenReady(run: () => void, onUnavailable: (err: HayzenRpcError) => void): void {
    if (this.ready && this.socket) {
      run();
      return;
    }
    if (this.needsRetry) {
      onUnavailable(
        asRpcError("Unavailable", "Hayzen can't reach its local server from this window."),
      );
      return;
    }
    this.queue.push({ run, onUnavailable });
  }

  call<M extends UnaryMethodName>(method: M, input?: RpcInput<M>): Promise<RpcOutput<M>> {
    if (PROVIDER_TIMEOUTS[method] && !this.ready) {
      return Promise.reject(
        asRpcError("Unavailable", "Waiting for the local server. Try again once connected."),
      );
    }
    return new Promise<RpcOutput<M>>((resolve, reject) => {
      this.whenReady(() => {
        if (!this.socket) {
          reject(asRpcError("Unavailable", "Not connected."));
          return;
        }
        this.rawCall(method, input ?? {}, this.socket).then(resolve, reject);
      }, reject);
    });
  }

  stream<M extends StreamMethodName>(
    method: M,
    input: RpcInput<M>,
    handlers: StreamHandlers<M>,
  ): () => void {
    const id = this.nextId();
    let cancelled = false;
    this.whenReady(
      () => {
        if (cancelled || !this.socket) return;
        this.pending.set(id, {
          method,
          isStream: true,
          resolve: () => undefined,
          reject: (e) => handlers.onError?.(e),
          onEvent: (e) => handlers.onEvent(e as RpcOutput<M>),
          ...(handlers.onEnd ? { onEnd: handlers.onEnd } : {}),
        });
        if (!this.send(this.socket, { type: "request", id, method, params: input })) {
          this.pending.delete(id);
          handlers.onError?.(asRpcError("Unavailable", "Not connected."));
        }
      },
      (err) => handlers.onError?.(err),
    );
    return () => {
      if (cancelled) return;
      cancelled = true;
      if (this.pending.delete(id) && this.socket) this.send(this.socket, { type: "cancel", id });
    };
  }

  private openSubscription(sub: Subscription): void {
    if (!this.socket || !this.ready) return;
    const id = this.nextId();
    sub.activeId = id;
    this.pending.set(id, {
      method: sub.method,
      isStream: true,
      resolve: () => undefined,
      reject: () => {
        if (sub.activeId === id) sub.activeId = null;
      },
      onEvent: sub.onEvent,
      onEnd: () => {
        if (sub.activeId === id) sub.activeId = null;
      },
    });
    if (!this.send(this.socket, { type: "request", id, method: sub.method, params: sub.input })) {
      this.pending.delete(id);
      if (sub.activeId === id) sub.activeId = null;
    }
  }

  subscribe<M extends StreamMethodName>(
    method: M,
    input: RpcInput<M>,
    onEvent: (event: RpcOutput<M>) => void,
  ): () => void {
    const sub: Subscription = {
      method,
      input,
      onEvent: (e) => onEvent(e as RpcOutput<M>),
      activeId: null,
    };
    this.subscriptions.add(sub);
    if (this.ready) this.openSubscription(sub);
    return () => {
      this.subscriptions.delete(sub);
      if (sub.activeId && this.pending.delete(sub.activeId) && this.socket) {
        this.send(this.socket, { type: "cancel", id: sub.activeId });
      }
      sub.activeId = null;
    };
  }
}

const SHA256_RE = /^[a-f0-9]{64}$/;

/**
 * Authenticated byte-range URL for a material blob served by the same loopback server as the
 * WebSocket (`ws://127.0.0.1:<port>/rpc` → `http://127.0.0.1:<port>/files/<sha256>?token=…`).
 */
export function buildFileUrl(endpoint: Endpoint, sha256: string): string | null {
  if (!SHA256_RE.test(sha256)) return null;
  let url: URL;
  try {
    url = new URL(endpoint.wsUrl);
  } catch {
    return null;
  }
  url.protocol = url.protocol === "wss:" ? "https:" : "http:";
  url.pathname = `/files/${sha256}`;
  url.search = "";
  url.hash = "";
  if (endpoint.token) url.searchParams.set("token", endpoint.token);
  return url.toString();
}

/** Where to find the local server: Electron preload bridge first, then Vite env for standalone dev. */
export function detectEndpointResolver(): (() => Promise<Endpoint>) | null {
  const bridge = typeof window !== "undefined" ? window.hayzen : undefined;
  if (bridge) {
    return async () => {
      const boot = await bridge.bootstrap();
      return { wsUrl: boot.wsUrl, token: boot.token };
    };
  }
  const wsUrl = import.meta.env.VITE_HAYZEN_WS_URL;
  if (wsUrl) {
    const token = import.meta.env.VITE_HAYZEN_TOKEN ?? "";
    return async () => ({ wsUrl, token });
  }
  return null;
}

/** Friendly message for any thrown value from a transport call. */
export function errorMessage(err: unknown): string {
  if (err instanceof HayzenRpcError) return err.message;
  if (err instanceof Error) return err.message;
  return "Something went wrong.";
}

export function isUnavailable(err: unknown): boolean {
  return err instanceof HayzenRpcError && err.code === "Unavailable";
}
