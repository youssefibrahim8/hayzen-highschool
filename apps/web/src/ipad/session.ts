/**
 * Pairing state for the iPad app.
 *
 * The device token lives in this origin's localStorage. iOS keeps a Home Screen web app's storage
 * apart from Safari's, so after pairing in Safari the page asks the desktop for a one-time install
 * ticket and puts it in the URL (and the manifest's start URL). The installed app redeems it on first
 * launch and gets its own token; the Safari copy's token stops working at that moment.
 */

const TOKEN_KEY = "hayzen.ipad.deviceToken";
const SKIP_INSTALL_KEY = "hayzen.ipad.skipInstall";
const INSTALL_TICKET_KEY = "hayzen.ipad.installTicket";

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Private mode: pairing lasts until the tab closes.
  }
}

export const getToken = (): string | null => read(TOKEN_KEY);
export const clearToken = (): void => {
  write(TOKEN_KEY, null);
  write(INSTALL_TICKET_KEY, null);
};

export function isStandalone(): boolean {
  return (
    (navigator as Navigator & { standalone?: boolean }).standalone === true ||
    window.matchMedia("(display-mode: standalone)").matches
  );
}

/** iPadOS Safari reports itself as a Mac; a touch screen gives it away. */
export function isIos(): boolean {
  const ua = navigator.userAgent;
  return /iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
}

export function shouldOfferInstall(): boolean {
  return isIos() && !isStandalone() && read(SKIP_INSTALL_KEY) !== "1";
}

export const skipInstall = (): void => write(SKIP_INSTALL_KEY, "1");

function deviceInfo(): { deviceName: string; platform: string } {
  const ua = navigator.userAgent;
  if (/iPhone/.test(ua)) return { deviceName: "iPhone", platform: "ios" };
  if (isIos()) return { deviceName: "iPad", platform: "ipados" };
  if (/Android/.test(ua)) return { deviceName: "Android tablet", platform: "android" };
  return { deviceName: "Tablet", platform: "web" };
}

async function postJson<T>(path: string, body: unknown, token?: string): Promise<T> {
  const res = await fetch(path, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status}).`);
  return data;
}

/** Redeems a QR pairing code or a Home Screen install ticket and stores the device token. */
export async function redeem(
  input: { readonly code: string } | { readonly installTicket: string },
): Promise<void> {
  const body =
    "code" in input
      ? { code: input.code.trim(), ...deviceInfo() }
      : { installTicket: input.installTicket };
  const res = await postJson<{ deviceToken: string }>("/pair/redeem", body);
  write(TOKEN_KEY, res.deviceToken);
  write(INSTALL_TICKET_KEY, null);
}

/** The ticket this tab already put in its URL, while it still has 5 minutes left for the saved app to redeem it. */
function savedInstallTicket(): string | null {
  try {
    const saved = JSON.parse(read(INSTALL_TICKET_KEY) ?? "null") as {
      ticket?: unknown;
      expiresAt?: unknown;
    } | null;
    if (
      typeof saved?.ticket === "string" &&
      typeof saved.expiresAt === "string" &&
      Date.parse(saved.expiresAt) - Date.now() > 5 * 60_000
    ) {
      return saved.ticket;
    }
  } catch {
    // Unreadable: mint a fresh one.
  }
  return null;
}

/**
 * Points this page's URL and manifest at a fresh install ticket so "Add to Home Screen" saves an
 * app that can pair itself. Returns false when the desktop refused (e.g. this tab was unpaired).
 */
export async function prepareInstall(token: string, signal: AbortSignal): Promise<boolean> {
  try {
    // Minting a new ticket voids the old one, so a Safari reload must reuse the ticket Add to Home Screen may have saved.
    let ticket = savedInstallTicket();
    if (!ticket) {
      const minted = await postJson<{ ticket: string; expiresAt: string }>(
        "/pair/install",
        {},
        token,
      );
      ticket = minted.ticket;
      write(
        INSTALL_TICKET_KEY,
        JSON.stringify({ ticket: minted.ticket, expiresAt: minted.expiresAt }),
      );
    }
    if (signal.aborted) return false;
    const start = `/ipad/?install=${encodeURIComponent(ticket)}`;
    history.replaceState(null, "", start);
    const link = document.getElementById("hz-manifest");
    if (link instanceof HTMLLinkElement)
      link.href = `/ipad/manifest.webmanifest?start=${encodeURIComponent(start)}`;
    return true;
  } catch {
    return false;
  }
}

export function cleanUrl(): void {
  history.replaceState(null, "", "/ipad/");
}

/** Staying in Safari: take the still-valid install ticket out of the address bar and the manifest. */
export function forgetInstallLink(): void {
  write(INSTALL_TICKET_KEY, null);
  cleanUrl();
  const link = document.getElementById("hz-manifest");
  if (link instanceof HTMLLinkElement) link.href = "./manifest.webmanifest";
}
