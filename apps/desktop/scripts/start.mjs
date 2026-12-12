import { spawn } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { localVersion } from "./local-version.mjs";

const desktopDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const env = { ...process.env, HAYZEN_BUILD_VERSION: localVersion(resolve(desktopDir, "../..")) };
delete env.ELECTRON_RUN_AS_NODE;

const child = spawn("pnpm", ["exec", "electron", "."], {
  cwd: desktopDir,
  stdio: "inherit",
  shell: process.platform === "win32",
  env,
});

child.on("exit", (code) => process.exit(code ?? 0));
