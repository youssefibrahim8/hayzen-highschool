import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  captureFocusOpener,
  resetFocusHandoffForTests,
  restoreFocusOpener,
  type FocusDocument,
  type FocusTarget,
} from "./focus";

function makeTarget(opts: { inDialog?: boolean; connected?: boolean } = {}) {
  const focus = vi.fn();
  const target: FocusTarget & { connected: boolean; focus: typeof focus } = {
    connected: opts.connected ?? true,
    get isConnected() {
      return this.connected;
    },
    focus,
    closest: (selector: string) =>
      selector === "[role=dialog]" && opts.inDialog ? ({} as unknown) : null,
  };
  return target;
}

describe("dialog focus handoff", () => {
  beforeEach(() => {
    resetFocusHandoffForTests();
  });

  it("preserves the original opener across a CommandPalette -> AddDialogs handoff", () => {
    const body = {};
    const askButton = makeTarget();
    const paletteOption = makeTarget({ inDialog: true });
    let active: unknown = askButton;
    let dialogOpen = false;
    const doc: FocusDocument = {
      get activeElement() {
        return active;
      },
      body,
      querySelector: (sel) => (sel === "[role=dialog]" && dialogOpen ? {} : null),
    };

    // 1. CommandPalette opens while Ask button has focus.
    const paletteOpener = captureFocusOpener(doc);
    expect(paletteOpener).toBe(askButton);

    // 2. User runs "Add task" inside CommandPalette; AddDialogs mounts while option has focus.
    active = paletteOption;
    dialogOpen = true;
    const addOpener = captureFocusOpener(doc);
    expect(addOpener).toBe(askButton);

    // 3. CommandPalette unmounts while AddDialogs is open; focus is not stolen and handoff stays intact.
    paletteOption.connected = false;
    restoreFocusOpener(paletteOpener, doc);
    expect(askButton.focus).not.toHaveBeenCalled();

    // 4. AddDialogs closes; focus returns to the original Ask button instead of body.
    dialogOpen = false;
    active = body;
    restoreFocusOpener(addOpener, doc);
    expect(askButton.focus).toHaveBeenCalledTimes(1);
  });

  it("falls back to [data-focus-fallback] when opened from body or when opener disconnects", () => {
    const body = {};
    const fallback = makeTarget();
    let active: unknown = body;
    const doc: FocusDocument = {
      get activeElement() {
        return active;
      },
      body,
      querySelector: (sel) => (sel === "[data-focus-fallback]" ? fallback : null),
    };

    const opener = captureFocusOpener(doc);
    expect(opener).toBeNull();
    restoreFocusOpener(opener, doc);
    expect(fallback.focus).toHaveBeenCalledTimes(1);

    // Never steals focus if another interactive element intentionally claimed focus.
    fallback.focus.mockClear();
    const composer = makeTarget();
    active = composer;
    restoreFocusOpener(opener, doc);
    expect(fallback.focus).not.toHaveBeenCalled();
  });
});
