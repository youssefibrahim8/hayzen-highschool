import { afterEach, expect, it } from "vitest";
import { type AnnotationId, type MaterialId, type OfflineInkReplay } from "@hayzen/contracts";
import { cleanupTempDirs, connectRpc, startTestServer } from "../test-support.js";
import { createNotebook, updateNotebook } from "../materials/notebooks.js";

afterEach(cleanupTempDirs);
const stroke = {
  color: "#1d4ed8",
  width: 0.002,
  points: [
    [0.2, 0.1],
    [0.6, 0.8],
  ] as [number, number][],
};
const id = "off_01234567890123456789abcdefabcdef" as AnnotationId;
function pair(server: Awaited<ReturnType<typeof startTestServer>>, name: string) {
  const p = server.rpc.pairing;
  return p.redeemPairingGrant(p.createPairingGrant().code, name, "web").deviceToken;
}
it("pins only opted-in notebook paper and ink, binds each copy to the current device/workspace, and replays idempotently", async () => {
  const server = await startTestServer();
  const desktop = await connectRpc(server.rpc.wsUrl, server.rpc.token);
  const tablet = await connectRpc(server.rpc.wsUrl, pair(server, "Synthetic tablet"));
  const second = await connectRpc(server.rpc.wsUrl, pair(server, "Another synthetic tablet"));
  try {
    const note = await createNotebook(server.store, {
      title: "Synthetic algebra notes",
      paper: "grid",
    });
    await server.store.upsertAnnotation({
      materialId: note.id,
      pageNumber: 1,
      kind: "ink",
      strokes: [stroke],
      comment: "Do not copy margin text",
    });
    await server.store.upsertAnnotation({
      materialId: note.id,
      pageNumber: 1,
      kind: "ai_note",
      layer: "ai",
      comment: "Do not copy AI note",
    });
    const response = await tablet.call("notebooks.offlineSnapshot", { id: note.id });
    expect(response.ok).toBe(true);
    if (!response.ok) return;
    const result = response.result as {
      binding: string;
      notebook: { layout: string; pages: [{ key: string }]; ink: unknown[] };
    };
    expect(result.notebook).toMatchObject({
      title: "Synthetic algebra notes",
      materialId: note.id,
      pages: [{ paper: "grid" }],
    });
    expect(result.notebook.ink).toEqual([expect.objectContaining({ page: 1, strokes: [stroke] })]);
    expect(Object.keys(result.notebook).sort()).toEqual([
      "ink",
      "layout",
      "materialId",
      "pages",
      "title",
    ]);
    expect(JSON.stringify(result)).not.toContain("Do not copy");
    await expect(desktop.call("notebooks.offlineSnapshot", { id: note.id })).resolves.toMatchObject(
      { ok: false, error: { code: "Unauthorized" } },
    );
    const replay: OfflineInkReplay & { binding: string } = {
      binding: result.binding,
      materialId: note.id,
      layout: result.notebook.layout,
      id,
      page: 1,
      pageKey: result.notebook.pages[0].key,
      stroke,
    };
    await expect(second.call("notebooks.replayOfflineInk", replay)).resolves.toMatchObject({
      ok: false,
      error: { code: "Conflict" },
    });
    await expect(
      tablet.call("notebooks.replayOfflineInk", { ...replay, pageKey: "someone_elses_page" }),
    ).resolves.toMatchObject({ ok: false, error: { code: "Conflict" } });
    await expect(tablet.call("notebooks.replayOfflineInk", replay)).resolves.toMatchObject({
      ok: true,
      result: { result: "applied" },
    });
    await expect(tablet.call("notebooks.replayOfflineInk", replay)).resolves.toMatchObject({
      ok: true,
      result: { result: "already_applied" },
    });
    await expect(
      tablet.call("notebooks.replayOfflineInk", { ...replay, stroke: { ...stroke, width: 0.005 } }),
    ).resolves.toMatchObject({ ok: false, error: { code: "Conflict" } });
    const saved = await server.store.listAnnotations({ materialId: note.id });
    expect(saved.filter((a) => a.id === id)).toEqual([
      expect.objectContaining({ pageNumber: 1, strokes: [stroke] }),
    ]);
    // The persisted journal contains one upsert, not one per retry.
    expect(
      (await server.store.listAnnotationOps(0, note.id)).filter((a) => a.annotationId === id),
    ).toHaveLength(1);
  } finally {
    tablet.close();
    second.close();
    desktop.close();
    await server.close();
  }
});

