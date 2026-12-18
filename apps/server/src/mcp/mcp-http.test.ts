import { afterEach, describe, expect, it } from "vitest";
import { cleanupTempDirs, connectRpc, startTestServer } from "../test-support.js";

afterEach(() => {
  cleanupTempDirs();
});

describe("MCP HTTP protocol compliance & read-only enforcement", () => {
  it("accepts notifications/initialized without error, answers ping, and rejects write tools", async () => {
    const server = await startTestServer();
    const client = await connectRpc(server.rpc.wsUrl, server.rpc.token);
    try {
      await client.call("mcp.setEnabled", { enabled: true });
      const revealed = await client.call("mcp.revealConfig", {});
      expect(revealed.ok).toBe(true);
      const token = (revealed as { ok: true; result: { token: string } }).result.token;
      const headers = {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      };

      const initRes = await fetch(`${server.rpc.httpUrl}/mcp`, {
        method: "POST",
        headers,
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
      });
      expect(initRes.status).toBe(200);

      // Standard MCP clients send notifications/initialized right after initialize
      const notifRes = await fetch(`${server.rpc.httpUrl}/mcp`, {
        method: "POST",
        headers,
        body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
      });
      expect(notifRes.status).toBe(202);

      // Ping health check
      const pingRes = await fetch(`${server.rpc.httpUrl}/mcp`, {
        method: "POST",
        headers,
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "ping" }),
      });
      expect(pingRes.status).toBe(200);
      const pingBody = (await pingRes.json()) as { result?: unknown; error?: unknown };
      expect(pingBody.error).toBeUndefined();
      expect(pingBody.result).toEqual({});

      // Write tools (including tool_call and propose_change) must remain blocked on MCP
      for (const forbidden of [
        "propose_change",
        "tool_call",
        "annotation_add_ai_note",
        "flashcard_create_batch",
      ]) {
        const callRes = await fetch(`${server.rpc.httpUrl}/mcp`, {
          method: "POST",
          headers,
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 3,
            method: "tools/call",
            params: { name: forbidden, arguments: {} },
          }),
        });
        const body = (await callRes.json()) as { error?: { code: number } };
        expect(body.error?.code).toBe(-32601);
      }
    } finally {
      client.close();
      await server.close();
    }
  });
});
