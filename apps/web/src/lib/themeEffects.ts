/**
 * The three theme-pack effects that need a few lines of script: the ASCII field, the cursor trail
 * and confetti. Everything else is CSS (styles/theme-packs.css).
 *
 * They react to <html data-fx> (written by applyThemePack from a validated pack), never to theme
 * data directly, draw only into Hayzen's own decorative layers (aria-hidden, pointer-events: none),
 * and stay off under prefers-reduced-motion, calm mode and "More" contrast.
 */

const LAYER_ID = "hz-theme-layer";
const OVERLAY_ID = "hz-theme-overlay";

/** Creates the decorative layers once, outside React, so bootTheme can paint before mount. */
export function ensureThemeLayers(doc: Document = document): void {
  if (!doc.body || doc.getElementById(LAYER_ID)) return;
  const layer = doc.createElement("div");
  layer.id = LAYER_ID;
  layer.setAttribute("aria-hidden", "true");
  const grain = doc.createElement("div");
  grain.className = "hz-grain";
  layer.append(grain);
  const overlay = doc.createElement("div");
  overlay.id = OVERLAY_ID;
  overlay.setAttribute("aria-hidden", "true");
  doc.body.prepend(layer);
  doc.body.append(overlay);
}

function effectsOn(root: HTMLElement): Set<string> {
  if (!root.dataset.themePack || root.dataset.calm === "true" || root.dataset.contrast === "more")
    return new Set();
  return new Set((root.dataset.fx ?? "").split(" ").filter(Boolean));
}

const reducedMotion = () =>
  window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

// ── ASCII field: hex glyphs flickering behind the app, like hayzen.ca at night ──
const GLYPHS = "0123456789abcdef";
const CELL = 16;

function startAsciiField(layer: HTMLElement, root: HTMLElement): () => void {
  const canvas = document.createElement("canvas");
  layer.append(canvas);
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    canvas.remove();
    return () => undefined;
  }
  let cols = 0;
  let rows = 0;
  let color = "";
  let alpha = 0.08;
  const glyph = () => GLYPHS[Math.floor(Math.random() * GLYPHS.length)]!;
  const drawCell = (c: number, r: number) => {
    ctx.clearRect(c * CELL, r * CELL, CELL, CELL);
    ctx.fillText(glyph(), c * CELL + CELL / 2, r * CELL + CELL / 2);
  };
  let lastStyleSig = "";
  const drawAll = (force = false) => {
    const css = getComputedStyle(root);
    const nextColor =
      css.getPropertyValue("--hz-glow").trim() ||
      css.getPropertyValue("--t-accent").trim() ||
      "#888";
    const nextAlpha = (Number.parseFloat(css.getPropertyValue("--hz-tex-alpha")) || 8) / 100;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = window.innerWidth;
    const h = window.innerHeight;
    const sig = `${nextColor}|${nextAlpha}|${w}|${h}|${dpr}`;
    if (!force && sig === lastStyleSig) return;
    lastStyleSig = sig;
    canvas.width = Math.ceil(w * dpr);
    canvas.height = Math.ceil(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    color = nextColor;
    alpha = nextAlpha;
    ctx.font = `${CELL - 4}px ui-monospace, Consolas, monospace`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = color;
    ctx.globalAlpha = alpha;
    cols = Math.ceil(w / CELL);
    rows = Math.ceil(h / CELL);
    for (let r = 0; r < rows; r++)
      for (let c = 0; c < cols; c++) if (Math.random() < 0.55) drawCell(c, r);
  };
  drawAll(true);
  // A few cells change every tick; nothing moves when motion is reduced or the window is hidden.
  const timer = window.setInterval(() => {
    if (document.hidden || reducedMotion()) return;
    const n = Math.ceil(cols * rows * 0.01);
    for (let i = 0; i < n; i++) {
      const c = Math.floor(Math.random() * cols);
      const r = Math.floor(Math.random() * rows);
      if (Math.random() < 0.3) ctx.clearRect(c * CELL, r * CELL, CELL, CELL);
      else drawCell(c, r);
    }
  }, 140);
  let resizeTimer = 0;
  const onResize = () => {
    window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(() => drawAll(true), 150);
  };
  window.addEventListener("resize", onResize);
  // Colours change with light/dark and the pack itself; skip redraws when only cursor/unrelated inline styles change.
  const obs = new MutationObserver(() => drawAll(false));
  obs.observe(root, { attributes: true, attributeFilter: ["class", "style"] });
  return () => {
    window.clearInterval(timer);
    window.clearTimeout(resizeTimer);
    window.removeEventListener("resize", onResize);
    obs.disconnect();
    canvas.remove();
  };
}

