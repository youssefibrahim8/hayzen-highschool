import { build } from "esbuild";
import { rmSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const desktopDir = resolve(here, "..");
const outDir = resolve(desktopDir, "dist-electron");
const serverWorkerEntry = resolve(desktopDir, "../server/src/db/sqlite-worker.ts");
const serverAiEntry = resolve(desktopDir, "../server/src/ai/index.ts");
const updaterEntry = resolve(desktopDir, "src/updates/engine.ts");

rmSync(outDir, { recursive: true, force: true });

const external = ["electron", "node:sqlite", "bufferutil", "utf-8-validate"];

/** Keeps the entire AI SDK out of main.cjs so cold start parses zero AI code. */
const lazyAiExternalPlugin = {
  name: "hayzen-lazy-ai-chunk",
  setup(b) {
    b.onResolve({ filter: /^\.\/ai\/index\.js$/ }, () => ({
      path: "./ai-service.cjs",
      external: true,
    }));
  },
};

/** Same idea for electron-updater: it loads 15s after launch, never during cold start. */
const lazyUpdaterExternalPlugin = {
  name: "hayzen-lazy-updater-chunk",
  setup(b) {
    b.onResolve({ filter: /^\.\/engine\.js$/ }, (args) =>
      args.importer.includes("updates") ? { path: "./updater.cjs", external: true } : undefined,
    );
  },
};

await Promise.all([
  build({
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node22",
    sourcemap: true,
    minify: true,
    external,
    plugins: [lazyAiExternalPlugin, lazyUpdaterExternalPlugin],
    // Google Classroom's OAuth client is baked in at build time (a Desktop-app client id is public by
    // design). Empty when unset, and the app then reports Classroom as unavailable.
    define: {
      __HAYZEN_GOOGLE_CLIENT_ID__: JSON.stringify(process.env.HAYZEN_GOOGLE_CLIENT_ID ?? ""),
      __HAYZEN_GOOGLE_CLIENT_SECRET__: JSON.stringify(process.env.HAYZEN_GOOGLE_CLIENT_SECRET ?? ""),
    },
    entryPoints: [resolve(desktopDir, "src/main.ts")],
    outfile: resolve(outDir, "main.cjs"),
  }),
  build({
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node22",
    sourcemap: true,
    minify: true,
    external,
    entryPoints: [resolve(desktopDir, "src/preload.ts")],
    outfile: resolve(outDir, "preload.cjs"),
  }),
  build({
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node22",
    sourcemap: true,
    minify: true,
    external,
    entryPoints: [serverWorkerEntry],
    outfile: resolve(outDir, "sqlite-worker.cjs"),
  }),
  build({
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node22",
    sourcemap: true,
    minify: true,
    external,
    entryPoints: [serverAiEntry],
    outfile: resolve(outDir, "ai-service.cjs"),
  }),
  build({
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node22",
    sourcemap: true,
    minify: true,
    external,
    entryPoints: [updaterEntry],
    outfile: resolve(outDir, "updater.cjs"),
  }),
]);

console.log("Built apps/desktop/dist-electron/{main,preload,sqlite-worker,ai-service,updater}.cjs");