it("rejects a changed layout and rotates the offline binding across a real workspace wipe", async () => {
  const server = await startTestServer();
  const oldToken = pair(server, "Synthetic original");
  const tablet = await connectRpc(server.rpc.wsUrl, oldToken);
  const desktop = await connectRpc(server.rpc.wsUrl, server.rpc.token);
  try {
    const note = await createNotebook(server.store, { title: "Retained draft", paper: "lined" });
    const response = await tablet.call("notebooks.offlineSnapshot", { id: note.id });
    expect(response.ok).toBe(true);
    if (!response.ok) return;
    const result = response.result as {
      binding: string;
      notebook: { layout: string; pages: [{ key: string }] };
    };
    await updateNotebook(server.store, { id: note.id, pages: [{ paper: "grid" }] });
    const replay = {
      binding: result.binding,
      materialId: note.id,
      layout: result.notebook.layout,
      id,
      page: 1,
      pageKey: result.notebook.pages[0].key,
      stroke,
    };
    await expect(tablet.call("notebooks.replayOfflineInk", replay)).resolves.toMatchObject({
      ok: false,
      error: { code: "Conflict" },
    });
    expect(await server.store.listAnnotations({ materialId: note.id })).toEqual([]);
    const generation = await server.store.offlineWorkspaceGeneration();
    await expect(
      desktop.call("data.wipeAll", { confirm: "DELETE_MY_DATA" }),
    ).resolves.toMatchObject({ ok: true });
    expect(await tablet.closed).toBe(4401);
    expect(await server.store.offlineWorkspaceGeneration()).not.toBe(generation);
    await expect(connectRpc(server.rpc.wsUrl, oldToken)).rejects.toBe(401);
    const device = await connectRpc(server.rpc.wsUrl, pair(server, "Synthetic replacement"));
    try {
      const replacement = await device.call("notebooks.offlineBinding", {});
      expect(replacement).toMatchObject({
        ok: true,
        result: { binding: expect.not.stringMatching(result.binding) },
      });
      await expect(device.call("notebooks.replayOfflineInk", replay)).resolves.toMatchObject({
        ok: false,
        error: { code: "Conflict" },
      });
    } finally {
      device.close();
    }
  } finally {
    tablet.close();
    desktop.close();
    await server.close();
  }
});

it("does not pin PDFs, and declines snapshots beyond the bounded ink budget", async () => {
  const server = await startTestServer();
  try {
    const pdf = await server.store.upsertMaterial({
      id: "mat_synthetic_download" as MaterialId,
      title: "Synthetic slides",
      fileName: "fixture.pdf",
      mimeType: "application/pdf",
      modulePath: "",
      sourceKind: "local_import",
      pageCount: 1,
      downloadState: "cached",
      byteSize: 12,
      createdAt: "2026-10-01T12:00:00Z",
      updatedAt: "2026-10-01T12:00:00Z",
    });
    await expect(server.store.offlineNotebookSnapshot(pdf!.id as MaterialId)).rejects.toMatchObject(
      { code: "NotFound" },
    );
    const note = await createNotebook(server.store, { title: "Large sample", paper: "blank" });
    const oversized = Array.from({ length: 500 }, () => ({
      ...stroke,
      points: Array.from({ length: 500 }, () => [0.2, 0.7] as [number, number]),
    }));
    await server.store.upsertAnnotation({
      materialId: note.id,
      pageNumber: 1,
      kind: "ink",
      strokes: oversized,
    });
    await expect(server.store.offlineNotebookSnapshot(note.id)).rejects.toMatchObject({
      code: "Invalid",
    });
  } finally {
    await server.close();
  }
});
