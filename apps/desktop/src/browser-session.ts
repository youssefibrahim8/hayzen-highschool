import { app, BrowserWindow, session, type Session } from "electron";
import type { ConnectionProvider, UniversityId } from "@hayzen/contracts";
import {
  auditEntryUrl,
  classifySsoPageState,
  getUniversity,
  isBannerSessionExpired,
  isPeopleSoftSessionExpired,
  isBrightspaceHomeUrl,
  isSessionLmsHomeUrl,
  isBrightspaceLms,
  lmsHomeUrl,
  type UniversityProfile,
  lmsOrigin,
  isPlatformSignInCompleteUrl,
  isPortalOriginReady,
  isSsoLogoutUrl,
  KeyedLock,
  sisEntryUrl,
} from "@hayzen/core";
import { buildMoodleApiScript } from "./moodle-session-fetch.js";
import { moodleCoursesCall, moodleResponseData } from "@hayzen/core/moodle";
import { canvasCoursesPath } from "@hayzen/core/canvas";
import { buildCanvasApiScript } from "./canvas-session-fetch.js";
import type {
  BrightspaceBridge,
  BrightspaceFetchResult,
  PortalFetchOptions,
  PortalFetchResult,
} from "@hayzen/server";
import {
  pickSessionCookies,
  toCookieSetDetails,
  type SessionCookieVault,
} from "./session-cookie-vault.js";

const PARTITION_PREFIX = "persist:hayzen-brightspace-";

const GREASE_CHARS = [" ", "(", ":", "-", ".", "/", ")", ";", "=", "?", "_"];
const GREASE_VERSIONS = ["8", "99", "24"];

/**
 * Low-entropy Sec-CH-UA client hints matching Chromium (adapted from t3code BrowserSession.ts:74-93).
 * Ensures Microsoft Entra / Duo / Brightspace SSO never sees an Electron UA mismatch.
 */
function lowEntropyClientHints(
  chromeVersion: string,
  platform: NodeJS.Platform,
): Record<string, string> {
  const major = Number.parseInt(chromeVersion, 10) || 136;
  const grease = `"Not${GREASE_CHARS[major % 11]}A${GREASE_CHARS[(major + 1) % 11]}Brand";v="${GREASE_VERSIONS[major % 3]}"`;
  const chromium = `"Chromium";v="${major}"`;
  return {
    "sec-ch-ua": major % 2 === 0 ? `${grease}, ${chromium}` : `${chromium}, ${grease}`,
    "sec-ch-ua-mobile": "?0",
    "sec-ch-ua-platform": `"${platform === "darwin" ? "macOS" : platform === "win32" ? "Windows" : "Linux"}"`,
  };
}

function chromeUserAgent(nativeUserAgent: string, chromeVersion: string): string {
  const major = Number.parseInt(chromeVersion, 10) || 136;
  return nativeUserAgent.replace(
    /\(KHTML, like Gecko\) .* Safari\/537\.36$/,
    `(KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`,
  );
}

/**
 * Permissions required by modern university SSO / MFA / WebAuthn flows (Duo Universal Prompt,
 * Microsoft Entra passkeys, Windows Hello, 3rd-party IdP iframe storage access).
 */
const ALLOWED_PERMISSIONS = new Set([
  "clipboard-sanitized-write",
  "fullscreen",
  "notifications",
  "publickey-credentials-get",
  "publickey-credentials-create",
  "storage-access",
  "top-level-storage-access",
]);

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * The sign-in window has no address bar, so its title names the site the student is typing a
 * password into. The URL parser returns hostnames in ASCII (punycode), so a look-alike Unicode
 * domain cannot read as the real one.
 */
export function signInWindowTitle(baseTitle: string, pageUrl: string): string {
  try {
    const url = new URL(pageUrl);
    if (url.protocol === "https:" && url.hostname) return `${url.hostname} · ${baseTitle}`;
    if (url.protocol === "http:" && url.hostname)
      return `Not secure: ${url.hostname} · ${baseTitle}`;
  } catch {
    // Not a web page (blank, data: error page): the plain title is right.
  }
  return baseTitle;
}

const ERR_CONNECTION_RESET = -101;