// ── Cursor trail ──
function startCursorTrail(overlay: HTMLElement): () => void {
  let last = 0;
  const onMove = (e: PointerEvent) => {
    if (e.pointerType !== "mouse" || reducedMotion()) return;
    const now = performance.now();
    if (now - last < 32 || overlay.childElementCount > 40) return;
    last = now;
    const dot = document.createElement("span");
    dot.className = "hz-fx-dot";
    dot.style.left = `${e.clientX}px`;
    dot.style.top = `${e.clientY}px`;
    dot.addEventListener("animationend", () => dot.remove(), { once: true });
    overlay.append(dot);
  };
  window.addEventListener("pointermove", onMove, { passive: true });
  return () => {
    window.removeEventListener("pointermove", onMove);
    overlay.querySelectorAll(".hz-fx-dot").forEach((n) => n.remove());
  };
}

// ── Confetti when something gets ticked off ──
const CONFETTI_COLORS = [
  "var(--t-accent)",
  "var(--hz-glow)",
  "var(--moss)",
  "var(--plum)",
  "var(--denim)",
  "var(--ochre)",
  "var(--rose)",
];

function isNowChecked(el: Element): boolean {
  if (el instanceof HTMLInputElement) return el.checked;
  return el.getAttribute("aria-checked") === "true" || el.hasAttribute("data-checked");
}

function startConfetti(overlay: HTMLElement): () => void {
  const onClick = (e: MouseEvent) => {
    const box = (e.target as Element | null)?.closest?.(
      '[data-slot="checkbox"], [role="checkbox"], input[type="checkbox"]',
    );
    if (!box || reducedMotion()) return;
    const x = e.clientX;
    const y = e.clientY;
    // Read the state after React has re-rendered the box.
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        if (!box.isConnected || !isNowChecked(box)) return;
        for (let i = 0; i < 14; i++) {
          const bit = document.createElement("span");
          bit.className = "hz-fx-confetti";
          const angle = (Math.PI * 2 * i) / 14 + Math.random() * 0.4;
          const dist = 40 + Math.random() * 50;
          bit.style.left = `${x}px`;
          bit.style.top = `${y}px`;
          bit.style.background = CONFETTI_COLORS[i % CONFETTI_COLORS.length]!;
          bit.style.setProperty("--dx", `${Math.cos(angle) * dist}px`);
          bit.style.setProperty("--dy", `${Math.sin(angle) * dist + 30}px`);
          bit.style.setProperty("--rot", `${Math.round(Math.random() * 540 - 270)}deg`);
          bit.addEventListener("animationend", () => bit.remove(), { once: true });
          overlay.append(bit);
        }
      }),
    );
  };
  document.addEventListener("click", onClick, true);
  return () => {
    document.removeEventListener("click", onClick, true);
    overlay.querySelectorAll(".hz-fx-confetti").forEach((n) => n.remove());
  };
}

const SCRIPTED = {
  "ascii-field": (layer: HTMLElement, _overlay: HTMLElement, root: HTMLElement) =>
    startAsciiField(layer, root),
  "cursor-trail": (_layer: HTMLElement, overlay: HTMLElement) => startCursorTrail(overlay),
  confetti: (_layer: HTMLElement, overlay: HTMLElement) => startConfetti(overlay),
} as const;

let started = false;

/** Starts and stops the scripted effects as <html> attributes change. Call once at boot. */
export function startThemeEffects(): void {
  if (started || typeof document === "undefined") return;
  started = true;
  ensureThemeLayers();
  const root = document.documentElement;
  const running = new Map<string, () => void>();
  const sync = () => {
    const layer = document.getElementById(LAYER_ID);
    const overlay = document.getElementById(OVERLAY_ID);
    if (!layer || !overlay) return;
    const want = effectsOn(root);
    for (const [name, stop] of running) {
      if (!want.has(name)) {
        stop();
        running.delete(name);
      }
    }
    for (const name of Object.keys(SCRIPTED) as Array<keyof typeof SCRIPTED>) {
      if (want.has(name) && !running.has(name))
        running.set(name, SCRIPTED[name](layer, overlay, root));
    }
  };
  new MutationObserver(sync).observe(root, {
    attributes: true,
    attributeFilter: ["data-fx", "data-calm", "data-contrast", "data-theme-pack"],
  });
  sync();
}
