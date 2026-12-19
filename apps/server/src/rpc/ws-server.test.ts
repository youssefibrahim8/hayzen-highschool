import { afterEach, describe, expect, it, vi } from "vitest";
import type { AnnotationOp, CourseId, CourseMaterial, MaterialId } from "@hayzen/contracts";
import type { BrightspaceService } from "../brightspace/sync.js";
import { pageTreeFixture } from "../materials/pdf-fixture.test-support.js";
import type { BrightspaceBridge } from "../interfaces.js";
import { createDevFileSecretStore } from "../secrets/file-secret-store.js";
import { createSqliteSemesterStore } from "../store/sqlite-store.js";
import {
  cleanupTempDirs,
  connectRpc,
  makeTempDir,
  startTestServer,
  stubAi,
} from "../test-support.js";
import { startRpcServer } from "./ws-server.js";

afterEach(() => {
  cleanupTempDirs();
});

describe("loopback RPC frame handling", () => {
  it("answers NotFound for method names that only exist on Object.prototype", async () => {
    const server = await startTestServer();
    const client = await connectRpc(server.rpc.wsUrl, server.rpc.token);
    try {
      for (const method of ["toString", "constructor", "__proto__", "hasOwnProperty"]) {
        const res = await client.call(method);
        expect(res.ok).toBe(false);
        expect(res.ok ? null : res.error.code).toBe("NotFound");
      }
      // The socket still serves real methods afterwards.
      const hello = await client.call("server.hello", {});
      expect(hello.ok).toBe(true);
    } finally {
      client.close();
      await server.close();
    }
  });

  it("survives a malformed WebSocket frame instead of crashing on an unhandled socket error", async () => {
    const server = await startTestServer();
    const bad = await connectRpc(server.rpc.wsUrl, server.rpc.token);
    try {
      const raw = (bad.ws as unknown as { _socket: import("node:net").Socket })._socket;
      raw.write(Buffer.from([0x81, 0x02, 0x68, 0x69])); // unmasked client frame: a protocol error
      await bad.closed;
      const good = await connectRpc(server.rpc.wsUrl, server.rpc.token);
      expect((await good.call("server.hello", {})).ok).toBe(true);
      good.close();
    } finally {
      await server.close();
    }
  });

  it("stops dispatching a revoked device's frames even if it ignores the close handshake", async () => {
    const server = await startTestServer();
    const { rpc } = server;
    const desktop = { authorization: `Bearer ${rpc.token}` };
    try {
      const grant = (await (
        await fetch(`${rpc.httpUrl}/pair/grant`, { method: "POST", headers: desktop })
      ).json()) as { code: string };
      const paired = (await (
        await fetch(`${rpc.httpUrl}/pair/redeem`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ code: grant.code, deviceName: "iPad", platform: "ipados" }),
        })
      ).json()) as { deviceId: string; deviceToken: string };
      const ipad = await connectRpc(rpc.wsUrl, paired.deviceToken);
      expect((await ipad.call("folders.list", {})).ok).toBe(true);

      const raw = (ipad.ws as unknown as { _socket: import("node:net").Socket })._socket;
      raw.pause(); // never reads the server's close frame, so the client stays OPEN and keeps sending
      expect(
        (
          await fetch(`${rpc.httpUrl}/devices/${paired.deviceId}`, {
            method: "DELETE",
            headers: desktop,
          })
        ).status,
      ).toBe(200);
      ipad.ws.send(
        JSON.stringify({
          type: "request",
          id: "late",
          method: "folders.save",
          params: { name: "after revoke" },
        }),
      );
      await new Promise((r) => setTimeout(r, 300));

      const admin = await connectRpc(rpc.wsUrl, rpc.token);
      const folders = await admin.call("folders.list", {});
      expect(folders.ok && (folders.result as Array<{ name: string }>).map((f) => f.name)).toEqual(
        [],
      );
      admin.close();
      raw.resume();
      await ipad.closed;
    } finally {
      await server.close();
    }
  });

  it("shuts down promptly while a paired device is connected over the LAN listener", async () => {
    const server = await startTestServer();
    const { rpc } = server;
    const desktop = { authorization: `Bearer ${rpc.token}` };
    const json = { "content-type": "application/json" };
    const lan = (await (
      await fetch(`${rpc.httpUrl}/pair/lan`, {
        method: "POST",
        headers: { ...desktop, ...json },
        body: JSON.stringify({ enabled: true }),
      })
    ).json()) as { lanPort: number };
    const grant = (await (
      await fetch(`${rpc.httpUrl}/pair/grant`, { method: "POST", headers: desktop })
    ).json()) as { code: string };
    const paired = (await (
      await fetch(`http://127.0.0.1:${lan.lanPort}/pair/redeem`, {
        method: "POST",
        headers: json,
        body: JSON.stringify({ code: grant.code, deviceName: "iPad", platform: "ipados" }),
      })
    ).json()) as { deviceToken: string };
    const ipad = await connectRpc(`ws://127.0.0.1:${lan.lanPort}/rpc`, paired.deviceToken);
    expect((await ipad.call("server.hello", {})).ok).toBe(true);
    const closed = await Promise.race([
      server.close().then(() => "closed"),
      new Promise((r) => setTimeout(() => r("hung"), 5_000)),
    ]);
    expect(closed).toBe("closed");
    await ipad.closed;
  }, 15_000);

  it("does not expose any recording route to a paired tablet", async () => {
    const server = await startTestServer();
    const { rpc } = server;
    try {
      const grant = (await (
        await fetch(`${rpc.httpUrl}/pair/grant`, {
          method: "POST",
          headers: { authorization: `Bearer ${rpc.token}` },
        })
      ).json()) as { code: string };
      const paired = (await (
        await fetch(`${rpc.httpUrl}/pair/redeem`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            code: grant.code,
            deviceName: "Synthetic iPad",
            platform: "ipados",
          }),
        })
      ).json()) as { deviceToken: string };
      const ipad = await connectRpc(rpc.wsUrl, paired.deviceToken);
      try {
        expect((await ipad.call("server.hello", {})).ok).toBe(true);
        for (const method of ["status", "save", "playback", "delete"]) {
          const response = await ipad.call(`lectureAudio.${method}`, {});
          expect(response.ok ? null : response.error.code).toBe("Unauthorized");
        }
      } finally {
        ipad.close();
      }
    } finally {
      await server.close();
    }
  });

  it("offers the research browser tool to desktop chats only, never to paired devices", async () => {
    const dir = makeTempDir("hayzen-browser-gate-");
    const store = createSqliteSemesterStore({ dataDir: dir });
    const seen: Array<boolean | undefined> = [];
    const rpc = await startRpcServer({
      version: "2.0.0-test",
      dataDir: dir,
      store,
      secrets: createDevFileSecretStore(dir),
      brightspace: {
        syncNow: async () => {
          throw new Error("not used");
        },
      } as unknown as BrightspaceService,
      bridge: null,
      ai: {
        ...stubAi,
        async *streamChat(_input, _signal, options) {
          seen.push(options?.browser);
          yield* [];
        },
      },
    });
    const desktop = { authorization: `Bearer ${rpc.token}` };
    try {
      const grant = (await (
        await fetch(`${rpc.httpUrl}/pair/grant`, { method: "POST", headers: desktop })
      ).json()) as { code: string };
      const paired = (await (
        await fetch(`${rpc.httpUrl}/pair/redeem`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ code: grant.code, deviceName: "iPad", platform: "ipados" }),
        })
      ).json()) as { deviceToken: string };
      const ipad = await connectRpc(rpc.wsUrl, paired.deviceToken);
      const app = await connectRpc(rpc.wsUrl, rpc.token);
      expect((await ipad.call("chat.send", { prompt: "open a browser tab" })).ok).toBe(true);
      expect((await app.call("chat.send", { prompt: "open a browser tab" })).ok).toBe(true);
      const deadline = Date.now() + 1000;
      while (seen.length < 2 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
      expect(seen).toEqual([false, true]);
      ipad.close();
      app.close();
    } finally {
      await rpc.close();
      await store.close();
    }
  });

  it("delivers annotation catch-up and concurrent live ops in strict seq order without duplicates", async () => {
    const server = await startTestServer();
    const origList = server.store.listAnnotationOps.bind(server.store);
    let releaseCatchup!: () => void;
    let catchupStarted!: () => void;
    const catchupStartedP = new Promise<void>((r) => {
      catchupStarted = r;
    });
    const catchupGate = new Promise<void>((r) => {
      releaseCatchup = r;
    });

    // Seed op 1 before subscribing
    const first = await server.store.upsertAnnotation({
      materialId: "mat_demo_bplustree" as never,
      pageNumber: 1,
      kind: "note",
      comment: "Op 1",
    });

    // Pause listAnnotationOps so a live op arrives mid-catchup
    (
      server.store as { listAnnotationOps: typeof server.store.listAnnotationOps }
    ).listAnnotationOps = async (sinceSeq, materialId) => {
      catchupStarted();
      await catchupGate;
      return origList(sinceSeq, materialId);
    };

    const client = await connectRpc(server.rpc.wsUrl, server.rpc.token);
    try {
      const received: AnnotationOp[] = [];
      client.ws.on("message", (raw) => {
        const frame = JSON.parse(String(raw)) as { type?: string; event?: AnnotationOp };
        if (frame.type === "event" && frame.event && typeof frame.event.seq === "number") {
          received.push(frame.event);
        }
      });

      const subRes = await client.call("annotations.subscribe", {
        materialId: "mat_demo_bplustree",
        sinceSeq: first.op.seq - 1,
      });
      expect(subRes.ok).toBe(true);
      await catchupStartedP;

      // Trigger a live op while catchup is still awaiting SQLite
      const second = await server.store.upsertAnnotation({
        materialId: "mat_demo_bplustree" as never,
        pageNumber: 1,
        kind: "note",
        comment: "Op 2",
      });
      releaseCatchup();

      // Wait briefly for both ops to arrive
      const deadline = Date.now() + 2000;
      while (received.length < 2 && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 20));
      }

      const seqs = received.map((op) => op.seq);
      expect(seqs).toEqual([first.op.seq, second.op.seq]);
    } finally {
      client.close();
      await server.close();
    }
  });

  it("handles listAnnotationOps rejection in annotations.subscribe without crashing the server", async () => {
    const server = await startTestServer();
    (
      server.store as { listAnnotationOps: typeof server.store.listAnnotationOps }
    ).listAnnotationOps = async () => {
      throw new Error("Simulated SQLite read failure");
    };

    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);

    const client = await connectRpc(server.rpc.wsUrl, server.rpc.token);
    try {
      let streamEnded = false;
      client.ws.on("message", (raw) => {
        const frame = JSON.parse(String(raw)) as { type?: string };
        if (frame.type === "stream-end") streamEnded = true;
      });

      const subRes = await client.call("annotations.subscribe", { sinceSeq: 0 });
      expect(subRes.ok).toBe(true);

      const deadline = Date.now() + 1000;
      while (!streamEnded && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 20));
      }
      expect(streamEnded).toBe(true);
      expect(unhandled).toEqual([]);

      const hello = await client.call("server.hello", {});
      expect(hello.ok).toBe(true);
    } finally {
      process.off("unhandledRejection", onUnhandled);
      client.close();
      await server.close();
    }
  });

  it("restarts prefetch on a second sync for newly discovered PDFs and cancels prefetch + clears all university sessions on wipeAll", async () => {
    const dir = makeTempDir("hayzen-prefetch-rpc-");
    const store = createSqliteSemesterStore({ dataDir: dir });
    const makePdfMat = (id: string, topic: string): CourseMaterial => ({
      id: id as MaterialId,
      courseId: "crs_comp" as CourseId,
      sourceKind: "brightspace_content",
      modulePath: "Week 1",
      title: id,
      fileName: `${id}.pdf`,
      mimeType: "application/pdf",
      byteSize: 0,
      pageCount: 0,
      downloadState: "metadata",
      remoteOrgUnitId: "123",
      remoteTopicId: topic,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
    });

    let firstStarted!: () => void;
    const firstStartedP = new Promise<void>((r) => {
      firstStarted = r;
    });
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((r) => {
      releaseFirst = r;
    });
    const fetchedTopics: string[] = [];
    const clearedUniversities: string[] = [];
    const pdfBytes = pageTreeFixture();

    const bridge: BrightspaceBridge = {
      openSignInWindow: async () => undefined,
      checkSession: async () => true,
      fetchJson: async () => ({ status: 200, data: {}, isJson: true, redirectedToSso: false }),
      fetchBinary: vi.fn(async (_uni, apiPath, signal) => {
        const topic = /topics\/(\d+)\//.exec(apiPath)?.[1] ?? "";
        fetchedTopics.push(topic);
        if (topic === "1" && fetchedTopics.filter((t) => t === "1").length === 1) {
          firstStarted();
          await Promise.race([
            firstGate,
            new Promise<void>((resolve) =>
              signal?.addEventListener("abort", () => resolve(), { once: true }),
            ),
          ]);
          if (signal?.aborted) {
            return {
              status: 0,
              bytes: Buffer.alloc(0),
              contentType: "application/octet-stream",
              redirectedToSso: false,
            };
          }
        }
        return {
          status: 200,
          bytes: pdfBytes,
          contentType: "application/pdf",
          redirectedToSso: false,
        };
      }),
      clearSession: vi.fn(async (uni) => {
        clearedUniversities.push(uni);
      }),
    };

    let syncCount = 0;
    const brightspace: BrightspaceService = {
      status: async () => store.getConnection(),
      reconcileSessionState: async () => undefined,
      connect: async () => store.getConnection(),
      disconnect: async () => store.getConnection(),
      subscribeProgress: () => () => undefined,
      emitProgress: () => undefined,
      syncNow: async () => {
        syncCount += 1;
        await store.applyBrightspaceSync({
          universityId: "carleton",
          courses: [],
          assessments: [],
          sources: [],
          materials:
            syncCount === 1
              ? [makePdfMat("mat_1", "1")]
              : [makePdfMat("mat_1", "1"), makePdfMat("mat_2", "2")],
          proposedChanges: [],
          syncedAt: new Date().toISOString(),
        });
        return { connection: await store.getConnection(), coursesSynced: 0, changesProposed: 0 };
      },
    };

    const rpc = await startRpcServer({
      version: "2.0.0-test",
      dataDir: dir,
      store,
      secrets: createDevFileSecretStore(dir),
      brightspace,
      bridge,
      ai: stubAi,
    });
    const client = await connectRpc(rpc.wsUrl, rpc.token);
    try {
      // Sync #1 lists mat_1 and begins prefetching it.
      const s1 = await client.call("brightspace.syncNow", {});
      expect(s1.ok).toBe(true);
      await firstStartedP;

      // Sync #2 runs while sync #1's prefetch is still in flight and discovers mat_2.
      const s2 = await client.call("brightspace.syncNow", {});
      expect(s2.ok).toBe(true);
      releaseFirst();

      await vi.waitFor(
        async () => {
          const list = await store.listMaterials();
          const m2 = list.find((m) => m.id === "mat_2");
          expect(m2?.downloadState).toBe("indexed");
        },
        { timeout: 10_000 },
      );

      // Switch settings.universityId away from carleton while carleton connection exists, then wipeAll.
      await store.updateSettings({ universityId: "uottawa" as never });
      const wipe = await client.call("data.wipeAll", { confirm: "DELETE_MY_DATA" });
      expect(wipe.ok).toBe(true);
      expect(clearedUniversities).toContain("uottawa");
      expect(clearedUniversities).toContain("carleton");
    } finally {
      client.close();
      await rpc.close();
      await store.close();
    }
  });
});
