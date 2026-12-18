import type { AppSettings, AppSettingsPatch, ThemeId, ThemePack } from "@hayzen/contracts";
import {
  THEME_PACK_FILE_SUFFIX,
  THEME_PACK_MAX_FILE_CHARS,
  THEME_PACK_MAX_INSTALLED,
} from "@hayzen/contracts/protocol";
import {
  parseThemePackJson,
  serializeThemePack,
  validateThemePack,
  type ThemePackResult,
} from "@hayzen/core";

export {
  activeThemePack,
  cacheThemePack,
  paintThemePack,
  readCachedThemePack,
  themePackData,
  themePackVars,
  type ThemeRoot,
} from "./themeRuntime";

// ── Gallery (bundled, read offline; kept out of main boot chunk via themeRuntime.ts) ──
const BUNDLED = import.meta.glob<unknown>("../../../site/public/themes/*.hayzen-theme.json", {
  eager: true,
  import: "default",
});

let galleryCache: ReadonlyArray<ThemePack> | null = null;

/** The bundled themes that pass validation, in catalog-file order (alphabetical by file). */
export function galleryThemes(): ReadonlyArray<ThemePack> {
  if (galleryCache) return galleryCache;
  const out: ThemePack[] = [];
  for (const key of Object.keys(BUNDLED).sort()) {
    const res = validateThemePack(BUNDLED[key]);
    if (res.ok) out.push(res.pack);
  }
  galleryCache = out;
  return out;
}

export interface GalleryEntry {
  readonly pack: ThemePack;
  readonly installed: boolean;
  readonly active: boolean;
  /** Imported from a file rather than shipped with Hayzen. */
  readonly imported: boolean;
}

type ThemeSettings = Pick<AppSettings, "installedThemes" | "themePackId">;

/** Gallery themes first, then imported ones, each marked installed / active. */
export function galleryEntries(
  settings: ThemeSettings | null | undefined,
  gallery: ReadonlyArray<ThemePack> = galleryThemes(),
): ReadonlyArray<GalleryEntry> {
  const installed = settings?.installedThemes ?? [];
  const activeId = settings?.themePackId ?? null;
  const galleryIds = new Set(gallery.map((p) => p.id));
  const byId = new Map(installed.map((p) => [p.id, p]));
  return [
    ...gallery.map((p) => ({
      pack: byId.get(p.id) ?? p,
      installed: byId.has(p.id),
      active: activeId === p.id && byId.has(p.id),
      imported: false,
    })),
    ...installed
      .filter((p) => !galleryIds.has(p.id))
      .map((p) => ({ pack: p, installed: true, active: activeId === p.id, imported: true })),
  ];
}

export class ThemeLimitError extends Error {
  constructor() {
    super(`You can keep up to ${THEME_PACK_MAX_INSTALLED} themes. Remove one first.`);
  }
}

/** Installs (or updates, by id) a pack and switches to it. Throws when the pack is invalid or the list is full. */
export function installThemePatch(settings: ThemeSettings, pack: ThemePack): AppSettingsPatch {
  const res = validateThemePack(pack);
  if (!res.ok) throw new Error(res.errors[0] ?? "This theme can't be used");
  const exists = settings.installedThemes.some((p) => p.id === res.pack.id);
  if (!exists && settings.installedThemes.length >= THEME_PACK_MAX_INSTALLED)
    throw new ThemeLimitError();
  const installedThemes = exists
    ? settings.installedThemes.map((p) => (p.id === res.pack.id ? res.pack : p))
    : [...settings.installedThemes, res.pack];
  return { installedThemes, themePackId: res.pack.id };
}

/** Uninstalls a pack; removing the one in use goes back to the stock palette. */
export function removeThemePatch(settings: ThemeSettings, id: string): AppSettingsPatch {
  return {
    installedThemes: settings.installedThemes.filter((p) => p.id !== id),
    ...(settings.themePackId === id ? { themePackId: null } : {}),
  };
}

/** Back to one of the seven stock palettes. Installed packs stay installed. */
export function stockPalettePatch(themeId: ThemeId): AppSettingsPatch {
  return { themeId, themePackId: null };
}

export function isThemeFileName(name: string): boolean {
  return name.toLowerCase().endsWith(THEME_PACK_FILE_SUFFIX);
}

export function themeFileName(pack: Pick<ThemePack, "id">): string {
  return `${pack.id}${THEME_PACK_FILE_SUFFIX}`;
}

/** Reads a dropped or picked file. The size cap is checked before the text is read. */
export async function readThemeFile(
  file: Blob & { readonly name?: string },
): Promise<ThemePackResult> {
  if (file.size > THEME_PACK_MAX_FILE_CHARS * 4) {
    return {
      ok: false,
      errors: [`Theme files are at most ${Math.round(THEME_PACK_MAX_FILE_CHARS / 1024)} KB`],
    };
  }
  return parseThemePackJson(await file.text());
}

export { serializeThemePack };
