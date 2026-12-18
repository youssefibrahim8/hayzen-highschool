import type { ThemePack } from "@hayzen/contracts";
import { THEME_BACKDROP_WORST, themePackMode, type ThemeMode } from "@hayzen/core";
import { AlertCircle, Check, Download, FileUp } from "lucide-react";
import { useRef, useState, type CSSProperties } from "react";
import linen from "~/assets/theme-backdrops/linen.webp";
import nebula from "~/assets/theme-backdrops/nebula.webp";
import risoPaper from "~/assets/theme-backdrops/riso-paper.webp";
import synthSun from "~/assets/theme-backdrops/synth-sun.webp";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { cx } from "~/lib/format";
import type { GalleryEntry } from "~/lib/themePacks";
import { toast } from "~/lib/toast";
import { useThemeGallery } from "~/lib/useThemeGallery";
import { errorMessage } from "~/rpc/client";

/** Bundled backdrop images, by the id a theme names (never a path from the file). */
const BACKDROP_URL = { linen, nebula, "riso-paper": risoPaper, "synth-sun": synthSun } as const;

const RADIUS_PX = { none: 0, small: 3, default: 6, large: 10, pill: 12 } as const;

/**
 * A live miniature of a theme: its canvas, a sidebar, a card with a heading in the display font,
 * a muted line and a button. Every value comes from a validated pack (colours in a checked syntax,
 * fonts and shapes from whitelists), so they can go straight into inline styles.
 */
export function ThemePackPreview({
  pack,
  preferred,
}: {
  readonly pack: ThemePack;
  readonly preferred: ThemeMode;
}) {
  const mode = themePackMode(pack, preferred);
  const t = pack[mode]!;
  const glow = t.glow ?? t.accent;
  const line = t.line ?? `color-mix(in oklab, ${t.ink} 14%, ${t.canvas})`;
  const muted =
    t.muted ?? `color-mix(in oklab, ${t.ink} ${mode === "dark" ? 64 : 62}%, ${t.canvas})`;
  const radius = RADIUS_PX[pack.radius ?? "default"];
  const cardShadow =
    pack.shadow === "hard" || pack.effects?.includes("sticker-shadow")
      ? `3px 3px 0 ${t.ink}`
      : pack.shadow === "glow"
        ? `0 0 14px -3px ${glow}`
        : pack.shadow === "soft"
          ? `0 6px 14px -8px color-mix(in srgb, ${t.ink} 40%, transparent)`
          : pack.shadow === "bevel"
            ? `inset 1px 1px 0 #fff, inset -1px -1px 0 color-mix(in srgb, ${t.ink} 45%, ${t.card})`
            : "none";
  const cardBorder =
    pack.border === "thick"
      ? `2px solid ${t.line ?? t.ink}`
      : pack.border === "dashed"
        ? `1px dashed ${line}`
        : pack.border === "double"
          ? `3px double ${line}`
          : `1px solid ${line}`;
  const backdrop = pack.backdrop;
  const keep = backdrop ? Math.round((1 - THEME_BACKDROP_WORST[backdrop].strength) * 100) : 0;
  const canvasStyle: CSSProperties = {
    backgroundColor: t.canvas,
    color: t.ink,
    fontFamily: `var(--hz-stack-${pack.font?.body ?? "system"})`,
    ...(backdrop
      ? {
          backgroundImage: `linear-gradient(color-mix(in srgb, ${t.canvas} ${keep}%, transparent), color-mix(in srgb, ${t.canvas} ${keep}%, transparent)), url("${BACKDROP_URL[backdrop]}")`,
          backgroundSize: "auto, cover",
          backgroundBlendMode: `normal, ${THEME_BACKDROP_WORST[backdrop].blend}`,
        }
      : {}),
  };
  return (
    <div aria-hidden className="flex h-24 gap-2 p-2.5" style={canvasStyle}>
      <span
        className="flex w-7 flex-col gap-1 p-1"
        style={{
          borderRadius: Math.min(radius, 6),
          background: `color-mix(in oklab, ${t.ink} 5%, transparent)`,
        }}
      >
        <span className="h-1 rounded-full" style={{ background: t.accent }} />
        <span className="h-1 rounded-full" style={{ background: muted, opacity: 0.5 }} />
        <span className="h-1 rounded-full" style={{ background: muted, opacity: 0.5 }} />
      </span>
      <span
        className="flex min-w-0 flex-1 flex-col justify-between p-2"
        style={{
          background: t.card,
          border: cardBorder,
          borderRadius: radius,
          boxShadow: cardShadow,
        }}
      >
        <span
          className="truncate text-[0.8rem] font-semibold leading-none"
          style={{
            fontFamily: `var(--hz-stack-${pack.font?.display ?? pack.font?.body ?? "system"})`,
            textShadow: pack.effects?.some((e) => e === "crt-glow" || e === "neon-glow")
              ? `0 0 6px ${glow}`
              : undefined,
          }}
        >
          Assignment 3
        </span>
        <span className="truncate text-[0.62rem] leading-none" style={{ color: muted }}>
          Due Fri 11:59 PM
        </span>
        <span
          className="self-end px-1.5 py-0.5 text-[0.58rem] font-semibold leading-none"
          style={{
            background: t.accent,
            color: t.onAccent ?? "#fff",
            borderRadius: Math.min(radius, 999),
          }}
        >
          Open
        </span>
      </span>
    </div>
  );
}

