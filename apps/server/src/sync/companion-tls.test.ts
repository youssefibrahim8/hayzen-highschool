import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { Agent, request } from "node:https";
import type { LookupFunction } from "node:net";
import { join } from "node:path";
import WebSocket from "ws";
import { afterEach, expect, it } from "vitest";
import { createBrightspaceService } from "../brightspace/sync.js";
import { startRpcServer, type StartedRpcServer } from "../rpc/ws-server.js";
import { createDevFileSecretStore } from "../secrets/file-secret-store.js";
import { createSqliteSemesterStore } from "../store/sqlite-store.js";
import { cleanupTempDirs, makeTempDir, stubAi } from "../test-support.js";
import { companionTlsFromEnv, loadCompanionTls, type CompanionTlsConfig } from "./companion-tls.js";
import { LAN_MARKER_FILE } from "./pairing.js";

const HOSTNAME = "tablet.hayzen.test";
const LOOPBACK = "127.0.0.1";
const lookup: LookupFunction = (_host, options, done) => {
  if (options.all) done(null, [{ address: LOOPBACK, family: 4 }]);
  else done(null, LOOPBACK, 4);
};

afterEach(cleanupTempDirs);

async function start(
  dir: string,
  options: { companionTls?: CompanionTlsConfig; lanEnabled?: boolean } = {},
) {
  const store = createSqliteSemesterStore({ dataDir: dir });
  const rpc = await startRpcServer({
    version: "2.0.0-test",
    dataDir: dir,
    store,
    secrets: createDevFileSecretStore(dir),
    brightspace: createBrightspaceService({ store, bridge: null }),
    ai: stubAi,
    bridge: null,
    lanPort: 0,
    ...options,
  });
  return {
    rpc,
    async close() {
      await rpc.close();
      await store.close();
    },
  };
}

