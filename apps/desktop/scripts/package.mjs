// Packages the built desktop app into installers with electron-builder.
// Modelled on t3code scripts/build-desktop-artifact.ts (MIT): stage a minimal app directory
// (bundled .cjs files + a generated package.json, no node_modules), then hand it to electron-builder.
//
// Usage (after `pnpm build`):
//   node scripts/package.mjs [--platform win|mac|linux] [--arch x64,arm64] [--version 2.0.0]
//                            [--repo owner/name] [--no-feed]
// Env: HAYZEN_RELEASE_VERSION, HAYZEN_UPDATE_REPOSITORY / GITHUB_REPOSITORY, CSC_LINK (signing),
//      APPLE_ID + APPLE_APP_SPECIFIC_PASSWORD + APPLE_TEAM_ID or APPLE_API_KEY (notarization).
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const require = createRequire(import.meta.url);
const builder = require("electron-builder");

const desktopDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const rootDir = resolve(desktopDir, "../..");
const distElectron = join(desktopDir, "dist-electron");
const webDist = resolve(desktopDir, "../web/dist");
const resourcesDir = join(desktopDir, "resources");
const stageDir = join(desktopDir, ".stage");
const outDir = join(desktopDir, "release");

const HOST_PLATFORM = { win32: "win", darwin: "mac", linux: "linux" }[process.platform];

const { values: args } = parseArgs({
  options: {
    platform: { type: "string", default: HOST_PLATFORM },
    arch: { type: "string" },
    version: { type: "string" },
    repo: { type: "string" },
    "no-feed": { type: "boolean", default: false },
  },
});

function fail(message) {
  console.error(`[package] ${message}`);
  process.exit(1);
}

const platform = args.platform;
if (!["win", "mac", "linux"].includes(platform)) fail(`Unknown --platform ${platform}`);

const desktopPkg = JSON.parse(readFileSync(join(desktopDir, "package.json"), "utf8"));
const rootPkg = JSON.parse(readFileSync(join(rootDir, "package.json"), "utf8"));
const version = (args.version ?? process.env.HAYZEN_RELEASE_VERSION ?? desktopPkg.version).replace(
  /^v/,
  "",
);
if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) fail(`Invalid version "${version}"`);

// Must match buildChannelOf() in src/updates/state.ts.
const channel = /^\d+\.\d+\.\d+-nightly\.\d{8}\.\d+$/.test(version) ? "nightly" : "stable";

const defaultArchs = { win: ["x64"], mac: ["arm64", "x64"], linux: ["x64"] }[platform];
const archNames = (args.arch ? args.arch.split(",") : defaultArchs)
  .map((a) => a.trim())
  .filter(Boolean);
for (const a of archNames) if (!["x64", "arm64"].includes(a)) fail(`Unsupported --arch ${a}`);

function resolveRepo() {
  if (args["no-feed"]) return null;
  const fromRootPkg = /github\.com[/:]([^/]+\/[^/.]+)(?:\.git)?$/.exec(
    rootPkg.repository?.url ?? "",
  )?.[1];
  const raw = (
    args.repo ??
    process.env.HAYZEN_UPDATE_REPOSITORY ??
    process.env.GITHUB_REPOSITORY ??
    fromRootPkg ??
    ""
  ).trim();
  const [owner, repo, ...rest] = raw.split("/");
  if (!owner || !repo || rest.length > 0) return null;
  return { owner, repo };
}
const repo = resolveRepo();

for (const file of [
  "main.cjs",
  "preload.cjs",
  "sqlite-worker.cjs",
  "ai-service.cjs",
  "updater.cjs",
  "zod.cjs",
  "pdf-runtime/extract.mjs",
  "pdf-runtime/pdf.min.mjs",
  "pdf-runtime/pdf.worker.min.mjs",
  "pdf-runtime/cmaps/LICENSE",
  "pdf-runtime/standard_fonts/LICENSE_FOXIT",
]) {
  if (!existsSync(join(distElectron, file)))
    fail(`Missing dist-electron/${file}. Run \`pnpm build\` first.`);
}
if (!existsSync(join(webDist, "index.html")))
  fail("Missing apps/web/dist. Run `pnpm build` first.");

