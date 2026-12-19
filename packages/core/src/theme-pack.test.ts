import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ThemePackSchema } from "@hayzen/contracts";
import { describe, expect, it } from "vitest";
import {
  contrastRatio,
  parseThemeColor,
  parseThemePackJson,
  serializeThemePack,
  themeContrastChecks,
  themePackMode,
  validateThemePack,
} from "./theme-pack.js";

const THEMES_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../../apps/site/public/themes",
);
const shippedFiles = readdirSync(THEMES_DIR).filter((f) => f.endsWith(".hayzen-theme.json"));

const good = {
  hayzenTheme: 1,
  id: "test-theme",
  name: "Test theme",
  dark: {
    canvas: "#0b0b0c",
    card: "#141416",
    ink: "#f2f2f2",
    accent: "#9a8cff",
    onAccent: "#0c0826",
  },
  effects: ["scanlines"],
};

describe("theme colours", () => {
  it("parses every allowed syntax to sRGB", () => {
    expect(parseThemeColor("#fff")).toEqual({ r: 1, g: 1, b: 1 });
    expect(parseThemeColor("rgb(255 0 0)")).toEqual({ r: 1, g: 0, b: 0 });
    expect(parseThemeColor("rgb(0, 0, 255)")).toEqual({ r: 0, g: 0, b: 1 });
    const hsl = parseThemeColor("hsl(120 100% 25%)")!;
    expect(hsl.g).toBeCloseTo(0.5, 2);
    const white = parseThemeColor("oklch(1 0 0)")!;
    expect(white.r).toBeCloseTo(1, 3);
    expect(parseThemeColor("oklch(50% 0.1 250deg)")).not.toBeNull();
  });

  it("refuses anything that isn't a plain opaque colour", () => {
    for (const bad of [
      "red",
      "url(https://evil.example/x.png)",
      "expression(alert(1))",
      "#fff;background:url(x)",
      "var(--x)",
      "#ffff",
      "#ff000080",
      "rgb(0 0 0 / 50%)",
      "rgb(300 0 0)",
      "oklch(2 0 0)",
      "</style><script>alert(1)</script>",
      "",
    ]) {
      expect(parseThemeColor(bad), bad).toBeNull();
    }
  });

  it("computes WCAG contrast", () => {
    expect(contrastRatio({ r: 0, g: 0, b: 0 }, { r: 1, g: 1, b: 1 })).toBeCloseTo(21, 5);
  });
});

