import type { AppSettings, ThemePack, ThemePackTokens } from "@hayzen/contracts";
import { THEME_TOKEN_KEYS, type ThemeTokenKey } from "@hayzen/contracts/protocol";
import {
  parseThemePackJson,
  serializeThemePack,
  THEME_TEXTURE_ALPHA,
  THEME_TEXTURE_EFFECTS,
  themePackMode,
  validateThemePack,
  type ThemeMode,
} from "@hayzen/core";

type ThemeSettings = Pick<AppSettings, "installedThemes" | "themePackId">;

/** The installed pack in use, validated, or null for a stock palette. */
export function activeThemePack(settings: ThemeSettings | null | undefined): ThemePack | null {
  const id = settings?.themePackId;
  if (!id) return null;
  const found = settings?.installedThemes.find((p) => p.id === id);
  if (!found) return null;
  const res = validateThemePack(found);
  return res.ok ? res.pack : null;
}

/** The parts of <html> this module touches; a plain object stands in for it in tests. */
export interface ThemeRoot {
  readonly dataset: Record<string, string | undefined>;
  readonly style: {
    setProperty(name: string, value: string): void;
    removeProperty(name: string): string;
  };
}

const TOKEN_VARS: Readonly<Record<ThemeTokenKey, string>> = {
  canvas: "--t-canvas",
  card: "--t-card",
  ink: "--t-ink",
  accent: "--t-accent",
  accentInk: "--t-accent-ink",
  onAccent: "--t-on-accent",
  muted: "--t-muted",
  line: "--t-line",
  glow: "--hz-glow",
};
const PACK_VARS = [...Object.values(TOKEN_VARS), "--hz-tex-alpha"];
const PACK_DATA = [
  "themePack",
  "fx",
  "packBody",
  "packDisplay",
  "packRadius",
  "packBorder",
  "packShadow",
  "backdrop",
] as const;

/** The custom properties a pack sets for one appearance. accentInk and glow fall back to the accent. */
export function themePackVars(pack: ThemePack, mode: ThemeMode): Record<string, string> {
  const tokens = pack[themePackMode(pack, mode)] as ThemePackTokens;
  const out: Record<string, string> = {};
  for (const key of THEME_TOKEN_KEYS) {
    const v = tokens[key];
    if (v) out[TOKEN_VARS[key]] = v;
  }
  out["--t-accent-ink"] ??= tokens.accent;
  out["--hz-glow"] ??= tokens.accent;
  const textures = (pack.effects ?? []).filter((e) => THEME_TEXTURE_EFFECTS.includes(e)).length;
  // Every texture together stays within the alpha the legibility gate measured.
  out["--hz-tex-alpha"] = `${((THEME_TEXTURE_ALPHA * 100) / Math.max(1, textures)).toFixed(2)}%`;
  return out;
}

/** The data attributes a pack sets (names as dataset keys). */
export function themePackData(
  pack: ThemePack,
): Record<(typeof PACK_DATA)[number], string | undefined> {
  return {
    themePack: pack.id,
    fx: pack.effects && pack.effects.length > 0 ? pack.effects.join(" ") : undefined,
    packBody: pack.font?.body,
    packDisplay: pack.font?.display,
    packRadius: pack.radius && pack.radius !== "default" ? pack.radius : undefined,
    packBorder: pack.border && pack.border !== "default" ? pack.border : undefined,
    packShadow: pack.shadow && pack.shadow !== "default" ? pack.shadow : undefined,
    backdrop: pack.backdrop,
  };
}

/**
 * Paints a pack (re-validated here) for one appearance, or clears every trace of one when `pack`
 * is null.
 */
export function paintThemePack(
  root: ThemeRoot,
  pack: ThemePack | null,
  mode: ThemeMode,
): ThemePack | null {
  const checked = pack ? validateThemePack(pack) : null;
  for (const name of PACK_VARS) root.style.removeProperty(name);
  for (const key of PACK_DATA) delete root.dataset[key];
  if (!checked?.ok) return null;
  for (const [name, value] of Object.entries(themePackVars(checked.pack, mode)))
    root.style.setProperty(name, value);
  for (const [key, value] of Object.entries(themePackData(checked.pack)))
    if (value !== undefined) root.dataset[key] = value;
  if (
    typeof document !== "undefined" &&
    (checked.pack.font?.body === "inter" || checked.pack.font?.display === "inter")
  ) {
    void import("@fontsource-variable/inter");
  }
  return checked.pack;
}

const PACK_CACHE_KEY = "hayzen.themePack";

export function cacheThemePack(pack: ThemePack | null): void {
  try {
    if (pack) localStorage.setItem(PACK_CACHE_KEY, serializeThemePack(pack));
    else localStorage.removeItem(PACK_CACHE_KEY);
  } catch {
    // storage unavailable: the pack still applies once settings load
  }
}

export function readCachedThemePack(): ThemePack | null {
  try {
    const raw = localStorage.getItem(PACK_CACHE_KEY);
    if (!raw) return null;
    const res = parseThemePackJson(raw);
    return res.ok ? res.pack : null;
  } catch {
    return null;
  }
}