const electronVersion = JSON.parse(
  readFileSync(require.resolve("electron/package.json", { paths: [desktopDir] }), "utf8"),
).version;

// CI passes unset secrets as empty strings; electron-builder must see those as absent.
for (const key of [
  "CSC_LINK",
  "CSC_KEY_PASSWORD",
  "CSC_NAME",
  "WIN_CSC_LINK",
  "WIN_CSC_KEY_PASSWORD",
  "APPLE_ID",
  "APPLE_APP_SPECIFIC_PASSWORD",
  "APPLE_TEAM_ID",
  "APPLE_API_KEY",
  "APPLE_API_KEY_ID",
  "APPLE_API_ISSUER",
]) {
  if (!process.env[key]?.trim()) delete process.env[key];
}
if (platform === "mac" && !process.env.CSC_LINK && !process.env.CSC_NAME) {
  // Don't let electron-builder pick up whatever identity happens to be in the runner's keychain.
  process.env.CSC_IDENTITY_AUTO_DISCOVERY = "false";
}

const macSigned = platform === "mac" && Boolean(process.env.CSC_LINK || process.env.CSC_NAME);
const canNotarize = Boolean(
  (process.env.APPLE_ID && process.env.APPLE_APP_SPECIFIC_PASSWORD && process.env.APPLE_TEAM_ID) ||
  (process.env.APPLE_API_KEY && process.env.APPLE_API_KEY_ID && process.env.APPLE_API_ISSUER),
);

// ── Stage ────────────────────────────────────────────────────────────────────
// Everything the app runs is already bundled by esbuild, so the packaged app carries no node_modules.
rmSync(stageDir, { recursive: true, force: true });
mkdirSync(join(stageDir, "dist-electron"), { recursive: true });
for (const file of readdirSync(distElectron)) {
  if (file.endsWith(".cjs"))
    cpSync(join(distElectron, file), join(stageDir, "dist-electron", file));
}
writeFileSync(
  join(stageDir, "package.json"),
  `${JSON.stringify(
    {
      name: "hayzen",
      productName: "Hayzen",
      version,
      description: rootPkg.description,
      license: rootPkg.license,
      homepage: "https://hayzen.ca",
      author: { name: "Hayzen contributors", url: "https://github.com/omaribrahim6/hayzen" },
      main: "dist-electron/main.cjs",
      // Read at runtime by src/updates/controller.ts.
      hayzenBuild: { channel, macSigned: platform === "mac" ? macSigned : undefined },
    },
    null,
    2,
  )}\n`,
);

