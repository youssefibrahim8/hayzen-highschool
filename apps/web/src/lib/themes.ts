import type { ThemeId } from "@hayzen/contracts";

export interface ThemeSwatch {
  readonly canvas: string;
  readonly card: string;
  readonly ink: string;
  readonly accent: string;
}

export interface ThemePreset {
  readonly id: ThemeId;
  readonly label: string;
  readonly light: ThemeSwatch;
  readonly dark: ThemeSwatch;
}

/**
 * The palettes in Settings → Appearance and the command palette. The colours here only draw the
 * preview cards; the real palettes live in styles/themes.css (keep the two in step).
 */
export const THEME_PRESETS: ReadonlyArray<ThemePreset> = [
  {
    id: "hayzen",
    label: "Hayzen",
    light: { canvas: "#ffffff", card: "#f6f6f6", ink: "#111111", accent: "#111111" },
    dark: { canvas: "#000000", card: "#0c0c0c", ink: "#f2f2f2", accent: "#e5e5e5" },
  },
  {
    id: "classic",
    label: "Classic",
    light: { canvas: "#fcfcfc", card: "#ffffff", ink: "#18181b", accent: "oklch(0.488 0.217 264)" },
    dark: { canvas: "#000000", card: "#0f0f10", ink: "#f5f5f5", accent: "oklch(0.571 0.21 264)" },
  },
  {
    id: "paper",
    label: "Paper",
    light: { canvas: "#f6f2e9", card: "#fffdf8", ink: "#26221c", accent: "#4537b3" },
    dark: {
      canvas: "oklch(0.2 0.008 75)",
      card: "oklch(0.235 0.009 75)",
      ink: "#ece6d8",
      accent: "oklch(0.6 0.15 285)",
    },
  },
  {
    id: "grove",
    label: "Grove",
    light: {
      canvas: "oklch(0.982 0.008 160)",
      card: "oklch(0.995 0.004 160)",
      ink: "oklch(0.25 0.025 165)",
      accent: "oklch(0.52 0.12 158)",
    },
    dark: {
      canvas: "oklch(0.165 0.014 165)",
      card: "oklch(0.205 0.016 165)",
      ink: "oklch(0.94 0.015 160)",
      accent: "oklch(0.6 0.13 158)",
    },
  },
  {
    id: "ocean",
    label: "Ocean",
    light: {
      canvas: "oklch(0.982 0.008 230)",
      card: "oklch(0.995 0.004 230)",
      ink: "oklch(0.25 0.03 245)",
      accent: "oklch(0.53 0.14 240)",
    },
    dark: {
      canvas: "oklch(0.165 0.02 245)",
      card: "oklch(0.205 0.024 245)",
      ink: "oklch(0.94 0.015 230)",
      accent: "oklch(0.6 0.14 238)",
    },
  },
  {
    id: "ember",
    label: "Ember",
    light: {
      canvas: "oklch(0.982 0.01 65)",
      card: "oklch(0.995 0.005 65)",
      ink: "oklch(0.26 0.03 45)",
      accent: "oklch(0.56 0.16 38)",
    },
    dark: {
      canvas: "oklch(0.17 0.012 45)",
      card: "oklch(0.21 0.015 45)",
      ink: "oklch(0.94 0.018 65)",
      accent: "oklch(0.63 0.16 42)",
    },
  },
  {
    id: "iris",
    label: "Iris",
    light: {
      canvas: "oklch(0.982 0.009 300)",
      card: "oklch(0.995 0.005 300)",
      ink: "oklch(0.25 0.035 295)",
      accent: "oklch(0.52 0.2 295)",
    },
    dark: {
      canvas: "oklch(0.165 0.022 295)",
      card: "oklch(0.205 0.028 295)",
      ink: "oklch(0.94 0.018 300)",
      accent: "oklch(0.6 0.19 295)",
    },
  },
  {
    id: "rose",
    label: "Rosé",
    light: {
      canvas: "oklch(0.982 0.01 350)",
      card: "oklch(0.995 0.005 350)",
      ink: "oklch(0.26 0.035 350)",
      accent: "oklch(0.55 0.19 352)",
    },
    dark: {
      canvas: "oklch(0.165 0.018 350)",
      card: "oklch(0.205 0.024 350)",
      ink: "oklch(0.94 0.018 350)",
      accent: "oklch(0.6 0.19 352)",
    },
  },
];

export function themeLabel(id: ThemeId): string {
  return THEME_PRESETS.find((t) => t.id === id)?.label ?? "Hayzen";
}
