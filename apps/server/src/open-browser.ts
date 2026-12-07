import { spawn } from "node:child_process";
import { HayzenRpcError } from "@hayzen/contracts";

/** Platform default browser launcher (used only when desktop doesn't inject `openBrowser`). */
export function openWithPlatformBrowser(url: string): Promise<void> {
  if (!/^https?:\/\//i.test(url)) {
    return Promise.reject(new HayzenRpcError("Invalid", "Refusing to open non-HTTP(S) URL."));
  }
  return new Promise((resolve, reject) => {
    const [cmd, args] =
      process.platform === "win32"
        ? ["rundll32", ["url.dll,FileProtocolHandler", url]]
        : process.platform === "darwin"
          ? ["open", [url]]
          : ["xdg-open", [url]];
    const child = spawn(cmd, args, { detached: true, stdio: "ignore" });
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}
