import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { contrastRatio, mixOklab, overSurface, parseThemeColor } from "@hayzen/core";
import { describe, expect, it } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(HERE, rel), "utf8");

function readCssBlock(css: string, selector: string): Record<string, string> {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`).exec(css);
  if (!match) throw new Error(`Missing CSS block for ${selector}`);
  const vars: Record<string, string> = {};
  for (const line of match[1]!.split(";")) {
    const m = /(--[a-z0-9-]+)\s*:\s*([^;]+)/i.exec(line.trim());
    if (m) vars[m[1]!] = m[2]!.trim();
  }
  return vars;
}

describe("stock palette and chrome contrast", () => {
  const themesCss = read("themes.css");
  const t3codeCss = read("t3code.css");
  const themeCss = read("theme.css");
  const sidebarTsx = read("../components/Sidebar.tsx");

  const NAMED = ["paper", "grove", "ocean", "ember", "iris", "rose"] as const;

  it.each(NAMED)("dark %s primary button meets WCAG AA 4.5:1", (name) => {
    const vars = readCssBlock(themesCss, `html.dark[data-palette="${name}"]`);
    const accent = parseThemeColor(vars["--t-accent"]!)!;
    const onAccent = parseThemeColor(vars["--t-on-accent"] ?? "#ffffff")!;
    expect(contrastRatio(onAccent, accent)).toBeGreaterThanOrEqual(4.5);
  });

  it("light stock palettes keep muted text >= 4.5:1 on canvas, sidebar, segmented controls and DemoBanner", () => {
    const lightMixMatch =
      /html\[data-palette\]:not\(\[data-palette="hayzen"\]\)[\s\S]*?--muted-foreground:\s*var\(--t-muted,\s*color-mix\(in oklab,\s*var\(--t-ink\)\s*(\d+)%,\s*var\(--t-canvas\)\)\)/m.exec(
        themesCss,
      );
    expect(lightMixMatch).not.toBeNull();
    const lightMix = Number(lightMixMatch![1]) / 100;

    for (const name of NAMED) {
      const vars = readCssBlock(themesCss, `html[data-palette="${name}"]`);
      const canvas = parseThemeColor(vars["--t-canvas"]!)!;
      const ink = parseThemeColor(vars["--t-ink"]!)!;
      const accent = parseThemeColor(vars["--t-accent"]!)!;
      const muted = mixOklab(ink, canvas, lightMix);
      const sidebar = mixOklab(ink, canvas, 0.03);
      const segBg = overSurface(mixOklab(ink, canvas, 0.2), 0.4, canvas);
      const bannerBg = overSurface(accent, 0.08, canvas);
      expect(contrastRatio(muted, canvas), `${name} muted/canvas`).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(muted, sidebar), `${name} muted/sidebar`).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(muted, segBg), `${name} muted/segmented`).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(muted, bannerBg), `${name} muted/banner`).toBeGreaterThanOrEqual(4.5);
    }

    // Classic light muted-foreground must not fall back to zinc-500 (fails on segmented controls).
    expect(t3codeCss).not.toMatch(/--muted-foreground:\s*var\(--color-zinc-500\)/);
  });

  it("never dilutes muted text tokens with alpha transparency in theme.css or Sidebar.tsx", () => {
    expect(themeCss).not.toMatch(/--fg-subtle:\s*color-mix\([^;]*transparent/);
    expect(sidebarTsx).not.toMatch(/text-sidebar-muted-foreground\/\d+/);
  });

  it("uses AA-readable success-foreground and defines success-surface for Inbox diff rows", () => {
    const changeCardTsx = read("../components/ChangeCard.tsx");
    expect(changeCardTsx).toContain("text-success-foreground");
    expect(changeCardTsx).not.toMatch(/bg-success-surface[^\n"]*text-success(?=["\s])/);
    expect(t3codeCss).toContain("--color-success-surface: var(--success-surface)");
    expect(t3codeCss).toContain("--success-surface:");
  });
});
