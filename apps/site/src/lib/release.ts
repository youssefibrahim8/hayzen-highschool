import { useEffect, useState } from "react";
import { REPO } from "./site";

export type Platform = "windows" | "mac" | "linux";

export interface ReleaseAsset {
  readonly platform: Platform;
  readonly label: string;
  readonly url: string;
  readonly sizeMb: number;
}

export interface ReleaseInfo {
  readonly tag: string;
  readonly url: string;
  readonly publishedAt: string;
  readonly assets: readonly ReleaseAsset[];
}

export type ReleaseState =
  | { readonly status: "loading" }
  | { readonly status: "none" }
  | { readonly status: "ready"; readonly release: ReleaseInfo };

interface GithubAsset {
  name: string;
  browser_download_url: string;
  size: number;
}

/** Maps an electron-builder style artifact name to a platform + human label. */
export function classifyAsset(name: string): { platform: Platform; label: string } | null {
  const n = name.toLowerCase();
  if (n.endsWith(".blockmap") || n.endsWith(".yml") || n.endsWith(".sig")) return null;
  if (n.endsWith(".exe") || n.endsWith(".msi"))
    return { platform: "windows", label: "Windows installer" };
  // The macOS .zip files are electron-updater payloads; people install from the .dmg.
  if (n.endsWith(".dmg")) {
    const arch = n.includes("arm64") ? "Apple silicon" : n.includes("x64") ? "Intel" : "Universal";
    return { platform: "mac", label: `macOS · ${arch}` };
  }
  if (n.endsWith(".appimage")) return { platform: "linux", label: "Linux · AppImage" };
  if (n.endsWith(".deb")) return { platform: "linux", label: "Linux · .deb" };
  return null;
}

const ALLOWED_RELEASE_HOSTS = new Set([
  "github.com",
  "objects.githubusercontent.com",
  "release-assets.githubusercontent.com",
]);

function isSafeReleaseUrl(raw: unknown): raw is string {
  if (typeof raw !== "string") return false;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "https:" && ALLOWED_RELEASE_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

let cached: Promise<ReleaseState> | null = null;

function fetchLatest(): Promise<ReleaseState> {
  cached ??= fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
    headers: { Accept: "application/vnd.github+json" },
  })
    .then(async (res): Promise<ReleaseState> => {
      if (!res.ok) return { status: "none" };
      const json = (await res.json()) as {
        tag_name: string;
        html_url: string;
        published_at: string;
        assets: GithubAsset[];
      };
      if (!isSafeReleaseUrl(json.html_url)) return { status: "none" };
      const assets: ReleaseAsset[] = [];
      for (const a of json.assets ?? []) {
        const kind = classifyAsset(a.name);
        if (kind && isSafeReleaseUrl(a.browser_download_url)) {
          assets.push({
            ...kind,
            url: a.browser_download_url,
            sizeMb: Math.round(a.size / 1e5) / 10,
          });
        }
      }
      if (assets.length === 0) return { status: "none" };
      return {
        status: "ready",
        release: { tag: json.tag_name, url: json.html_url, publishedAt: json.published_at, assets },
      };
    })
    .catch((): ReleaseState => ({ status: "none" }));
  return cached;
}

export function useLatestRelease(): ReleaseState {
  const [state, setState] = useState<ReleaseState>({ status: "loading" });
  useEffect(() => {
    let alive = true;
    void fetchLatest().then((s) => alive && setState(s));
    return () => {
      alive = false;
    };
  }, []);
  return state;
}

export function detectPlatform(): Platform {
  if (typeof navigator === "undefined") return "windows";
  const ua = `${navigator.userAgent} ${(navigator as { userAgentData?: { platform?: string } }).userAgentData?.platform ?? ""}`;
  if (/mac|iphone|ipad/i.test(ua)) return "mac";
  if (/linux|x11|cros/i.test(ua) && !/android/i.test(ua)) return "linux";
  return "windows";
}

export const PLATFORM_NAME: Record<Platform, string> = {
  windows: "Windows",
  mac: "macOS",
  linux: "Linux",
};