function GalleryCard({
  entry,
  preferred,
  busy,
  onUse,
  onRemove,
}: {
  readonly entry: GalleryEntry;
  readonly preferred: ThemeMode;
  readonly busy: boolean;
  readonly onUse: () => void;
  readonly onRemove: () => void;
}) {
  const { pack, installed, active, imported } = entry;
  return (
    <li
      className={cx(
        "flex flex-col overflow-hidden rounded-xl border bg-card/50",
        active ? "border-primary ring-1 ring-primary" : "border-border/60",
      )}
    >
      <ThemePackPreview pack={pack} preferred={preferred} />
      <div className="flex flex-1 flex-col gap-1 border-t border-border/50 px-3 py-2">
        <div className="flex items-center gap-1.5">
          <span className="truncate text-xs font-medium text-foreground">{pack.name}</span>
          {imported && (
            <Badge variant="outline" size="sm">
              From a file
            </Badge>
          )}
          {active && (
            <Check aria-label="In use" className="ml-auto size-3.5 flex-none text-primary" />
          )}
        </div>
        {pack.description && (
          <p className="line-clamp-2 text-[0.7rem] leading-snug text-muted-foreground">
            {pack.description}
          </p>
        )}
        <div className="mt-auto flex items-center gap-1.5 pt-1.5">
          {!active && (
            <Button
              size="xs"
              variant={installed ? "outline" : "default"}
              disabled={busy}
              onClick={onUse}
              aria-label={`${installed ? "Use" : "Install"} ${pack.name}`}
            >
              {installed ? "Use" : "Install"}
            </Button>
          )}
          {installed && (
            <Button
              size="xs"
              variant="ghost-muted"
              disabled={busy}
              onClick={onRemove}
              aria-label={`Remove ${pack.name}`}
            >
              Remove
            </Button>
          )}
          {pack.author && pack.author !== "Hayzen" && (
            <span className="ml-auto truncate text-[0.65rem] text-muted-foreground">
              by {pack.author}
            </span>
          )}
        </div>
      </div>
    </li>
  );
}

/**
 * Settings → Appearance → Themes: the bundled gallery (offline), themes imported from
 * `.hayzen-theme.json` files, and export of the one in use. Files can also be dropped anywhere
 * on the window (DropOverlay routes them here).
 */
export function ThemeGallery({
  preferred,
  onError,
}: {
  readonly preferred: ThemeMode;
  readonly onError: (m: string | null) => void;
}) {
  const { settings, entries, active, pickTheme, removeTheme, importThemeFiles, exportActive } =
    useThemeGallery();
  const [busy, setBusy] = useState(false);
  const [importErrors, setImportErrors] = useState<ReadonlyArray<string>>([]);
  const fileInput = useRef<HTMLInputElement>(null);

  const run = (fn: () => Promise<unknown>) => {
    onError(null);
    setBusy(true);
    fn()
      .catch((e) => onError(errorMessage(e)))
      .finally(() => setBusy(false));
  };

  const importFiles = (files: ReadonlyArray<File>) =>
    run(async () => {
      const res = await importThemeFiles(files);
      setImportErrors(res.errors);
      const last = res.installed.at(-1);
      if (last)
        toast({
          message:
            res.installed.length === 1
              ? `Installed ${last.name}`
              : `Installed ${res.installed.length} themes`,
        });
    });

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-end justify-between gap-2 px-1 pt-2">
        <div>
          <h3 className="text-sm font-medium text-foreground">Themes</h3>
          <p className="text-xs text-muted-foreground">
            Bigger looks drawn over the palette. Every theme keeps text readable; calm mode turns
            their effects off.
          </p>
        </div>
        <div className="flex gap-1.5">
          <Button
            size="xs"
            variant="outline"
            disabled={!settings || busy}
            onClick={() => fileInput.current?.click()}
          >
            <FileUp />
            Import theme file…
          </Button>
          {active && (
            <Button size="xs" variant="outline" onClick={exportActive}>
              <Download />
              Export
            </Button>
          )}
        </div>
        <input
          ref={fileInput}
          type="file"
          accept=".json,application/json"
          multiple
          hidden
          onChange={(e) => {
            const files = Array.from(e.currentTarget.files ?? []);
            e.currentTarget.value = "";
            if (files.length > 0) importFiles(files);
          }}
        />
      </div>

      {importErrors.length > 0 && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/4 px-3 py-2 text-xs text-destructive-foreground"
        >
          <AlertCircle className="mt-0.5 size-3.5 flex-none" />
          <ul className="min-w-0 space-y-0.5">
            {importErrors.map((e) => (
              <li key={e} className="break-words">
                {e}
              </li>
            ))}
          </ul>
        </div>
      )}

      <ul
        aria-label="Theme gallery"
        className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3"
      >
        {entries.map((entry) => (
          <GalleryCard
            key={entry.pack.id}
            entry={entry}
            preferred={preferred}
            busy={busy || !settings}
            onUse={() => run(() => pickTheme(entry.pack))}
            onRemove={() => run(() => removeTheme(entry.pack.id))}
          />
        ))}
      </ul>
      <p className="px-1 text-[0.7rem] text-muted-foreground">
        Drop a <span className="font-mono">.hayzen-theme.json</span> file anywhere on this window to
        install it. More themes, and how to make your own, at hayzen.ca/#themes.
      </p>
    </div>
  );
}
