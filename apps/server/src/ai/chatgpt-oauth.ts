import { createHash, randomBytes, randomUUID } from "node:crypto";
import * as http from "node:http";
import type { ChatGptAuthStatus } from "@hayzen/contracts";
import { HayzenRpcError } from "@hayzen/contracts";
import type { SecretStore } from "../interfaces.js";
import { openWithPlatformBrowser } from "../open-browser.js";

/**
 * "Sign in with ChatGPT" via OpenAI's dynamic-client OAuth (plain-TS port of t3code's
 * CodexChatGptAuth). PKCE S256 + loopback callback on 127.0.0.1. Tokens live ONLY in SecretStore.
 */

export const CHATGPT_SECRET_KEY = "ai:chatgpt_oauth";
const CHATGPT_HOST_ID_KEY = "ai:chatgpt_host_id";
const CHATGPT_REG_KEY = "ai:chatgpt_registration";
const DISCOVERY_URL = "https://auth.openai.com/.well-known/openid-configuration";
const RESOURCE = "https://api.openai.com/v1";
const SCOPE = "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";
const DEFAULT_TIMEOUT_MS = 5 * 60_000;
const REFRESH_SKEW_MS = 60_000;
const FATAL_REFRESH_ERRORS = new Set([
  "invalid_grant",
  "invalid_refresh_token",
  "token_expired",
  "refresh_token_expired",
  "refresh_token_invalidated",
  "refresh_token_reused",
]);

export interface ChatGptCredentials {
  readonly clientId: string;
  readonly accessToken: string;
  readonly refreshToken: string | null;
  /** Epoch milliseconds. */
  readonly expiresAt: number;
  readonly earliestRefreshAt: number | null;
  readonly email: string | null;
  readonly scopes: ReadonlyArray<string>;
}

interface Discovery {
  readonly authorization_endpoint: string;
  readonly token_endpoint: string;
}

interface TokenResponse {
  readonly access_token: string;
  readonly refresh_token?: string;
  readonly id_token?: string;
  readonly token_type: string;
  readonly expires_in: number;
  readonly scope?: string;
  readonly earliest_refresh_at?: number | string;
}

export interface ChatGptOAuthDeps {
  readonly secrets: SecretStore;
  readonly openBrowser?: ((url: string) => Promise<void>) | undefined;
  readonly fetch?: typeof globalThis.fetch | undefined;
  readonly discoveryUrl?: string | undefined;
  readonly timeoutMs?: number | undefined;
  readonly now?: (() => number) | undefined;
}

export interface ChatGptOAuth {
  readonly status: () => Promise<ChatGptAuthStatus>;
  readonly signIn: (signal?: AbortSignal) => Promise<ChatGptAuthStatus>;
  readonly cancelSignIn: () => void;
  readonly signOut: () => Promise<ChatGptAuthStatus>;
  /** Returns a valid access token, refreshing when expired. Throws Unauthorized when signed out. */
  readonly getAccessToken: () => Promise<string>;
  readonly readCredentials: () => Promise<ChatGptCredentials | null>;
}

const base64Url = (buf: Buffer): string => buf.toString("base64url");
const randomToken = (size: number): string => base64Url(randomBytes(size));

function decodeJwtPayload(token: string): Record<string, unknown> | null {
  const part = token.split(".")[1];
  if (!part) return null;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function parseEarliest(value: number | string | undefined): number | null {
  if (value === undefined) return null;
  const time = typeof value === "number" ? value * 1000 : Date.parse(value);
  return Number.isFinite(time) ? time : null;
}

function isTokenResponse(raw: unknown): raw is TokenResponse {
  if (!raw || typeof raw !== "object") return false;
  const r = raw as Record<string, unknown>;
  return (
    typeof r.access_token === "string" &&
    r.access_token.length > 0 &&
    typeof r.token_type === "string" &&
    typeof r.expires_in === "number" &&
    r.expires_in > 0
  );
}

function parseCredentials(raw: string | null): ChatGptCredentials | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<ChatGptCredentials>;
    if (typeof v.clientId !== "string" || typeof v.accessToken !== "string") return null;
    if (typeof v.expiresAt !== "number") return null;
    return {
      clientId: v.clientId,
      accessToken: v.accessToken,
      refreshToken: typeof v.refreshToken === "string" ? v.refreshToken : null,
      expiresAt: v.expiresAt,
      earliestRefreshAt: typeof v.earliestRefreshAt === "number" ? v.earliestRefreshAt : null,
      email: typeof v.email === "string" ? v.email : null,
      scopes: Array.isArray(v.scopes)
        ? v.scopes.filter((s): s is string => typeof s === "string")
        : [],
    };
  } catch {
    return null;
  }
}

