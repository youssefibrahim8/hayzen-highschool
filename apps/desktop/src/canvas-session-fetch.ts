import { isCanvasApiPath } from "@hayzen/core/canvas";

// A small isolated-world request, shared with the local fixture tests. It has no access to
// copied cookies, authorization headers, profile APIs, renderer IPC, or cross-origin API redirects.
export function buildCanvasApiScript(origin: string, apiPath: string): string | null {
  if (!isCanvasApiPath(apiPath, origin)) return null;
  const empty = { status: 0, data: null, isJson: false, redirectedToSso: false };
  return `(async () => {
      const noData = ${JSON.stringify(empty)};
      if (location.origin !== ${JSON.stringify(origin)}) return noData;
      try {
        const r = await fetch(${JSON.stringify(apiPath)}, {
          method: "GET",
          mode: "same-origin",
          credentials: "same-origin",
          redirect: "manual",
          headers: { accept: "application/json+canvas-string-ids" },
          signal: AbortSignal.timeout(20_000),
        });
        if (r.type === "opaqueredirect" || r.status === 401 || (r.status >= 300 && r.status < 400)) {
          return { ...noData, status: r.status || 302, redirectedToSso: true };
        }
        const meta = {
          ...noData,
          status: r.status,
          link: r.headers.get("link")?.slice(0, 12_001) ?? undefined,
          retryAfter: r.headers.get("retry-after")?.slice(0, 100) ?? undefined,
          rateLimitRemaining: r.headers.get("x-rate-limit-remaining")?.slice(0, 50) ?? undefined,
        };
        if (r.status !== 200) return meta;
        const type = (r.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
        if (!/^application\\/json(?:\\+canvas-string-ids)?$/.test(type) || !r.body) return meta;
        // Canvas prefixes browser-session JSON with a JS loop to prevent script-tag reads.
        // Strip exactly that prefix and parse as JSON; never run remote text.
        const reader = r.body.getReader();
        const decoder = new TextDecoder();
        let text = "";
        let bytes = 0;
        for (;;) {
          const chunk = await reader.read();
          if (chunk.done) break;
          bytes += chunk.value.byteLength;
          if (bytes > 4 * 1024 * 1024) {
            await reader.cancel();
            return meta;
          }
          text += decoder.decode(chunk.value, { stream: true });
        }
        text += decoder.decode();
        try {
          return { ...meta, data: JSON.parse(text.replace(/^while\\(1\\);/, "")), isJson: true };
        } catch {
          return meta;
        }
      } catch {
        return noData;
      }
    })()`;
}
