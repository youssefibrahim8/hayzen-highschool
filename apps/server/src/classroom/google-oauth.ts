import { createHash, randomBytes } from "node:crypto";
import * as http from "node:http";
import { HayzenRpcError } from "@hayzen/contracts";
import type { SecretStore } from "../interfaces.js";
import { openWithPlatformBrowser } from "../open-browser.js";

/**
 * "Connect Google Classroom" via Google's installed-app OAuth flow: PKCE S256, a one-shot loopback
 * callback on 127.0.0.1, and the student's own default browser. Google refuses sign-in inside
 * embedded browsers (Electron included), so this never uses Hayzen's sign-in window.
 * Tokens live ONLY in SecretStore; the renderer and the LLM never see them.
 *
 * Read-only scopes, student view only. No roster scope: Hayzen never reads classmates.
 */

export const CLASSROOM_SECRET_KEY = "lms:google_classroom_oauth";
const AUTH_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const REVOKE_ENDPOINT = "https://oauth2.googleapis.com/revoke";
export const CLASSROOM_SCOPES = [
  "https://www.googleapis.com/auth/classroom.courses.readonly",
  "https://www.googleapis.com/auth/classroom.coursework.me.readonly",
  "https://www.googleapis.com/auth/classroom.announcements.readonly",
] as const;
/** Without these two, sync can't read classes or work, so a partial grant is refused up front. */
const REQUIRED_SCOPES = CLASSROOM_SCOPES.slice(0, 2);
const DEFAULT_TIMEOUT_MS = 5 * 60_000;
const REFRESH_SKEW_MS = 60_000;

export interface GoogleOAuthClient {
  readonly clientId: string;
  /** Google issues a secret for "Desktop app" clients; it is not confidential, but the token endpoint requires it. */
  readonly clientSecret?: string | undefined;
}

/** Reads the OAuth client this build ships with. Unset → Classroom shows "not available in this build". */
export function resolveGoogleOAuthClient(
  env: NodeJS.ProcessEnv = process.env,
): GoogleOAuthClient | null {
  const clientId = env.HAYZEN_GOOGLE_CLIENT_ID?.trim();
  if (!clientId || !/^[\w.-]+\.apps\.googleusercontent\.com$/.test(clientId)) return null;
  const clientSecret = env.HAYZEN_GOOGLE_CLIENT_SECRET?.trim();
  return { clientId, ...(clientSecret ? { clientSecret } : {}) };
}

export interface ClassroomCredentials {
  readonly accessToken: string;
  readonly refreshToken: string | null;
  /** Epoch milliseconds. */
  readonly expiresAt: number;
  readonly email: string | null;
  readonly scopes: ReadonlyArray<string>;
}

export interface GoogleOAuthDeps {
  readonly secrets: SecretStore;
  readonly client: GoogleOAuthClient | null;
  readonly openBrowser?: ((url: string) => Promise<void>) | undefined;
  readonly fetch?: typeof globalThis.fetch | undefined;
  readonly timeoutMs?: number | undefined;
  readonly now?: (() => number) | undefined;
}

export interface GoogleClassroomAuth {
  readonly configured: boolean;
  readonly inProgress: () => boolean;
  readonly signIn: (signal?: AbortSignal) => Promise<ClassroomCredentials>;
  readonly cancelSignIn: () => void;
  /** Revokes the grant at Google (best effort) and forgets the tokens. */
  readonly signOut: () => Promise<void>;
  readonly readCredentials: () => Promise<ClassroomCredentials | null>;
  /** A valid access token, refreshed when close to expiry. Throws Unauthorized when not linked or revoked. */
  readonly getAccessToken: (opts?: { readonly forceRefresh?: boolean }) => Promise<string>;
}

interface TokenResponse {
  readonly access_token: string;
  readonly refresh_token?: string;
  readonly id_token?: string;
  readonly expires_in: number;
  readonly scope?: string;
  readonly token_type: string;
}

const b64url = (buf: Buffer) => buf.toString("base64url");
const randomToken = (size: number) => b64url(randomBytes(size));

function isTokenResponse(raw: unknown): raw is TokenResponse {
  if (!raw || typeof raw !== "object") return false;
  const r = raw as Record<string, unknown>;
  return (
    typeof r.access_token === "string" &&
    r.access_token.length > 0 &&
    typeof r.expires_in === "number" &&
    r.expires_in > 0 &&
    typeof r.token_type === "string"
  );
}

