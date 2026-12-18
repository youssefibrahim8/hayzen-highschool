import { HayzenRpcError } from "@hayzen/contracts/protocol";
import type { MaterialId } from "@hayzen/contracts";
import { beforeEach, describe, expect, it } from "vitest";
import type { RpcTransport, TransportStatus } from "~/rpc/client";
import { AnnotationSync } from "./annotations";
import { eraserHits } from "./ink";

/** A transport the test switches on and off, recording what reached the "desktop". */
function fakeTransport() {
  let status: TransportStatus = { kind: "reconnecting", attempt: 1, retryInMs: 1000 };
  const listeners = new Set<(s: TransportStatus) => void>();
  const sent: Array<{ method: string; params: unknown }> = [];
  const transport = {
    mode: "live",
    get status() {
      return status;
    },
    onStatus(l: (s: TransportStatus) => void) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    async call(method: string, params: unknown) {
      if (status.kind !== "open") throw new HayzenRpcError("Unavailable", "offline");
      sent.push({ method, params });
      return method === "annotations.list" ? [] : {};
    },
    subscribe: () => () => undefined,
    stream: () => () => undefined,
    fileUrl: () => null,
  } as unknown as RpcTransport;
  return {
    transport,
    sent,
    setOnline(online: boolean) {
      status = online
        ? { kind: "open", serverVersion: "t" }
        : { kind: "reconnecting", attempt: 1, retryInMs: 1000 };
      for (const l of listeners) l(status);
    },
  };
}

const flush = () => new Promise((r) => setTimeout(r, 0));
const mat = "mat_1" as MaterialId;
const stroke = {
  color: "#000",
  width: 0.002,
  points: [
    [0.1, 0.1],
    [0.2, 0.2],
  ] as Array<[number, number]>,
};

beforeEach(() => {
  const store = new Map<string, string>();
  globalThis.localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  } as Storage;
});

describe("AnnotationSync", () => {
  it("keeps ink written offline on the page and sends it, in order, when the desktop is back", async () => {
    const fake = fakeTransport();
    const sync = new AnnotationSync(fake.transport);
    sync.watch(mat, () => undefined);

    const a = sync.add({ materialId: mat, pageNumber: 1, kind: "ink", strokes: [stroke] });
    const b = sync.add({ materialId: mat, pageNumber: 2, kind: "ink", strokes: [stroke] });
    expect(sync.snapshot(mat).map((x) => x.id)).toEqual([a.id, b.id]);
    expect(sync.pending).toBe(2);

    // A reload (e.g. the app relaunching) still finds the queue.
    expect(JSON.parse(localStorage.getItem("hayzen.ipad.pendingInk")!)).toHaveLength(2);

    fake.setOnline(true);
    await flush();
    await flush();
    const upserts = fake.sent
      .filter((s) => s.method === "annotations.upsert")
      .map((s) => (s.params as { id: string }).id);
    expect(upserts).toEqual([a.id, b.id]);
    expect(sync.pending).toBe(0);
  });

  it("drops a stroke erased before it was ever sent instead of sending it and then a delete", async () => {
    const fake = fakeTransport();
    const sync = new AnnotationSync(fake.transport);
    sync.watch(mat, () => undefined);
    const a = sync.add({ materialId: mat, pageNumber: 1, kind: "ink", strokes: [stroke] });
    sync.remove(mat, a.id);
    expect(sync.pending).toBe(0);
    fake.setOnline(true);
    await flush();
    expect(fake.sent.filter((s) => s.method !== "annotations.list")).toEqual([]);
  });

  it("deletes a stroke erased while the desktop is still saving it, so it doesn't come back", async () => {
    const fake = fakeTransport();
    fake.setOnline(true);
    const sync = new AnnotationSync(fake.transport);
    sync.watch(mat, () => undefined);
    const a = sync.add({ materialId: mat, pageNumber: 1, kind: "ink", strokes: [stroke] });
    // The upsert is on the wire now; erase before it lands.
    sync.remove(mat, a.id);
    await flush();
    await flush();
    const writes = fake.sent.filter((s) => s.method !== "annotations.list").map((s) => s.method);
    expect(writes).toEqual(["annotations.upsert", "annotations.delete"]);
    expect(sync.pending).toBe(0);
  });
});

describe("eraserHits", () => {
  it("touches a stroke within its radius and misses one just beyond it", () => {
    const ann = {
      strokes: [
        {
          color: "#000",
          width: 0.002,
          points: [
            [0.1, 0.5],
            [0.9, 0.5],
          ],
        },
      ],
      rects: [],
    } as never;
    expect(eraserHits(ann, [0.5, 0.505], 0.01, 1)).toBe(true);
    expect(eraserHits(ann, [0.5, 0.53], 0.01, 1)).toBe(false);
    // On a tall page the same vertical fraction is a longer distance.
    expect(eraserHits(ann, [0.5, 0.508], 0.01, 1.4)).toBe(false);
  });
});