describe("validateThemePack", () => {
  it("accepts a minimal theme and returns a clean copy", () => {
    const r = validateThemePack({ ...good, extra: "ignored", dark: { ...good.dark } });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.pack).not.toHaveProperty("extra");
      expect(r.pack.effects).toEqual(["scanlines"]);
    }
  });

  it("rejects url(), expression() and markup in any colour", () => {
    for (const evil of [
      "url(x)",
      "expression(alert(1))",
      "</style><script>alert(1)</script>",
      "#000;}html{background:url(//x)",
    ]) {
      const r = validateThemePack({ ...good, dark: { ...good.dark, accent: evil } });
      expect(r.ok, evil).toBe(false);
    }
  });

  it("rejects markup and control characters in names", () => {
    expect(validateThemePack({ ...good, name: "</style><script>alert(1)</script>" }).ok).toBe(
      false,
    );
    expect(validateThemePack({ ...good, description: "line\u0000break" }).ok).toBe(false);
  });

  it("rejects unknown effects, fonts, colour keys and backdrops", () => {
    expect(validateThemePack({ ...good, effects: ["scanlines", "mine-bitcoin"] }).ok).toBe(false);
    expect(validateThemePack({ ...good, font: { body: "Comic Sans; src: url(x)" } }).ok).toBe(
      false,
    );
    expect(validateThemePack({ ...good, font: { body: "handwritten" } }).ok).toBe(false); // display-only stack
    expect(validateThemePack({ ...good, dark: { ...good.dark, background: "#000" } }).ok).toBe(
      false,
    );
    expect(validateThemePack({ ...good, backdrop: "https://evil.example/x.png" }).ok).toBe(false);
  });

  it("rejects oversize fields and files", () => {
    expect(validateThemePack({ ...good, name: "x".repeat(41) }).ok).toBe(false);
    expect(
      validateThemePack({
        ...good,
        effects: [
          "scanlines",
          "vignette",
          "film-grain",
          "halftone",
          "dot-grid",
          "confetti",
          "cursor-trail",
        ],
      }).ok,
    ).toBe(false);
    const huge = JSON.stringify({ ...good, description: "x".repeat(20_000) });
    const r = parseThemePackJson(huge);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors[0]).toMatch(/at most 16 KB/);
    expect(parseThemePackJson("{not json").ok).toBe(false);
  });

  it("needs a light or dark palette and a valid id", () => {
    expect(validateThemePack({ ...good, dark: undefined }).ok).toBe(false);
    expect(validateThemePack({ ...good, id: "../../etc/passwd" }).ok).toBe(false);
    expect(validateThemePack({ ...good, hayzenTheme: 2 }).ok).toBe(false);
  });

  it("refuses themes that make text unreadable", () => {
    const r = validateThemePack({ ...good, dark: { ...good.dark, ink: "#333333" } });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.join(" ")).toMatch(/ink on canvas/);
    // A button label that vanishes into its button.
    expect(validateThemePack({ ...good, dark: { ...good.dark, onAccent: "#a29aff" } }).ok).toBe(
      false,
    );
    // Semantic positive/negative diff rows must stay legible on cards too.
    const checks = themeContrastChecks(good.dark, "dark");
    expect(checks.some((c) => c.label === "positive diff on card" && c.min >= 4.5)).toBe(true);
    expect(checks.some((c) => c.label === "negative diff on card" && c.min >= 4.5)).toBe(true);
  });

  it("checks text against the backdrop and texture it would sit on", () => {
    const tokens = {
      canvas: "#0c0518",
      card: "#1a0e30",
      ink: "#fbeaff",
      accent: "#ff4fb0",
      onAccent: "#22001a",
    };
    const plain = themeContrastChecks(tokens, "dark");
    const backed = themeContrastChecks(tokens, "dark", {
      backdrop: "synth-sun",
      effects: ["sunset-grid"],
    });
    expect(backed.length).toBeGreaterThan(plain.length);
    expect(backed.some((c) => c.label.includes("backdrop"))).toBe(true);
  });

  it("forces the mode a one-mode theme has", () => {
    expect(themePackMode({ dark: good.dark }, "light")).toBe("dark");
    expect(themePackMode({ dark: good.dark, light: good.dark }, "light")).toBe("light");
  });
});

describe("shipped themes", () => {
  it("ships at least 12 themes", () => {
    expect(shippedFiles.length).toBeGreaterThanOrEqual(12);
  });

  it.each(shippedFiles)("%s passes the validator, the Zod schema and round-trips", (file) => {
    const text = readFileSync(join(THEMES_DIR, file), "utf8");
    const r = parseThemePackJson(text);
    expect(r.ok ? [] : r.errors).toEqual([]);
    if (!r.ok) return;
    expect(`${r.pack.id}.hayzen-theme.json`).toBe(file);
    expect(serializeThemePack(r.pack)).toBe(text);
    expect(ThemePackSchema.safeParse(JSON.parse(text)).success).toBe(true);
  });

  it("the catalog lists exactly the shipped files", () => {
    const catalog = JSON.parse(readFileSync(join(THEMES_DIR, "catalog.json"), "utf8")) as {
      themes: Array<{ id: string; file: string }>;
    };
    expect(catalog.themes.map((t) => t.file).sort()).toEqual([...shippedFiles].sort());
    for (const t of catalog.themes) expect(t.file).toBe(`${t.id}.hayzen-theme.json`);
  });
});

describe("Zod schema agrees with the plain validator on hostile input", () => {
  it.each([
    ["url() colour", { ...good, dark: { ...good.dark, accent: "url(x)" } }],
    ["expression colour", { ...good, dark: { ...good.dark, ink: "expression(alert(1))" } }],
    ["</style> name", { ...good, name: "</style>" }],
    ["unknown effect", { ...good, effects: ["keylogger"] }],
    ["oversize name", { ...good, name: "x".repeat(41) }],
    ["unknown backdrop", { ...good, backdrop: "http://x/y.png" }],
    ["no palette", { ...good, dark: undefined }],
  ])("both reject %s", (_label, input) => {
    expect(validateThemePack(input).ok).toBe(false);
    expect(ThemePackSchema.safeParse(input).success).toBe(false);
  });
});
