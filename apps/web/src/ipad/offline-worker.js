/* The build supplies a closed list of public, hashed companion assets. No runtime private caching. */
const scope = new URL(self.registration.scope);
const shell = new URL("offline-shell.html", scope);
const home = new URL("./", scope).href;
const allowed = new Set(OFFLINE_ASSETS.map((asset) => new URL(asset, scope).href));
const prefix = "hayzen-ipad-public-";
const cacheName = prefix + OFFLINE_VERSION;

async function installPublicShell() {
  const cache = await caches.open(cacheName);
  try {
    for (const url of [shell.href, ...allowed]) {
      const response = await fetch(url, {
        credentials: "omit",
        redirect: "error",
        cache: "reload",
      });
      if (!response.ok || response.redirected || response.url !== url) {
        throw new Error("The offline companion shell was not available.");
      }
      await cache.put(url, response);
    }
  } catch (error) {
    await caches.delete(cacheName);
    throw error;
  }
  await self.skipWaiting();
}

self.addEventListener("install", (event) => event.waitUntil(installPublicShell()));
self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) {
        if (key.startsWith(prefix) && key !== cacheName) await caches.delete(key);
      }
      await self.clients.claim();
    })(),
  );
});
self.addEventListener("fetch", (event) => {
  const request = event.request;
  // Skip grants, install tickets, auth, PDF/blobs, API/WebSocket, aliases, and other origins.
  if (request.method !== "GET" || request.headers.has("authorization")) return;
  if (allowed.has(request.url) && request.mode !== "navigate") {
    event.respondWith(
      caches.match(request.url, { cacheName }).then((cached) => cached ?? fetch(request)),
    );
  } else if (request.mode === "navigate" && request.url === home) {
    event.respondWith(
      fetch(request).catch(async () => {
        const cached = await caches.match(shell.href, { cacheName });
        return cached ?? Response.error();
      }),
    );
  }
});
