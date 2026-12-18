import { createServer } from "node:http";
import { createHmac, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { AnalyticsReport } from "./telemetry.ts";
import { initialize, retain, save, sql, universities } from "./store.mjs";

const privacy = readFileSync("privacy.html");
const names = { carleton: "Carleton University", uottawa: "University of Ottawa" };
const buckets = new Map();
let salt = randomBytes(32);
setInterval(() => {
  buckets.clear();
  salt = randomBytes(32);
}, 60000).unref();

function allowed(req) {
  const key = createHmac("sha256", salt)
    .update(String(req.headers["x-real-ip"] || req.socket.remoteAddress))
    .digest("hex");
  const n = buckets.get(key) || 0;
  if (n >= 300 || (!n && buckets.size >= 10000)) return false;
  buckets.set(key, n + 1);
  return true;
}

await initialize();
await retain();
setInterval(() => retain().catch(() => console.error("Retention failed")), 3600000).unref();

createServer({ requestTimeout: 10000, headersTimeout: 10000 }, async (req, res) => {
  function reply(status, body = "") {
    res.writeHead(status, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Security-Policy":
        "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
    });
    res.end(body);
  }
  try {
    if (req.method === "GET" || req.method === "HEAD") {
      if (req.url === "/health") {
        await sql`select 1`;
        return reply(200, "ok");
      }
      if (req.url === "/privacy") return reply(200, privacy);
      if (req.url === "/") {
        const rows = await universities();
        return reply(
          200,
          `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
        <title>Hayzen at universities</title><style>body{color-scheme:light dark;font:17px/1.55 system-ui;max-width:38rem;margin:9vh auto;padding:1.4rem}li{padding:.7rem 0;border-bottom:1px solid #8886}</style>
        <a href="https://hayzen.ca">Hayzen</a><h1>Where students use Hayzen</h1>
        <p>Reporting installations with a synced university last month. Counts start at 20 and round down to the nearest ten. One student may use several devices.</p>
        ${rows.length ? `<ul>${rows.map((r) => `<li>${names[r.school]} · ${r.installs}+ installations (${r.month})</li>`).join("")}</ul>` : "<p>No universities have reached the reporting threshold for last month.</p>"}
        <a href="/privacy">How usage sharing works</a> · <a href="https://github.com/omaribrahim6/hayzen/blob/main/CONTRIBUTING-UNIVERSITIES.md">Help maintain a university</a></html>`,
        );
      }
    }
    if (req.method !== "POST" || req.url !== "/v1/report") return reply(404);
    if (!allowed(req)) return reply(429);
    if (req.headers["content-type"]?.split(";")[0]?.trim() !== "application/json")
      return reply(415);
    let size = 0;
    const chunks = [];
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 4096) return reply(413);
      chunks.push(chunk);
    }
    let json;
    try {
      json = JSON.parse(Buffer.concat(chunks).toString());
    } catch {
      return reply(400);
    }
    const parsed = AnalyticsReport.safeParse(json);
    if (!parsed.success) return reply(400);
    await save(parsed.data);
    return reply(204);
  } catch {
    return reply(503);
  }
}).listen(8080);
