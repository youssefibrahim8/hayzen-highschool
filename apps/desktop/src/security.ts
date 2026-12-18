import { statSync } from "node:fs";
import { isAbsolute, join, normalize, relative, resolve } from "node:path";

export interface WindowBounds {
  width: number;
  height: number;
  x?: number;
  y?: number;
  maximized?: boolean;
}

const DEFAULT_WIDTH = 1240;
const DEFAULT_HEIGHT = 820;
const MIN_WIDTH = 820;
const MIN_HEIGHT = 600;
const MAX_DIMENSION = 10_000;

/**
 * Parses saved window bounds defensively so a corrupted or truncated `window-bounds.json`
 * (e.g. non-numeric width/height or NaN coordinates) can never crash `new BrowserWindow(...)`.
 */
export function parseWindowBounds(raw: string): WindowBounds {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { width: DEFAULT_WIDTH, height: DEFAULT_HEIGHT };
    }
    const rawW =
      typeof parsed.width === "number" && Number.isFinite(parsed.width)
        ? parsed.width
        : DEFAULT_WIDTH;
    const rawH =
      typeof parsed.height === "number" && Number.isFinite(parsed.height)
        ? parsed.height
        : DEFAULT_HEIGHT;
    const width = Math.min(MAX_DIMENSION, Math.max(MIN_WIDTH, Math.round(rawW)));
    const height = Math.min(MAX_DIMENSION, Math.max(MIN_HEIGHT, Math.round(rawH)));
    const hasCoords =
      typeof parsed.x === "number" &&
      Number.isFinite(parsed.x) &&
      typeof parsed.y === "number" &&
      Number.isFinite(parsed.y);
    return {
      width,
      height,
      ...(hasCoords
        ? { x: Math.round(parsed.x as number), y: Math.round(parsed.y as number) }
        : {}),
      ...(typeof parsed.maximized === "boolean" ? { maximized: parsed.maximized } : {}),
    };
  } catch {
    return { width: DEFAULT_WIDTH, height: DEFAULT_HEIGHT };
  }
}

export function isTrustedRendererOrigin(candidate: string | undefined, devUrl?: string): boolean {
  if (!candidate) return false;
  try {
    const parsed = new URL(candidate);
    // Custom schemes like `app:` have `parsed.origin === "null"` under Node's WHATWG URL parser,
    // so check protocol + host explicitly instead of `parsed.origin === "app://hayzen"`.
    if (
      parsed.protocol === "app:" &&
      parsed.host === "hayzen" &&
      !parsed.username &&
      !parsed.password
    ) {
      return true;
    }
    if (devUrl) {
      return parsed.origin === new URL(devUrl).origin;
    }
    return false;
  } catch {
    return false;
  }
}

/** Validates an external URL before passing it to `shell.openExternal`. */
export function validateExternalHttpUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048 || /\p{Cc}/u.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.href;
  } catch {
    return null;
  }
}

export type AppProtocolResolution =
  | { readonly ok: true; readonly filePath: string }
  | { readonly ok: false; readonly status: 400 | 404; readonly message: string };

/**
 * Resolves an `app://hayzen/...` request to a file inside `webDist`, preventing path traversal,
 * null-byte tricks, and cross-drive escapes, with SPA fallback to `index.html`.
 */
export function resolveAppProtocolPath(
  webDistDir: string,
  requestUrl: string,
): AppProtocolResolution {
  let url: URL;
  try {
    url = new URL(requestUrl);
  } catch {
    return { ok: false, status: 400, message: "Bad Request" };
  }
  if (url.protocol !== "app:" || url.hostname !== "hayzen") {
    return { ok: false, status: 404, message: "Not Found" };
  }
  let reqPath: string;
  try {
    reqPath = decodeURIComponent(url.pathname === "/" ? "/index.html" : url.pathname);
  } catch {
    return { ok: false, status: 400, message: "Bad Request" };
  }
  if (reqPath.includes("\0")) {
    return { ok: false, status: 400, message: "Bad Request" };
  }

  const webDist = resolve(webDistDir);
  const cleaned = normalize(reqPath).replace(/^[/\\]+/, "");
  const safePath = resolve(webDist, cleaned);
  const rel = relative(webDist, safePath);
  const isInside = rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);

  let isRegularFile = false;
  if (isInside) {
    try {
      isRegularFile = statSync(safePath).isFile();
    } catch {
      isRegularFile = false;
    }
  }
  return {
    ok: true,
    filePath: isRegularFile ? safePath : join(webDist, "index.html"),
  };
}
