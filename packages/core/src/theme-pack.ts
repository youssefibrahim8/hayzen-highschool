import type { ThemeBackdrop, ThemeEffect, ThemePack, ThemePackTokens } from "@hayzen/contracts";
import {
  isSafeThemeColor,
  isSafeThemeText,
  THEME_BACKDROPS,
  THEME_BODY_FONTS,
  THEME_BORDERS,
  THEME_DISPLAY_FONTS,
  THEME_EFFECTS,
  THEME_PACK_FORMAT,
  THEME_PACK_ID_PATTERN,
  THEME_PACK_LIMITS,
  THEME_PACK_MAX_FILE_CHARS,
  THEME_PACK_VERSION_PATTERN,
  THEME_RADII,
  THEME_SHADOWS,
  THEME_TOKEN_KEYS,
  THEME_REQUIRED_TOKEN_KEYS,
} from "@hayzen/contracts/protocol";

/**
 * Theme packs (`.hayzen-theme.json`): the plain-TS validator the renderer runs on every theme it
 * installs, imports or reads back from its cache. It is the browser-side twin of the Zod
 * `ThemePackSchema` in @hayzen/contracts (same whitelists), plus a legibility gate: a theme whose
 * text, buttons, course chips or urgency words would fall below WCAG AA is refused.
 *
 * The output is a fresh object built only from known fields, so unknown keys never travel on.
 */

export type ThemeMode = "light" | "dark";

export type ThemePackResult =
  | { readonly ok: true; readonly pack: ThemePack }
  | { readonly ok: false; readonly errors: ReadonlyArray<string> };

// ── Colour maths ─────────────────────────────────────────────────────────────

/** sRGB, gamma-encoded, each channel 0..1 (clipped into gamut). */
export interface Rgb {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}
interface Oklab {
  readonly l: number;
  readonly a: number;
  readonly b: number;
}

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toGamma = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);

function numberOrPercent(token: string, percentScale: number): number {
  return token.endsWith("%")
    ? (Number.parseFloat(token) / 100) * percentScale
    : Number.parseFloat(token);
}

function oklabToRgb({ l, a, b }: Oklab): Rgb {
  const l_ = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m_ = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s_ = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return {
    r: clamp01(toGamma(4.0767416621 * l_ - 3.3077115913 * m_ + 0.2309699292 * s_)),
    g: clamp01(toGamma(-1.2684380046 * l_ + 2.6097574011 * m_ - 0.3413193965 * s_)),
    b: clamp01(toGamma(-0.0041960863 * l_ - 0.7034186147 * m_ + 1.707614701 * s_)),
  };
}

function rgbToOklab({ r, g, b }: Rgb): Oklab {
  const lr = toLinear(r);
  const lg = toLinear(g);
  const lb = toLinear(b);
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return {
    l: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    a: 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    b: 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  };
}

function hslToRgb(h: number, s: number, l: number): Rgb {
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
  return { r: clamp01(f(0)), g: clamp01(f(8)), b: clamp01(f(4)) };
}

/**
 * Parses a colour that passed `isSafeThemeColor` into sRGB, or null when a number is out of range
 * (rgb above 255, oklch lightness above 1, …). Out-of-gamut oklch is clipped, as browsers roughly do.
 */
export function parseThemeColor(value: string): Rgb | null {
  if (!isSafeThemeColor(value)) return null;
  if (value.startsWith("#")) {
    const hex =
      value.length === 4
        ? value
            .slice(1)
            .split("")
            .map((c) => c + c)
            .join("")
        : value.slice(1);
    const n = Number.parseInt(hex, 16);
    return { r: ((n >> 16) & 255) / 255, g: ((n >> 8) & 255) / 255, b: (n & 255) / 255 };
  }
  const parts = value
    .slice(value.indexOf("(") + 1, -1)
    .split(/[\s,]+/)
    .filter(Boolean);
  if (parts.length !== 3) return null;
  const [p0, p1, p2] = parts as [string, string, string];
  if (value.startsWith("rgb")) {
    const ch = [p0, p1, p2].map((t) => numberOrPercent(t, 255));
    if (ch.some((c) => !(c >= 0 && c <= 255))) return null;
    return { r: ch[0]! / 255, g: ch[1]! / 255, b: ch[2]! / 255 };
  }
  if (value.startsWith("hsl")) {
    const h = ((Number.parseFloat(p0) % 360) + 360) % 360;
    const s = Number.parseFloat(p1) / 100;
    const l = Number.parseFloat(p2) / 100;
    if (!(s >= 0 && s <= 1 && l >= 0 && l <= 1)) return null;
    return hslToRgb(h, s, l);
  }
  // oklch(L C H): L 0..1 (or %), C 0..0.5 (100% = 0.4), H in degrees.
  const L = numberOrPercent(p0, 1);
  const C = numberOrPercent(p1, 0.4);
  const H = (Number.parseFloat(p2) * Math.PI) / 180;
  if (!(L >= 0 && L <= 1 && C >= 0 && C <= 0.5 && Number.isFinite(H))) return null;
  return oklabToRgb({ l: L, a: C * Math.cos(H), b: C * Math.sin(H) });
}

