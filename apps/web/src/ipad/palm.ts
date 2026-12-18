/**
 * Telling the Apple Pencil from the hand holding it.
 *
 * Safari gives the Pencil its own pointer type ("pen"), so the Pencil itself is never in doubt. The
 * hand is the hard part: it lands before the Pencil, rests between strokes, and slides as you write.
 * The rules, all in one place:
 *  - While the Pencil is on the glass, hovering, or lifted under a second ago, a touch is the hand:
 *    it neither scrolls, zooms, nor writes.
 *  - When the Pencil comes down, a touch that landed just before it was the hand coming to rest:
 *    whatever it scrolled is put back, and a stroke it started is dropped.
 *  - Two touches at once is never a finger writing.
 *  - A contact as wide as a palm is a palm.
 */

/** After the Pencil lifts (or while it hovers), touches still belong to the hand writing with it. */
export const PEN_GRACE_MS = 1000;
/** A touch that landed this soon before the Pencil came down was the hand coming to rest. */
export const PALM_LEAD_MS = 1200;
/** A contact this wide (radius, CSS px) is a palm or the side of a hand, not a fingertip. */
export const PALM_RADIUS = 34;

interface PointerLike {
  readonly type: string;
  readonly pointerType: string;
  readonly pointerId: number;
}

export class PenTracker {
  private lastPen = Number.NEGATIVE_INFINITY;
  private penDown = false;
  private readonly touches = new Set<number>();
  private readonly listeners = new Set<() => void>();

  constructor(readonly now: () => number = () => performance.now()) {}

  /** Feed every pointer event here (the iPad app does it from window, capture phase). */
  handle(e: PointerLike): void {
    const ends = e.type === "pointerup" || e.type === "pointercancel";
    if (e.pointerType === "pen") {
      this.lastPen = this.now();
      const down = e.type === "pointerdown" ? true : ends ? false : this.penDown;
      if (down !== this.penDown) {
        this.penDown = down;
        this.emit();
      }
      return;
    }
    if (e.pointerType !== "touch") return;
    const before = this.touches.size;
    if (e.type === "pointerdown") this.touches.add(e.pointerId);
    else if (ends) this.touches.delete(e.pointerId);
    if (this.touches.size !== before) this.emit();
  }

  /** The Pencil is touching the glass right now. */
  get isDown(): boolean {
    return this.penDown;
  }

  /** Fingers (or palm contacts) on the glass right now. */
  get touchCount(): number {
    return this.touches.size;
  }

  /** An Apple Pencil has been used since the app opened. */
  get seen(): boolean {
    return this.lastPen > Number.NEGATIVE_INFINITY;
  }

  /** The Pencil is down, hovering, or was lifted a moment ago: the hand is resting on the glass. */
  active(): boolean {
    return this.penDown || this.now() - this.lastPen < PEN_GRACE_MS;
  }

  /** Called when the Pencil goes down or up, or the number of touches changes. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    for (const l of this.listeners) l();
  }
}

export const pen = new PenTracker();

let installed = false;
/** Starts watching the Pencil. Capture phase, so it knows before any page or canvas handler runs. */
export function installPenTracker(): void {
  if (installed || typeof window === "undefined") return;
  installed = true;
  const feed = (e: PointerEvent) => pen.handle(e);
  for (const type of ["pointerdown", "pointermove", "pointerup", "pointercancel"]) {
    window.addEventListener(type, feed as EventListener, { capture: true, passive: true });
  }
}

/** Pointer events report a contact's diameter, touch events its radius. Unknown sizes aren't palms. */
export function isPalmContact(c: {
  readonly width?: number;
  readonly height?: number;
  readonly radiusX?: number;
  readonly radiusY?: number;
}): boolean {
  const radius = Math.max((c.width ?? 0) / 2, (c.height ?? 0) / 2, c.radiusX ?? 0, c.radiusY ?? 0);
  return radius >= PALM_RADIUS;
}

export interface TouchStart {
  readonly at: number;
  readonly top: number;
  readonly left: number;
}

/**
 * Where the page was before the hand started moving it, given the touches still on the glass when
 * the Pencil came down at `penAt`. Null when no touch landed recently enough to be that hand.
 */
export function scrollBeforePalm(
  onGlass: Iterable<TouchStart>,
  penAt: number,
): { top: number; left: number } | null {
  let first: TouchStart | null = null;
  for (const t of onGlass) {
    if (penAt - t.at > PALM_LEAD_MS) continue;
    if (!first || t.at < first.at) first = t;
  }
  return first ? { top: first.top, left: first.left } : null;
}