function emailFromIdToken(idToken: string | undefined, nonce: string): string | null {
  const part = idToken?.split(".")[1];
  if (!part) return null;
  try {
    const claims = JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as Record<
      string,
      unknown
    >;
    if (claims.nonce !== undefined && claims.nonce !== nonce) return null;
    return typeof claims.email === "string" ? claims.email : null;
  } catch {
    return null;
  }
}

function parseCredentials(raw: string | null): ClassroomCredentials | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<ClassroomCredentials>;
    if (typeof v.accessToken !== "string" || typeof v.expiresAt !== "number") return null;
    return {
      accessToken: v.accessToken,
      refreshToken: typeof v.refreshToken === "string" ? v.refreshToken : null,
      expiresAt: v.expiresAt,
      email: typeof v.email === "string" ? v.email : null,
      scopes: Array.isArray(v.scopes)
        ? v.scopes.filter((s): s is string => typeof s === "string")
        : [],
    };
  } catch {
    return null;
  }
}

/** Student-facing text for Google's OAuth error codes. School admins blocking apps is the common case. */
export function describeGoogleAuthError(error: string): string {
  switch (error) {
    case "access_denied":
      return "Google sign-in was cancelled, or your school's Google admin hasn't allowed Hayzen. Students under 18 need their school to approve apps that read Classroom.";
    case "admin_policy_enforced":
    case "org_internal":
      return "Your school's Google Workspace blocks Hayzen. Ask your school to allow it, or add your work to Hayzen by hand.";
    case "disallowed_useragent":
      return "Google refused this browser. Set a regular browser (Chrome, Edge, Firefox, Safari) as your default and try again.";
    default:
      return `Google sign-in could not be completed (${error.replace(/[^\w.-]/g, "").slice(0, 60)}). Try again.`;
  }
}

const CALLBACK_PAGE = (ok: boolean, message: string) =>
  `<!doctype html><meta charset="utf-8"><title>Hayzen</title><body style="font-family:system-ui;padding:48px;text-align:center;max-width:560px;margin:auto">` +
  `<h1>${ok ? "Google Classroom connected" : "Classroom wasn't connected"}</h1>` +
  `<p>${message.replace(/[<>&"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" })[c] ?? c)}</p></body>`;