// ── electron-builder config ─────────────────────────────────────────────────
const feedChannel = channel === "nightly" ? "nightly" : "latest";
const config = {
  appId: "ca.hayzen.desktop",
  productName: "Hayzen",
  copyright: "Copyright © Hayzen contributors",
  artifactName: "Hayzen-${version}-${os}-${arch}.${ext}",
  electronVersion,
  directories: { app: stageDir, output: outDir, buildResources: resourcesDir },
  files: ["dist-electron/*.cjs", "package.json"],
  extraResources: [
    { from: join(distElectron, "pdf-runtime"), to: "pdf-runtime" },
    { from: webDist, to: "web-dist" },
    { from: join(resourcesDir, "icon.ico"), to: "icon.ico" },
    { from: join(resourcesDir, "icon.png"), to: "icon.png" },
  ],
  npmRebuild: false,
  nodeGypRebuild: false,
  compression: "maximum",
  electronLanguages: ["en", "en-US"],
  // Strip unused Chromium locale .pak files (~46 MB uncompressed on Windows/Linux); Hayzen is English-only.
  afterPack: async (context) => {
    const localesDir = join(context.appOutDir, "locales");
    if (!existsSync(localesDir)) return;
    for (const file of readdirSync(localesDir)) {
      if (file.endsWith(".pak") && file !== "en-US.pak") {
        rmSync(join(localesDir, file), { force: true });
      }
    }
  },
  // Every stable build writes latest*.yml and every nightly writes nightly*.yml, even for
  // versions like 2.0.0-alpha.3 (electron-builder would otherwise invent an "alpha" channel).
  detectUpdateChannel: false,
  generateUpdatesFilesForAllChannels: false,
  electronFuses: {
    // runAsNode stays on: Windows local AI CLIs run their JS entrypoint through this binary as Node.
    enableNodeCliInspectArguments: false,
    // Nothing signs an unsigned macOS build after the fuse flip, which voids its ad hoc signature.
    resetAdHocDarwinSignature: platform === "mac" && !macSigned,
  },
  // Without an explicit null, electron-builder infers a feed from tokens in the environment.
  publish: repo
    ? [
        {
          provider: "github",
          owner: repo.owner,
          repo: repo.repo,
          releaseType: channel === "nightly" ? "prerelease" : "release",
          channel: feedChannel,
        },
      ]
    : null,
  win: {
    icon: "icon.ico",
    // Sets the exe's icon and version info even when there is no signing certificate.
    signAndEditExecutable: true,
  },
  // Default one-click, per-user install (no admin prompt), like t3code. Blockmaps make updates differential.
  nsis: { differentialPackage: true },
  mac: {
    icon: "icon.png",
    category: "public.app-category.education",
    hardenedRuntime: true,
    extendInfo: {
      NSMicrophoneUsageDescription:
        "Hayzen uses your microphone when you start lecture recording or dictation.",
    },
    ...(macSigned ? { notarize: canNotarize } : { identity: null }),
  },
  dmg: {
    title: "Hayzen ${version}",
    contents: [
      { x: 166, y: 214, type: "file" },
      { x: 474, y: 214, type: "link", path: "/Applications" },
    ],
    window: { width: 640, height: 432 },
  },
  linux: {
    icon: "icon.png",
    category: "Education",
    executableName: "hayzen",
    synopsis: "Local-first AI study workspace for university students",
    maintainer: "Hayzen contributors <omaribrahim6@users.noreply.github.com>",
    desktop: { entry: { StartupWMClass: "Hayzen" } },
  },
  // electron-updater replaces an installed AppImage in place only when its name has no version in it.
  appImage: {
    artifactName: channel === "nightly" ? "Hayzen-Nightly-${arch}.${ext}" : "Hayzen-${arch}.${ext}",
  },
  deb: {
    depends: [
      "libasound2t64 | libasound2",
      "libatspi2.0-0t64 | libatspi2.0-0",
      "libgbm1",
      "libgtk-3-0t64 | libgtk-3-0",
      "libnotify4",
      "libnss3",
      "libsecret-1-0",
      "libuuid1",
      "libxss1",
      "libxtst6",
      "xdg-utils",
    ],
  },
};

const { Platform, Arch } = builder;
const archs = archNames.map((a) => Arch[a]);
const targets =
  platform === "win"
    ? Platform.WINDOWS.createTarget(["nsis"], ...archs)
    : platform === "mac"
      ? Platform.MAC.createTarget(["dmg", "zip"], ...archs)
      : Platform.LINUX.createTarget(["AppImage", "deb"], ...archs);

console.log(
  `[package] Hayzen ${version} (${channel}) for ${platform} ${archNames.join("+")}` +
    `${repo ? `, update feed github:${repo.owner}/${repo.repo} (${feedChannel})` : ", no update feed"}` +
    `${platform === "mac" ? (macSigned ? ", signed" : ", unsigned") : ""}`,
);

rmSync(outDir, { recursive: true, force: true });
const artifacts = await builder.build({ targets, config, publish: "never" });
for (const a of artifacts) console.log(`[package]   ${a}`);
