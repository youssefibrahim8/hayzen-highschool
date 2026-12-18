import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { SemesterStore } from "../interfaces.js";
import { getMcpToolDescriptors, HAYZEN_TOOLS } from "../tools/registry.js";

function safeTokenMatch(presented: string, expected: string): boolean {
  const a = Buffer.from(presented, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

async function readJsonBody(req: IncomingMessage, maxBytes = 256 * 1024): Promise<unknown> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) throw new Error("Request body too large");
    chunks.push(buf);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

/**
 * Lightweight local HTTP MCP JSON-RPC 2.0 handler (/mcp).
 * Opt-in only, bearer-token gated, strictly read-only student tools (zero external MCP SDK bloat).
 */
export async function handleMcpHttpRequest(
  req: IncomingMessage,
  res: ServerResponse,
  deps: {
    readonly store: SemesterStore;
    readonly getToken: () => Promise<string>;
  },
): Promise<void> {
  const settings = await deps.store.getSettings();
  if (!settings.mcpEnabled) {
    res.writeHead(403, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "Local MCP server is disabled in Hayzen Settings." }));
    return;
  }

  const auth = req.headers.authorization ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  const expected = await deps.getToken();
  if (!token || !safeTokenMatch(token, expected)) {
    res.writeHead(401, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "Invalid or missing MCP bearer token." }));
    return;
  }

  if (req.method !== "POST") {
    res.writeHead(405, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "Method not allowed" }));
    return;
  }

  let body: { id?: unknown; method?: string; params?: Record<string, unknown> };
  try {
    const parsed = await readJsonBody(req);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("Invalid JSON-RPC payload");
    }
    body = parsed as typeof body;
  } catch {
    res.writeHead(400, { "content-type": "application/json" });
    res.end(
      JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }),
    );
    return;
  }

  const id = body.id ?? null;
  const reply = (payload: unknown) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(payload));
  };

  // JSON-RPC notifications (e.g. MCP's `notifications/initialized`) carry no `id` and expect no JSON-RPC error body.
  if (
    typeof body.method === "string" &&
    body.method.startsWith("notifications/") &&
    body.id === undefined
  ) {
    res.writeHead(202);
    res.end();
    return;
  }

  if (body.method === "ping") {
    return reply({ jsonrpc: "2.0", id, result: {} });
  }

  if (body.method === "initialize") {
    return reply({
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: "2024-11-05",
        serverInfo: { name: "hayzen", version: "2.0.0-alpha.3" },
        capabilities: { tools: {} },
      },
    });
  }

  if (body.method === "tools/list") {
    return reply({
      jsonrpc: "2.0",
      id,
      result: { tools: getMcpToolDescriptors() },
    });
  }

  if (body.method === "tools/call") {
    const toolName = typeof body.params?.name === "string" ? body.params.name : "";
    const toolArgs = body.params?.arguments ?? {};
    const tool = HAYZEN_TOOLS.find((t) => t.name === toolName && t.readOnly);
    if (!tool) {
      return reply({
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: `Unknown or non-read-only tool: ${toolName}` },
      });
    }
    const parsed = tool.inputSchema.safeParse(toolArgs);
    if (!parsed.success) {
      return reply({
        jsonrpc: "2.0",
        id,
        error: { code: -32602, message: "Invalid tool arguments", data: parsed.error.issues },
      });
    }
    try {
      const result = await tool.execute(parsed.data as never, deps.store);
      return reply({
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: JSON.stringify(result.data, null, 2) }],
        },
      });
    } catch (err) {
      return reply({
        jsonrpc: "2.0",
        id,
        error: {
          code: -32603,
          message: err instanceof Error ? err.message : "Tool execution failed",
        },
      });
    }
  }

  return reply({
    jsonrpc: "2.0",
    id,
    error: { code: -32601, message: `Unsupported MCP method: ${String(body.method)}` },
  });
}
