import type { AppSettings, ThemePack } from "@hayzen/contracts";
import { THEME_PACK_MAX_INSTALLED } from "@hayzen/contracts/protocol";
import { describe, expect, it } from "vitest";
import { readOfflineLook } from "~/rpc/offline";
import {
  activeThemePack,
  galleryEntries,
  galleryThemes,
  installThemePatch,
  isThemeFileName,
  paintThemePack,
  readThemeFile,
  removeThemePatch,
  stockPalettePatch,
  themeFileName,
  themePackData,
  themePackVars,
  type ThemeRoot,
} from "./themePacks";

const custom: ThemePack = {
  hayzenTheme: 1,
  id: "my-theme",
  name: "My theme",
  dark: {
    canvas: "#0b0b0c",
    card: "#141416",
    ink: "#f2f2f2",
    accent: "#9a8cff",
    onAccent: "#0c0826",
  },
  effects: ["scanlines", "dot-grid", "film-grain"],
  radius: "none",
  font: { body: "mono", display: "comic" },
};

const empty = (): Pick<AppSettings, "installedThemes" | "themePackId"> => ({
  installedThemes: [],
  themePackId: null,
});

function fakeRoot(): ThemeRoot & { vars: Map<string, string> } {
  const vars = new Map<string, string>();
  return {
    vars,
    dataset: {},
    style: {
      setProperty: (k, v) => void vars.set(k, v),
      removeProperty: (k) => {
        const old = vars.get(k) ?? "";
        vars.delete(k);
        return old;
      },
    },
  };
}

describe("bundled gallery", () => {
  it("ships every theme from apps/site/public/themes, all valid, offline", () => {
    const themes = galleryThemes();
    expect(themes.length).toBeGreaterThanOrEqual(17);
    expect(new Set(themes.map((t) => t.id)).size).toBe(themes.length);
    expect(themes.map((t) => t.id)).toContain("ascii-field");
  });
});

describe("gallery state", () => {
  it("installs and uses a theme, then updates it in place by id", () => {
    const first = installThemePatch(empty(), custom);
    expect(first).toEqual({ installedThemes: [custom], themePackId: "my-theme" });
    const renamed = { ...custom, name: "Renamed" };
    const second = installThemePatch(
      { installedThemes: first.installedThemes!, themePackId: null },
      renamed,
    );
    expect(second.installedThemes).toEqual([renamed]);
    expect(second.themePackId).toBe("my-theme");
  });

  it("refuses an invalid theme and a full list", () => {
    expect(() =>
      installThemePatch(empty(), { ...custom, dark: { ...custom.dark!, ink: "#111111" } }),
    ).toThrow(/needs 4.5:1/);
    const full = Array.from({ length: THEME_PACK_MAX_INSTALLED }, (_, i) => ({
      ...custom,
      id: `t-${i}`,
    }));
    expect(() => installThemePatch({ installedThemes: full, themePackId: null }, custom)).toThrow(
      /up to 32/,
    );
  });

  it("removing the theme in use goes back to the stock palette", () => {
    expect(
      removeThemePatch({ installedThemes: [custom], themePackId: "my-theme" }, "my-theme"),
    ).toEqual({ installedThemes: [], themePackId: null });
    expect(
      removeThemePatch({ installedThemes: [custom], themePackId: "other" }, "my-theme"),
    ).toEqual({ installedThemes: [] });
    expect(stockPalettePatch("grove")).toEqual({ themeId: "grove", themePackId: null });
  });

  it("lists gallery themes then imported ones, marking installed and active", () => {
    const gallery = galleryThemes().slice(0, 2);
    const installedGallery = gallery[1]!;
    const entries = galleryEntries(
      { installedThemes: [installedGallery, custom], themePackId: custom.id },
      gallery,
    );
    expect(entries.map((e) => [e.pack.id, e.installed, e.active, e.imported])).toEqual([
      [gallery[0]!.id, false, false, false],
      [installedGallery.id, true, false, false],
      [custom.id, true, true, true],
    ]);
  });

  it("only an installed, valid theme can be active", () => {
    expect(activeThemePack({ installedThemes: [custom], themePackId: "my-theme" })?.id).toBe(
      "my-theme",
    );
    expect(activeThemePack({ installedThemes: [], themePackId: "my-theme" })).toBeNull();
    const tampered = {
      ...custom,
      dark: { ...custom.dark!, canvas: "url(https://evil.example/x.png)" },
    } as ThemePack;
    expect(activeThemePack({ installedThemes: [tampered], themePackId: "my-theme" })).toBeNull();
  });
});

