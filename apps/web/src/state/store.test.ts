import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MAX_CONTEXT_ITEMS } from "~/lib/studyContext";
import {
  clampSideViewWidth,
  HayzenProvider,
  SIDE_VIEW_DEFAULT_WIDTH,
  SIDE_VIEW_MIN_WIDTH,
  useStudy,
  useUi,
} from "./store";

describe("clampSideViewWidth", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("reserves room for both the 248px sidebar and <main> at a 1024px window", () => {
    // 1024 - 248 (sidebar) - 420 (min main) = 356px max Side View
    expect(clampSideViewWidth(460, { viewportWidth: 1024, sidebarOpen: true })).toBe(356);
    expect(clampSideViewWidth(700, { viewportWidth: 1024, sidebarOpen: true })).toBe(356);
    expect(
      clampSideViewWidth(SIDE_VIEW_MIN_WIDTH, { viewportWidth: 1024, sidebarOpen: true }),
    ).toBe(SIDE_VIEW_MIN_WIDTH);
  });

  it("allows wider Side View at 1024px when the sidebar is collapsed", () => {
    // 1024 - 420 (min main) = 604px max Side View
    expect(
      clampSideViewWidth(SIDE_VIEW_DEFAULT_WIDTH, { viewportWidth: 1024, sidebarOpen: false }),
    ).toBe(SIDE_VIEW_DEFAULT_WIDTH);
    expect(clampSideViewWidth(700, { viewportWidth: 1024, sidebarOpen: false })).toBe(604);
  });

  it("keeps the default width at 1440px with sidebar open and caps against min main width", () => {
    // 1440 - 248 (sidebar) - 420 (min main) = 772px max Side View
    expect(
      clampSideViewWidth(SIDE_VIEW_DEFAULT_WIDTH, { viewportWidth: 1440, sidebarOpen: true }),
    ).toBe(SIDE_VIEW_DEFAULT_WIDTH);
    expect(clampSideViewWidth(900, { viewportWidth: 1440, sidebarOpen: true })).toBe(772);
  });

  it("does not shrink the persisted width below the <lg overlay breakpoint (800px)", () => {
    vi.stubGlobal("window", { innerWidth: 800 });
    expect(clampSideViewWidth(SIDE_VIEW_DEFAULT_WIDTH, { sidebarOpen: true })).toBe(
      SIDE_VIEW_DEFAULT_WIDTH,
    );
    expect(clampSideViewWidth(600, { viewportWidth: 800, sidebarOpen: true })).toBe(600);
  });
});

describe("requestNewChat", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("clears attached composer context and saved ask draft when starting a new chat", () => {
    const storage = new Map<string, string>([["hayzen:ask-draft", "first chat draft"]]);
    vi.stubGlobal("sessionStorage", {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => storage.set(k, v),
      removeItem: (k: string) => storage.delete(k),
    });

    let addContextItem!: ReturnType<typeof useStudy>["addContextItem"];
    let requestNewChat!: ReturnType<typeof useUi>["requestNewChat"];
    function Probe() {
      ({ addContextItem } = useStudy());
      ({ requestNewChat } = useUi());
      return null;
    }

    renderToStaticMarkup(createElement(HayzenProvider, null, createElement(Probe)));

    // Fill the composer context to capacity.
    for (let i = 0; i < MAX_CONTEXT_ITEMS; i++) {
      expect(addContextItem({ kind: "assessment", id: `asg_${i}`, label: `Item ${i}` })).toBe(true);
    }
    expect(addContextItem({ kind: "assessment", id: "asg_extra", label: "Extra" })).toBe(false);

    requestNewChat();

    // After New chat, stale attachments and saved draft are cleared so new items attach cleanly.
    expect(addContextItem({ kind: "assessment", id: "asg_fresh", label: "Fresh" })).toBe(true);
    expect(storage.has("hayzen:ask-draft")).toBe(false);
  });
});