export function relativeLuminance({ r, g, b }: Rgb): number {
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

/** WCAG 2 contrast ratio, 1..21. */
export function contrastRatio(a: Rgb, b: Rgb): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** CSS `color-mix(in oklab, a <weight>, b)`. */
export function mixOklab(a: Rgb, b: Rgb, weightA: number): Rgb {
  const x = rgbToOklab(a);
  const y = rgbToOklab(b);
  const t = clamp01(weightA);
  return oklabToRgb({
    l: x.l * t + y.l * (1 - t),
    a: x.a * t + y.a * (1 - t),
    b: x.b * t + y.b * (1 - t),
  });
}

/** A colour at `alpha` composited over an opaque surface (what `color-mix(in srgb, c a%, transparent)` paints). */
export function overSurface(color: Rgb, alpha: number, surface: Rgb): Rgb {
  const t = clamp01(alpha);
  return {
    r: color.r * t + surface.r * (1 - t),
    g: color.g * t + surface.g * (1 - t),
    b: color.b * t + surface.b * (1 - t),
  };
}

// ── Legibility gate ──────────────────────────────────────────────────────────

/**
 * Hayzen's fixed course and urgency colours per appearance (styles/theme.css, t3code.css). They never
 * change with the theme, so every theme has to keep them readable.
 */
const FIXED: Record<
  ThemeMode,
  {
    readonly soft: number;
    readonly surfaceAlpha: number;
    readonly course: Record<string, string>;
    readonly urgency: Record<string, string>;
    readonly diff: Readonly<
      Record<"positive" | "negative", { readonly fg: string; readonly tint: string }>
    >;
  }
> = {
  light: {
    soft: 0.1,
    surfaceAlpha: 0.08,
    course: {
      moss: "#3f7a2a",
      plum: "#8a3aa0",
      denim: "#2756ad",
      ochre: "#946200",
      rose: "#b8304f",
    },
    urgency: { overdue: "oklch(0.505 0.213 27.518)", soon: "oklch(0.555 0.163 48.998)" },
    diff: {
      positive: { fg: "oklch(0.508 0.118 165.612)", tint: "oklch(0.696 0.17 162.48)" },
      negative: { fg: "oklch(0.505 0.213 27.518)", tint: "oklch(0.637 0.237 25.331)" },
    },
  },
  dark: {
    soft: 0.15,
    surfaceAlpha: 0.16,
    course: {
      moss: "#95cc72",
      plum: "#d49ce6",
      denim: "#8db4f7",
      ochre: "#e3bd62",
      rose: "#f29aab",
    },
    urgency: { overdue: "oklch(0.704 0.191 22.216)", soon: "oklch(0.828 0.189 84.429)" },
    diff: {
      positive: { fg: "oklch(0.765 0.177 163.223)", tint: "oklch(0.696 0.17 162.48)" },
      negative: { fg: "oklch(0.704 0.191 22.216)", tint: "oklch(0.637 0.237 25.331)" },
    },
  },
};

/** Text needs 4.5:1 (WCAG AA, normal size); the focus ring and other UI marks need 3:1. */
export const THEME_TEXT_CONTRAST = 4.5;
export const THEME_UI_CONTRAST = 3;
/**
 * Course and urgency chips (the word in its fixed colour on its own 10–15% tint) are held to 3.9:1.
 * Hayzen's stock light palettes measure 3.96–4.5 here (the amber "due soon" chip on Paper is the
 * lowest), so a theme can never be less legible than the stock look.
 */
export const THEME_CHIP_CONTRAST = 3.9;

/**
 * How each bundled backdrop can shift the canvas at worst, at the strength theme-packs.css paints it.
 * Light textures multiply (their 0.5th-percentile darkest pixel), dark backdrops paint normally (their
 * 99.5th-percentile brightest): the rarest pixels are lone speckles and stars, not a reading surface. Keep in step with the CSS and the images.
 */
export const THEME_BACKDROP_WORST: Readonly<
  Record<
    ThemeBackdrop,
    { readonly blend: "multiply" | "normal"; readonly color: string; readonly strength: number }
  >
> = {
  linen: { blend: "multiply", color: "#e3dfda", strength: 0.35 },
  "riso-paper": { blend: "multiply", color: "#f8f7f4", strength: 0.6 },
  "synth-sun": { blend: "normal", color: "#f58180", strength: 0.14 },
  nebula: { blend: "normal", color: "#21202c", strength: 0.8 },
};

/** Effects that draw a pattern under text, in the theme's glow colour at no more than this alpha. */
export const THEME_TEXTURE_EFFECTS: ReadonlyArray<ThemeEffect> = [
  "ruled-paper",
  "blueprint-grid",
  "dot-grid",
  "halftone",
  "lcd-grid",
  "neon-rain",
  "sunset-grid",
  "ascii-field",
  "film-grain",
];
export const THEME_TEXTURE_ALPHA = 0.08;

/** What sits between the canvas and the text: a backdrop image and/or a texture effect. */
export interface ThemeContrastContext {
  readonly backdrop?: ThemeBackdrop | undefined;
  readonly effects?: ReadonlyArray<ThemeEffect> | undefined;
}

export interface ThemeContrastCheck {
  readonly mode: ThemeMode;
  readonly label: string;
  readonly ratio: number;
  readonly min: number;
}

/** The muted text colour the app derives (styles/themes.css), unless the theme sets one. */
export function derivedMuted(tokens: ThemePackTokens, mode: ThemeMode): Rgb | null {
  if (tokens.muted) return parseThemeColor(tokens.muted);
  const ink = parseThemeColor(tokens.ink);
  const canvas = parseThemeColor(tokens.canvas);
  return ink && canvas ? mixOklab(ink, canvas, mode === "dark" ? 0.64 : 0.68) : null;
}

/** Every text/surface pair a theme has to keep legible, with its ratio. */
export function themeContrastChecks(
  tokens: ThemePackTokens,
  mode: ThemeMode,
  context: ThemeContrastContext = {},
): ReadonlyArray<ThemeContrastCheck> {
  const c = (v: string | undefined) => (v ? parseThemeColor(v) : null);
  const canvas = c(tokens.canvas);
  const card = c(tokens.card);
  const ink = c(tokens.ink);
  const accent = c(tokens.accent);
  const accentInk = c(tokens.accentInk ?? tokens.accent);
  const onAccent = c(tokens.onAccent ?? "#ffffff");
  const muted = derivedMuted(tokens, mode);
  if (!canvas || !card || !ink || !accent || !accentInk || !onAccent || !muted) return [];
  const out: ThemeContrastCheck[] = [];
  const add = (label: string, fg: Rgb, bg: Rgb, min: number) =>
    out.push({ mode, label, ratio: contrastRatio(fg, bg), min });
  const surfaces: Array<readonly [string, Rgb]> = [
    ["canvas", canvas],
    ["card", card],
  ];
  // Worst case under page text: the backdrop's extreme pixel, then a texture stroke on top of it.
  let under = canvas;
  if (context.backdrop) {
    const worst = THEME_BACKDROP_WORST[context.backdrop];
    const px = parseThemeColor(worst.color)!;
    const painted =
      worst.blend === "multiply"
        ? { r: canvas.r * px.r, g: canvas.g * px.g, b: canvas.b * px.b }
        : px;
    under = overSurface(painted, worst.strength, under);
  }
  if (context.effects?.some((e) => THEME_TEXTURE_EFFECTS.includes(e))) {
    under = overSurface(parseThemeColor(tokens.glow ?? tokens.accent)!, THEME_TEXTURE_ALPHA, under);
  }
  if (under !== canvas) surfaces.push(["canvas under its backdrop and textures", under]);
  for (const [name, surface] of surfaces) {
    add(`ink on ${name}`, ink, surface, THEME_TEXT_CONTRAST);
    add(`muted text on ${name}`, muted, surface, THEME_TEXT_CONTRAST);
    add(`accent text on ${name}`, accentInk, surface, THEME_TEXT_CONTRAST);
    const fixed = FIXED[mode];
    for (const [course, value] of Object.entries(fixed.course)) {
      const col = parseThemeColor(value)!;
      add(
        `${course} course chip on ${name}`,
        col,
        overSurface(col, fixed.soft, surface),
        THEME_CHIP_CONTRAST,
      );
    }
    for (const [word, value] of Object.entries(fixed.urgency)) {
      const col = parseThemeColor(value)!;
      add(
        `${word} urgency chip on ${name}`,
        col,
        overSurface(col, fixed.soft, surface),
        THEME_CHIP_CONTRAST,
      );
    }
  }
  const fixedDiff = FIXED[mode];
  for (const [kind, spec] of Object.entries(fixedDiff.diff)) {
    const fg = parseThemeColor(spec.fg)!;
    const tint = parseThemeColor(spec.tint)!;
    add(
      `${kind} diff on card`,
      fg,
      overSurface(tint, fixedDiff.surfaceAlpha, card),
      THEME_TEXT_CONTRAST,
    );
  }
  add("button label on accent", onAccent, accent, THEME_TEXT_CONTRAST);
  add("focus ring on canvas", accent, canvas, THEME_UI_CONTRAST);
  return out;
}

// ── Validation ───────────────────────────────────────────────────────────────

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const inList = <T extends string>(list: ReadonlyArray<T>, v: unknown): v is T =>
  typeof v === "string" && (list as ReadonlyArray<string>).includes(v);

function readTokens(raw: unknown, mode: ThemeMode, errors: string[]): ThemePackTokens | undefined {
  if (raw === undefined) return undefined;
  if (!isRecord(raw)) {
    errors.push(`"${mode}" must be an object of colours`);
    return undefined;
  }
  const out: Record<string, string> = {};
  for (const key of THEME_TOKEN_KEYS) {
    const v = raw[key];
    if (v === undefined) {
      if ((THEME_REQUIRED_TOKEN_KEYS as ReadonlyArray<string>).includes(key))
        errors.push(`"${mode}.${key}" is required`);
      continue;
    }
    if (!isSafeThemeColor(v) || !parseThemeColor(v)) {
      errors.push(`"${mode}.${key}" must be an opaque #hex, rgb(), hsl() or oklch() colour`);
      continue;
    }
    out[key] = v;
  }
  for (const key of Object.keys(raw)) {
    if (!(THEME_TOKEN_KEYS as ReadonlyArray<string>).includes(key))
      errors.push(`"${mode}.${key}" is not a colour Hayzen knows`);
  }
  return out as unknown as ThemePackTokens;
}

/**
 * Checks an untrusted, already-parsed theme. Returns a clean copy holding only whitelisted fields,
 * or every problem found, in plain words.
 */
export function validateThemePack(input: unknown): ThemePackResult {
  const errors: string[] = [];
  if (!isRecord(input)) return { ok: false, errors: ["A theme file is a JSON object"] };
  if (input.hayzenTheme !== THEME_PACK_FORMAT)
    errors.push(`"hayzenTheme" must be ${THEME_PACK_FORMAT}`);

  const id = input.id;
  if (
    typeof id !== "string" ||
    id.length > THEME_PACK_LIMITS.id ||
    !THEME_PACK_ID_PATTERN.test(id)
  ) {
    errors.push(
      `"id" must be lowercase letters, digits and dashes, at most ${THEME_PACK_LIMITS.id} characters`,
    );
  }
  const text = (key: "name" | "description" | "author", required: boolean): string | undefined => {
    const v = input[key];
    if (v === undefined && !required) return undefined;
    if (!isSafeThemeText(v, THEME_PACK_LIMITS[key])) {
      errors.push(
        `"${key}" must be plain text (no < or >), at most ${THEME_PACK_LIMITS[key]} characters`,
      );
      return undefined;
    }
    return v;
  };
  const name = text("name", true);
  const description = text("description", false);
  const author = text("author", false);

  let version: string | undefined;
  if (input.version !== undefined) {
    if (
      typeof input.version === "string" &&
      input.version.length <= THEME_PACK_LIMITS.version &&
      THEME_PACK_VERSION_PATTERN.test(input.version)
    )
      version = input.version;
    else errors.push(`"version" must look like 1.0.0`);
  }

  let tags: string[] | undefined;
  if (input.tags !== undefined) {
    if (
      !Array.isArray(input.tags) ||
      input.tags.length > THEME_PACK_LIMITS.tags ||
      !input.tags.every((t) => isSafeThemeText(t, THEME_PACK_LIMITS.tag))
    ) {
      errors.push(`"tags" must be at most ${THEME_PACK_LIMITS.tags} short words`);
    } else tags = [...(input.tags as string[])];
  }

  const light = readTokens(input.light, "light", errors);
  const dark = readTokens(input.dark, "dark", errors);
  if (input.light === undefined && input.dark === undefined)
    errors.push(`A theme needs "light" or "dark" colours (or both)`);

  let font: ThemePack["font"];
  if (input.font !== undefined) {
    if (!isRecord(input.font)) errors.push(`"font" must be an object`);
    else {
      const { body, display } = input.font;
      if (body !== undefined && !inList(THEME_BODY_FONTS, body))
        errors.push(`"font.body" must be one of: ${THEME_BODY_FONTS.join(", ")}`);
      if (display !== undefined && !inList(THEME_DISPLAY_FONTS, display))
        errors.push(`"font.display" must be one of: ${THEME_DISPLAY_FONTS.join(", ")}`);
      for (const key of Object.keys(input.font))
        if (key !== "body" && key !== "display")
          errors.push(`"font.${key}" is not a font setting Hayzen knows`);
      font = {
        ...(inList(THEME_BODY_FONTS, body) ? { body } : {}),
        ...(inList(THEME_DISPLAY_FONTS, display) ? { display } : {}),
      };
    }
  }

  const pick = <T extends string>(key: string, list: ReadonlyArray<T>): T | undefined => {
    const v = input[key];
    if (v === undefined) return undefined;
    if (inList(list, v)) return v;
    errors.push(`"${key}" must be one of: ${list.join(", ")}`);
    return undefined;
  };
  const radius = pick("radius", THEME_RADII);
  const border = pick("border", THEME_BORDERS);
  const shadow = pick("shadow", THEME_SHADOWS);
  const backdrop = pick("backdrop", THEME_BACKDROPS);

  let effects: ThemePack["effects"];
  if (input.effects !== undefined) {
    if (!Array.isArray(input.effects)) errors.push(`"effects" must be a list`);
    else {
      if (input.effects.length > THEME_PACK_LIMITS.effects)
        errors.push(`At most ${THEME_PACK_LIMITS.effects} effects`);
      const unknown = input.effects.filter((e) => !inList(THEME_EFFECTS, e));
      if (unknown.length > 0)
        errors.push(
          `Unknown effect${unknown.length > 1 ? "s" : ""}: ${unknown.map((e) => String(e).slice(0, 30)).join(", ")}`,
        );
      effects = [
        ...new Set(
          input.effects.filter((e): e is (typeof THEME_EFFECTS)[number] =>
            inList(THEME_EFFECTS, e),
          ),
        ),
      ];
    }
  }

  if (errors.length === 0) {
    for (const [mode, tokens] of [
      ["light", light],
      ["dark", dark],
    ] as const) {
      if (!tokens) continue;
      for (const check of themeContrastChecks(tokens, mode, { backdrop, effects })) {
        if (check.ratio < check.min) {
          errors.push(
            `${mode}: ${check.label} is ${check.ratio.toFixed(2)}:1, needs ${check.min}:1`,
          );
        }
      }
    }
  }
  if (errors.length > 0) return { ok: false, errors };

  const pack: ThemePack = {
    hayzenTheme: THEME_PACK_FORMAT,
    id: id as string,
    name: name as string,
    ...(description !== undefined ? { description } : {}),
    ...(author !== undefined ? { author } : {}),
    ...(version !== undefined ? { version } : {}),
    ...(tags !== undefined ? { tags } : {}),
    ...(light ? { light } : {}),
    ...(dark ? { dark } : {}),
    ...(font && Object.keys(font).length > 0 ? { font } : {}),
    ...(radius ? { radius } : {}),
    ...(border ? { border } : {}),
    ...(shadow ? { shadow } : {}),
    ...(effects && effects.length > 0 ? { effects } : {}),
    ...(backdrop ? { backdrop } : {}),
  };
  return { ok: true, pack };
}

/** Reads a `.hayzen-theme.json` file's text: size cap first, then JSON, then `validateThemePack`. */
export function parseThemePackJson(text: string): ThemePackResult {
  if (text.length > THEME_PACK_MAX_FILE_CHARS) {
    return {
      ok: false,
      errors: [
        `Theme files are at most ${Math.round(THEME_PACK_MAX_FILE_CHARS / 1024)} KB; this one is ${Math.ceil(text.length / 1024)} KB`,
      ],
    };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, errors: ["This isn't a JSON file"] };
  }
  return validateThemePack(raw);
}

/** The file text for exporting a theme: stable key order, two-space indent. */
export function serializeThemePack(pack: ThemePack): string {
  return `${JSON.stringify(pack, null, 2)}\n`;
}

/** The appearance a theme paints in, given the student's preference: a one-mode theme forces its mode. */
export function themePackMode(
  pack: Pick<ThemePack, "light" | "dark">,
  preferred: ThemeMode,
): ThemeMode {
  if (pack[preferred]) return preferred;
  return pack.dark ? "dark" : "light";
}
