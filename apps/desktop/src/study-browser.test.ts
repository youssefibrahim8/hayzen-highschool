import { EventEmitter } from "node:events";
import type { BrowserWindow } from "electron";
import { expect, it, vi } from "vitest";
import { createStudyBrowser } from "./study-browser.js";

const read = vi.fn(async () => ({ text: "Search results", links: [] }));
vi.mock("electron", () => ({
  session: {
    fromPartition: () =>
      Object.assign(new EventEmitter(), {
        setPermissionRequestHandler() {},
        setPermissionCheckHandler() {},
      }),
  },
  WebContentsView: class {
    url = "";
    webContents = Object.assign(new EventEmitter(), {
      getTitle: () => "Results",
      getURL: () => this.url,
      loadURL: async (url: string) => {
        this.url = url;
      },
      isDestroyed: () => false,
      isLoading: () => false,
      setWindowOpenHandler() {},
      executeJavaScriptInIsolatedWorld: read,
      stop() {},
      close() {},
    });
    setVisible() {}
    setBounds() {}
  },
}));

it("waits for the first visible layout before reading a fast search and respects taking control", async () => {
  let id = "";
  const win = {
    isDestroyed: () => false,
    getContentBounds: () => ({ width: 900, height: 700 }),
    contentView: { addChildView() {}, removeChildView() {} },
    webContents: {
      getZoomFactor: () => 1,
      send: (_channel: string, state: { id: string }) => {
        id = state.id;
      },
    },
  } as unknown as BrowserWindow;
  const browser = createStudyBrowser(
    () => win,
    async () => {
      throw new Error("Unexpected university session");
    },
  );
  const { signal } = new AbortController();
  const result = browser.research(
    "thread",
    { action: "search", engine: "youtube", text: "flip flops" },
    signal,
  );
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(id).toMatch(/^research:/);
  expect(read).not.toHaveBeenCalled();
  await browser.command({ id, action: "bounds", rect: { x: 1, y: 1, width: 500, height: 400 } });
  expect(await result).toMatchObject({ text: "Search results" });
  await browser.command({ id, action: "take" });
  expect(
    await browser.research("thread", { action: "snapshot", tabId: id }, signal),
  ).toHaveProperty("error");
  const tabsBefore = id;
  expect(
    await browser.research("thread", { action: "search", engine: "web", text: "latches" }, signal),
  ).toHaveProperty("error");
  expect(id).toBe(tabsBefore);
  expect(read).toHaveBeenCalledTimes(1);
  browser.reset();
});
