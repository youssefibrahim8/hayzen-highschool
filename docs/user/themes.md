# Make your own theme

A Hayzen theme is one small JSON file ending in `.hayzen-theme.json`. It holds colours and a few named choices, nothing else: no CSS, no scripts, no links to images or fonts. That's what makes it safe to share and safe to install from anyone.

The quickest start is to copy one of the shipped themes from [`apps/site/public/themes/`](../../apps/site/public/themes/) (or export the theme you're using from Settings → Appearance → Themes → **Export**) and change it.

## A complete example

```json
{
  "hayzenTheme": 1,
  "id": "midnight-matcha",
  "name": "Midnight Matcha",
  "description": "Dark green tea, a soft glow and rounded type.",
  "author": "your-name",
  "version": "1.0.0",
  "tags": ["green", "calm"],
  "dark": {
    "canvas": "#0e1410",
    "card": "#151d17",
    "ink": "#e6efe4",
    "accent": "oklch(0.72 0.12 150)",
    "onAccent": "#0b130d",
    "glow": "#9be3a6"
  },
  "light": {
    "canvas": "#fafbf7",
    "card": "#ffffff",
    "ink": "#1d2a1f",
    "accent": "oklch(0.5 0.11 150)",
    "glow": "#cfe6d2"
  },
  "font": { "body": "rounded", "display": "serif" },
  "radius": "large",
  "shadow": "soft",
  "effects": ["dot-grid", "film-grain"]
}
```

## Fields

| Field                   | Required     | What it holds                                                                                                                                                                                                                                  |
| ----------------------- | ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `hayzenTheme`           | yes          | Always `1` (the file format version).                                                                                                                                                                                                          |
| `id`                    | yes          | Lowercase letters, digits and single dashes, up to 40 characters. Installing a file with the same id replaces the old one.                                                                                                                     |
| `name`                  | yes          | Up to 40 characters of plain text (no `<` or `>`).                                                                                                                                                                                             |
| `description`, `author` | no           | Plain text, up to 160 and 40 characters.                                                                                                                                                                                                       |
| `version`               | no           | Like `1.0.0`.                                                                                                                                                                                                                                  |
| `tags`                  | no           | Up to 6 short words.                                                                                                                                                                                                                           |
| `light`, `dark`         | at least one | The colours for that appearance (below). A theme with only one of them always paints in that appearance.                                                                                                                                       |
| `font`                  | no           | `body`: `system`, `inter`, `mono`, `serif`, `rounded`, `slab`, `retro-ui`. `display` (page and section titles) can also be `condensed`, `typewriter`, `handwritten`, `comic`. These are fonts already on your computer; nothing is downloaded. |
| `radius`                | no           | `none`, `small`, `default`, `large`, `pill`.                                                                                                                                                                                                   |
| `border`                | no           | `default`, `thick`, `dashed`, `double`, `pixel` (card outlines).                                                                                                                                                                               |
| `shadow`                | no           | `default`, `none`, `soft`, `hard`, `glow`, `bevel`.                                                                                                                                                                                            |
| `effects`               | no           | Up to 6 of the effects below.                                                                                                                                                                                                                  |
| `backdrop`              | no           | One of the images bundled with Hayzen: `riso-paper`, `linen`, `synth-sun`, `nebula`.                                                                                                                                                           |

### Colours

`canvas`, `card`, `ink` and `accent` are required; every other surface (borders, hovers, the sidebar, muted text) is worked out from them. Optional: `accentInk` (accent-coloured text, if the accent itself is too light or dark to read), `onAccent` (text on accent buttons, white by default), `muted` (secondary text), `line` (borders), `glow` (the colour effects draw in; defaults to the accent).

Colours may be written as `#rgb`, `#rrggbb`, `rgb(…)`, `hsl(…)` or `oklch(…)`, without transparency. Colour names, `var()`, `url()` and anything else are refused.

### Effects

| Effect                                                                                          | What it does                                                                                                            |
| ----------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `scanlines`, `vignette`, `crt-flicker`                                                          | A faint CRT overlay: lines, darker corners, a slow flicker of the overlay (never of your text).                         |
| `crt-glow`, `neon-glow`, `riso-misregister`, `marquee-title`                                    | Glow or an offset ink shadow on page and section titles; a ticker stripe under page titles. Body text is never touched. |
| `ruled-paper`, `blueprint-grid`, `dot-grid`, `halftone`, `lcd-grid`, `film-grain`               | A texture behind the page, in the glow colour.                                                                          |
| `starfield`, `neon-rain`, `sunset-grid`, `ascii-field`                                          | A slowly moving scene behind the page.                                                                                  |
| `glass-blur`, `aero-gloss`, `chrome-bevel`, `pixel-borders`, `sticker-shadow`, `wobbly-borders` | Card and button styling.                                                                                                |
| `cursor-trail`, `confetti`                                                                      | A short trail behind the mouse; a burst of confetti when you tick something off.                                        |

Effects never sit under cards, and all textures together stay at 8% strength. Anything that moves stops when your computer asks for reduced motion. Calm mode and More contrast turn every texture, overlay and animation off and keep the colours.

## Readability is checked, not hoped for

Hayzen measures a theme before installing it and refuses it, with the reason, when any of these fall below WCAG AA:

- `ink`, muted text and accent text on the canvas and on cards: 4.5:1
- button text on the accent: 4.5:1
- the focus ring (the accent) on the canvas: 3:1
- the course colours and the "overdue" and "due soon" labels, which never change with a theme, on their tinted chips: 3.9:1 (what Hayzen's own palettes reach)

When a theme has a backdrop or a texture, the canvas is measured at the darkest (or brightest) point they can make it. If import says something like `dark: muted text on canvas is 3.80:1, needs 4.5:1`, move that colour further from the canvas, or set `muted` yourself.

To check a file before sharing it, import it: Settings → Appearance → Themes → **Import theme file…**, or drop it on the window. Nothing is installed unless every check passes.

## Submitting a theme to the gallery

1. Fork [the repository](https://github.com/omaribrahim6/hayzen) and add your file as `apps/site/public/themes/<id>.hayzen-theme.json`, where `<id>` matches the file's `id`.
2. Add an entry for it to `apps/site/public/themes/catalog.json` (id, file, name, description, tags, modes).
3. Run `pnpm --filter @hayzen/core test`. The tests check every shipped theme against the same rules the app uses, and that the catalog matches the folder.
4. Open a pull request with a screenshot of Today and Settings in your theme. Themes need a clear idea and have to stay comfortable to read for a whole study session.

New effects, fonts or backdrops are code changes (they live in `packages/contracts/src/theme-pack.ts`, `apps/web/src/styles/theme-packs.css` and `apps/web/src/lib/themeEffects.ts`), not something a theme file can add.