describe("files", () => {
  it("recognises theme files and names exports", () => {
    expect(isThemeFileName("Neon.HAYZEN-THEME.json")).toBe(true);
    expect(isThemeFileName("notes.json")).toBe(false);
    expect(themeFileName(custom)).toBe("my-theme.hayzen-theme.json");
  });

  it("reads a file through the core validator and refuses oversized ones before reading", async () => {
    const ok = await readThemeFile(new Blob([JSON.stringify(custom)]));
    expect(ok.ok).toBe(true);
    const bad = await readThemeFile(new Blob(['{"hayzenTheme":1,"id":"x","name":"<script>"}']));
    expect(bad.ok).toBe(false);
    const huge = await readThemeFile(new Blob(["x".repeat(70_000)]));
    expect(huge).toEqual({ ok: false, errors: [expect.stringMatching(/at most 16 KB/)] });
  });
});

describe("painting", () => {
  it("maps tokens to custom properties and splits the texture alpha between textures", () => {
    const vars = themePackVars(custom, "light");
    // A dark-only theme paints dark even when light is preferred.
    expect(vars["--t-canvas"]).toBe("#0b0b0c");
    expect(vars["--t-accent-ink"]).toBe("#9a8cff");
    expect(vars["--hz-glow"]).toBe("#9a8cff");
    expect(vars["--t-on-accent"]).toBe("#0c0826");
    expect(vars["--hz-tex-alpha"]).toBe("4.00%");
    expect(themePackData(custom)).toEqual({
      themePack: "my-theme",
      fx: "scanlines dot-grid film-grain",
      packBody: "mono",
      packDisplay: "comic",
      packRadius: "none",
      packBorder: undefined,
      packShadow: undefined,
      backdrop: undefined,
    });
  });

  it("paints a valid pack and clears every trace when switching back", () => {
    const root = fakeRoot();
    root.dataset.palette = "grove";
    expect(paintThemePack(root, custom, "dark")?.id).toBe("my-theme");
    expect(root.vars.get("--t-ink")).toBe("#f2f2f2");
    expect(root.dataset.fx).toBe("scanlines dot-grid film-grain");
    paintThemePack(root, null, "dark");
    expect(root.vars.size).toBe(0);
    expect(root.dataset).toEqual({ palette: "grove" });
    expect(root.dataset.themeId).toBeUndefined();
  });

  it("never paints an unvalidated pack", () => {
    const root = fakeRoot();
    const evil = {
      ...custom,
      dark: { ...custom.dark!, card: "red; background: url(x)" },
    } as ThemePack;
    expect(paintThemePack(root, evil, "dark")).toBeNull();
    expect(root.vars.size).toBe(0);
    expect(root.dataset.themePack).toBeUndefined();
  });
});

describe("offline preview look", () => {
  it("restores palette and themes, dropping anything that no longer validates", () => {
    const raw = JSON.stringify({
      themeId: "ocean",
      installedThemes: [custom, { ...custom, id: "bad", effects: ["javascript"] }],
      themePackId: "my-theme",
    });
    expect(readOfflineLook(raw)).toEqual({
      themeId: "ocean",
      installedThemes: [custom],
      themePackId: "my-theme",
    });
    expect(
      readOfflineLook(
        JSON.stringify({ installedThemes: [], themePackId: "gone", themeId: "nope" }),
      ),
    ).toEqual({ installedThemes: [], themePackId: null });
    expect(readOfflineLook("{not json")).toEqual({});
    expect(readOfflineLook(null)).toEqual({});
  });
});