export { openWithPlatformBrowser } from "../open-browser.js";

function isLoopbackUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === "http:" && (u.hostname === "127.0.0.1" || u.hostname === "localhost");
  } catch {
    return false;
  }
}

function isValidOAuthEndpoint(raw: string, allowLoopbackHttp: boolean): boolean {
  try {
    const u = new URL(raw);
    if (u.protocol === "https:") return true;
    if (
      allowLoopbackHttp &&
      u.protocol === "http:" &&
      (u.hostname === "127.0.0.1" || u.hostname === "localhost")
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

function redactOAuthDetail(raw: string): string {
  return raw
    .replace(/((?:sk-|AIza|gsk_|hf_|xai-|fw_|hzn_mcp_|hzd_|Bearer\s+))[A-Za-z0-9_\-.]+/gi, "$1***")
    .replace(/([?&](?:key|api_key|token|access_token|refresh_token)=)[^&\s]+/gi, "$1***")
    .slice(0, 240);
}

const CALLBACK_PAGE = (ok: boolean) =>
  `<!doctype html><meta charset="utf-8"><title>Hayzen</title><body style="font-family:system-ui;padding:48px;text-align:center">` +
  `<h1>${ok ? "Signed in to ChatGPT" : "Sign-in didn't complete"}</h1>` +
  `<p>${ok ? "You can close this tab and return to Hayzen." : "Return to Hayzen and try again."}</p></body>`;

export function createChatGptOAuth(deps: ChatGptOAuthDeps): ChatGptOAuth {
  const fetchImpl = deps.fetch ?? globalThis.fetch;
  const now = deps.now ?? Date.now;
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const openBrowser = deps.openBrowser ?? openWithPlatformBrowser;
  const allowLoopbackHttp = Boolean(deps.discoveryUrl && isLoopbackUrl(deps.discoveryUrl));
  let discovery: Discovery | undefined;
  let inFlight: { controller: AbortController; promise: Promise<ChatGptAuthStatus> } | undefined;
  let refreshing: Promise<ChatGptCredentials> | undefined;
  let authGeneration = 0;

  const unauthorized = (message: string) => new HayzenRpcError("Unauthorized", message);

  async function discover(): Promise<Discovery> {
    if (discovery) return discovery;
    const res = await fetchImpl(deps.discoveryUrl ?? DISCOVERY_URL, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok)
      throw new HayzenRpcError("Unavailable", "ChatGPT sign-in is temporarily unavailable.");
    const raw = (await res.json()) as Partial<Discovery>;
    if (
      typeof raw.authorization_endpoint !== "string" ||
      typeof raw.token_endpoint !== "string" ||
      !isValidOAuthEndpoint(raw.authorization_endpoint, allowLoopbackHttp) ||
      !isValidOAuthEndpoint(raw.token_endpoint, allowLoopbackHttp)
    ) {
      throw new HayzenRpcError("Unavailable", "ChatGPT sign-in returned an invalid configuration.");
    }
    discovery = {
      authorization_endpoint: raw.authorization_endpoint,
      token_endpoint: raw.token_endpoint,
    };
    return discovery;
  }

  async function readCredentials(): Promise<ChatGptCredentials | null> {
    return parseCredentials(await deps.secrets.get(CHATGPT_SECRET_KEY));
  }

  async function save(creds: ChatGptCredentials, expectedGeneration?: number): Promise<void> {
    if (expectedGeneration !== undefined && expectedGeneration !== authGeneration) return;
    await deps.secrets.set(CHATGPT_SECRET_KEY, JSON.stringify(creds));
  }

  async function exchange(
    body: URLSearchParams,
    diagContext?: string,
    abortSignal?: AbortSignal,
  ): Promise<TokenResponse> {
    const endpoints = await discover();
    let res: Response;
    try {
      const timeoutSig = AbortSignal.timeout(20_000);
      const reqSignal = abortSignal ? AbortSignal.any([abortSignal, timeoutSig]) : timeoutSig;
      res = await fetchImpl(endpoints.token_endpoint, {
        method: "POST",
        headers: {
          accept: "application/json",
          "content-type": "application/x-www-form-urlencoded",
        },
        body: body.toString(),
        signal: reqSignal,
      });
    } catch {
      if (abortSignal?.aborted) {
        throw new HayzenRpcError("Conflict", "ChatGPT sign-in was cancelled.");
      }
      throw new HayzenRpcError(
        "Unavailable",
        "ChatGPT sign-in is temporarily unavailable. Try again.",
      );
    }
    const raw: unknown = await res.json().catch(() => null);
    if (!res.ok) {
      const errObj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : null;
      const error = typeof errObj?.error === "string" ? errObj.error : `http_${res.status}`;
      const rawDesc = errObj?.error_description ?? errObj?.message ?? errObj?.detail;
      const desc =
        typeof rawDesc === "string" && rawDesc.trim()
          ? redactOAuthDetail(rawDesc.trim())
          : undefined;
      const reqId = res.headers.get("x-request-id") ?? res.headers.get("cf-ray") ?? undefined;
      const bodyKeys = errObj ? Object.keys(errObj).join(",") : "none";
      const diagParts = [
        `status=${res.status}`,
        `error=${error}`,
        `keys=${bodyKeys}`,
        ...(diagContext ? [diagContext] : []),
        ...(reqId ? [`req=${reqId}`] : []),
      ];
      const diag = diagParts.join(" ");
      console.warn(`[chatgpt-oauth] token exchange failed: ${diag}`);
      if (body.get("grant_type") === "refresh_token" && FATAL_REFRESH_ERRORS.has(error)) {
        await deps.secrets.delete(CHATGPT_SECRET_KEY);
        throw unauthorized("Your ChatGPT connection expired or was disconnected. Sign in again.");
      }
      if (error === "access_denied") throw unauthorized("ChatGPT sign-in was declined.");
      if (error === "invalid_client") {
        await deps.secrets.delete(CHATGPT_REG_KEY);
        throw unauthorized(
          desc
            ? `OpenAI rejected this app registration (${error}): ${desc}`
            : `OpenAI rejected this app registration. Click Sign in again to re-register. [${diag}]`,
        );
      }
      if (error === "invalid_grant") {
        throw unauthorized(
          desc
            ? `ChatGPT rejected sign-in (${error}): ${desc}`
            : `This sign-in code expired or was rejected by OpenAI. Start again. [${diag}]`,
        );
      }
      throw new HayzenRpcError(
        "Unavailable",
        desc
          ? `ChatGPT sign-in failed (${error}): ${desc}`
          : `ChatGPT could not complete sign-in (${error}). Try again. [${diag}]`,
      );
    }
    if (!isTokenResponse(raw) || raw.token_type.toLowerCase() !== "bearer") {
      throw new HayzenRpcError("Internal", "ChatGPT returned an invalid token response.");
    }
    return raw;
  }

  async function status(): Promise<ChatGptAuthStatus> {
    const creds = await readCredentials();
    const inProgress = inFlight !== undefined;
    if (!creds) return { signedIn: false, inProgress };
    const signedIn = creds.refreshToken !== null || creds.expiresAt > now();
    return {
      signedIn,
      ...(creds.email ? { email: creds.email } : {}),
      expiresAt: new Date(creds.expiresAt).toISOString(),
      inProgress,
    };
  }

  async function getOrCreateHostId(): Promise<string> {
    const existing = await deps.secrets.get(CHATGPT_HOST_ID_KEY);
    if (existing && existing.startsWith("urn:uuid:")) return existing;
    const fresh = `urn:uuid:${randomUUID()}`;
    await deps.secrets.set(CHATGPT_HOST_ID_KEY, fresh);
    return fresh;
  }

  async function readSavedClientId(): Promise<string | undefined> {
    const previous = await readCredentials();
    if (previous?.clientId) return previous.clientId;
    const regRaw = await deps.secrets.get(CHATGPT_REG_KEY);
    if (!regRaw) return undefined;
    try {
      const parsed = JSON.parse(regRaw) as { clientId?: unknown };
      return typeof parsed.clientId === "string" && parsed.clientId.startsWith("oaiapp_")
        ? parsed.clientId
        : undefined;
    } catch {
      return undefined;
    }
  }

  /** Runs the full browser + loopback-callback flow. */
  async function runSignIn(signal: AbortSignal): Promise<ChatGptAuthStatus> {
    const gen = authGeneration;
    const endpoints = await discover();
    const previous = await readCredentials();
    const savedClientId = await readSavedClientId();
    const usedIncompleteRegistration = !previous?.clientId && Boolean(savedClientId);
    const hostId = await getOrCreateHostId();
    const state = randomToken(32);
    const nonce = randomToken(32);
    const verifier = randomToken(64);
    const challenge = base64Url(createHash("sha256").update(verifier).digest());

    let settle!: {
      resolve: (received: { url: URL; res: http.ServerResponse }) => void;
      reject: (err: Error) => void;
    };
    const callback = new Promise<{ url: URL; res: http.ServerResponse }>((resolve, reject) => {
      settle = { resolve, reject };
    });
    // Prevent unhandled rejection if abort/timeout fires before `await callback` is reached.
    callback.catch(() => undefined);
    let used = false;
    let callbackRes: http.ServerResponse | undefined;
    let succeeded = false;
    const server = http.createServer((req, res) => {
      let url: URL;
      try {
        url = new URL(req.url ?? "/", "http://127.0.0.1");
      } catch {
        res.writeHead(400).end("Bad request");
        return;
      }
      if (req.method !== "GET" || url.pathname !== "/auth/callback") {
        res.writeHead(404).end();
        return;
      }
      if (used) {
        res.writeHead(410).end("Sign-in is no longer active.");
        return;
      }
      // Ignore stray requests so the real redirect can still land.
      if (url.searchParams.get("state") !== state) {
        res.writeHead(400).end("This response does not belong to the active sign-in.");
        return;
      }
      used = true;
      callbackRes = res;
      settle.resolve({ url, res });
    });

    const onAbort = () =>
      settle.reject(new HayzenRpcError("Conflict", "ChatGPT sign-in was cancelled."));
    const timer = setTimeout(
      () =>
        settle.reject(new HayzenRpcError("Unavailable", "ChatGPT sign-in timed out. Try again.")),
      timeoutMs,
    );
    signal.addEventListener("abort", onAbort, { once: true });

    try {
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () => resolve());
      });
      const address = server.address();
      if (!address || typeof address === "string") {
        throw new HayzenRpcError("Internal", "Could not start the local sign-in callback.");
      }
      const redirectUri = `http://127.0.0.1:${address.port}/auth/callback`;
      const authUrl = new URL(endpoints.authorization_endpoint);
      authUrl.search = new URLSearchParams({
        client_id: savedClientId ?? "dynamic_agent_client",
        ...(savedClientId
          ? previous?.email
            ? { login_hint: previous.email }
            : {}
          : { agent_name_hint: "Hayzen" }),
        ext_agent_host_id: hostId,
        response_type: "code",
        redirect_uri: redirectUri,
        scope: SCOPE,
        resource: RESOURCE,
        state,
        nonce,
        code_challenge_method: "S256",
        code_challenge: challenge,
      }).toString();

      if (signal.aborted) {
        throw new HayzenRpcError("Conflict", "ChatGPT sign-in was cancelled.");
      }
      const openedAt = now();
      await openBrowser(authUrl.toString());
      const received = await callback;
      const returned = received.url;
      const elapsedMs = Math.max(0, now() - openedAt);

      const error = returned.searchParams.get("error");
      if (error) {
        throw unauthorized(
          error === "access_denied"
            ? "ChatGPT sign-in was declined. Sign in again when you are ready."
            : "ChatGPT sign-in could not be completed. Start again.",
        );
      }
      const codes = returned.searchParams.getAll("code");
      const code = codes.length === 1 ? codes[0] : null;
      const returnedClientId = returned.searchParams.get("client_id");
      const clientId = savedClientId ?? returnedClientId;
      if (!code || !clientId || !clientId.startsWith("oaiapp_")) {
        throw unauthorized("ChatGPT registration is incomplete. Start sign-in again.");
      }
      if (!savedClientId) {
        await deps.secrets.set(CHATGPT_REG_KEY, JSON.stringify({ clientId, redirectUri }));
      }

      const cbKeys = [...new Set(returned.searchParams.keys())].sort().join(",");
      const diagContext = [
        `mode=${savedClientId ? "saved" : "fresh"}`,
        `cb=${cbKeys}`,
        `cidRet=${returnedClientId ? (returnedClientId === clientId ? "match" : "diff") : "none"}`,
        `elapsed=${elapsedMs}ms`,
      ].join(" ");

      let tokens: TokenResponse;
      try {
        tokens = await exchange(
          new URLSearchParams({
            grant_type: "authorization_code",
            client_id: clientId,
            code,
            code_verifier: verifier,
            redirect_uri: redirectUri,
            resource: RESOURCE,
          }),
          diagContext,
          signal,
        );
      } catch (err) {
        // If an incomplete saved registration keeps failing, reset it so the next attempt registers cleanly.
        if (usedIncompleteRegistration) {
          await deps.secrets.delete(CHATGPT_REG_KEY);
        }
        throw err;
      }
      if (gen !== authGeneration || signal.aborted) {
        throw new HayzenRpcError("Conflict", "ChatGPT sign-in was cancelled.");
      }
      let email: string | null = null;
      if (tokens.id_token) {
        const claims = decodeJwtPayload(tokens.id_token);
        if (claims && claims.nonce !== undefined && claims.nonce !== nonce) {
          throw unauthorized("ChatGPT sign-in could not be verified. Start again.");
        }
        email = typeof claims?.email === "string" ? claims.email : null;
      }
      await save(
        {
          clientId,
          accessToken: tokens.access_token,
          refreshToken: tokens.refresh_token ?? null,
          expiresAt: now() + tokens.expires_in * 1000,
          earliestRefreshAt: parseEarliest(tokens.earliest_refresh_at),
          email,
          scopes: (tokens.scope ?? "").split(/\s+/).filter(Boolean),
        },
        gen,
      );
      succeeded = true;
      return status();
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      if (callbackRes && !callbackRes.destroyed && !callbackRes.writableEnded) {
        await new Promise<void>((resolve) => {
          callbackRes!.once("close", resolve);
          callbackRes!
            .writeHead(succeeded ? 200 : 400, {
              "content-type": "text/html; charset=utf-8",
              "cache-control": "no-store",
              "referrer-policy": "no-referrer",
              "x-content-type-options": "nosniff",
            })
            .end(CALLBACK_PAGE(succeeded), resolve);
        });
      }
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }

  async function signIn(signal?: AbortSignal): Promise<ChatGptAuthStatus> {
    if (inFlight) return inFlight.promise;
    const controller = new AbortController();
    const onExternalAbort = () => controller.abort();
    if (signal) {
      if (signal.aborted) controller.abort();
      else signal.addEventListener("abort", onExternalAbort, { once: true });
    }
    const promise = runSignIn(controller.signal).finally(() => {
      signal?.removeEventListener("abort", onExternalAbort);
      inFlight = undefined;
    });
    inFlight = { controller, promise };
    return promise;
  }

  function cancelSignIn(): void {
    inFlight?.controller.abort();
  }

  async function signOut(): Promise<ChatGptAuthStatus> {
    authGeneration += 1;
    cancelSignIn();
    refreshing = undefined;
    await deps.secrets.delete(CHATGPT_SECRET_KEY);
    return { signedIn: false, inProgress: false };
  }

  async function refresh(creds: ChatGptCredentials): Promise<ChatGptCredentials> {
    const gen = authGeneration;
    if (!creds.refreshToken) {
      await deps.secrets.delete(CHATGPT_SECRET_KEY);
      throw unauthorized("Your ChatGPT connection expired. Sign in again.");
    }
    const tokens = await exchange(
      new URLSearchParams({
        grant_type: "refresh_token",
        client_id: creds.clientId,
        refresh_token: creds.refreshToken,
        resource: RESOURCE,
      }),
    );
    if (gen !== authGeneration) {
      throw unauthorized("Sign in with ChatGPT in Settings to use this provider.");
    }
    const next: ChatGptCredentials = {
      ...creds,
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token ?? creds.refreshToken,
      expiresAt: now() + tokens.expires_in * 1000,
      earliestRefreshAt: parseEarliest(tokens.earliest_refresh_at),
      scopes: tokens.scope ? tokens.scope.split(/\s+/).filter(Boolean) : creds.scopes,
    };
    await save(next, gen);
    return next;
  }

  async function getAccessToken(): Promise<string> {
    const creds = await readCredentials();
    if (!creds) throw unauthorized("Sign in with ChatGPT in Settings to use this provider.");
    const t = now();
    if (creds.expiresAt - t > REFRESH_SKEW_MS) return creds.accessToken;
    if (creds.earliestRefreshAt !== null && creds.earliestRefreshAt > t) {
      if (creds.expiresAt > t) return creds.accessToken;
      throw new HayzenRpcError(
        "Unavailable",
        "ChatGPT cannot renew this connection yet. Try again shortly.",
      );
    }
    refreshing ??= refresh(creds).finally(() => {
      refreshing = undefined;
    });
    return (await refreshing).accessToken;
  }

  return { status, signIn, cancelSignIn, signOut, getAccessToken, readCredentials };
}
