import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DeskView, MaterialId } from "@hayzen/contracts";
import { importLocalMaterial } from "../materials/service.js";
import {
  cleanupTempDirs,
  connectRpc,
  makeTempDir,
  startTestServer,
  stubAi,
} from "../test-support.js";
import {
  CURSOR_STALE_MS,
  INSTALL_TICKET_TTL_MS,
  LAN_MARKER_FILE,
  MAX_FAILED_REDEEMS,
  PAIRING_GRANT_TTL_MS,
  createPairingService,
  listLanAddresses,
  listRankedLanAddresses,
} from "./pairing.js";

afterEach(() => cleanupTempDirs());

const T0 = Date.parse("2026-11-20T14:00:00.000Z");

function makeClock(start = T0) {
  let now = start;
  return {
    now: () => now,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe("pairing grants", () => {
  it("mints short-lived six-digit codes that redeem exactly once", () => {
    const clock = makeClock();
    const pairing = createPairingService({ dataDir: makeTempDir(), now: clock.now });

    const grant = pairing.createPairingGrant();
    expect(grant.code).toMatch(/^[0-9]{6}$/);
    expect(Date.parse(grant.expiresAt)).toBe(T0 + PAIRING_GRANT_TTL_MS);
    expect(pairing.createPairingGrant().code).not.toBe(grant.code);

    const device = pairing.redeemPairingGrant(grant.code, "  Omar's iPad\u0007 ", "iPadOS");
    expect(device.deviceId).toMatch(/^dev_[a-f0-9]{16}$/);
    expect(device.deviceToken).toMatch(/^hzd_[A-Za-z0-9_-]{43}$/);
    expect(device.deviceName).toBe("Omar's iPad");
    expect(device.platform).toBe("ipados");

    expect(() => pairing.redeemPairingGrant(grant.code, "Second iPad", "ipados")).toThrow(
      expect.objectContaining({ code: "Unauthorized" }),
    );
    expect(() => pairing.redeemPairingGrant("not-a-real-code-at-all", "x", "ios")).toThrow(
      expect.objectContaining({ code: "Unauthorized" }),
    );
    expect(pairing.listDevices()).toHaveLength(1);
  });

  it("accepts a code typed with a space or dash", () => {
    const pairing = createPairingService();
    const spaced = pairing.createPairingGrant().code;
    expect(
      pairing.redeemPairingGrant(` ${spaced.slice(0, 3)} ${spaced.slice(3)} `, "iPad", "ipados")
        .deviceName,
    ).toBe("iPad");
    const dashed = pairing.createPairingGrant().code;
    expect(
      pairing.redeemPairingGrant(`${dashed.slice(0, 3)}-${dashed.slice(3)}`, "iPad 2", "ipados")
        .deviceName,
    ).toBe("iPad 2");
  });

  it("burns every outstanding code after too many wrong guesses", () => {
    const pairing = createPairingService();
    const grant = pairing.createPairingGrant();
    const wrong = grant.code === "000000" ? "000001" : "000000";
    for (let i = 1; i < MAX_FAILED_REDEEMS; i++) {
      expect(() => pairing.redeemPairingGrant(wrong, "x", "ios")).toThrow(
        /Invalid or already used/,
      );
    }
    expect(() => pairing.redeemPairingGrant(wrong, "x", "ios")).toThrow(/Too many wrong codes/);
    expect(() => pairing.redeemPairingGrant(grant.code, "iPad", "ipados")).toThrow(
      /Invalid or already used/,
    );

    // A fresh QR code works again.
    expect(
      pairing.redeemPairingGrant(pairing.createPairingGrant().code, "iPad", "ipados").deviceName,
    ).toBe("iPad");
  });

  it("expires grants after the 5-minute TTL and burns them on failed attempts", () => {
    const clock = makeClock();
    const pairing = createPairingService({ now: clock.now });

    const stillValid = pairing.createPairingGrant();
    clock.advance(PAIRING_GRANT_TTL_MS - 1);
    expect(pairing.redeemPairingGrant(stillValid.code, "Tablet", "android").platform).toBe(
      "android",
    );

    const expired = pairing.createPairingGrant();
    clock.advance(PAIRING_GRANT_TTL_MS);
    expect(() => pairing.redeemPairingGrant(expired.code, "Tablet", "android")).toThrow(/expired/);

    // A grant consumed by a malformed redeem (missing name) cannot be retried.
    const burned = pairing.createPairingGrant();
    expect(() => pairing.redeemPairingGrant(burned.code, "   ", "ios")).toThrow(
      expect.objectContaining({ code: "Invalid" }),
    );
    expect(() => pairing.redeemPairingGrant(burned.code, "iPhone", "ios")).toThrow(/already used/);

    expect(
      pairing.redeemPairingGrant(pairing.createPairingGrant().code, "Fridge", "toaster-os")
        .platform,
    ).toBe("other");
  });
});

describe("paired device tokens", () => {
  it("persists only SHA-256 hashes atomically and verifies tokens", () => {
    const dir = makeTempDir();
    const clock = makeClock();
    const pairing = createPairingService({ dataDir: dir, now: clock.now });
    const devices = ["iPad Pro", "iPad mini", "Pixel Tablet"].map((name) =>
      pairing.redeemPairingGrant(pairing.createPairingGrant().code, name, "ipados"),
    );

    // Every token resolves to its own device (no early-exit or first-match bias).
    for (const d of devices)
      expect(pairing.verifyDeviceToken(d.deviceToken)?.deviceId).toBe(d.deviceId);

    const tampered =
      devices[0]!.deviceToken.slice(0, -1) + (devices[0]!.deviceToken.endsWith("A") ? "B" : "A");
    for (const bad of [
      tampered,
      "",
      "hzd_",
      devices[0]!.deviceToken.slice(4),
      `${devices[0]!.deviceToken}x`,
      "x".repeat(10_000),
    ]) {
      expect(pairing.verifyDeviceToken(bad)).toBeNull();
    }

    const filePath = join(dir, "paired-devices.json");
    const raw = readFileSync(filePath, "utf8");
    for (const d of devices) {
      expect(raw).not.toContain(d.deviceToken);
      expect(raw).toContain(createHash("sha256").update(d.deviceToken).digest("hex"));
    }
    expect(readdirSync(dir).filter((f) => f.endsWith(".tmp"))).toEqual([]);
    if (process.platform !== "win32") expect(statSync(filePath).mode & 0o777).toBe(0o600);

    // Public listing never leaks hashes.
    const listed = pairing.listDevices();
    expect(listed).toHaveLength(3);
    for (const d of listed)
      expect(Object.keys(d).sort()).toEqual([
        "deviceId",
        "deviceName",
        "lastSeenAt",
        "pairedAt",
        "platform",
      ]);

    // Survives restart.
    const reloaded = createPairingService({ dataDir: dir, now: clock.now });
    expect(reloaded.verifyDeviceToken(devices[2]!.deviceToken)?.deviceName).toBe("Pixel Tablet");
  });

  it("updates lastSeenAt on verification", () => {
    const clock = makeClock();
    const pairing = createPairingService({ dataDir: makeTempDir(), now: clock.now });
    const d = pairing.redeemPairingGrant(pairing.createPairingGrant().code, "iPad", "ipados");
    clock.advance(90_000);
    expect(pairing.verifyDeviceToken(d.deviceToken)?.lastSeenAt).toBe(
      new Date(T0 + 90_000).toISOString(),
    );
    expect(pairing.listDevices()[0]!.pairedAt).toBe(new Date(T0).toISOString());
  });

  it("revokes devices durably and tolerates a corrupt store file", () => {
    const dir = makeTempDir();
    const pairing = createPairingService({ dataDir: dir });
    const keep = pairing.redeemPairingGrant(pairing.createPairingGrant().code, "Keep", "ipados");
    const drop = pairing.redeemPairingGrant(pairing.createPairingGrant().code, "Drop", "ipados");

    expect(pairing.revokeDevice(drop.deviceId)).toBe(true);
    expect(pairing.revokeDevice(drop.deviceId)).toBe(false);
    expect(pairing.verifyDeviceToken(drop.deviceToken)).toBeNull();
    expect(pairing.verifyDeviceToken(keep.deviceToken)).not.toBeNull();

    const reloaded = createPairingService({ dataDir: dir });
    expect(reloaded.verifyDeviceToken(drop.deviceToken)).toBeNull();
    expect(reloaded.listDevices().map((d) => d.deviceName)).toEqual(["Keep"]);

    writeFileSync(join(dir, "paired-devices.json"), "{not json");
    expect(createPairingService({ dataDir: dir }).listDevices()).toEqual([]);
  });
});

describe("listLanAddresses", () => {
  it("keeps private IPv4 LAN addresses and drops loopback, link-local, internal, and IPv6", () => {
    const iface = (address: string, family: string | number, internal = false) =>
      ({
        address,
        family,
        internal,
        netmask: "255.255.255.0",
        mac: "00:00:00:00:00:00",
        cidr: null,
      }) as never;
    const addrs = listLanAddresses({
      lo: [iface("127.0.0.1", "IPv4", true), iface("::1", "IPv6", true)],
      wifi: [iface("192.168.1.42", "IPv4"), iface("fe80::1", "IPv6")],
      ethernet: [iface("10.0.0.7", 4), iface("169.254.10.20", "IPv4")],
      vpn: [iface("192.168.1.42", "IPv4")],
      down: undefined,
    });
    expect(addrs).toEqual(["10.0.0.7", "192.168.1.42"]);
    expect(Array.isArray(listLanAddresses())).toBe(true);
  });

  it("ranks Wi-Fi and Ethernet ahead of Tailscale and virtual adapters (WSL, Hyper-V, Docker)", () => {
    const iface = (address: string) =>
      ({
        address,
        family: "IPv4",
        internal: false,
        netmask: "255.255.255.0",
        mac: "00:00:00:00:00:00",
        cidr: null,
      }) as never;
    const ranked = listRankedLanAddresses({
      "vEthernet (WSL (Hyper-V firewall))": [iface("172.24.80.1")],
      docker0: [iface("172.17.0.1")],
      Tailscale: [iface("100.88.12.34")],
      Ethernet: [iface("10.0.0.5")],
      "Wi-Fi": [iface("192.168.1.42")],
    });
    expect(ranked.map((r) => [r.kind, r.label, r.address])).toEqual([
      ["wifi", "Wi-Fi", "192.168.1.42"],
      ["ethernet", "Ethernet", "10.0.0.5"],
      ["vpn", "Tailscale", "100.88.12.34"],
      ["virtual", "docker0", "172.17.0.1"],
      ["virtual", "vEthernet (WSL (Hyper-V firewall))", "172.24.80.1"],
    ]);
  });
});

describe("desk link views", () => {
  const pane = (pageNumber: number, offset = 0) => ({
    materialId: "mat_demo_fsm",
    pageNumber,
    offset,
  });

  it("broadcasts view changes and prunes stale or revoked devices", () => {
    const clock = makeClock();
    const pairing = createPairingService({ now: clock.now });
    const ipad = pairing.redeemPairingGrant(pairing.createPairingGrant().code, "iPad", "ipados");
    const seen: DeskView[] = [];
    const unsubscribe = pairing.subscribeDeskViews((v) => seen.push(v));

    pairing.updateDeskView({
      deviceId: ipad.deviceId,
      deviceName: ipad.deviceName,
      panes: [pane(3)],
    });
    clock.advance(1_000);
    pairing.updateDeskView({
      deviceId: ipad.deviceId,
      deviceName: ipad.deviceName,
      panes: [pane(4, 0.5), { materialId: "nb_1", pageNumber: 2 }],
    });
    expect(seen.map((v) => v.panes[0]!.pageNumber)).toEqual([3, 4]);
    expect(pairing.getDeskViews()).toEqual([
      {
        deviceId: ipad.deviceId,
        deviceName: "iPad",
        panes: [pane(4, 0.5), { materialId: "nb_1", pageNumber: 2, offset: 0 }],
        updatedAt: new Date(T0 + 1_000).toISOString(),
      },
    ]);

    for (const panes of [
      [],
      [pane(1), pane(2), pane(3)],
      [{ materialId: "", pageNumber: 1 }],
      [pane(0)],
      [pane(1.5)],
      [pane(1, 2)],
      "nope",
    ]) {
      expect(() =>
        pairing.updateDeskView({ deviceId: ipad.deviceId, deviceName: "iPad", panes }),
      ).toThrow();
    }

    clock.advance(CURSOR_STALE_MS + 1);
    expect(pairing.getDeskViews()).toEqual([]);

    pairing.updateDeskView({ deviceId: ipad.deviceId, deviceName: "iPad", panes: [pane(5)] });
    pairing.revokeDevice(ipad.deviceId);
    expect(pairing.getDeskViews()).toEqual([]);

    unsubscribe();
    pairing.updateDeskView({ deviceId: "desktop", deviceName: "Desktop", panes: [pane(1)] });
    expect(seen).toHaveLength(3);
  });
});

describe("HTTP pairing → paired device access", () => {
  it("pairs over HTTP, then lets the device stream files, sync over /rpc, and share its desk view until revoked", async () => {
    const server = await startTestServer();
    const { rpc } = server;
    const desktop = { authorization: `Bearer ${rpc.token}` };
    const json = { "content-type": "application/json" };
    try {
      // ── Grant (desktop launch token only) ──
      expect((await fetch(`${rpc.httpUrl}/pair/grant`, { method: "POST" })).status).toBe(401);
      const hostile = await fetch(`${rpc.httpUrl}/pair/grant`, {
        method: "POST",
        headers: { ...desktop, origin: "https://evil.example" },
      });
      expect(hostile.status).toBe(403);

      const preflight = await fetch(`${rpc.httpUrl}/pair/grant`, {
        method: "OPTIONS",
        headers: { origin: "app://hayzen" },
      });
      expect(preflight.status).toBe(204);
      expect(preflight.headers.get("access-control-allow-origin")).toBe("app://hayzen");
      expect(preflight.headers.get("access-control-allow-headers")).toContain("authorization");

      const grantRes = await fetch(`${rpc.httpUrl}/pair/grant`, {
        method: "POST",
        headers: { ...desktop, origin: "app://hayzen" },
      });
      expect(grantRes.status).toBe(200);
      expect(grantRes.headers.get("access-control-allow-origin")).toBe("app://hayzen");
      const grant = (await grantRes.json()) as {
        code: string;
        expiresAt: string;
        lanUrls: string[];
        qrPayload: string;
      };
      expect(grant.lanUrls).toEqual([]); // loopback-bound server never advertises unreachable LAN URLs
      expect(Date.parse(grant.expiresAt)).toBeGreaterThan(Date.now());
      const qr = new URL(grant.qrPayload);
      expect(qr.protocol).toBe("hayzen:");
      expect(qr.searchParams.get("code")).toBe(grant.code);

      // ── Redeem (single use) ──
      const redeem = (code: string) =>
        fetch(`${rpc.httpUrl}/pair/redeem`, {
          method: "POST",
          headers: json,
          body: JSON.stringify({ code, deviceName: "Study iPad", platform: "ipados" }),
        });
      const redeemedRes = await redeem(grant.code);
      expect(redeemedRes.status).toBe(200);
      const paired = (await redeemedRes.json()) as {
        deviceId: string;
        deviceToken: string;
        wsPath: string;
        filesPath: string;
      };
      expect(paired).toMatchObject({ wsPath: "/rpc", filesPath: "/files" });
      const replay = await redeem(grant.code);
      expect(replay.status).toBe(401);
      expect(((await replay.json()) as { code: string }).code).toBe("Unauthorized");
      const badBody = await fetch(`${rpc.httpUrl}/pair/redeem`, {
        method: "POST",
        headers: json,
        body: "[1,2]",
      });
      expect(badBody.status).toBe(400);
      await badBody.arrayBuffer();

      const device = { authorization: `Bearer ${paired.deviceToken}` };

      // ── Device management stays desktop-only ──
      const deviceListing = await fetch(`${rpc.httpUrl}/devices`, { headers: device });
      expect(deviceListing.status).toBe(401);
      await deviceListing.arrayBuffer();
      const listed = (await (
        await fetch(`${rpc.httpUrl}/devices`, { headers: desktop })
      ).json()) as {
        devices: Array<Record<string, unknown>>;
      };
      expect(listed.devices).toHaveLength(1);
      expect(listed.devices[0]).toMatchObject({
        deviceId: paired.deviceId,
        deviceName: "Study iPad",
        platform: "ipados",
      });
      expect(JSON.stringify(listed)).not.toContain("tokenHash");

      // ── Paired device streams a PDF blob with byte ranges ──
      const mat = await importLocalMaterial(server.dir, server.store, {
        fileName: "notes.txt",
        mimeType: "text/plain",
        content: "paired-device-bytes",
        isBase64: false,
      });
      const ranged = await fetch(`${rpc.httpUrl}/files/${mat.sha256}`, {
        headers: { ...device, range: "bytes=0-5" },
      });
      expect(ranged.status).toBe(206);
      expect(await ranged.text()).toBe("paired");
      const viaQuery = await fetch(
        `${rpc.httpUrl}/files/${mat.sha256}?token=${encodeURIComponent(paired.deviceToken)}`,
      );
      expect(viaQuery.status).toBe(200);
      await viaQuery.arrayBuffer();

      // ── Paired device syncs annotations over /rpc with least privilege ──
      const client = await connectRpc(rpc.wsUrl, paired.deviceToken);
      const hello = await client.call("server.hello");
      expect(hello.ok).toBe(true);
      const wipe = await client.call("data.wipeAll");
      expect(wipe.ok).toBe(false);
      if (!wipe.ok) expect(wipe.error.code).toBe("Unauthorized");
      const reveal = await client.call("mcp.revealConfig");
      expect(reveal.ok).toBe(false);

      const upsert = await client.call("annotations.upsert", {
        materialId: "mat_demo_fsm",
        pageNumber: 1,
        kind: "highlight",
        color: "green",
        tag: "key",
        quote: "Mealy machine",
        deviceId: "desktop", // spoof attempt: server attributes the op to the verified device instead
      });
      expect(upsert.ok).toBe(true);
      if (upsert.ok) {
        const { op } = upsert.result as { op: { deviceId: string; seq: number } };
        expect(op.deviceId).toBe(paired.deviceId);
        const ops = await server.store.listAnnotationOps(op.seq - 1, "mat_demo_fsm" as MaterialId);
        expect(ops[0]!.deviceId).toBe(paired.deviceId);
      }

      // ── Desk link: each side hears the other's view live, never its own ──
      const desktopClient = await connectRpc(rpc.wsUrl, rpc.token, "app://hayzen");
      expect((await desktopClient.call("desk.subscribe")).ok).toBe(true);
      expect((await client.call("desk.subscribe")).ok).toBe(true);
      const moved = await client.call("desk.update", {
        panes: [{ materialId: "mat_demo_fsm", pageNumber: 2, offset: 0.25 }],
        deviceName: "Spoofed",
      });
      expect(moved.ok).toBe(true);
      expect(
        (
          await client.call("desk.update", {
            panes: [{ materialId: "mat_demo_fsm", pageNumber: -1 }],
          })
        ).ok,
      ).toBe(false);
      await vi.waitFor(() => expect(desktopClient.events).toHaveLength(1));
      expect(desktopClient.events[0]!.event).toMatchObject({
        deviceId: paired.deviceId,
        deviceName: "Study iPad",
        panes: [{ materialId: "mat_demo_fsm", pageNumber: 2, offset: 0.25 }],
      });
      expect(
        (
          await desktopClient.call("desk.update", {
            panes: [{ materialId: "mat_demo_fsm", pageNumber: 7 }],
          })
        ).ok,
      ).toBe(true);
      await vi.waitFor(() => expect(client.events).toHaveLength(1));
      expect(client.events[0]!.event).toMatchObject({
        deviceId: "desktop",
        panes: [{ pageNumber: 7 }],
      });

      // ── Ask Hayzen from the device: only conversations it started ──
      const thread = await server.store.createThread("Desktop-only planning");
      const foreign = await client.call("chat.send", {
        threadId: thread.id,
        prompt: "Show me this thread",
      });
      expect(foreign.ok).toBe(false);
      if (!foreign.ok) expect(foreign.error.code).toBe("Unauthorized");
      const stopForeign = await client.call("chat.cancel", { threadId: thread.id });
      expect(stopForeign.ok).toBe(false);
      const streamChat = vi.spyOn(stubAi, "streamChat");
      const asked = await client.call("chat.send", {
        prompt: "What is a Mealy machine?",
        providerId: "ollama",
        model: "anything",
      });
      expect(asked.ok).toBe(true);
      // The desktop picks the provider; a device can't reach a disabled one.
      expect(streamChat.mock.calls[0]![0]).not.toHaveProperty("providerId");
      expect(streamChat.mock.calls[0]![0]).not.toHaveProperty("model");
      streamChat.mockRestore();

      // ── Revocation disconnects and locks the device out everywhere ──
      const revoke = await fetch(`${rpc.httpUrl}/devices/${paired.deviceId}`, {
        method: "DELETE",
        headers: desktop,
      });
      expect(revoke.status).toBe(200);
      expect(await client.closed).toBe(4401);
      const again = await fetch(`${rpc.httpUrl}/devices/${paired.deviceId}`, {
        method: "DELETE",
        headers: desktop,
      });
      expect(again.status).toBe(404);
      await again.arrayBuffer();

      const lockedFile = await fetch(`${rpc.httpUrl}/files/${mat.sha256}`, { headers: device });
      expect(lockedFile.status).toBe(401);
      await lockedFile.arrayBuffer();
      await expect(connectRpc(rpc.wsUrl, paired.deviceToken)).rejects.toBe(401);

      // Desktop launch token keeps full access on the same socket path.
      expect((await desktopClient.call("settings.get")).ok).toBe(true);
      desktopClient.close();

      expect(existsSync(join(server.dir, "paired-devices.json"))).toBe(true);
    } finally {
      await server.close();
    }
  });

  it("toggles the dedicated companion-only LAN listener live without exposing desktop admin or MCP routes", async () => {
    const server = await startTestServer();
    const { rpc } = server;
    const desktop = { authorization: `Bearer ${rpc.token}` };
    const json = { "content-type": "application/json" };
    try {
      // Loopback-only by default.
      const before = (await (
        await fetch(`${rpc.httpUrl}/pair/status`, { headers: desktop })
      ).json()) as {
        lanEnabled: boolean;
        lanPort: number | null;
      };
      expect(before).toMatchObject({ lanEnabled: false, lanPort: null });
      expect(existsSync(join(server.dir, LAN_MARKER_FILE))).toBe(false);

      // Keep a desktop WS open across the LAN toggle to verify loopback never drops.
      const desktopWs = await connectRpc(rpc.wsUrl, rpc.token, "app://hayzen");

      // Turn on LAN pairing via desktop-only endpoint.
      const enabledRes = await fetch(`${rpc.httpUrl}/pair/lan`, {
        method: "POST",
        headers: { ...desktop, ...json },
        body: JSON.stringify({ enabled: true }),
      });
      expect(enabledRes.status).toBe(200);
      const enabled = (await enabledRes.json()) as {
        lanEnabled: boolean;
        lanPort: number | null;
        lanUrls: string[];
      };
      expect(enabled.lanEnabled).toBe(true);
      expect(enabled.lanPort).toBeGreaterThan(0);
      expect(existsSync(join(server.dir, LAN_MARKER_FILE))).toBe(true);

      const lanBase = `http://127.0.0.1:${enabled.lanPort}`;

      // LAN listener serves the iPad app, blocks desktop admin routes & /mcp, and rejects the desktop launch token.
      expect((await fetch(`${lanBase}/ipad/manifest.webmanifest`)).status).toBe(200);
      expect((await fetch(`${lanBase}/mcp`)).status).toBe(403);
      expect(
        (await fetch(`${lanBase}/pair/grant`, { method: "POST", headers: desktop })).status,
      ).toBe(403);
      expect(
        (
          await fetch(`${lanBase}/pair/lan`, {
            method: "POST",
            headers: { ...desktop, ...json },
            body: '{"enabled":false}',
          })
        ).status,
      ).toBe(403);
      expect((await fetch(`${lanBase}/devices`, { headers: desktop })).status).toBe(403);
      await expect(connectRpc(`ws://127.0.0.1:${enabled.lanPort}/rpc`, rpc.token)).rejects.toBe(
        401,
      );

      // Mint grant on loopback, redeem + connect over the LAN listener.
      const grant = (await (
        await fetch(`${rpc.httpUrl}/pair/grant`, { method: "POST", headers: desktop })
      ).json()) as {
        code: string;
        lanEnabled: boolean;
        lanPort: number;
      };
      expect(grant.lanEnabled).toBe(true);
      expect(grant.lanPort).toBe(enabled.lanPort);

      const redeemed = (await (
        await fetch(`${lanBase}/pair/redeem`, {
          method: "POST",
          headers: json,
          body: JSON.stringify({ code: grant.code, deviceName: "iPad", platform: "ipados" }),
        })
      ).json()) as { deviceToken: string };
      const ipadWs = await connectRpc(
        `ws://127.0.0.1:${enabled.lanPort}/rpc`,
        redeemed.deviceToken,
      );
      expect((await ipadWs.call("server.hello")).ok).toBe(true);

      // Turning LAN off disconnects paired devices with 1001 (preserving their token), removes marker, and leaves desktop WS open.
      const disabledRes = await fetch(`${rpc.httpUrl}/pair/lan`, {
        method: "POST",
        headers: { ...desktop, ...json },
        body: JSON.stringify({ enabled: false }),
      });
      expect(disabledRes.status).toBe(200);
      expect(await ipadWs.closed).toBe(1001);
      expect(existsSync(join(server.dir, LAN_MARKER_FILE))).toBe(false);
      expect((await desktopWs.call("settings.get")).ok).toBe(true);
      desktopWs.close();
    } finally {
      await server.close();
    }
  });
});

describe("/ipad companion app hosting", () => {
  function fakeWebBuild(): string {
    const dir = makeTempDir("hayzen-web-dist-");
    mkdirSync(join(dir, "assets"), { recursive: true });
    writeFileSync(join(dir, "ipad.html"), "<!doctype html><title>iPad</title>");
    writeFileSync(join(dir, "index.html"), "<!doctype html><title>Desktop</title>");
    writeFileSync(join(dir, "assets", "ipad-abc123.js"), "console.log(1)");
    writeFileSync(join(dir, "secret.txt"), "not for tablets");
    return dir;
  }

  it("serves only the iPad page, its hashed assets and a manifest whose start URL can carry an install ticket", async () => {
    const server = await startTestServer({ companionAppDir: fakeWebBuild() });
    const base = server.rpc.httpUrl;
    try {
      const redirect = await fetch(`${base}/ipad?code=abc`, { redirect: "manual" });
      expect(redirect.status).toBe(308);
      expect(redirect.headers.get("location")).toBe("/ipad/?code=abc");

      const page = await fetch(`${base}/ipad/`);
      expect(page.status).toBe(200);
      expect(page.headers.get("cache-control")).toBe("no-store");
      expect(page.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
      expect(await page.text()).toContain("<title>iPad</title>");

      const asset = await fetch(`${base}/ipad/assets/ipad-abc123.js`);
      expect(asset.status).toBe(200);
      expect(asset.headers.get("content-type")).toContain("text/javascript");
      expect(asset.headers.get("cache-control")).toContain("immutable");

      // The rest of the desktop build, and anything outside it, stays unreachable.
      expect((await fetch(`${base}/ipad/index.html`)).status).toBe(200);
      expect(await (await fetch(`${base}/ipad/index.html`)).text()).toContain(
        "<title>iPad</title>",
      );
      expect((await fetch(`${base}/ipad/secret.txt`)).status).toBe(404);
      expect((await fetch(`${base}/ipad/assets/..%2Fsecret.txt`)).status).toBe(404);
      expect((await fetch(`${base}/ipad/assets/..%2F..%2Fpaired-devices.json`)).status).toBe(404);
      expect((await fetch(`${base}/ipad/`, { method: "POST" })).status).toBe(405);

      const manifest = (await (
        await fetch(
          `${base}/ipad/manifest.webmanifest?start=${encodeURIComponent("/ipad/?install=AbCdEf123_-x")}`,
        )
      ).json()) as {
        start_url: string;
        scope: string;
        display: string;
      };
      expect(manifest).toMatchObject({
        start_url: "/ipad/?install=AbCdEf123_-x",
        scope: "/ipad/",
        display: "standalone",
      });
      const hostile = (await (
        await fetch(
          `${base}/ipad/manifest.webmanifest?start=${encodeURIComponent("https://evil.example/")}`,
        )
      ).json()) as { start_url: string };
      expect(hostile.start_url).toBe("/ipad/");
    } finally {
      await server.close();
    }
  });

  it("says the iPad app isn't built instead of serving nothing", async () => {
    const server = await startTestServer();
    try {
      const res = await fetch(`${server.rpc.httpUrl}/ipad/`);
      expect(res.status).toBe(503);
      expect(await res.text()).toContain("pnpm --filter @hayzen/web build");
    } finally {
      await server.close();
    }
  });

  it("hands a paired Safari tab's pairing to the Home Screen app once, retiring the Safari token", async () => {
    const server = await startTestServer();
    const { rpc } = server;
    const json = { "content-type": "application/json" };
    try {
      const grant = (await (
        await fetch(`${rpc.httpUrl}/pair/grant`, {
          method: "POST",
          headers: { authorization: `Bearer ${rpc.token}` },
        })
      ).json()) as { code: string };
      const safari = (await (
        await fetch(`${rpc.httpUrl}/pair/redeem`, {
          method: "POST",
          headers: json,
          body: JSON.stringify({ code: grant.code, deviceName: "iPad", platform: "ipados" }),
        })
      ).json()) as { deviceId: string; deviceToken: string };

      // Only a paired device can mint an install ticket; the desktop token and strangers can't.
      expect((await fetch(`${rpc.httpUrl}/pair/install`, { method: "POST" })).status).toBe(401);
      expect(
        (
          await fetch(`${rpc.httpUrl}/pair/install`, {
            method: "POST",
            headers: { authorization: `Bearer ${rpc.token}` },
          })
        ).status,
      ).toBe(401);
      const ticketRes = await fetch(`${rpc.httpUrl}/pair/install`, {
        method: "POST",
        headers: { authorization: `Bearer ${safari.deviceToken}` },
      });
      expect(ticketRes.status).toBe(200);
      const { ticket } = (await ticketRes.json()) as { ticket: string };
      expect(ticket).toMatch(/^[A-Za-z0-9_-]{24}$/);

      const safariWs = await connectRpc(`${rpc.wsUrl}`, safari.deviceToken);
      const installed = (await (
        await fetch(`${rpc.httpUrl}/pair/redeem`, {
          method: "POST",
          headers: json,
          body: JSON.stringify({ installTicket: ticket }),
        })
      ).json()) as { deviceId: string; deviceToken: string };
      expect(installed.deviceId).toBe(safari.deviceId);
      expect(installed.deviceToken).not.toBe(safari.deviceToken);
      expect(await safariWs.closed).toBe(4401);

      await expect(connectRpc(`${rpc.wsUrl}`, safari.deviceToken)).rejects.toBe(401);
      const homeWs = await connectRpc(`${rpc.wsUrl}`, installed.deviceToken);
      expect((await homeWs.call("server.hello")).ok).toBe(true);
      homeWs.close();

      const reuse = await fetch(`${rpc.httpUrl}/pair/redeem`, {
        method: "POST",
        headers: json,
        body: JSON.stringify({ installTicket: ticket }),
      });
      expect(reuse.status).toBe(401);
      expect(server.rpc.pairing.listDevices()).toHaveLength(1);
    } finally {
      await server.close();
    }
  });
});

describe("install tickets", () => {
  it("expire after an hour and die with a revoked device", () => {
    const clock = makeClock();
    const pairing = createPairingService({ now: clock.now });
    const device = pairing.redeemPairingGrant(pairing.createPairingGrant().code, "iPad", "ipados");

    const stale = pairing.createInstallTicket(device.deviceId);
    expect(Date.parse(stale.expiresAt)).toBe(T0 + INSTALL_TICKET_TTL_MS);
    clock.advance(INSTALL_TICKET_TTL_MS);
    expect(() => pairing.redeemInstallTicket(stale.code)).toThrow(
      expect.objectContaining({ code: "Unauthorized" }),
    );

    const revoked = pairing.createInstallTicket(device.deviceId);
    pairing.revokeDevice(device.deviceId);
    expect(() => pairing.redeemInstallTicket(revoked.code)).toThrow(
      expect.objectContaining({ code: "Unauthorized" }),
    );
    expect(() => pairing.createInstallTicket(device.deviceId)).toThrow(
      expect.objectContaining({ code: "Unauthorized" }),
    );
  });
});