/** Self-contained load-error view so a failed or crashed sign-in page never leaves a dead black window. */
function buildSignInErrorPageDataUrl(page: {
  readonly title: string;
  readonly detail: string;
  readonly guidance: string;
  readonly failedUrl: string;
  readonly retryUrl: string;
}): string {
  const safeTitle = escapeHtml(page.title);
  const safeDetail = escapeHtml(page.detail);
  const safeGuidance = escapeHtml(page.guidance);
  const safeFailedUrl = escapeHtml(page.failedUrl);
  const safeRetryUrl = escapeHtml(page.retryUrl);
  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${safeTitle}</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      display: grid;
      place-items: center;
      background: #f6f7f9;
      color: #18181b;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      padding: 24px;
    }
    .card {
      max-width: 460px;
      width: 100%;
      background: #ffffff;
      border: 1px solid #e4e4e7;
      border-radius: 12px;
      padding: 24px;
      box-shadow: 0 4px 20px rgba(0, 0, 0, 0.06);
    }
    h1 { margin: 0 0 8px; font-size: 18px; font-weight: 600; }
    p { margin: 0 0 12px; font-size: 13px; line-height: 1.5; color: #52525b; }
    .meta {
      background: #fafafa;
      border: 1px solid #e4e4e7;
      border-radius: 8px;
      padding: 10px 12px;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 12px;
      color: #b91c1c;
      word-break: break-word;
      margin-bottom: 16px;
    }
    .actions { display: flex; gap: 10px; align-items: center; }
    a.btn {
      display: inline-block;
      background: #18181b;
      color: #ffffff;
      text-decoration: none;
      font-size: 13px;
      font-weight: 500;
      padding: 9px 16px;
      border-radius: 8px;
    }
    a.btn:hover { background: #27272a; }
  </style>
</head>
<body>
  <div class="card">
    <h1>${safeTitle}</h1>
    <p>${safeGuidance}</p>
    <div class="meta">${safeDetail}<br/>${safeFailedUrl}</div>
    <div class="actions">
      <a class="btn" href="${safeRetryUrl}">Try again</a>
    </div>
  </div>
</body>
</html>`;
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

interface AcquireWindowResult {
  readonly win: BrowserWindow | null;
  readonly redirectedToSso: boolean;
  readonly landedUrl: string;
}

interface OriginWindowSlot {
  readonly key: string;
  readonly universityId: UniversityId;
  readonly origin: string;
  win: BrowserWindow | null;
  acquiring: Promise<AcquireWindowResult> | null;
  inFlight: number;
  idleTimer: ReturnType<typeof setTimeout> | undefined;
  generation: number;
}

/** A portal or API request that never answers must not keep the hidden sync window (and the sync) alive forever. */
const PAGE_FETCH_TIMEOUT_MS = 60_000;

/**
 * Persistent Electron BrowserSession + low-RAM BrightspaceBridge.
 *
 * Why same-origin execution inside short-lived hidden BrowserWindows during sync:
 * Brightspace sets SameSite=Lax/Strict session cookies (d2lSessionVal / d2lSecureSessionVal)
 * that Chromium omits on out-of-page `session.fetch()` calls from Electron main, causing HTTP 403.
 * Running `fetch(apiPath, { credentials: "include" })` inside a dedicated hidden same-origin window
 * per origin (never shared between Brightspace, SIS, and Audit) makes every call a genuine
 * same-origin Chromium request without concurrent callers clobbering each other's navigation.
 * Destroying all hidden windows in `endSync()` keeps idle RAM overhead at 0 MB.
 */
export function createElectronBrightspaceBridge(
  getParentWindow: () => BrowserWindow | null,
  cookieVault?: SessionCookieVault,
): BrightspaceBridge & { getReadySession: (id: UniversityId) => Promise<Session> } {
  const configuredPartitions = new Map<string, Session>();
  /** Resolves once the vault's saved session cookies are back in the partition. */
  const restoredPartitions = new Map<string, Promise<void>>();
  const cookieVaultHandles = new Map<
    string,
    {
      readonly save: () => Promise<void>;
      readonly beginClear: () => void;
      readonly endClear: () => void;
    }
  >();
  const windowSlots = new Map<string, OriginWindowSlot>();
  const slotLocks = new KeyedLock();
  let activeSignInWindow: BrowserWindow | null = null;

  const partitionOf = (universityId: UniversityId) =>
    `${PARTITION_PREFIX}${getUniversity(universityId).id}`;

  const getPersistentSession = (universityId: UniversityId): Session => {
    const safeUniId = getUniversity(universityId).id;
    const partition = partitionOf(universityId);
    const cached = configuredPartitions.get(partition);
    if (cached) return cached;

    const nativeUa = app.userAgentFallback;
    const cleanUa = chromeUserAgent(nativeUa, process.versions.chrome);
    if (cleanUa !== nativeUa) {
      session.defaultSession.setUserAgent(nativeUa);
      app.userAgentFallback = cleanUa;
    }

    const bsSession = session.fromPartition(partition);
    bsSession.setUserAgent(cleanUa);

    const clientHints = lowEntropyClientHints(process.versions.chrome, process.platform);
    bsSession.webRequest.onBeforeSendHeaders(
      { urls: ["https://*/*"] },
      ({ requestHeaders }, callback) => {
        if (!Object.keys(requestHeaders).some((k) => k.toLowerCase() === "sec-ch-ua")) {
          callback({ requestHeaders: { ...requestHeaders, ...clientHints } });
          return;
        }
        callback({});
      },
    );

    bsSession.setPermissionRequestHandler((_wc, permission, callback) => {
      callback(ALLOWED_PERMISSIONS.has(permission));
    });
    bsSession.setPermissionCheckHandler((_wc, permission) => {
      return ALLOWED_PERMISSIONS.has(permission);
    });

    configuredPartitions.set(partition, bsSession);
    restoredPartitions.set(partition, restoreSessionCookies(bsSession, partition, safeUniId));
    return bsSession;
  };

  const restoreSessionCookies = async (
    bsSession: Session,
    partition: string,
    key: string,
  ): Promise<void> => {
    if (!cookieVault) return;
    const vault = cookieVault;
    try {
      const saved = vault.load(key);
      await Promise.all(
        saved.map((c) => bsSession.cookies.set(toCookieSetDetails(c)).catch(() => undefined)),
      );
    } catch {
      // A broken snapshot only means signing in again.
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    let version = 0;
    let clearingCount = 0;
    const cancelPending = () => {
      clearTimeout(timer);
      timer = undefined;
    };
    const save = async () => {
      if (clearingCount > 0) return;
      cancelPending();
      const v = ++version;
      try {
        const cookies = pickSessionCookies(await bsSession.cookies.get({}));
        if (clearingCount > 0 || version !== v) return;
        vault.save(key, cookies);
      } catch {
        // Non-fatal: the next cookie change retries.
      }
    };
    cookieVaultHandles.set(partition, {
      save,
      beginClear() {
        clearingCount += 1;
        version += 1;
        cancelPending();
      },
      endClear() {
        clearingCount = Math.max(0, clearingCount - 1);
        version += 1;
        cancelPending();
      },
    });
    bsSession.cookies.on("changed", (_event, cookie) => {
      // Cookies with an expiry already survive restarts in Chromium's own store.
      if (clearingCount > 0 || cookie.expirationDate !== undefined) return;
      cancelPending();
      timer = setTimeout(() => void save(), 1_000);
    });
  };

  /** Every caller that reads or sends cookies goes through here so a restore never races a request. */
  const getReadySession = async (universityId: UniversityId): Promise<Session> => {
    const bsSession = getPersistentSession(universityId);
    await restoredPartitions.get(partitionOf(universityId));
    return bsSession;
  };

  const brightspaceSlotKey = (universityId: UniversityId) => `brightspace:${universityId}`;
  const portalSlotKey = (universityId: UniversityId, origin: string) =>
    `portal:${universityId}:${origin}`;

  const getOrCreateSlot = (
    key: string,
    universityId: UniversityId,
    origin: string,
  ): OriginWindowSlot => {
    let slot = windowSlots.get(key);
    if (!slot) {
      slot = {
        key,
        universityId,
        origin,
        win: null,
        acquiring: null,
        inFlight: 0,
        idleTimer: undefined,
        generation: 0,
      };
      windowSlots.set(key, slot);
    }
    return slot;
  };

  const destroySlot = (slot: OriginWindowSlot) => {
    clearTimeout(slot.idleTimer);
    slot.idleTimer = undefined;
    slot.generation += 1;
    slot.acquiring = null;
    const w = slot.win;
    slot.win = null;
    if (w && !w.isDestroyed()) w.destroy();
  };

  const destroyAllSyncWindows = (onlyUniversityId?: UniversityId) => {
    for (const [key, slot] of Array.from(windowSlots.entries())) {
      if (onlyUniversityId && slot.universityId !== onlyUniversityId) continue;
      destroySlot(slot);
      windowSlots.delete(key);
    }
  };

  const scheduleSlotIdleTeardown = (slot: OriginWindowSlot, delayMs: number) => {
    clearTimeout(slot.idleTimer);
    slot.idleTimer = undefined;
    if (slot.inFlight > 0 || slot.acquiring) return;
    slot.idleTimer = setTimeout(() => {
      if (slot.inFlight > 0 || slot.acquiring) return;
      destroySlot(slot);
      if (windowSlots.get(slot.key) === slot) {
        windowSlots.delete(slot.key);
      }
    }, delayMs);
  };

  const createHiddenWindow = (bsSession: Session): BrowserWindow => {
    const win = new BrowserWindow({
      width: 1024,
      height: 700,
      show: false,
      webPreferences: {
        session: bsSession,
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        backgroundThrottling: false,
      },
    });
    // Untrusted portal HTML loaded in hidden sync windows must never pop up visible windows.
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    // Refuse SSO sign-out targets before any request is sent; did-* events fire too late to stop the request.
    const refuseLogout = (evt: Electron.Event, url: string) => {
      if (isSsoLogoutUrl(url)) evt.preventDefault();
    };
    win.webContents.on("will-navigate", refuseLogout);
    win.webContents.on("will-redirect", refuseLogout);
    return win;
  };

  const executeSameOriginFetch = async (
    win: BrowserWindow,
    apiPath: string,
  ): Promise<BrightspaceFetchResult> => {
    if (win.isDestroyed()) {
      return { status: 0, data: null, isJson: false, redirectedToSso: false };
    }
    if (!apiPath.startsWith("/") || apiPath.startsWith("//") || apiPath.startsWith("/\\")) {
      return { status: 0, data: null, isJson: false, redirectedToSso: false };
    }
    const script = `(async () => {
      try {
        const r = await fetch(${JSON.stringify(apiPath)}, {
          method: "GET",
          credentials: "include",
          redirect: "manual",
          headers: { accept: "application/json" },
          signal: AbortSignal.timeout(${PAGE_FETCH_TIMEOUT_MS}),
        });
        if (r.type === "opaqueredirect" || (r.status >= 300 && r.status < 400)) {
          return { status: r.status || 302, data: null, isJson: false, redirectedToSso: true };
        }
        if (r.status === 401) {
          return { status: 401, data: null, isJson: false, redirectedToSso: true };
        }
        const ct = r.headers.get("content-type") || "";
        const text = await r.text();
        if (!ct.includes("json")) {
          const loginHtml = /<html|sign\\s*in|microsoftonline|duosecurity|d2l\\/login/i.test(text.slice(0, 2000));
          return { status: r.status, data: null, isJson: false, redirectedToSso: loginHtml };
        }
        try {
          return { status: r.status, data: JSON.parse(text), isJson: true, redirectedToSso: false };
        } catch {
          return { status: r.status, data: null, isJson: false, redirectedToSso: false };
        }
      } catch {
        return { status: 0, data: null, isJson: false, redirectedToSso: false };
      }
    })()`;
    try {
      return (await win.webContents.executeJavaScript(script, true)) as BrightspaceFetchResult;
    } catch {
      return { status: 0, data: null, isJson: false, redirectedToSso: false };
    }
  };

  const executeLmsFetch = async (
    win: BrowserWindow,
    uni: UniversityProfile,
    apiPath: string,
  ): Promise<BrightspaceFetchResult> => {
    const empty: BrightspaceFetchResult = {
      status: 0,
      data: null,
      isJson: false,
      redirectedToSso: false,
    };
    if (win.isDestroyed()) return empty;
    const script =
      uni.lms?.driver === "moodle_lms"
        ? buildMoodleApiScript(uni.lms, apiPath)
        : buildCanvasApiScript(lmsOrigin(uni), apiPath);
    if (!script) return empty;
    try {
      // Separate world so same-origin page scripts cannot tamper with this fetch.
      return (await win.webContents.executeJavaScriptInIsolatedWorld(1001, [
        { code: script },
      ])) as BrightspaceFetchResult;
    } catch {
      return empty;
    }
  };

  const verifyLmsSession = async (win: BrowserWindow, uni: UniversityProfile): Promise<boolean> => {
    if (uni.lms?.driver === "moodle_lms") {
      const result = moodleResponseData((await executeLmsFetch(win, uni, moodleCoursesCall)).data);
      return (
        "data" in result && Array.isArray((result.data as { courses?: unknown } | null)?.courses)
      );
    }
    const result = await executeLmsFetch(
      win,
      uni,
      canvasCoursesPath.replace("per_page=50", "per_page=1"),
    );
    return result.status === 200 && result.isJson && Array.isArray(result.data);
  };

  const verifyAuthenticatedInWindow = async (win: BrowserWindow): Promise<boolean> => {
    const versions = await executeSameOriginFetch(win, "/d2l/api/versions/");
    if (versions.status !== 200 || !versions.isJson || !Array.isArray(versions.data)) return false;
    const lp = (versions.data as Array<{ ProductCode?: string; LatestVersion?: string }>).find(
      (v) => v.ProductCode === "lp",
    )?.LatestVersion;
    if (!lp || !/^\d+\.\d+$/.test(lp)) return false;
    const whoami = await executeSameOriginFetch(win, `/d2l/api/lp/${lp}/users/whoami`);
    return whoami.status === 200 && whoami.isJson && !whoami.redirectedToSso;
  };

  interface DomSsoInspection {
    readonly url: string;
    readonly hasSamlAutoPostForm: boolean;
    readonly hasInteractiveLoginPrompt: boolean;
    readonly isSsoButtonPresent: boolean;
    readonly hasBannerLogoutMarker: boolean;
  }

  const inspectSsoPage = async (
    win: BrowserWindow,
    ssoButtonPattern?: string,
  ): Promise<DomSsoInspection> => {
    if (win.isDestroyed()) {
      return {
        url: "",
        hasSamlAutoPostForm: false,
        hasInteractiveLoginPrompt: false,
        isSsoButtonPresent: false,
        hasBannerLogoutMarker: false,
      };
    }
    const script = `(() => {
      const url = location.href;
      const htmlHead = (document.documentElement?.innerHTML || "").slice(0, 2000);
      const hasBannerLogoutMarker =
        /wsignout1\\.0|Session timeout occurred/i.test(htmlHead) ||
        /<meta[^>]*http-equiv\\s*=\\s*["']?refresh["']?[^>]*twbkwbis\\.p_idm_logout/i.test(htmlHead) ||
        /location(?:\\.href|\\.replace)?\\s*(?:=|\\()[^;\\n]*twbkwbis\\.p_idm_logout/i.test(htmlHead);
      const forms = Array.from(document.forms || []);
      const hasSamlAutoPostForm = forms.some((f) => {
        const names = Array.from(f.elements || []).map((el) => (el.name || "").toLowerCase());
        const hasToken = names.some((n) => n === "samlresponse" || n === "samlrequest" || n === "wresult");
        const hasWsFed = names.includes("wa") && (names.includes("wctx") || names.includes("wresult"));
        const isHiddenPost = Boolean(f.name && /hiddenform/i.test(f.name) && (f.method || "").toLowerCase() === "post");
        return hasToken || hasWsFed || isHiddenPost;
      });
      const visibleLoginInputs = Array.from(
        document.querySelectorAll(
          'input[type="password"], input[type="email"], input[name="UserName"], input[name="userName"], input[name="loginfmt"], input[name="j_username"]'
        ),
      ).filter((el) => {
        const style = getComputedStyle(el);
        return style.display !== "none" && style.visibility !== "hidden" && el.offsetParent !== null;
      });
      const hasDuo = Boolean(document.querySelector('iframe[src*="duosecurity"], form[action*="duosecurity"], #duo_iframe'));
      const hasAccountPicker = Boolean(document.querySelector('#tilesHolder, [data-test-id="tile"]'));
      const hasInteractiveLoginPrompt = !hasSamlAutoPostForm && (visibleLoginInputs.length > 0 || hasDuo || hasAccountPicker);
      const pattern = ${JSON.stringify(ssoButtonPattern ?? null)};
      let isSsoButtonPresent = false;
      if (pattern) {
        try {
          const re = new RegExp(pattern, "i");
          isSsoButtonPresent = Array.from(document.querySelectorAll("button, a")).some((el) =>
            re.test(el.textContent || ""),
          );
        } catch {
          isSsoButtonPresent = false;
        }
      }
      return { url, hasSamlAutoPostForm, hasInteractiveLoginPrompt, isSsoButtonPresent, hasBannerLogoutMarker };
    })()`;
    try {
      return (await win.webContents.executeJavaScript(script, true)) as DomSsoInspection;
    } catch {
      return {
        url: win.isDestroyed() ? "" : win.webContents.getURL(),
        hasSamlAutoPostForm: false,
        hasInteractiveLoginPrompt: false,
        isSsoButtonPresent: false,
        hasBannerLogoutMarker: false,
      };
    }
  };

  /**
   * Event-driven SSO redirect chain waiter.
   * Follows HTTP redirects, ADFS/SAML/WS-Fed auto-POST forms, and optional Brightspace SSO buttons
   * until either the target origin settles authenticated or an interactive IdP prompt is reached.
   */
  const waitForSsoChain = (
    win: BrowserWindow,
    opts: {
      readonly entryUrl: string;
      readonly expectedOrigin: string;
      readonly universityId: UniversityId;
      readonly isBrightspace: boolean;
      readonly sessionOnly?: boolean;
      readonly ssoButtonPattern?: string | undefined;
      readonly isCancelled: () => boolean;
      readonly signal?: AbortSignal | undefined;
      readonly timeoutMs?: number | undefined;
    },
  ): Promise<{
    readonly outcome: "landed" | "needs_reauth" | "load_error" | "cancelled";
    readonly landedUrl: string;
  }> => {
    return new Promise((resolve) => {
      let settled = false;
      let ssoButtonClicked = false;
      let autoPostNudgeCount = 0;
      let pendingTimer: ReturnType<typeof setTimeout> | undefined;
      const wc = win.webContents;

      const clearPendingTimer = () => {
        if (pendingTimer !== undefined) {
          clearTimeout(pendingTimer);
          pendingTimer = undefined;
        }
      };

      const finish = (
        outcome: "landed" | "needs_reauth" | "load_error" | "cancelled",
        landedUrl?: string,
      ) => {
        if (settled) return;
        settled = true;
        clearPendingTimer();
        clearTimeout(overallTimer);
        opts.signal?.removeEventListener("abort", onAbort);
        if (!win.isDestroyed()) {
          wc.removeListener("did-start-navigation", onStartNav);
          wc.removeListener("will-navigate", onWillNav);
          wc.removeListener("will-redirect", onWillNav);
          wc.removeListener("did-redirect-navigation", onRedirectNav);
          wc.removeListener("did-finish-load", onFinishLoad);
          wc.removeListener("did-fail-load", onFailLoad);
          wc.removeListener("render-process-gone", onGone);
          win.removeListener("closed", onClosed);
        }
        const finalUrl = landedUrl ?? (win.isDestroyed() ? "" : wc.getURL());
        resolve({ outcome, landedUrl: finalUrl });
      };

      const shouldBlock = (url: string): boolean => {
        if (isSsoLogoutUrl(url)) return true;
        if (!opts.sessionOnly) return false;
        try {
          const parsed = new URL(url);
          return (
            parsed.origin !== opts.expectedOrigin || /^\/logout(?:\/|$)/i.test(parsed.pathname)
          );
        } catch {
          return true;
        }
      };

      const onAbort = () => finish("cancelled", "");
      const onClosed = () => finish("cancelled", "");
      const onGone = () => finish("load_error", "");

      const onStartNav = (
        _evt: Electron.Event,
        url: string,
        _isInPlace: boolean,
        isMainFrame: boolean,
      ) => {
        if (!isMainFrame || settled) return;
        clearPendingTimer();
        // Never follow Banner's p_idm_logout / wsignout1.0 global sign-out bounce!
        if (shouldBlock(url)) {
          if (!win.isDestroyed()) wc.stop();
          finish("needs_reauth", url);
        }
      };

      // Main-frame navigations and redirects only; a logout target is refused here, before its request goes out.
      const onWillNav = (
        evt: Electron.Event,
        url: string,
        _isInPlace?: boolean,
        isMainFrame = true,
      ) => {
        if (!isMainFrame || settled || !shouldBlock(url)) return;
        evt.preventDefault();
        finish("needs_reauth", url);
      };

      const onRedirectNav = (
        _evt: Electron.Event,
        url: string,
        _isInPlace: boolean,
        isMainFrame: boolean,
      ) => {
        if (!isMainFrame || settled) return;
        clearPendingTimer();
        if (shouldBlock(url)) {
          if (!win.isDestroyed()) wc.stop();
          finish("needs_reauth", url);
        }
      };

      const onFailLoad = (
        _evt: Electron.Event,
        errorCode: number,
        _errorDescription: string,
        validatedURL: string,
        isMainFrame: boolean,
      ) => {
        if (!isMainFrame || settled) return;
        // -3 is ERR_ABORTED, which Chromium emits normally during redirect/form-submit handoffs.
        if (errorCode === -3) return;
        finish("load_error", validatedURL);
      };

      const onFinishLoad = () => {
        if (settled) return;
        if (opts.isCancelled() || win.isDestroyed()) {
          finish("cancelled", "");
          return;
        }
        void (async () => {
          if (opts.sessionOnly) {
            const url = wc.getURL();
            // Only the interactive sign-in window may navigate an IdP. The API call in the
            // existing same-origin session, not the landing page's URL, verifies authorization.
            const ready = isSessionLmsHomeUrl(url, getUniversity(opts.universityId));
            finish(ready ? "landed" : "needs_reauth", url);
            return;
          }
          const dom = await inspectSsoPage(win, opts.ssoButtonPattern);
          if (settled) return;
          if (opts.isCancelled() || win.isDestroyed()) {
            finish("cancelled", "");
            return;
          }

          const state = classifySsoPageState({
            url: dom.url,
            expectedOrigin: opts.expectedOrigin,
            universityId: opts.universityId,
            isBrightspace: opts.isBrightspace,
            hasSamlAutoPostForm: dom.hasSamlAutoPostForm,
            hasInteractiveLoginPrompt: dom.hasInteractiveLoginPrompt,
            isSsoButtonPresent: dom.isSsoButtonPresent,
            ssoButtonAlreadyClicked: ssoButtonClicked,
            hasBannerLogoutMarker: dom.hasBannerLogoutMarker,
          });

          if (state === "logout_bounce") {
            finish("needs_reauth", dom.url);
            return;
          }

          if (state === "landed") {
            if (opts.isBrightspace) {
              // Brightspace /d2l/home returns an HTTP 200 JS-redirect stub when unauthenticated.
              // Verify real API auth before accepting /d2l/home as landed.
              const authed = await verifyAuthenticatedInWindow(win).catch(() => false);
              if (settled) return;
              if (opts.isCancelled() || win.isDestroyed()) {
                finish("cancelled", "");
                return;
              }
              if (authed) {
                finish("landed", dom.url);
              } else {
                // Wait for Brightspace's client-side redirect to /d2l/login (cancelled on next nav).
                clearPendingTimer();
                pendingTimer = setTimeout(() => {
                  if (!settled) finish("needs_reauth", win.isDestroyed() ? dom.url : wc.getURL());
                }, 3_000);
              }
              return;
            }
            // Brief settle so immediate SPA/client-side redirects (e.g. uAchieve /dashboard -> SAML) aren't missed.
            clearPendingTimer();
            pendingTimer = setTimeout(() => {
              if (settled) return;
              if (opts.isCancelled() || win.isDestroyed()) {
                finish("cancelled", "");
                return;
              }
              if (wc.isLoading()) return;
              const cur = wc.getURL();
              if (isPortalOriginReady(cur, opts.expectedOrigin)) {
                finish("landed", cur);
              }
            }, 400);
            return;
          }

          if (state === "transit_autopost") {
            // ADFS / SAML / WS-Fed auto-POST form in flight: let onload submit it, nudging once if idle.
            clearPendingTimer();
            if (autoPostNudgeCount < 3) {
              pendingTimer = setTimeout(() => {
                if (settled) return;
                if (opts.isCancelled() || win.isDestroyed()) {
                  finish("cancelled", "");
                  return;
                }
                if (wc.isLoading()) return;
                autoPostNudgeCount += 1;
                void wc
                  .executeJavaScript(
                    `(() => {
                      const f = document.forms && document.forms[0];
                      if (f && typeof f.submit === "function") f.submit();
                    })()`,
                    true,
                  )
                  .catch(() => undefined);
              }, 350);
            }
            return;
          }

          if (state === "transit_sso_button" && opts.ssoButtonPattern) {
            ssoButtonClicked = true;
            const pattern = opts.ssoButtonPattern;
            const clicked = await wc
              .executeJavaScript(
                `(() => {
                  const btn = Array.from(document.querySelectorAll('button, a')).find((el) =>
                    new RegExp(${JSON.stringify(pattern)}, 'i').test(el.textContent || ''),
                  );
                  if (btn) { btn.click(); return true; }
                  return false;
                })()`,
                true,
              )
              .catch(() => false);
            if (!clicked && !settled) {
              finish("needs_reauth", dom.url);
            }
            return;
          }

          if (state === "interactive_prompt") {
            // Confirm no immediate auto-navigation fires before declaring interactive sign-in required.
            clearPendingTimer();
            pendingTimer = setTimeout(() => {
              if (settled) return;
              if (opts.isCancelled() || win.isDestroyed()) {
                finish("cancelled", "");
                return;
              }
              if (wc.isLoading()) return;
              finish("needs_reauth", wc.getURL());
            }, 450);
            return;
          }

          // transit_other: wait for next hop, with an idle fallback so we don't hang until overall timeout.
          clearPendingTimer();
          pendingTimer = setTimeout(() => {
            if (settled) return;
            if (opts.isCancelled() || win.isDestroyed()) {
              finish("cancelled", "");
              return;
            }
            if (wc.isLoading()) return;
            const cur = wc.getURL();
            const isReady = opts.isBrightspace
              ? isBrightspaceHomeUrl(cur, opts.universityId)
              : isPortalOriginReady(cur, opts.expectedOrigin);
            finish(isReady ? "landed" : "needs_reauth", cur);
          }, 8_000);
        })();
      };

      const overallTimer = setTimeout(() => {
        if (settled) return;
        const cur = win.isDestroyed() ? "" : wc.getURL();
        const isReady = opts.sessionOnly
          ? isSessionLmsHomeUrl(cur, getUniversity(opts.universityId))
          : opts.isBrightspace
            ? isBrightspaceHomeUrl(cur, opts.universityId)
            : isPortalOriginReady(cur, opts.expectedOrigin);
        finish(isReady ? "landed" : "needs_reauth", cur);
      }, opts.timeoutMs ?? 25_000);

      if (opts.signal?.aborted || opts.isCancelled()) {
        finish("cancelled", "");
        return;
      }

      opts.signal?.addEventListener("abort", onAbort, { once: true });
      wc.on("will-navigate", onWillNav);
      wc.on("will-redirect", onWillNav);
      wc.on("did-start-navigation", onStartNav);
      wc.on("did-redirect-navigation", onRedirectNav);
      wc.on("did-finish-load", onFinishLoad);
      wc.on("did-fail-load", onFailLoad);
      wc.on("render-process-gone", onGone);
      win.on("closed", onClosed);

      win.loadURL(opts.entryUrl).catch(() => {
        // Redirects/aborts reject loadURL; real main-frame failures are handled via did-fail-load.
      });
    });
  };

  const acquireLmsWindow = async (
    universityId: UniversityId,
    forceRecreate = false,
    failedWin?: BrowserWindow,
    signal?: AbortSignal,
  ): Promise<AcquireWindowResult> => {
    const uni = getUniversity(universityId);
    const origin = lmsOrigin(uni);
    const sessionOnly = !isBrightspaceLms(uni);
    const home = (url: string) =>
      sessionOnly ? isSessionLmsHomeUrl(url, uni) : isBrightspaceHomeUrl(url, universityId);
    const slot = getOrCreateSlot(brightspaceSlotKey(universityId), universityId, origin);
    clearTimeout(slot.idleTimer);
    slot.idleTimer = undefined;

    // If caller wants to retry after a specific window failed, but another caller already
    // replaced that window with a fresh healthy one, reuse the fresh window.
    if (
      forceRecreate &&
      failedWin &&
      slot.win &&
      slot.win !== failedWin &&
      !slot.win.isDestroyed() &&
      home(slot.win.webContents.getURL())
    ) {
      return { win: slot.win, redirectedToSso: false, landedUrl: slot.win.webContents.getURL() };
    }

    if (
      !forceRecreate &&
      slot.win &&
      !slot.win.isDestroyed() &&
      home(slot.win.webContents.getURL())
    ) {
      return { win: slot.win, redirectedToSso: false, landedUrl: slot.win.webContents.getURL() };
    }

    // Deduplicate concurrent acquisitions on the same origin so callers never destroy each other's window.
    if (slot.acquiring) {
      return slot.acquiring;
    }

    const acquisition = slotLocks.run(slot.key, async (): Promise<AcquireWindowResult> => {
      if (
        !forceRecreate &&
        slot.win &&
        !slot.win.isDestroyed() &&
        home(slot.win.webContents.getURL())
      ) {
        return { win: slot.win, redirectedToSso: false, landedUrl: slot.win.webContents.getURL() };
      }
      if (
        forceRecreate &&
        failedWin &&
        slot.win &&
        slot.win !== failedWin &&
        !slot.win.isDestroyed() &&
        home(slot.win.webContents.getURL())
      ) {
        return { win: slot.win, redirectedToSso: false, landedUrl: slot.win.webContents.getURL() };
      }

      // Only destroy the previous window if no other request is actively executing inside it.
      if (slot.win) {
        if (slot.inFlight === 0 || slot.win.isDestroyed()) {
          const prev = slot.win;
          slot.win = null;
          if (!prev.isDestroyed()) prev.destroy();
        } else {
          // Another fetch is still in flight on this window; wait until it finishes before replacing.
          await new Promise<void>((resolve) => {
            const deadline = Date.now() + 5_000;
            const check = () => {
              if (slot.inFlight === 0 || Date.now() >= deadline) resolve();
              else setTimeout(check, 25);
            };
            check();
          });
          if (slot.win) {
            const prev = slot.win;
            slot.win = null;
            if (!prev.isDestroyed()) prev.destroy();
          }
        }
      }

      const gen = ++slot.generation;
      const bsSession = await getReadySession(universityId);
      const win = createHiddenWindow(bsSession);
      slot.win = win;

      let chain: Awaited<ReturnType<typeof waitForSsoChain>>;
      try {
        chain = await waitForSsoChain(win, {
          entryUrl: lmsHomeUrl(uni),
          expectedOrigin: origin,
          universityId,
          isBrightspace: !sessionOnly,
          sessionOnly,
          ssoButtonPattern:
            uni.lms?.driver === "brightspace_d2l" ? uni.lms.ssoButtonPattern : undefined,
          isCancelled: () => slot.generation !== gen,
          signal,
        });
      } catch (err) {
        if (slot.win === win) destroySlot(slot);
        else if (!win.isDestroyed()) win.destroy();
        throw err;
      }

      if (slot.generation !== gen || win.isDestroyed() || chain.outcome === "cancelled") {
        if (slot.win === win) destroySlot(slot);
        else if (!win.isDestroyed()) win.destroy();
        return { win: null, redirectedToSso: false, landedUrl: chain.landedUrl };
      }

      if (chain.outcome !== "landed") {
        if (slot.win === win) destroySlot(slot);
        else if (!win.isDestroyed()) win.destroy();
        return {
          win: null,
          redirectedToSso: chain.outcome === "needs_reauth",
          landedUrl: chain.landedUrl,
        };
      }
      return { win, redirectedToSso: false, landedUrl: chain.landedUrl };
    });

    slot.acquiring = acquisition;
    try {
      const res = await acquisition;
      return res;
    } finally {
      if (slot.acquiring === acquisition) {
        slot.acquiring = null;
      }
      // Safety net: if a caller (e.g. beginSync) never starts a fetch or crashes before endSync,
      // the hidden window still self-destructs to keep idle RAM at 0 MB.
      if (slot.win && !slot.win.isDestroyed() && slot.inFlight === 0 && !slot.acquiring) {
        scheduleSlotIdleTeardown(slot, 60_000);
      }
    }
  };

  const beginSync = async (universityId: UniversityId): Promise<void> => {
    if (isBrightspaceLms(getUniversity(universityId))) await acquireLmsWindow(universityId);
  };

  const endSync = async (): Promise<void> => {
    destroyAllSyncWindows();
  };

  const fetchJson = async (
    universityId: UniversityId,
    apiPath: string,
    signal?: AbortSignal,
  ): Promise<BrightspaceFetchResult> => {
    const runAttempt = async (
      forceRecreate: boolean,
      failedWin?: BrowserWindow,
    ): Promise<{ res: BrightspaceFetchResult; win: BrowserWindow | null }> => {
      if (signal?.aborted) {
        return { res: { status: 0, data: null, isJson: false, redirectedToSso: false }, win: null };
      }
      const { win, redirectedToSso } = await acquireLmsWindow(
        universityId,
        forceRecreate,
        failedWin,
        signal,
      );
      if (redirectedToSso) {
        return {
          res: { status: 401, data: null, isJson: false, redirectedToSso: true },
          win: null,
        };
      }
      if (!win || win.isDestroyed()) {
        return { res: { status: 0, data: null, isJson: false, redirectedToSso: false }, win: null };
      }

      const uni = getUniversity(universityId);
      const origin = lmsOrigin(uni);
      const slot = getOrCreateSlot(brightspaceSlotKey(universityId), universityId, origin);
      slot.inFlight += 1;
      clearTimeout(slot.idleTimer);
      slot.idleTimer = undefined;
      try {
        const res = !isBrightspaceLms(uni)
          ? await executeLmsFetch(win, uni, apiPath)
          : await executeSameOriginFetch(win, apiPath);
        return { res, win };
      } finally {
        slot.inFlight = Math.max(0, slot.inFlight - 1);
        if (slot.inFlight === 0) {
          scheduleSlotIdleTeardown(slot, 15_000);
        }
      }
    };

    const first = await runAttempt(false);
    if (first.res.status === 0 && !first.res.redirectedToSso && !signal?.aborted) {
      const second = await runAttempt(true, first.win ?? undefined);
      return second.res;
    }
    return first.res;
  };

  const hasSessionCookies = async (universityId: UniversityId): Promise<boolean> => {
    const uni = getUniversity(universityId);
    const bsSession = await getReadySession(universityId);
    const nowSec = Date.now() / 1000;
    const isLive = (c: Electron.Cookie) =>
      c.expirationDate === undefined || c.expirationDate > nowSec + 30;

    try {
      if (uni.lms?.driver === "moodle_lms") {
        const cookies = await bsSession.cookies.get({ url: lmsHomeUrl(uni) });
        return cookies.some((c) => isLive(c) && c.name.startsWith("MoodleSession") && !!c.value);
      }
      if (uni.lms?.driver === "canvas_lms") {
        const cookies = await bsSession.cookies.get({
          url: uni.lms.origin,
          name: "canvas_session",
        });
        return cookies.some((c) => isLive(c) && c.value.length > 0);
      }
      const bsCookies = await bsSession.cookies.get({ url: lmsOrigin(uni) });
      const hasBsSession = bsCookies.some(
        (c) => isLive(c) && /^d2l(?:Secure)?SessionVal$/i.test(c.name) && c.value.length > 0,
      );
      if (hasBsSession) return true;

      if (uni.ssoIdpHost) {
        const idpCookies = await bsSession.cookies.get({ url: `https://${uni.ssoIdpHost}/` });
        const hasIdpSession = idpCookies.some(
          (c) =>
            isLive(c) &&
            c.value.length > 0 &&
            /^(?:MSISAuth|ESTSAUTH|Saml|JSESSIONID|CASTGC|_shibsession_|ADFS)/i.test(c.name),
        );
        if (hasIdpSession) return true;
      }
      return false;
    } catch {
      return false;
    }
  };

  const checkSession = async (universityId: UniversityId): Promise<boolean> => {
    const slotKey = brightspaceSlotKey(universityId);
    const uni = getUniversity(universityId);
    const slot = getOrCreateSlot(slotKey, universityId, lmsOrigin(uni));
    try {
      const { win, redirectedToSso } = await acquireLmsWindow(universityId);
      if (redirectedToSso || !win) return false;
      slot.inFlight += 1;
      try {
        return !isBrightspaceLms(uni)
          ? await verifyLmsSession(win, uni)
          : await verifyAuthenticatedInWindow(win);
      } finally {
        slot.inFlight = Math.max(0, slot.inFlight - 1);
      }
    } catch {
      return false;
    } finally {
      if (slot.inFlight === 0) {
        destroySlot(slot);
        if (windowSlots.get(slotKey) === slot) {
          windowSlots.delete(slotKey);
        }
      }
    }
  };

  const openSignInWindow = async (
    universityId: UniversityId,
    platform: ConnectionProvider = "brightspace",
  ): Promise<void> => {
    if (activeSignInWindow && !activeSignInWindow.isDestroyed()) {
      activeSignInWindow.focus();
      return;
    }

    const bsSession = await getReadySession(universityId);
    const uni = getUniversity(universityId);
    const parent = getParentWindow();
    const safeParent = parent && !parent.isDestroyed() ? parent : null;

    let targetPlatform: ConnectionProvider = platform;
    let startUrl = lmsHomeUrl(uni);
    let windowTitle = `Sign in to ${uni.shortName} — Hayzen`;

    const sisStart = sisEntryUrl(uni);
    const auditStart = auditEntryUrl(uni);
    if (platform === "banner_sis" && uni.sis && sisStart) {
      startUrl = sisStart;
      windowTitle = `Sign in to ${uni.portalName} — Hayzen`;
      // Clear only stale Banner origin cookies before opening SSO entry so p_idm_logout is never triggered.
      if (uni.sis.driver === "ellucian_banner_ssb") {
        try {
          const cookies = await bsSession.cookies.get({ url: uni.sis.origin });
          for (const c of cookies) {
            await bsSession.cookies.remove(uni.sis.origin, c.name).catch(() => undefined);
          }
        } catch {
          // Non-fatal
        }
      }
    } else if (platform === "uachieve_audit" && auditStart) {
      startUrl = auditStart;
      windowTitle = `Sign in to ${uni.shortName} Degree Audit — Hayzen`;
    } else {
      targetPlatform = "brightspace";
    }

    await new Promise<void>((resolve) => {
      const win = new BrowserWindow({
        width: 1040,
        height: 760,
        title: windowTitle,
        ...(safeParent ? { parent: safeParent } : {}),
        autoHideMenuBar: true,
        backgroundColor: "#ffffff",
        webPreferences: {
          session: bsSession,
          contextIsolation: true,
          sandbox: true,
          nodeIntegration: false,
        },
      });
      activeSignInWindow = win;

      // Keep the current site in the title bar of the sign-in window and any SSO popup it opens.
      // The page's own <title> is ignored: it is the one thing a look-alike page fully controls.
      const showSiteInTitle = (target: BrowserWindow) => {
        const refresh = () => {
          if (!target.isDestroyed())
            target.setTitle(signInWindowTitle(windowTitle, target.webContents.getURL()));
        };
        target.on("page-title-updated", (evt) => {
          evt.preventDefault();
          refresh();
        });
        target.webContents.on("did-navigate", refresh);
        refresh();
      };
      // Allow Duo / Microsoft Entra / SSO popups in the same isolated persistent session.
      const ssoPopupPolicy = ({
        url,
      }: Electron.HandlerDetails): Electron.WindowOpenHandlerResponse => {
        if (url === "about:blank" || /^https:\/\//i.test(url)) {
          return {
            action: "allow",
            overrideBrowserWindowOptions: {
              width: 920,
              height: 700,
              autoHideMenuBar: true,
              backgroundColor: "#ffffff",
              webPreferences: {
                session: bsSession,
                contextIsolation: true,
                sandbox: true,
                nodeIntegration: false,
              },
            },
          };
        }
        return { action: "deny" };
      };
      // Popups opened by popups get the same title bar and popup policy, at any depth.
      const guardWindow = (target: BrowserWindow) => {
        showSiteInTitle(target);
        target.webContents.setWindowOpenHandler(ssoPopupPolicy);
        target.webContents.on("did-create-window", guardWindow);
      };
      guardWindow(win);

      let settled = false;
      let checkingLanded = false;
      // An event that arrives while a check is running is replayed once that check ends.
      let pendingTrigger: "commit" | "loaded" | null = null;
      const finish = async () => {
        if (settled) return;
        settled = true;
        try {
          await bsSession.cookies.flushStore();
          await cookieVaultHandles.get(partitionOf(universityId))?.save();
        } catch {
          // Non-fatal flush error
        }
        if (!win.isDestroyed()) win.close();
        activeSignInWindow = null;
        resolve();
      };

      const showErrorPage = (detail: string, failedUrl: string, errorCode?: number) => {
        if (settled || win.isDestroyed()) return;
        // Retry restarts the SSO flow; replaying a mid-redirect URL resends a stale SAMLRequest.
        const dataUrl = buildSignInErrorPageDataUrl({
          title: `Could not load ${uni.shortName} sign-in`,
          detail,
          guidance:
            errorCode === ERR_CONNECTION_RESET
              ? "The sign-in server reset the connection. If a personal VPN is on, pause it or exclude Hayzen (universities often block consumer VPNs), or check your internet or campus VPN connection, then try again."
              : "Check your internet connection, pause any personal VPN, or check your campus VPN connection, then try again.",
          failedUrl: /^https:\/\//i.test(failedUrl) ? failedUrl : startUrl,
          retryUrl: startUrl,
        });
        void win.loadURL(dataUrl).catch(() => undefined);
      };

      // `trigger` is "commit" for did-navigate (the new document exists but its body is not parsed
      // yet) and "loaded" for did-finish-load / did-stop-loading / in-page navigations.
      const checkLanded = async (navUrl: string, trigger: "commit" | "loaded" = "loaded") => {
        if (settled || win.isDestroyed()) return;
        if (checkingLanded) {
          pendingTrigger = trigger; // replay the latest event, keeping whether its page has loaded
          return;
        }
        if (!isPlatformSignInCompleteUrl(navUrl, universityId, targetPlatform)) return;
        checkingLanded = true;
        try {
          if (targetPlatform === "brightspace") {
            // Verify real authenticated session inside the same-origin Brightspace window
            // (Brightspace /d2l/home returns an HTTP 200 JS-redirect stub before /d2l/login).
            const authenticated = !isBrightspaceLms(uni)
              ? await verifyLmsSession(win, uni)
              : await verifyAuthenticatedInWindow(win);
            if (authenticated) {
              void finish();
            }
          } else if (targetPlatform === "banner_sis" || uni.audit?.driver === "peoplesoft_cs") {
            // PeopleSoft can serve its sign-in or timeout page from a component URL, and its markers
            // sit well past the page head, so read as much of the page as the expired check scans.
            const isPeopleSoft =
              targetPlatform === "banner_sis"
                ? uni.sis?.driver === "peoplesoft_cs"
                : uni.audit?.driver === "peoplesoft_cs";
            // PeopleSoft markers sit deep in the body, so reading at commit would see a partial page;
            // did-finish-load follows. Banner keeps its original commit-time check: its expired test
            // reads a short logout stub, which a fully loaded Banner menu could resemble.
            if (isPeopleSoft && trigger === "commit") return;
            const length = isPeopleSoft ? 40_000 : 2_000;
            const snippet: unknown = await win.webContents
              .executeJavaScript(
                `(document.documentElement?.innerHTML || "").slice(0, ${length})`,
                true,
              )
              .catch(() => (isPeopleSoft ? null : ""));
            if (typeof snippet !== "string" || (isPeopleSoft && snippet.length === 0)) return;
            const expired = isPeopleSoft ? isPeopleSoftSessionExpired : isBannerSessionExpired;
            const samlHop =
              isPeopleSoft &&
              /name\s*=\s*["']?(?:SAMLRequest|SAMLResponse|wresult)\b/i.test(snippet);
            if (!expired(snippet) && !samlHop) {
              void finish();
            }
          } else {
            void finish();
          }
        } catch {
          // Wait for next navigation event
        } finally {
          checkingLanded = false;
          const next = pendingTrigger;
          pendingTrigger = null;
          if (next && !settled && !win.isDestroyed()) {
            void checkLanded(win.webContents.getURL(), next);
          }
        }
      };

      win.webContents.on("did-navigate", (_event, url) => {
        void checkLanded(url, "commit");
      });
      win.webContents.on("did-navigate-in-page", (_event, url) => {
        void checkLanded(url);
      });
      win.webContents.on("did-finish-load", () => {
        if (!win.isDestroyed()) void checkLanded(win.webContents.getURL());
      });
      win.webContents.on("did-stop-loading", () => {
        if (!win.isDestroyed()) void checkLanded(win.webContents.getURL());
      });
      win.webContents.on(
        "did-fail-load",
        (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
          // -3 is ERR_ABORTED, which Chromium emits normally during redirects.
          if (!isMainFrame || errorCode === -3 || validatedURL.startsWith("data:")) return;
          showErrorPage(
            `${errorDescription || "Load failed"} (${errorCode})`,
            validatedURL,
            errorCode,
          );
        },
      );
      win.webContents.on("render-process-gone", (_event, details) => {
        showErrorPage(`Browser renderer stopped unexpectedly (${details.reason}).`, startUrl);
      });
      win.on("closed", () => {
        activeSignInWindow = null;
        if (!settled) {
          settled = true;
          resolve();
        }
      });

      win.loadURL(startUrl).catch(() => {
        // Real main-frame load errors are rendered via did-fail-load above.
      });
    });
  };

  const clearSession = async (universityId: UniversityId): Promise<void> => {
    destroyAllSyncWindows(universityId);
    const safeUniId = getUniversity(universityId).id;
    const partition = partitionOf(universityId);
    if (!configuredPartitions.has(partition)) {
      cookieVault?.clear(safeUniId);
    }
    const bsSession = await getReadySession(universityId);
    const vaultHandle = cookieVaultHandles.get(partition);
    vaultHandle?.beginClear();
    try {
      await bsSession.clearStorageData({
        storages: ["cookies", "localstorage", "indexdb", "serviceworkers", "cachestorage"],
      });
      cookieVault?.clear(safeUniId);
    } finally {
      vaultHandle?.endClear();
    }
  };

  const executePortalFetch = async (
    win: BrowserWindow,
    opts: PortalFetchOptions,
  ): Promise<PortalFetchResult> => {
    if (win.isDestroyed()) {
      return { status: 0, html: "", finalUrl: "", redirectedToSso: false };
    }
    if (!opts.path.startsWith("/") || opts.path.startsWith("//") || opts.path.startsWith("/\\")) {
      return { status: 0, html: "", finalUrl: "", redirectedToSso: false };
    }
    const expectedOrigin = new URL(opts.expectedOrigin).origin;
    const method = opts.method ?? "GET";
    const bodyExpr = opts.body !== undefined ? JSON.stringify(opts.body) : "undefined";
    const headersObj =
      method === "POST"
        ? { "content-type": "application/x-www-form-urlencoded", accept: "text/html,*/*" }
        : { accept: "text/html,*/*" };

    const script = `(async () => {
      try {
        const init = {
          method: ${JSON.stringify(method)},
          credentials: "include",
          headers: ${JSON.stringify(headersObj)},
          signal: AbortSignal.timeout(${PAGE_FETCH_TIMEOUT_MS}),
        };
        const b = ${bodyExpr};
        if (b !== undefined) init.body = b;
        const r = await fetch(${JSON.stringify(opts.path)}, init);
        const html = await r.text();
        const finalUrl = r.url || location.href;
        let sameOrigin = false;
        try { sameOrigin = new URL(finalUrl).origin === ${JSON.stringify(expectedOrigin)}; } catch {}
        const head = html.slice(0, 4000);
        const redirectedToSso =
          !sameOrigin ||
          /adfs\\/ls|microsoftonline|duosecurity|twbkwbis\\.p_idm_logout|wsignout1\\.0|\\/saml\\/(?:login|sso)(?:\\/|;|$)|\\/general\\/loginroute(?:\\.html)?(?:\\/|;|$)|[?&]cmd=(?:login|logout)\\b|IScript_StartPage(?:$|[\\/;?])/i.test(finalUrl) ||
          /adfs\\/ls|microsoftonline|duosecurity|wsignout1\\.0|Session timeout occurred/i.test(head) ||
          /name\\s*=\\s*["'](?:SAMLRequest|SAMLResponse|wresult)["']/i.test(head) ||
          /<meta[^>]*http-equiv\\s*=\\s*["']?refresh["']?[^>]*twbkwbis\\.p_idm_logout/i.test(head) ||
          /location(?:\\.href|\\.replace)?\\s*(?:=|\\()[^;\\n]*twbkwbis\\.p_idm_logout/i.test(head);
        return { status: r.status, html: sameOrigin ? html : "", finalUrl, redirectedToSso };
      } catch (e) {
        return { status: 0, html: "", finalUrl: "", redirectedToSso: false };
      }
    })()`;
    try {
      return (await win.webContents.executeJavaScript(script, true)) as PortalFetchResult;
    } catch {
      return { status: 0, html: "", finalUrl: "", redirectedToSso: false };
    }
  };

  const acquirePortalWindow = async (
    universityId: UniversityId,
    opts: PortalFetchOptions,
    forceRecreate = false,
    failedWin?: BrowserWindow,
    signal?: AbortSignal,
  ): Promise<AcquireWindowResult> => {
    const slot = getOrCreateSlot(
      portalSlotKey(universityId, opts.expectedOrigin),
      universityId,
      opts.expectedOrigin,
    );
    clearTimeout(slot.idleTimer);
    slot.idleTimer = undefined;

    if (
      !forceRecreate &&
      !opts.clearOriginCookiesBeforeEntry &&
      slot.win &&
      !slot.win.isDestroyed() &&
      isPortalOriginReady(slot.win.webContents.getURL(), opts.expectedOrigin)
    ) {
      return { win: slot.win, redirectedToSso: false, landedUrl: slot.win.webContents.getURL() };
    }

    if (slot.acquiring && !forceRecreate && !opts.clearOriginCookiesBeforeEntry) {
      return slot.acquiring;
    }

    const acquisition = slotLocks.run(slot.key, async (): Promise<AcquireWindowResult> => {
      if (
        !forceRecreate &&
        !opts.clearOriginCookiesBeforeEntry &&
        slot.win &&
        !slot.win.isDestroyed() &&
        isPortalOriginReady(slot.win.webContents.getURL(), opts.expectedOrigin)
      ) {
        return { win: slot.win, redirectedToSso: false, landedUrl: slot.win.webContents.getURL() };
      }
      if (
        forceRecreate &&
        failedWin &&
        slot.win &&
        slot.win !== failedWin &&
        !slot.win.isDestroyed() &&
        isPortalOriginReady(slot.win.webContents.getURL(), opts.expectedOrigin)
      ) {
        return { win: slot.win, redirectedToSso: false, landedUrl: slot.win.webContents.getURL() };
      }

      const bsSession = await getReadySession(universityId);
      if (opts.clearOriginCookiesBeforeEntry) {
        // Clear ONLY cookies on expectedOrigin (e.g. stale Banner SESSID on central.carleton.ca)
        // while keeping the shared SSO IdP session (e.g. cufed.carleton.ca) completely intact!
        try {
          const cookies = await bsSession.cookies.get({ url: opts.expectedOrigin });
          for (const c of cookies) {
            await bsSession.cookies.remove(opts.expectedOrigin, c.name).catch(() => undefined);
          }
        } catch {
          // Non-fatal
        }
      }

      if (slot.win) {
        if (slot.inFlight === 0 || slot.win.isDestroyed()) {
          const prev = slot.win;
          slot.win = null;
          if (!prev.isDestroyed()) prev.destroy();
        } else {
          await new Promise<void>((resolve) => {
            const deadline = Date.now() + 5_000;
            const check = () => {
              if (slot.inFlight === 0 || Date.now() >= deadline) resolve();
              else setTimeout(check, 25);
            };
            check();
          });
          if (slot.win) {
            const prev = slot.win;
            slot.win = null;
            if (!prev.isDestroyed()) prev.destroy();
          }
        }
      }

      const gen = ++slot.generation;
      const win = createHiddenWindow(bsSession);
      slot.win = win;

      let chain: Awaited<ReturnType<typeof waitForSsoChain>>;
      try {
        chain = await waitForSsoChain(win, {
          entryUrl: opts.entryUrl,
          expectedOrigin: opts.expectedOrigin,
          universityId,
          isBrightspace: false,
          isCancelled: () => slot.generation !== gen,
          signal,
        });
      } catch (err) {
        if (slot.win === win) destroySlot(slot);
        else if (!win.isDestroyed()) win.destroy();
        throw err;
      }

      if (slot.generation !== gen || win.isDestroyed() || chain.outcome === "cancelled") {
        if (slot.win === win) destroySlot(slot);
        else if (!win.isDestroyed()) win.destroy();
        return { win: null, redirectedToSso: false, landedUrl: chain.landedUrl };
      }
      if (chain.outcome !== "landed") {
        if (slot.win === win) destroySlot(slot);
        else if (!win.isDestroyed()) win.destroy();
        return {
          win: null,
          redirectedToSso: chain.outcome === "needs_reauth",
          landedUrl: chain.landedUrl,
        };
      }
      return { win, redirectedToSso: false, landedUrl: chain.landedUrl };
    });

    if (!slot.acquiring) {
      slot.acquiring = acquisition;
    }
    try {
      return await acquisition;
    } finally {
      if (slot.acquiring === acquisition) {
        slot.acquiring = null;
      }
      if (slot.win && !slot.win.isDestroyed() && slot.inFlight === 0 && !slot.acquiring) {
        scheduleSlotIdleTeardown(slot, 60_000);
      }
    }
  };

  const fetchPortalPage = async (
    universityId: UniversityId,
    opts: PortalFetchOptions,
    signal?: AbortSignal,
  ): Promise<PortalFetchResult> => {
    const runAttempt = async (
      forceRecreate: boolean,
      failedWin?: BrowserWindow,
      overrideOpts?: PortalFetchOptions,
    ): Promise<{ res: PortalFetchResult; win: BrowserWindow | null }> => {
      const effectiveOpts = overrideOpts ?? opts;
      if (signal?.aborted) {
        return { res: { status: 0, html: "", finalUrl: "", redirectedToSso: false }, win: null };
      }
      const { win, redirectedToSso, landedUrl } = await acquirePortalWindow(
        universityId,
        effectiveOpts,
        forceRecreate,
        failedWin,
        signal,
      );
      if (redirectedToSso) {
        return {
          res: { status: 401, html: "", finalUrl: landedUrl, redirectedToSso: true },
          win: null,
        };
      }
      if (!win || win.isDestroyed()) {
        return { res: { status: 0, html: "", finalUrl: "", redirectedToSso: false }, win: null };
      }

      const slot = getOrCreateSlot(
        portalSlotKey(universityId, effectiveOpts.expectedOrigin),
        universityId,
        effectiveOpts.expectedOrigin,
      );
      slot.inFlight += 1;
      clearTimeout(slot.idleTimer);
      slot.idleTimer = undefined;
      try {
        const res = await executePortalFetch(win, effectiveOpts);
        return { res, win };
      } finally {
        slot.inFlight = Math.max(0, slot.inFlight - 1);
        if (slot.inFlight === 0) {
          scheduleSlotIdleTeardown(slot, 20_000);
        }
      }
    };

    const first = await runAttempt(false);
    if (first.res.status === 0 && !first.res.redirectedToSso && !signal?.aborted) {
      const second = await runAttempt(true, first.win ?? undefined);
      return second.res;
    }
    // If an entry page (like uAchieve /dashboard) landed before triggering SAML and the subsequent GET
    // to `opts.path` (like /selfservice/audit/list.html) hit an SSO redirect, retry by navigating the
    // hidden window directly to `${expectedOrigin}${path}` so Chromium completes the real SAML flow.
    const directTargetUrl = `${opts.expectedOrigin}${opts.path.startsWith("/") ? opts.path : `/${opts.path}`}`;
    if (
      (first.res.redirectedToSso || first.res.status === 401) &&
      (opts.method ?? "GET") === "GET" &&
      !opts.clearOriginCookiesBeforeEntry &&
      opts.entryUrl !== directTargetUrl &&
      !signal?.aborted
    ) {
      const retry = await runAttempt(true, first.win ?? undefined, {
        ...opts,
        entryUrl: directTargetUrl,
      });
      return retry.res;
    }
    return first.res;
  };

  const MAX_BINARY_BYTES = 20 * 1024 * 1024; // 20 MiB hard ceiling to protect Electron main RAM

  const fetchBinary = async (universityId: UniversityId, apiPath: string, signal?: AbortSignal) => {
    const uni = getUniversity(universityId);
    const bsSession = await getReadySession(universityId);
    if (!isBrightspaceLms(uni)) {
      return {
        status: 404,
        bytes: Buffer.alloc(0),
        contentType: "application/octet-stream",
        redirectedToSso: false,
      };
    }
    const expectedOrigin = new URL(lmsOrigin(uni)).origin;

    const resolveSafeUrl = (candidate: string, base: string): string | null => {
      if (!candidate || /^(?:\/\/|\/\\|\\)/.test(candidate)) return null;
      try {
        const resolved = new URL(candidate, base);
        if (resolved.protocol !== "https:" || resolved.origin !== expectedOrigin) return null;
        if (isSsoLogoutUrl(resolved.href) || /\/d2l\/login/i.test(resolved.pathname)) return null;
        return resolved.href;
      } catch {
        return null;
      }
    };

    let currentUrl = resolveSafeUrl(apiPath, `${expectedOrigin}/`);
    if (!currentUrl) {
      return {
        status: 0,
        bytes: Buffer.alloc(0),
        contentType: "application/octet-stream",
        redirectedToSso: false,
      };
    }

    try {
      let res: Response | null = null;
      for (let hop = 0; hop < 4; hop++) {
        res = await bsSession.fetch(currentUrl, {
          method: "GET",
          credentials: "include",
          redirect: "manual",
          ...(signal ? { signal } : {}),
        });
        if (res.status >= 300 && res.status < 400) {
          const location = res.headers.get("location");
          if (!location) {
            return {
              status: res.status,
              bytes: Buffer.alloc(0),
              contentType: "application/octet-stream",
              redirectedToSso: true,
            };
          }
          const nextUrl = resolveSafeUrl(location, currentUrl);
          if (!nextUrl) {
            // Cross-origin or login/logout redirect: never forward session cookies off-origin.
            return {
              status: 401,
              bytes: Buffer.alloc(0),
              contentType: "application/octet-stream",
              redirectedToSso: true,
            };
          }
          currentUrl = nextUrl;
          continue;
        }
        break;
      }

      if (!res) {
        return {
          status: 0,
          bytes: Buffer.alloc(0),
          contentType: "application/octet-stream",
          redirectedToSso: false,
        };
      }
      const contentType = res.headers.get("content-type") ?? "application/octet-stream";
      if (res.status === 401 || (res.status >= 300 && res.status < 400)) {
        return { status: res.status, bytes: Buffer.alloc(0), contentType, redirectedToSso: true };
      }
      if (res.status !== 200) {
        return { status: res.status, bytes: Buffer.alloc(0), contentType, redirectedToSso: false };
      }
      const declaredLen = Number(res.headers.get("content-length") ?? "");
      if (Number.isFinite(declaredLen) && declaredLen > MAX_BINARY_BYTES) {
        return { status: 413, bytes: Buffer.alloc(0), contentType, redirectedToSso: false };
      }

      if (res.body) {
        const reader = res.body.getReader();
        const chunks: Uint8Array[] = [];
        let total = 0;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            total += value.byteLength;
            if (total > MAX_BINARY_BYTES) {
              await reader.cancel().catch(() => undefined);
              return { status: 413, bytes: Buffer.alloc(0), contentType, redirectedToSso: false };
            }
            chunks.push(value);
          }
        }
        return {
          status: res.status,
          bytes: Buffer.concat(chunks, total),
          contentType,
          redirectedToSso: false,
        };
      }

      const ab = await res.arrayBuffer();
      if (ab.byteLength > MAX_BINARY_BYTES) {
        return { status: 413, bytes: Buffer.alloc(0), contentType, redirectedToSso: false };
      }
      return { status: res.status, bytes: Buffer.from(ab), contentType, redirectedToSso: false };
    } catch {
      return {
        status: 0,
        bytes: Buffer.alloc(0),
        contentType: "application/octet-stream",
        redirectedToSso: false,
      };
    }
  };

  return {
    getReadySession,
    openSignInWindow,
    checkSession,
    hasSessionCookies,
    beginSync,
    endSync,
    fetchJson,
    fetchPortalPage,
    fetchBinary,
    clearSession,
  };
}
