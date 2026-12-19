import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { SemesterStore } from "../interfaces.js";
import { getMcpToolDescriptors, HAYZEN_TOOLS } from "../tools/registry.js";

export function safeTokenMatch(presented: string, expected: string): boolean {
  const a = Buffer.from(presented, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export async function readJsonBody(req: IncomingMessage, maxBytes = 256 * 1024): Promise<unknown> {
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

const PROTOCOL_VERSIONS = new Set(["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"]);

export type McpRpcResult =
  | { readonly result: unknown }
  | {
      readonly error: { readonly code: number; readonly message: string; readonly data?: unknown };
    };

/** Shared stateless JSON-RPC 2.0 over HTTP dispatcher for Hayzen's MCP endpoints. */
export async function handleMcpJsonRpc(
  req: IncomingMessage,
  res: ServerResponse,
  opts: {
    readonly serverInfo: { readonly name: string; readonly version: string };
    readonly defaultProtocolVersion: string;
    readonly listTools: () => readonly unknown[];
    readonly callTool: (name: unknown, args: unknown) => Promise<McpRpcResult>;
  },
): Promise<void> {
  if (req.method !== "POST") {
    res.writeHead(405, { allow: "POST", "content-type": "application/json" });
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
    if (res.writableEnded || res.destroyed) return;
    res.writeHead(400, { "content-type": "application/json" });
    res.end(
      JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }),
    );
    return;
  }

  // JSON-RPC notifications (e.g. MCP's `notifications/initialized`) carry no `id` and expect no JSON-RPC body.
  if (
    typeof body.method === "string" &&
    body.method.startsWith("notifications/") &&
    body.id === undefined
  ) {
    if (!res.writableEnded && !res.destroyed) res.writeHead(202).end();
    return;
  }

  const id = body.id ?? null;
  const reply = (payload: McpRpcResult) => {
    if (res.writableEnded || res.destroyed) return;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ jsonrpc: "2.0", id, ...payload }));
  };

  switch (body.method) {
    case "ping":
      return reply({ result: {} });
    case "initialize": {
      const requested = body.params?.protocolVersion;
      const protocolVersion =
        typeof requested === "string" && PROTOCOL_VERSIONS.has(requested)
          ? requested
          : opts.defaultProtocolVersion;
      return reply({
        result: {
          protocolVersion,
          serverInfo: opts.serverInfo,
          capabilities: { tools: {} },
        },
      });
    }
    case "tools/list":
      return reply({ result: { tools: opts.listTools() } });
    case "tools/call":
      return reply(await opts.callTool(body.params?.name, body.params?.arguments ?? {}));
    default:
      return reply({
        error: { code: -32601, message: `Unsupported MCP method: ${String(body.method)}` },
      });
  }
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

  await handleMcpJsonRpc(req, res, {
    serverInfo: { name: "hayzen", version: "2.0.0-alpha.3" },
    defaultProtocolVersion: "2024-11-05",
    listTools: getMcpToolDescriptors,
    async callTool(rawName, rawArgs) {
      const toolName = typeof rawName === "string" ? rawName : "";
      const tool = HAYZEN_TOOLS.find((t) => t.name === toolName && t.readOnly);
      if (!tool) {
        return { error: { code: -32601, message: `Unknown or non-read-only tool: ${toolName}` } };
      }
      const parsed = tool.inputSchema.safeParse(rawArgs);
      if (!parsed.success) {
        return {
          error: { code: -32602, message: "Invalid tool arguments", data: parsed.error.issues },
        };
      }
      try {
        const result = await tool.execute(parsed.data as never, deps.store);
        return {
          result: { content: [{ type: "text", text: JSON.stringify(result.data, null, 2) }] },
        };
      } catch (err) {
        return {
          error: {
            code: -32603,
            message: err instanceof Error ? err.message : "Tool execution failed",
          },
        };
      }
    },
  });
}
