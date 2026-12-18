import { afterEach, expect, it, vi } from "vitest";
import { LiveRpcClient } from "./client";
import { PROTOCOL_VERSION } from "@hayzen/contracts/protocol";
import { providerList } from "../components/chat/providerList";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("keeps the picker populated across navigation, stalled saves and out-of-order refreshes", async () => {
  vi.useFakeTimers();
  const requests: { id: string; method: string }[] = [];
  function respond(index: number, result: unknown) {
    socket.onmessage({
      data: JSON.stringify({ type: "response", id: requests[index]!.id, ok: true, result }),
    });
  }
  const socket = {
    readyState: WebSocket.OPEN,
    onopen: () => {},
    onmessage: (_event: { data: string }) => {},
    close: vi.fn(),
    send(frame: string) {
      requests.push(JSON.parse(frame));
      if (requests.length === 1) respond(0, { protocolVersion: PROTOCOL_VERSION, version: "test" });
    },
  };
  vi.stubGlobal(
    "WebSocket",
    class {
      static OPEN = 1;
      constructor() {
        return socket;
      }
    },
  );
  const client = new LiveRpcClient(async () => ({ wsUrl: "ws://127.0.0.1/rpc", token: "" }));
  client.start();
  await Promise.resolve();
  socket.onopen();
  await vi.advanceTimersByTimeAsync(0);
  const settings = providerList(client);
  const initial = settings.refresh();
  const claude = { id: "claude_cli", enabled: true, model: "default" };
  respond(1, [claude]);
  await initial;
  const save = expect(
    client.call("ai.provider.save", { id: "agy_cli", enabled: true }),
  ).rejects.toThrow(/timed out/);
  const ask = providerList(client);
  const stale = ask.refresh();
  expect(ask.snapshot().providers).toEqual([claude]);
  const fresh = settings.refresh();
  const chatGpt = { id: "chatgpt_oauth", enabled: true, hasKey: true };
  respond(4, [claude, chatGpt]);
  await fresh;
  respond(3, []);
  await stale;
  expect(ask.snapshot().providers).toEqual([claude, chatGpt]);
  const stalled = ask.refresh();
  await vi.advanceTimersByTimeAsync(8_000);
  await Promise.all([save, stalled]);
  expect(ask.snapshot().providers).toEqual([claude, chatGpt]);
  expect(ask.snapshot().error).toMatch(/refresh/);
  const retry = ask.refresh();
  respond(6, [claude]);
  await retry;
  expect(settings.snapshot()).toEqual({ providers: [claude], error: null });
  const beforeWipe = ask.refresh();
  settings.clear();
  respond(7, [claude]);
  await beforeWipe;
  expect(ask.snapshot().providers).toEqual([]);
  client.stop();
});

async function rejectHello(code: "Internal" | "Unavailable") {
  vi.useFakeTimers();
  const message = "The local database could not be opened.";
  const close = vi.fn((code: number) => socket.onclose({ code }));
  const socket = {
    readyState: WebSocket.OPEN,
    onopen: () => {},
    onclose: (_event: { code: number }) => {},
    onmessage: (_event: { data: string }) => {},
    send(frame: string) {
      const { id, method } = JSON.parse(frame);
      expect(method).toBe("server.hello");
      socket.onmessage({
        data: JSON.stringify({ type: "response", id, ok: false, error: { code, message } }),
      });
    },
    close,
  };
  vi.stubGlobal(
    "WebSocket",
    class {
      static OPEN = 1;
      constructor() {
        return socket;
      }
    },
  );
  const client = new LiveRpcClient(async () => ({ wsUrl: "ws://127.0.0.1/rpc", token: "" }));
  client.start();
  await Promise.resolve();
  socket.onopen();
  await vi.advanceTimersByTimeAsync(0);
  return { client, close, message };
}

it("shows a local startup failure until the user retries", async () => {
  const { client, close, message } = await rejectHello("Internal");
  expect(close).toHaveBeenCalledWith(1000, expect.any(String));
  await vi.advanceTimersByTimeAsync(30_000);
  expect(client.status).toEqual({ kind: "startup-error", message });
  await expect(client.call("semester.get")).rejects.toThrow();
  client.retryNow();
  expect(client.status.kind).toBe("connecting");
  client.stop();
});

it("uses a browser-valid close code and retries transient handshake failures", async () => {
  const { client, close } = await rejectHello("Unavailable");
  expect(close).toHaveBeenCalledWith(1000, expect.any(String));
  expect(client.status.kind).toBe("reconnecting");
  client.stop();
});
