import { describe, expect, it } from "vitest";
import { isPalmContact, PALM_LEAD_MS, PEN_GRACE_MS, PenTracker, scrollBeforePalm } from "./palm";

function tracker() {
  let now = 10_000;
  const t = new PenTracker(() => now);
  return { t, advance: (ms: number) => void (now += ms) };
}
const ev = (type: string, pointerType: string, pointerId = 1) => ({ type, pointerType, pointerId });

describe("PenTracker", () => {
  it("treats touches as the hand while the Pencil is down and for a moment after it lifts", () => {
    const { t, advance } = tracker();
    expect(t.active()).toBe(false);
    t.handle(ev("pointerdown", "pen"));
    expect(t.isDown).toBe(true);
    expect(t.active()).toBe(true);
    advance(5000);
    expect(t.active()).toBe(true); // a long stroke is still the Pencil
    t.handle(ev("pointerup", "pen"));
    advance(PEN_GRACE_MS - 1);
    expect(t.active()).toBe(true);
    advance(2);
    expect(t.active()).toBe(false);
  });

  it("counts a hovering Pencil as in use, so the hand is rejected before the tip lands", () => {
    const { t } = tracker();
    t.handle(ev("pointermove", "pen"));
    expect(t.isDown).toBe(false);
    expect(t.active()).toBe(true);
    expect(t.seen).toBe(true);
  });

  it("tracks how many touches are on the glass and tells listeners when the Pencil lands", () => {
    const { t } = tracker();
    const heard: string[] = [];
    t.subscribe(() => heard.push(`${t.isDown ? "pen" : "up"}:${t.touchCount}`));
    t.handle(ev("pointerdown", "touch", 7));
    t.handle(ev("pointerdown", "touch", 8));
    t.handle(ev("pointermove", "touch", 8));
    t.handle(ev("pointerdown", "pen"));
    t.handle(ev("pointermove", "pen"));
    t.handle(ev("pointercancel", "touch", 7));
    t.handle(ev("pointerup", "pen"));
    expect(heard).toEqual(["up:1", "up:2", "pen:2", "pen:1", "up:1"]);
  });

  it("ignores the mouse", () => {
    const { t } = tracker();
    t.handle(ev("pointerdown", "mouse"));
    expect(t.active()).toBe(false);
    expect(t.touchCount).toBe(0);
  });
});

describe("isPalmContact", () => {
  it("knows a palm from a fingertip by contact size, and never calls an unknown size a palm", () => {
    expect(isPalmContact({ radiusX: 12, radiusY: 14 })).toBe(false);
    expect(isPalmContact({ radiusX: 48, radiusY: 30 })).toBe(true);
    expect(isPalmContact({ width: 90, height: 60 })).toBe(true); // pointer events give diameters
    expect(isPalmContact({ width: 24, height: 24 })).toBe(false);
    expect(isPalmContact({})).toBe(false);
  });
});

describe("scrollBeforePalm", () => {
  it("puts the page back to before the hand that landed just ahead of the Pencil started moving it", () => {
    const penAt = 5000;
    const onGlass = [
      { at: penAt - 300, top: 420, left: 0 },
      { at: penAt - 800, top: 400, left: 10 },
    ];
    expect(scrollBeforePalm(onGlass, penAt)).toEqual({ top: 400, left: 10 });
  });

  it("leaves the page alone when the only touch has been down too long to be the writing hand", () => {
    expect(scrollBeforePalm([{ at: 0, top: 100, left: 0 }], PALM_LEAD_MS + 1)).toBeNull();
    expect(scrollBeforePalm([], 1000)).toBeNull();
  });
});