function desktop(rpc: StartedRpcServer, route: string, body?: unknown) {
  const headers = {
    authorization: `Bearer ${rpc.token}`,
    ...(body === undefined ? {} : { "content-type": "application/json" }),
  };
  return fetch(rpc.httpUrl + route, {
    method: body === undefined ? "GET" : "POST",
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

function https(
  target: string,
  agent: Agent,
  body?: unknown,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const url = new URL(target);
  return new Promise((resolve, reject) => {
    const req = request(
      url,
      {
        agent,
        method: body === undefined ? "GET" : "POST",
        headers:
          body === undefined ? {} : { "content-type": "application/json", origin: url.origin },
      },
      (res) => {
        res.setEncoding("utf8");
        let json = "";
        res.on("data", (chunk) => (json += chunk));
        res.on("error", reject);
        res.on("end", () => {
          try {
            resolve({ status: res.statusCode ?? 0, body: JSON.parse(json) });
          } catch (err) {
            reject(err);
          }
        });
      },
    );
    req.on("error", reject);
    req.setTimeout(2_000, () => req.destroy(new Error("TLS fixture request timed out")));
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

function secureHello(target: string, token: string, agent: Agent): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const url = new URL("/rpc", target);
    const origin = url.origin;
    url.protocol = "wss:";
    url.searchParams.set("token", token);
    const ws = new WebSocket(url, { agent, origin, handshakeTimeout: 2_000 });
    ws.once("error", reject);
    ws.once("open", () =>
      ws.send(JSON.stringify({ type: "request", id: "hello", method: "server.hello", params: {} })),
    );
    ws.once("message", (message) => {
      ws.close();
      try {
        resolve(JSON.parse(String(message)));
      } catch (err) {
        reject(err);
      }
    });
  });
}

it("keeps compatibility mode only when no secure settings were supplied", () => {
  expect(companionTlsFromEnv({})).toBeUndefined();
  const config = companionTlsFromEnv({ HAYZEN_COMPANION_TLS_HOST: "" });
  expect(config).toBeDefined();
  expect(() => loadCompanionTls(config!)).toThrow("Secure pairing is off");
  const dir = makeTempDir("hayzen-tls-unusable-");
  for (const bindAddress of ["0.0.0.0", "8.8.8.8", "localhost", "::"]) {
    expect(() =>
      loadCompanionTls({
        hostname: HOSTNAME,
        bindAddress,
        certPath: join(dir, "unused-cert"),
        keyPath: join(dir, "unused-key"),
      }),
    ).toThrow("Secure pairing is off");
  }
});

it("keeps the desktop available but pairing off across a restart missing TLS settings", async () => {
  const dir = makeTempDir("hayzen-tls-incomplete-");
  const companionTls = companionTlsFromEnv({ HAYZEN_COMPANION_TLS_HOST: HOSTNAME })!;
  for (const options of [{ companionTls, lanEnabled: true }, { lanEnabled: true }]) {
    const server = await start(dir, options);
    try {
      const { rpc } = server;
      expect((await fetch(rpc.httpUrl + "/health")).status).toBe(200);
      expect(rpc.getLanPort()).toBeNull();
      expect(await (await desktop(rpc, "/pair/status")).json()).toMatchObject({
        lanEnabled: false,
        lanTransport: "https",
        lanTransportError: expect.stringContaining("Secure pairing is off"),
        lanUrls: [],
      });
      const retry = await desktop(rpc, "/pair/lan", { enabled: true });
      expect(retry.status).toBe(503);
      expect((await desktop(rpc, "/pair/grant", {})).status).toBe(503);
    } finally {
      await server.close();
    }
  }
  expect(readFileSync(join(dir, LAN_MARKER_FILE), "utf8")).toBe("https\n");
});

// Generated only under a throwaway directory; no test key is shipped or granted system trust.
// CI Linux has OpenSSL; developers without it still run the fail-closed configuration tests.
const hasOpenSsl = spawnSync("openssl", ["version"], { stdio: "ignore" }).status === 0;

it.runIf(hasOpenSsl)(
  "pairs over authenticated HTTPS/WSS only, with a single certified DNS name",
  async () => {
    const dir = makeTempDir("hayzen-tls-ephemeral-");
    const openssl = (...args: string[]) =>
      execFileSync("openssl", args, { cwd: dir, stdio: "pipe" });
    openssl(
      "req",
      "-x509",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:P-256",
      "-nodes",
      "-subj",
      "/CN=Hayzen Temporary Test CA",
      "-addext",
      "basicConstraints=critical,CA:TRUE",
      "-days",
      "1",
      "-out",
      "ca.pem",
      "-keyout",
      "ca-key.pem",
    );
    openssl(
      "req",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:P-256",
      "-nodes",
      "-subj",
      "/CN=Hayzen Temporary Local Companion",
      "-out",
      "leaf.csr",
      "-keyout",
      "leaf-key.pem",
    );
    writeFileSync(
      join(dir, "leaf.ext"),
      `subjectAltName=DNS:${HOSTNAME}\nextendedKeyUsage=serverAuth\n`,
    );
    openssl(
      "x509",
      "-req",
      "-CA",
      "ca.pem",
      "-CAkey",
      "ca-key.pem",
      "-CAcreateserial",
      "-in",
      "leaf.csr",
      "-extfile",
      "leaf.ext",
      "-days",
      "1",
      "-out",
      "leaf.pem",
    );
    const ca = readFileSync(join(dir, "ca.pem"));
    // This client resolves both fixture names directly to loopback, independently of proxy env.
    const agent = new Agent({ ca, lookup, keepAlive: false });
    const untrusted = new Agent({ lookup, keepAlive: false });
    const companionTls: CompanionTlsConfig = {
      hostname: HOSTNAME,
      bindAddress: LOOPBACK,
      certPath: join(dir, "leaf.pem"),
      keyPath: join(dir, "leaf-key.pem"),
    };
    expect(() => loadCompanionTls({ ...companionTls, hostname: "different.hayzen.test" })).toThrow(
      "Secure pairing is off",
    );
    expect(() => loadCompanionTls({ ...companionTls, keyPath: join(dir, "ca-key.pem") })).toThrow(
      "Secure pairing is off",
    );

    const server = await start(dir, { companionTls });
    try {
      const { rpc } = server;
      expect(rpc.getLanPort()).toBeNull();
      expect((await desktop(rpc, "/pair/lan", { enabled: true })).status).toBe(200);
      const port = rpc.getLanPort();
      expect(port).not.toBeNull();
      const origin = `https://${HOSTNAME}:${port}`;
      const grant = await desktop(rpc, "/pair/grant", {});
      expect(grant.status).toBe(200);
      const { code, lanUrls, ipadUrls } = (await grant.json()) as {
        code: string;
        lanUrls: string[];
        ipadUrls: string[];
      };
      expect(lanUrls).toEqual([origin]);
      expect(ipadUrls).toEqual([`${origin}/ipad?code=${code}`]);

      const paired = await https(origin + "/pair/redeem", agent, {
        code,
        deviceName: "Synthetic tablet",
        platform: "ipados",
      });
      expect(paired.status).toBe(200);
      expect(typeof paired.body.deviceToken).toBe("string");
      expect(await secureHello(origin, String(paired.body.deviceToken), agent)).toMatchObject({
        id: "hello",
        ok: true,
      });
      await expect(
        https(`https://different.hayzen.test:${port}/health`, agent),
      ).rejects.toMatchObject({
        code: "ERR_TLS_CERT_ALTNAME_INVALID",
      });
      await expect(https(origin + "/health", untrusted)).rejects.toMatchObject({
        code: "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
      });
      await expect(
        fetch(`http://${LOOPBACK}:${port}/health`, { signal: AbortSignal.timeout(2_000) }),
      ).rejects.toThrow();
      expect((await desktop(rpc, "/pair/lan", { enabled: false })).status).toBe(200);
      expect(rpc.getLanPort()).toBeNull();
    } finally {
      agent.destroy();
      untrusted.destroy();
      await server.close();
    }
  },
  10_000,
);
