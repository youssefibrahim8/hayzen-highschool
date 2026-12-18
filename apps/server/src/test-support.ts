/**
 * Shared Vitest helpers. Every test runs against a throwaway `mkdtempSync` directory —
 * never a real student's hayzen-data folder.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";
import type { RpcServerFrame } from "@hayzen/contracts";
import type { AiService, SemesterStore } from "./interfaces.js";
import { createBrightspaceService } from "./brightspace/sync.js";
import { startRpcServer, type StartedRpcServer } from "./rpc/ws-server.js";
import { createDevFileSecretStore } from "./secrets/file-secret-store.js";
import { createSqliteSemesterStore } from "./store/sqlite-store.js";

const tempDirs: string[] = [];

export function makeTempDir(prefix = "hayzen-test-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

export function cleanupTempDirs(): void {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
}

export const stubAi: AiService = {
  listProviders: async () => [],
  saveProvider: async () => {
    throw new Error("not used");
  },
  testProvider: async () => ({ ok: true, message: "ok" }),
  removeProvider: async () => {
    throw new Error("not used");
  },
  chatGptStatus: async () => ({ signedIn: false, inProgress: false }),
  chatGptSignIn: async () => ({ signedIn: false, inProgress: false }),
  chatGptSignOut: async () => ({ signedIn: false, inProgress: false }),
  async *streamChat() {
    // noop
  },
  cancelChat: () => false,
};

export interface TestServer {
  readonly dir: string;
  readonly store: SemesterStore;
  readonly rpc: StartedRpcServer;
  readonly close: () => Promise<void>;
}

export async function startTestServer(
  options: { readonly companionAppDir?: string } = {},
): Promise<TestServer> {
  const dir = makeTempDir("hayzen-server-test-");
  const store = createSqliteSemesterStore({ dataDir: dir });
  const rpc = await startRpcServer({
    version: "2.0.0-test",
    dataDir: dir,
    store,
    secrets: createDevFileSecretStore(dir),
    brightspace: createBrightspaceService({ store, bridge: null }),
    bridge: null,
    ai: stubAi,
    companionAppDir: options.companionAppDir,
  });
  return {
    dir,
    store,
    rpc,
    async close() {
      await rpc.close();
      await store.close();
    },
  };
}

export interface RpcTestClient {
  readonly ws: WebSocket;
  readonly call: (
    method: string,
    params?: unknown,
  ) => Promise<Extract<RpcServerFrame, { type: "response" }>>;
  readonly events: Array<Extract<RpcServerFrame, { type: "event" }>>;
  readonly closed: Promise<number>;
  readonly close: () => void;
}

/** Opens an authenticated `/rpc` socket; rejects with the HTTP status when the upgrade is refused. */
export function connectRpc(wsUrl: string, token: string, origin?: string): Promise<RpcTestClient> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(
      `${wsUrl}?token=${encodeURIComponent(token)}`,
      origin ? { headers: { Origin: origin } } : {},
    );
    const waiting = new Map<
      string,
      (frame: Extract<RpcServerFrame, { type: "response" }>) => void
    >();
    const events: Array<Extract<RpcServerFrame, { type: "event" }>> = [];
    let nextId = 1;
    const closed = new Promise<number>((resolveClosed) =>
      ws.once("close", (code) => resolveClosed(code)),
    );
    ws.on("message", (data) => {
      const frame = JSON.parse(String(data)) as RpcServerFrame;
      if (frame.type === "response") {
        const resolveFrame = waiting.get(frame.id);
        if (typeof resolveFrame === "function") resolveFrame(frame);
      } else if (frame.type === "event") events.push(frame);
    });
    ws.once("unexpected-response", (_req, res) => reject(res.statusCode));
    ws.once("error", reject);
    ws.once("open", () =>
      resolve({
        ws,
        events,
        closed,
        close: () => ws.close(),
        call: (method, params = {}) =>
          new Promise((resolveCall) => {
            const id = String(nextId++);
            waiting.set(id, resolveCall);
            ws.send(JSON.stringify({ type: "request", id, method, params }));
          }),
      }),
    );
  });
}
