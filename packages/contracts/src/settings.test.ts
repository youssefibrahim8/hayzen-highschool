import { describe, expect, it } from "vitest";
import { AppSettingsPatchSchema, AppSettingsSchema, ThemePackSchema } from "./settings.js";
import { isSafeThemeColor, THEME_PACK_MAX_INSTALLED } from "./theme-pack.js";

const pack = {
  hayzenTheme: 1,
  id: "ok",
  name: "Ok",
  dark: { canvas: "#000000", card: "#111111", ink: "#ffffff", accent: "#9a8cff" },
};

describe("AppSettingsPatchSchema", () => {
  it("keeps only the keys that were sent (no defaults filled in)", () => {
    expect(AppSettingsPatchSchema.parse({ theme: "light" })).toEqual({ theme: "light" });
    expect(AppSettingsPatchSchema.parse({})).toEqual({});
  });

  it("still validates what was sent", () => {
    expect(AppSettingsPatchSchema.safeParse({ theme: "neon" }).success).toBe(false);
    expect(
      AppSettingsPatchSchema.safeParse({ installedThemes: [pack], themePackId: "ok" }).success,
    ).toBe(true);
  });
});

describe("installed themes in settings", () => {
  it("defaults to none and the stock palette", () => {
    const s = AppSettingsSchema.parse({});
    expect(s.installedThemes).toEqual([]);
    expect(s.themePackId).toBeNull();
  });

  it("drops a bad stored theme instead of failing every settings read", () => {
    const s = AppSettingsSchema.parse({
      installedThemes: [
        { ...pack, dark: { ...pack.dark, accent: "url(https://evil.example)" } },
        pack,
        "nonsense",
      ],
    });
    expect(s.installedThemes.map((t) => t.id)).toEqual(["ok"]);
  });

  it("caps how many themes are kept", () => {
    const many = Array.from({ length: THEME_PACK_MAX_INSTALLED + 5 }, (_, i) => ({
      ...pack,
      id: `t-${i}`,
    }));
    expect(AppSettingsSchema.parse({ installedThemes: many }).installedThemes).toHaveLength(
      THEME_PACK_MAX_INSTALLED,
    );
  });

  it("strips unknown keys from a theme", () => {
    const parsed = ThemePackSchema.parse({ ...pack, css: "body{background:url(x)}" });
    expect(parsed).not.toHaveProperty("css");
  });
});

describe("isSafeThemeColor", () => {
  it.each([
    "#abc",
    "#a1b2c3",
    "rgb(1 2 3)",
    "rgb(1, 2, 3)",
    "rgb(10% 20% 30%)",
    "hsl(200 50% 40%)",
    "hsl(200deg, 50%, 40%)",
    "oklch(0.6 0.1 250)",
    "oklch(60% 0.1 250deg)",
  ])("accepts %s", (c) => expect(isSafeThemeColor(c)).toBe(true));
  it.each([
    "red",
    "transparent",
    "url(x)",
    "expression(1)",
    "</style>",
    "#abcd",
    "rgb(1 2 3 / 0.5)",
    "var(--x)",
    "rgb(1 2 3);x",
    "x".repeat(60),
  ])("refuses %s", (c) => expect(isSafeThemeColor(c)).toBe(false));
});
