import { randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import type { SecretStore } from "../interfaces.js";

/**
 * Plaintext local fallback SecretStore used ONLY when running @hayzen/server standalone in dev.
 * In Electron Desktop, apps/desktop injects ElectronSafeStorage (DPAPI / Keychain / libsecret).
 */
export function createDevFileSecretStore(dataDir: string): SecretStore {
  const filePath = join(dataDir, "dev-secrets.UNENCRYPTED.json");

  const readAll = (): Record<string, string> => {
    const out: Record<string, string> = Object.create(null) as Record<string, string>;
    if (!existsSync(filePath)) return out;
    try {
      const parsed: unknown = JSON.parse(readFileSync(filePath, "utf8"));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
          if (typeof v === "string") out[k] = v;
        }
      }
      return out;
    } catch {
      return out;
    }
  };

  const writeAll = (data: Record<string, string>): void => {
    mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
    const tmp = `${filePath}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
    try {
      writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
      try {
        chmodSync(tmp, 0o600);
      } catch {
        // Windows ignores POSIX chmod
      }
      renameSync(tmp, filePath);
    } catch (err) {
      rmSync(tmp, { force: true });
      throw err;
    }
  };

  return {
    isEncrypted: false,
    async get(key) {
      const data = readAll();
      return Object.hasOwn(data, key) ? data[key]! : null;
    },
    async set(key, value) {
      const data = readAll();
      data[key] = value;
      writeAll(data);
    },
    async delete(key) {
      const data = readAll();
      if (Object.hasOwn(data, key)) {
        delete data[key];
        writeAll(data);
      }
    },
  };
}