export function createGoogleClassroomAuth(deps: GoogleOAuthDeps): GoogleClassroomAuth {
  const fetchImpl = deps.fetch ?? globalThis.fetch;
  const now = deps.now ?? Date.now;
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const openBrowser = deps.openBrowser ?? openWithPlatformBrowser;
  let inFlight: { controller: AbortController; promise: Promise<ClassroomCredentials> } | undefined;
  let refreshing: Promise<ClassroomCredentials> | undefined;
  let generation = 0;

  const unauthorized = (message: string) => new HayzenRpcError("Unauthorized", message);
  const requireClient = (): GoogleOAuthClient => {
    if (!deps.client) {
      throw new HayzenRpcError(
        "Unavailable",
        "Google Classroom isn't available in this build of Hayzen (no Google OAuth client configured).",
      );
    }
    return deps.client;
  };

  const readCredentials = async () =>
    parseCredentials(await deps.secrets.get(CLASSROOM_SECRET_KEY));

  async function tokenRequest(body: URLSearchParams, signal?: AbortSignal): Promise<TokenResponse> {
    let res: Response;
    try {
      const timeout = AbortSignal.timeout(20_000);
      res = await fetchImpl(TOKEN_ENDPOINT, {
        method: "POST",
        headers: {
          accept: "application/json",
          "content-type": "application/x-www-form-urlencoded",
        },
        body: body.toString(),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
    } catch {
      if (signal?.aborted) throw new HayzenRpcError("Conflict", "Google sign-in was cancelled.");
      throw new HayzenRpcError(
        "Unavailable",
        "Couldn't reach Google. Check your connection and try again.",
      );
    }
    const raw: unknown = await res.json().catch(() => null);
    if (!res.ok) {
      const error =
        raw && typeof raw === "object" && typeof (raw as { error?: unknown }).error === "string"
          ? (raw as { error: string }).error
          : `http_${res.status}`;
      if (error === "invalid_grant")
        throw unauthorized(
          "Your Google Classroom connection expired or was removed. Connect it again.",
        );
      if (error === "invalid_client" || error === "unauthorized_client") {
        throw new HayzenRpcError(
          "Unavailable",
          "This build's Google sign-in setup was rejected by Google.",
        );
      }
      throw new HayzenRpcError("Unavailable", describeGoogleAuthError(error));
    }
    if (!isTokenResponse(raw) || raw.token_type.toLowerCase() !== "bearer") {
      throw new HayzenRpcError("Internal", "Google returned an invalid token response.");
    }
    return raw;
  }

  async function runSignIn(signal: AbortSignal): Promise<ClassroomCredentials> {
    const client = requireClient();
    const gen = generation;
    const previous = await readCredentials();
    const state = randomToken(32);
    const nonce = randomToken(16);
    const verifier = randomToken(64);
    const challenge = b64url(createHash("sha256").update(verifier).digest());

    let settle!: { resolve: (u: URL) => void; reject: (e: Error) => void };
    const callback = new Promise<URL>((resolve, reject) => {
      settle = { resolve, reject };
    });
    callback.catch(() => undefined);
    let callbackRes: http.ServerResponse | undefined;
    let used = false;
    const server = http.createServer((req, res) => {
      let url: URL;
      try {
        url = new URL(req.url ?? "/", "http://127.0.0.1");
      } catch {
        res.writeHead(400).end();
        return;
      }
      if (req.method !== "GET" || url.pathname !== "/") {
        res.writeHead(404).end();
        return;
      }
      if (used) {
        res.writeHead(410).end("Sign-in is no longer active.");
        return;
      }
      if (url.searchParams.get("state") !== state) {
        res.writeHead(400).end("This response does not belong to the active sign-in.");
        return;
      }
      used = true;
      callbackRes = res;
      settle.resolve(url);
    });
    const onAbort = () =>
      settle.reject(new HayzenRpcError("Conflict", "Google sign-in was cancelled."));
    const timer = setTimeout(
      () =>
        settle.reject(
          new HayzenRpcError(
            "Unavailable",
            "Google sign-in timed out. If Google said your school must approve Hayzen, ask your school's IT team, or add work by hand.",
          ),
        ),
      timeoutMs,
    );
    signal.addEventListener("abort", onAbort, { once: true });

    let outcome: { ok: boolean; message: string } = {
      ok: false,
      message: "Return to Hayzen and try again.",
    };
    try {
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () => resolve());
      });
      const address = server.address();
      if (!address || typeof address === "string") {
        throw new HayzenRpcError("Internal", "Could not start the local sign-in callback.");
      }
      const redirectUri = `http://127.0.0.1:${address.port}`;
      const authUrl = new URL(AUTH_ENDPOINT);
      authUrl.search = new URLSearchParams({
        client_id: client.clientId,
        redirect_uri: redirectUri,
        response_type: "code",
        scope: ["openid", "email", ...CLASSROOM_SCOPES].join(" "),
        state,
        nonce,
        code_challenge: challenge,
        code_challenge_method: "S256",
        access_type: "offline",
        // Always show consent so Google returns a refresh token even on a second connect.
        prompt: "consent",
        ...(previous?.email ? { login_hint: previous.email } : {}),
      }).toString();
      if (signal.aborted) throw new HayzenRpcError("Conflict", "Google sign-in was cancelled.");
      await openBrowser(authUrl.toString());
      const returned = await callback;

      const error = returned.searchParams.get("error");
      if (error) throw unauthorized(describeGoogleAuthError(error));
      const code = returned.searchParams.get("code");
      if (!code) throw unauthorized("Google didn't return a sign-in code. Try again.");

      const tokens = await tokenRequest(
        new URLSearchParams({
          grant_type: "authorization_code",
          client_id: client.clientId,
          ...(client.clientSecret ? { client_secret: client.clientSecret } : {}),
          code,
          code_verifier: verifier,
          redirect_uri: redirectUri,
        }),
        signal,
      );
      if (gen !== generation || signal.aborted)
        throw new HayzenRpcError("Conflict", "Google sign-in was cancelled.");
      const scopes = (tokens.scope ?? "").split(/\s+/).filter(Boolean);
      const missing = REQUIRED_SCOPES.filter((s) => !scopes.includes(s));
      if (scopes.length > 0 && missing.length > 0) {
        throw unauthorized(
          "Hayzen needs permission to see your classes and your own classwork. Connect again and leave those boxes ticked.",
        );
      }
      const creds: ClassroomCredentials = {
        accessToken: tokens.access_token,
        refreshToken: tokens.refresh_token ?? previous?.refreshToken ?? null,
        expiresAt: now() + tokens.expires_in * 1000,
        email: emailFromIdToken(tokens.id_token, nonce) ?? previous?.email ?? null,
        scopes,
      };
      await deps.secrets.set(CLASSROOM_SECRET_KEY, JSON.stringify(creds));
      outcome = { ok: true, message: "You can close this tab and return to Hayzen." };
      return creds;
    } catch (err) {
      if (err instanceof HayzenRpcError && err.code !== "Conflict")
        outcome = { ok: false, message: err.message };
      throw err;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      if (callbackRes && !callbackRes.writableEnded) {
        await new Promise<void>((resolve) => {
          callbackRes!
            .writeHead(outcome.ok ? 200 : 400, {
              "content-type": "text/html; charset=utf-8",
              "cache-control": "no-store",
              "referrer-policy": "no-referrer",
              "x-content-type-options": "nosniff",
            })
            .end(CALLBACK_PAGE(outcome.ok, outcome.message), () => resolve());
        });
      }
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }

  async function signIn(signal?: AbortSignal): Promise<ClassroomCredentials> {
    if (inFlight) return inFlight.promise;
    const controller = new AbortController();
    const onExternal = () => controller.abort();
    if (signal) {
      if (signal.aborted) controller.abort();
      else signal.addEventListener("abort", onExternal, { once: true });
    }
    const promise = runSignIn(controller.signal).finally(() => {
      signal?.removeEventListener("abort", onExternal);
      inFlight = undefined;
    });
    inFlight = { controller, promise };
    return promise;
  }

  async function refresh(creds: ClassroomCredentials): Promise<ClassroomCredentials> {
    const client = requireClient();
    const gen = generation;
    if (!creds.refreshToken) {
      await deps.secrets.delete(CLASSROOM_SECRET_KEY);
      throw unauthorized("Your Google Classroom connection expired. Connect it again.");
    }
    let tokens: TokenResponse;
    try {
      tokens = await tokenRequest(
        new URLSearchParams({
          grant_type: "refresh_token",
          client_id: client.clientId,
          ...(client.clientSecret ? { client_secret: client.clientSecret } : {}),
          refresh_token: creds.refreshToken,
        }),
      );
    } catch (err) {
      if (err instanceof HayzenRpcError && err.code === "Unauthorized")
        await deps.secrets.delete(CLASSROOM_SECRET_KEY);
      throw err;
    }
    if (gen !== generation) throw unauthorized("Google Classroom was disconnected.");
    const next: ClassroomCredentials = {
      ...creds,
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token ?? creds.refreshToken,
      expiresAt: now() + tokens.expires_in * 1000,
      scopes: tokens.scope ? tokens.scope.split(/\s+/).filter(Boolean) : creds.scopes,
    };
    await deps.secrets.set(CLASSROOM_SECRET_KEY, JSON.stringify(next));
    return next;
  }

  async function getAccessToken(opts?: { readonly forceRefresh?: boolean }): Promise<string> {
    const creds = await readCredentials();
    if (!creds) throw unauthorized("Connect Google Classroom in Settings to sync it.");
    if (!opts?.forceRefresh && creds.expiresAt - now() > REFRESH_SKEW_MS) return creds.accessToken;
    refreshing ??= refresh(creds).finally(() => {
      refreshing = undefined;
    });
    return (await refreshing).accessToken;
  }

  async function signOut(): Promise<void> {
    generation += 1;
    inFlight?.controller.abort();
    refreshing = undefined;
    const creds = await readCredentials();
    await deps.secrets.delete(CLASSROOM_SECRET_KEY);
    const token = creds?.refreshToken ?? creds?.accessToken;
    if (token) {
      // Best effort: the local tokens are already gone even if Google is unreachable.
      await fetchImpl(REVOKE_ENDPOINT, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ token }).toString(),
        signal: AbortSignal.timeout(10_000),
      }).catch(() => undefined);
    }
  }

  return {
    configured: deps.client !== null,
    inProgress: () => inFlight !== undefined,
    signIn,
    cancelSignIn: () => inFlight?.controller.abort(),
    signOut,
    readCredentials,
    getAccessToken,
  };
}
