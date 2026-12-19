import { createReadStream, existsSync, statSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname, join, normalize, resolve, sep } from "node:path";

/**
 * Serves the iPad companion (the `ipad.html` entry of `apps/web`'s Vite build) at `/ipad/`.
 *
 * The app is the same open-source bundle the desktop renderer ships, so its files are public; every
 * byte of student data still goes through the token-checked `/rpc` and `/files` routes.
 * iOS gives a Home Screen web app its own storage, so the manifest's `start_url` is the install URL
 * the page asks for (`/ipad/?install=<ticket>`), letting the installed app pair itself on first launch.
 */

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".wasm": "application/wasm",
  ".bcmap": "application/octet-stream",
  ".pfb": "application/octet-stream",
  ".ttf": "font/ttf",
};

const CSP =
  "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; " +
  "font-src 'self' data:; img-src 'self' data: blob:; connect-src 'self' ws: wss:; frame-ancestors 'none'; base-uri 'self'; form-action 'none';";

const INSTALL_START_RE = /^\/ipad\/\?install=[A-Za-z0-9_-]{8,128}$/;

export function companionManifest(startUrl: string | null): string {
  return JSON.stringify({
    name: "Hayzen",
    short_name: "Hayzen",
    start_url: startUrl && INSTALL_START_RE.test(startUrl) ? startUrl : "/ipad/",
    scope: "/ipad/",
    display: "standalone",
    background_color: "#0c0c0e",
    theme_color: "#0c0c0e",
    orientation: "any",
    icons: [{ src: "/ipad/icon.png", sizes: "512x512", type: "image/png" }],
  });
}

/** Resolves `/ipad/<rel>` to a file inside `root`, or null for anything that escapes it. */
function resolveInside(root: string, rel: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(rel);
  } catch {
    return null;
  }
  if (decoded.includes("\0")) return null;
  const target = resolve(root, normalize(decoded).replace(/^([/\\])+/, ""));
  const base = resolve(root);
  if (target !== base && !target.startsWith(base + sep)) return null;
  return target;
}

/** Handles every `/ipad` route. Returns false when the path isn't the companion's. */
export function handleCompanionApp(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  appDir: string | undefined,
): boolean {
  const path = url.pathname;
  if (path !== "/ipad" && !path.startsWith("/ipad/")) return false;
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, { allow: "GET, HEAD" });
    res.end();
    return true;
  }
  if (path === "/ipad") {
    // Relative asset URLs (`./assets/…`) need the trailing slash.
    res.writeHead(308, { location: `/ipad/${url.search}` });
    res.end();
    return true;
  }
  if (path === "/ipad/manifest.webmanifest") {
    res.writeHead(200, {
      "content-type": "application/manifest+json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    });
    res.end(companionManifest(url.searchParams.get("start")));
    return true;
  }

  const sendText = (status: number, body: string) => {
    res.writeHead(status, {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "no-store",
    });
    res.end(body);
  };
  if (!appDir || !existsSync(join(appDir, "ipad.html"))) {
    sendText(503, "The iPad app isn't built. Run `pnpm --filter @hayzen/web build`.");
    return true;
  }

  const rel = path.slice("/ipad/".length);
  const isOfflineShell = rel === "offline-shell.html";
  const isOfflineWorker = rel === "offline-worker.js";
  if ((isOfflineShell || isOfflineWorker) && url.search) {
    sendText(404, "Not found");
    return true;
  }
  const isPage = rel === "" || rel === "index.html" || isOfflineShell;
  // Only the iPad page, its hashed assets and the icon are served; nothing else from the web build.
  if (!isPage && !isOfflineWorker && !rel.startsWith("assets/") && rel !== "icon.png") {
    sendText(404, "Not found");
    return true;
  }
  const filePath = isPage
    ? join(appDir, "ipad.html")
    : rel === "icon.png"
      ? join(appDir, "icon.png")
      : isOfflineWorker
        ? join(appDir, "offline-worker.js")
        : resolveInside(join(appDir, "assets"), rel.slice("assets/".length));
  if (!filePath || !existsSync(filePath) || !statSync(filePath).isFile()) {
    sendText(404, "Not found");
    return true;
  }
  const headers: Record<string, string> = {
    "content-type": CONTENT_TYPES[extname(filePath).toLowerCase()] ?? "application/octet-stream",
    "x-content-type-options": "nosniff",
    "content-length": String(statSync(filePath).size),
  };
  if (isPage) {
    Object.assign(headers, {
      "cache-control": "no-store",
      "x-frame-options": "DENY",
      "referrer-policy": "no-referrer",
      "content-security-policy": CSP,
    });
  } else if (isOfflineWorker) {
    headers["cache-control"] = "no-store";
  } else {
    headers["cache-control"] = rel.startsWith("assets/")
      ? "public, max-age=31536000, immutable"
      : "public, max-age=3600";
  }
  res.writeHead(200, headers);
  if (req.method === "HEAD") {
    res.end();
    return true;
  }
  createReadStream(filePath)
    .on("error", () => res.destroy())
    .pipe(res);
  return true;
}
