import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";

const host = "https://companion.test";
const scope = host + "/ipad/";
const worker = readFileSync(new URL("./offline-worker.js", import.meta.url), "utf8");
const publicAsset = scope + "assets/ipad-example.js";
type EventHandler = (event: Record<string, unknown>) => void;
function runWorker() {
  const handlers = new Map<string, EventHandler>();
  const fileCache = { put: vi.fn(), match: vi.fn() };
  const fetch = vi.fn(async (url: unknown) => ({ ok: true, url, redirected: false }));
  const cacheApi = {
    open: vi.fn(async () => fileCache),
    match: vi.fn(async () => undefined),
    delete: vi.fn(),
    keys: vi.fn(async () => []),
  };
  const self = {
    registration: { scope },
    clients: { claim: vi.fn() },
    skipWaiting: vi.fn(),
    addEventListener: (type: string, callback: EventHandler) => handlers.set(type, callback),
  };
  runInNewContext(worker, {
    URL,
    Response,
    self,
    fetch,
    caches: cacheApi,
    OFFLINE_VERSION: "version",
    OFFLINE_ASSETS: ["assets/ipad-example.js"],
  });
  return { handlers, fileCache, fetch, cacheApi };
}
it("preloads only exact static build URLs without auth, cookies, or redirects", async () => {
  const test = runWorker();
  const waitUntil = vi.fn();
  test.handlers.get("install")!({ waitUntil });
  await waitUntil.mock.calls[0]![0];
  expect(test.fetch.mock.calls).toEqual(
    [scope + "offline-shell.html", publicAsset].map((url) => [
      url,
      { credentials: "omit", redirect: "error", cache: "reload" },
    ]),
  );
  expect(test.fileCache.put).toHaveBeenCalledTimes(2);
});

it("never intercepts pairing/install URLs, authenticated requests, PDFs, RPC, query URLs or other origins", () => {
  const test = runWorker();
  const respondWith = vi.fn();
  const excluded = [
    [scope + "?install=synthetic", "GET", "navigate", false],
    [scope + "?code=synthetic", "GET", "navigate", false],
    [host + "/pair/redeem", "POST", "cors", false],
    [host + "/pair/grant", "GET", "cors", false],
    [host + "/rpc", "GET", "cors", false],
    [host + "/files/private", "GET", "cors", false],
    [publicAsset + "?token=ignore", "GET", "cors", false],
    [publicAsset, "GET", "cors", true],
    [publicAsset.replace("companion.test", "different.test"), "GET", "cors", false],
  ];
  for (const [url, method, mode, auth] of excluded) {
    test.handlers.get("fetch")!({
      request: { url, method, mode, headers: { has: () => auth } },
      respondWith,
    });
  }
  expect(respondWith).not.toHaveBeenCalled();
  expect(test.cacheApi.open).not.toHaveBeenCalled();
});

it("does not recreate a previously deleted cache when an already-open client requests the shell assets", async () => {
  const test = runWorker();
  const respondWith = vi.fn();
  test.handlers.get("fetch")!({
    request: { url: publicAsset, method: "GET", mode: "cors", headers: { has: () => false } },
    respondWith,
  });
  await respondWith.mock.calls[0]![0];
  expect(test.cacheApi.match).toHaveBeenCalledWith(publicAsset, {
    cacheName: "hayzen-ipad-public-version",
  });
  expect(test.cacheApi.open).not.toHaveBeenCalled();
});
