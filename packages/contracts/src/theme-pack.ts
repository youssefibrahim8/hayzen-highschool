/**
 * Theme packs (`.hayzen-theme.json`): the fixed vocabulary a theme file may use.
 *
 * A theme file is untrusted input (anyone can share one), so it is data only: colours in a strict
 * syntax, choices from the whitelists below, and short plain strings. It never carries CSS, URLs,
 * fonts to download or script. Every effect is implemented by Hayzen itself (styles/theme-packs.css
 * and lib/themeEffects.ts in apps/web) and switched on by name.
 *
 * Zero Zod here: apps/web and @hayzen/core read these lists at runtime through
 * `@hayzen/contracts/protocol`. The Zod schema (settings.ts) and the plain validator
 * (@hayzen/core theme-pack.ts) both build on them, so the two can't drift.
 */

/** The file format version. Bump only for a breaking change to the shape. */
export const THEME_PACK_FORMAT = 1 as const;
export const THEME_PACK_FILE_SUFFIX = ".hayzen-theme.json";
/** Largest theme file Hayzen will read, in bytes (characters). Real ones are about 1 KB. */
export const THEME_PACK_MAX_FILE_CHARS = 16_384;
/** How many themes can be installed at once. */
export const THEME_PACK_MAX_INSTALLED = 32;

export const THEME_PACK_LIMITS = {
  id: 40,
  name: 40,
  description: 160,
  author: 40,
  version: 16,
  tag: 20,
  tags: 6,
  effects: 6,
  color: 48,
} as const;

/** `crt-phosphor`, `my-theme-2`: lowercase letters, digits and single dashes. */
export const THEME_PACK_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const THEME_PACK_VERSION_PATTERN = /^\d{1,4}(?:\.\d{1,4}){0,2}$/;

/**
 * The colours a theme sets for one appearance. canvas, card, ink and accent are required; every
 * other surface is derived from them like the stock palettes (styles/themes.css).
 */
export const THEME_TOKEN_KEYS = [
  "canvas",
  "card",
  "ink",
  "accent",
  "accentInk",
  "onAccent",
  "muted",
  "line",
  "glow",
] as const;
export type ThemeTokenKey = (typeof THEME_TOKEN_KEYS)[number];
export const THEME_REQUIRED_TOKEN_KEYS = [
  "canvas",
  "card",
  "ink",
  "accent",
] as const satisfies ReadonlyArray<ThemeTokenKey>;

/** Bundled or system font stacks. The stacks themselves live in theme-packs.css. */
export const THEME_BODY_FONTS = [
  "system",
  "inter",
  "mono",
  "serif",
  "rounded",
  "slab",
  "retro-ui",
] as const;
export type ThemeBodyFont = (typeof THEME_BODY_FONTS)[number];
/** Headings may also use the louder stacks; body text never does (readability). */
export const THEME_DISPLAY_FONTS = [
  ...THEME_BODY_FONTS,
  "condensed",
  "typewriter",
  "handwritten",
  "comic",
] as const;
export type ThemeDisplayFont = (typeof THEME_DISPLAY_FONTS)[number];

export const THEME_RADII = ["none", "small", "default", "large", "pill"] as const;
export type ThemeRadius = (typeof THEME_RADII)[number];
export const THEME_BORDERS = ["default", "thick", "dashed", "double", "pixel"] as const;
export type ThemeBorder = (typeof THEME_BORDERS)[number];
export const THEME_SHADOWS = ["default", "none", "soft", "hard", "glow", "bevel"] as const;
export type ThemeShadow = (typeof THEME_SHADOWS)[number];

/**
 * Bundled backdrop images (apps/web/src/assets/theme-backdrops/<id>.webp, generated for Hayzen with
 * Gemini and shipped with the app). A theme picks one by id; a theme file can never point at an image itself.
 * Backdrops sit behind the app at low strength and never under cards.
 */
export const THEME_BACKDROPS = ["riso-paper", "linen", "synth-sun", "nebula"] as const;
export type ThemeBackdrop = (typeof THEME_BACKDROPS)[number];

/**
 * The effect whitelist. Each is pure CSS keyed off `html[data-fx~="name"]`, or a few lines of
 * self-contained JS (cursor-trail, confetti, ascii-field). Animated ones stop under
 * prefers-reduced-motion; every texture disappears in calm mode.
 */
export const THEME_EFFECTS = [
  "scanlines",
  "crt-glow",
  "crt-flicker",
  "vignette",
  "film-grain",
  "ruled-paper",
  "blueprint-grid",
  "dot-grid",
  "halftone",
  "starfield",
  "neon-rain",
  "sunset-grid",
  "ascii-field",
  "lcd-grid",
  "pixel-borders",
  "chrome-bevel",
  "glass-blur",
  "aero-gloss",
  "neon-glow",
  "riso-misregister",
  "marquee-title",
  "sticker-shadow",
  "wobbly-borders",
  "cursor-trail",
  "confetti",
] as const;
export type ThemeEffect = (typeof THEME_EFFECTS)[number];

const HEX = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const NUM = String.raw`[+-]?(?:\d+\.?\d*|\.\d+)`;
const PCT = String.raw`${NUM}%`;
const NUM_OR_PCT = String.raw`${NUM}%?`;
const ANGLE = String.raw`${NUM}(?:deg)?`;
// Modern space syntax or legacy comma syntax, opaque only (no alpha): alpha would make contrast
// impossible to check and is never needed for a surface or text colour.
const RGB = new RegExp(
  String.raw`^rgb\(\s*${NUM_OR_PCT}(?:\s+|\s*,\s*)${NUM_OR_PCT}(?:\s+|\s*,\s*)${NUM_OR_PCT}\s*\)$`,
);
const HSL = new RegExp(
  String.raw`^hsl\(\s*${ANGLE}(?:\s+|\s*,\s*)${PCT}(?:\s+|\s*,\s*)${PCT}\s*\)$`,
);
const OKLCH = new RegExp(String.raw`^oklch\(\s*${NUM_OR_PCT}\s+${NUM_OR_PCT}\s+${ANGLE}\s*\)$`);

/**
 * True when `value` is an opaque colour in one of the allowed syntaxes: `#rgb`, `#rrggbb`,
 * `rgb()`, `hsl()` or `oklch()`. Anything else (names, `url()`, `var()`, `expression()`, `;`,
 * braces, alpha) is refused, so a value can be handed to `style.setProperty` as-is.
 */
export function isSafeThemeColor(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > THEME_PACK_LIMITS.color)
    return false;
  return HEX.test(value) || RGB.test(value) || HSL.test(value) || OKLCH.test(value);
}

/** Plain text for names and descriptions: no control characters and no angle brackets. */
export function isSafeThemeText(value: unknown, max: number): value is string {
  // eslint-disable-next-line no-control-regex
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    value.length <= max &&
    !/[\p{Cc}<>]/u.test(value)
  );
}
