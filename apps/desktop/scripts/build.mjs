import { build } from "esbuild";
import { cpSync, mkdirSync, rmSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const desktopDir = resolve(here, "..");
const outDir = resolve(desktopDir, "dist-electron");
const serverWorkerEntry = resolve(desktopDir, "../server/src/db/sqlite-worker.ts");
const serverAiEntry = resolve(desktopDir, "../server/src/ai/index.ts");
const updaterEntry = resolve(desktopDir, "src/updates/engine.ts");

rmSync(outDir, { recursive: true, force: true });

// PDF.js is used for text only, in a bounded worker, never parsed at desktop startup.
const pdfRoot = dirname(
  createRequire(resolve(desktopDir, "../server/package.json")).resolve("pdfjs-dist/package.json"),
);
const pdfRuntime = resolve(outDir, "pdf-runtime");
mkdirSync(pdfRuntime, { recursive: true });
cpSync(
  resolve(desktopDir, "../server/src/materials/pdf-runtime/extract.mjs"),
  resolve(pdfRuntime, "extract.mjs"),
);
for (const file of ["pdf.min.mjs", "pdf.worker.min.mjs"])
  cpSync(resolve(pdfRoot, "legacy/build", file), resolve(pdfRuntime, file));
for (const file of ["cmaps", "standard_fonts", "LICENSE"])
  cpSync(resolve(pdfRoot, file), resolve(pdfRuntime, file), { recursive: true });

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

/**
 * Desktop always runs SQLite inside `sqlite-worker.cjs`, never on Electron's main thread.
 * Stubbing the test-only direct fallback keeps SqliteEngine + demo seed out of `main.cjs`.
 */
const workerOnlySqlitePlugin = {
  name: "hayzen-worker-only-sqlite",
  setup(b) {
    b.onResolve({ filter: /^\.\.\/db\/sqlite-engine\.js$/ }, (args) =>
      args.importer.includes("sqlite-store")
        ? { path: "hayzen-sqlite-stub", namespace: "hayzen-stub" }
        : undefined,
    );
    b.onLoad({ filter: /.*/, namespace: "hayzen-stub" }, () => ({
      contents: `export class SqliteEngine { constructor() { throw new Error("SQLite must run in sqlite-worker.cjs in desktop builds."); } }`,
      loader: "js",
    }));
  },
};

/**
 * Zod v4's barrel re-exports 40+ locale tables (~300 KB) that esbuild cannot tree-shake through
 * the `z` namespace. Hayzen only emits English validation messages, so keep `en` alone.
 */
const englishOnlyZodLocalesPlugin = {
  name: "hayzen-zod-en-only",
  setup(b) {
    b.onLoad({ filter: /[\\/]zod[\\/]v4[\\/]locales[\\/]index\.js$/ }, () => ({
      contents: `export { default as en } from "./en.js";\n`,
      loader: "js",
    }));
  },
};

/**
 * Share one compiled `zod.cjs` across main, sqlite-worker, and ai-service instead of bundling
 * three copies (~400 KB saved on disk and zero duplicate Zod V8 parsing when ai-service loads).
 */
const sharedZodExternalPlugin = {
  name: "hayzen-shared-zod",
  setup(b) {
    b.onResolve({ filter: /^zod(?:\/v4)?$/ }, () => ({
      path: "./zod.cjs",
      external: true,
    }));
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
    plugins: [englishOnlyZodLocalesPlugin],
    stdin: {
      contents: `export * from "zod";`,
      resolveDir: resolve(desktopDir, "../../packages/contracts"),
      loader: "js",
    },
    outfile: resolve(outDir, "zod.cjs"),
  }),
  build({
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node22",
    sourcemap: true,
    minify: true,
    external,
    plugins: [
      lazyAiExternalPlugin,
      lazyUpdaterExternalPlugin,
      workerOnlySqlitePlugin,
      sharedZodExternalPlugin,
      englishOnlyZodLocalesPlugin,
    ],
    // Give the Node ESM worker URL its corresponding bundled CJS directory. Google Classroom's OAuth
    // client is baked in at build time (a Desktop-app client id is public by design); empty when
    // unset, and the app then reports Classroom as unavailable.
    define: {
      "import.meta.dirname": "__dirname",
      __HAYZEN_GOOGLE_CLIENT_ID__: JSON.stringify(process.env.HAYZEN_GOOGLE_CLIENT_ID ?? ""),
      __HAYZEN_GOOGLE_CLIENT_SECRET__: JSON.stringify(
        process.env.HAYZEN_GOOGLE_CLIENT_SECRET ?? "",
      ),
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
    plugins: [sharedZodExternalPlugin, englishOnlyZodLocalesPlugin],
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
    plugins: [sharedZodExternalPlugin, englishOnlyZodLocalesPlugin],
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

console.log(
  "Built apps/desktop/dist-electron/{main,preload,sqlite-worker,ai-service,updater,zod}.cjs",
);
