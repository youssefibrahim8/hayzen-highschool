import { z } from "zod";
import { IanaTimezoneSchema, UniversityIdSchema } from "./domain.js";
import { NotificationPrefsSchema } from "./notifications.js";
import {
  isSafeThemeColor,
  isSafeThemeText,
  THEME_BODY_FONTS,
  THEME_BACKDROPS,
  THEME_BORDERS,
  THEME_DISPLAY_FONTS,
  THEME_EFFECTS,
  THEME_PACK_FORMAT,
  THEME_PACK_ID_PATTERN,
  THEME_PACK_LIMITS,
  THEME_PACK_MAX_INSTALLED,
  THEME_PACK_VERSION_PATTERN,
  THEME_RADII,
  THEME_SHADOWS,
} from "./theme-pack.js";

/** Named palettes, each with a light and a dark variant (like t3code's themes). */
export const ThemeIdSchema = z.enum([
  "hayzen",
  "classic",
  "paper",
  "grove",
  "ocean",
  "ember",
  "iris",
  "rose",
]);
export type ThemeId = z.infer<typeof ThemeIdSchema>;

// ── Theme packs (.hayzen-theme.json) ─────────────────────────────────────────
// Untrusted data: see theme-pack.ts and SECURITY.md. @hayzen/core validateThemePack() is the same
// check in plain TS for the renderer; core tests keep the two in agreement.
const ThemeColorSchema = z
  .string()
  .refine(isSafeThemeColor, "Colours must be #hex, rgb(), hsl() or oklch(), without alpha");
const themeText = (max: number) =>
  z.string().refine((v) => isSafeThemeText(v, max), `Plain text, at most ${max} characters`);

export const ThemePackTokensSchema = z.object({
  canvas: ThemeColorSchema,
  card: ThemeColorSchema,
  ink: ThemeColorSchema,
  accent: ThemeColorSchema,
  accentInk: ThemeColorSchema.optional(),
  onAccent: ThemeColorSchema.optional(),
  muted: ThemeColorSchema.optional(),
  line: ThemeColorSchema.optional(),
  glow: ThemeColorSchema.optional(),
});
export type ThemePackTokens = z.infer<typeof ThemePackTokensSchema>;

export const ThemePackSchema = z
  .object({
    hayzenTheme: z.literal(THEME_PACK_FORMAT),
    id: z.string().max(THEME_PACK_LIMITS.id).regex(THEME_PACK_ID_PATTERN),
    name: themeText(THEME_PACK_LIMITS.name),
    description: themeText(THEME_PACK_LIMITS.description).optional(),
    author: themeText(THEME_PACK_LIMITS.author).optional(),
    version: z.string().max(THEME_PACK_LIMITS.version).regex(THEME_PACK_VERSION_PATTERN).optional(),
    tags: z.array(themeText(THEME_PACK_LIMITS.tag)).max(THEME_PACK_LIMITS.tags).optional(),
    light: ThemePackTokensSchema.optional(),
    dark: ThemePackTokensSchema.optional(),
    font: z
      .object({
        body: z.enum(THEME_BODY_FONTS).optional(),
        display: z.enum(THEME_DISPLAY_FONTS).optional(),
      })
      .optional(),
    radius: z.enum(THEME_RADII).optional(),
    border: z.enum(THEME_BORDERS).optional(),
    shadow: z.enum(THEME_SHADOWS).optional(),
    effects: z.array(z.enum(THEME_EFFECTS)).max(THEME_PACK_LIMITS.effects).optional(),
    backdrop: z.enum(THEME_BACKDROPS).optional(),
  })
  .refine(
    (p) => p.light !== undefined || p.dark !== undefined,
    "A theme needs light or dark colours (or both)",
  );
export type ThemePack = z.infer<typeof ThemePackSchema>;

export const AppSettingsSchema = z.object({
  calmMode: z.boolean().default(false),
  /** Light/dark appearance. Legacy "paper" reads as light. */
  theme: z.enum(["dark", "light", "system", "paper"]).default("dark"),
  themeId: ThemeIdSchema.default("hayzen"),
  /**
   * Theme packs the student installed from the gallery or a file. One bad entry is dropped rather
   * than failing every settings read.
   */
  installedThemes: z
    .array(ThemePackSchema.nullable().catch(null))
    .transform((list) =>
      list.filter((t): t is ThemePack => t !== null).slice(0, THEME_PACK_MAX_INSTALLED),
    )
    .catch([])
    .default([]),
  /** The installed theme pack in use, drawn over the palette; null means the stock palette. */
  themePackId: z.string().max(THEME_PACK_LIMITS.id).nullable().catch(null).default(null),
  contrast: z.enum(["standard", "more"]).default("standard"),
  textSize: z.enum(["small", "default", "large"]).default("default"),
  clock: z.enum(["12h", "24h"]).default("12h"),
  /** Master switch for desktop notifications (deadlines, exams, classes, grades) while Hayzen is open. */
  reminders: z.boolean().default(false),
  notifications: NotificationPrefsSchema.prefault({}),
  /** Desktop-only opt-in: re-sync the LMS in the background with the existing session while Hayzen is open. */
  backgroundSync: z.boolean().default(false),
  timezone: IanaTimezoneSchema.default("America/Toronto"),
  universityId: UniversityIdSchema.default("carleton"),
  mcpEnabled: z.boolean().default(false),
  shareUsage: z.boolean().nullable().default(null),
  /** Set when the student finishes or skips first-run setup; null means setup has not been seen. */
  onboardingCompletedAt: z.string().datetime({ offset: true }).nullable().default(null),
});
export type AppSettings = z.infer<typeof AppSettingsSchema>;

/** Every field optional and, unlike `.partial()` in Zod 4, no defaults (or prefaults) filled in. */
type PatchShape<T extends z.ZodRawShape> = {
  [K in keyof T]: z.ZodOptional<
    T[K] extends z.ZodDefault<infer Inner>
      ? Inner
      : T[K] extends z.ZodPrefault<infer Inner>
        ? Inner
        : T[K]
  >;
};
function patchSchemaOf<T extends z.ZodRawShape>(shape: T): z.ZodObject<PatchShape<T>> {
  const out: Record<string, z.ZodType> = {};
  for (const [key, field] of Object.entries(shape)) {
    const inner =
      field instanceof z.ZodDefault || field instanceof z.ZodPrefault
        ? (field.unwrap() as z.ZodType)
        : (field as z.ZodType);
    out[key] = inner.optional();
  }
  return z.object(out) as unknown as z.ZodObject<PatchShape<T>>;
}

/**
 * A partial update. `AppSettingsSchema.partial()` would fill every missing key with its default
 * under Zod 4, so `{ theme: "light" }` would reset the university, palette and installed themes.
 */
export const AppSettingsPatchSchema = patchSchemaOf(AppSettingsSchema.shape);
export type AppSettingsPatch = z.infer<typeof AppSettingsPatchSchema>;

export const McpStatusSchema = z.object({
  enabled: z.boolean(),
  endpointUrl: z.string().optional(),
  /** True only when user explicitly opts in and reveals/copies local config. */
  hasToken: z.boolean(),
  toolCount: z.number().int().min(0),
});
export type McpStatus = z.infer<typeof McpStatusSchema>;
