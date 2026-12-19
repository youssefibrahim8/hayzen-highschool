import { isMoodleCall } from "@hayzen/core/moodle";
import type { MoodleDriverConfig } from "@hayzen/core";

export function buildMoodleApiScript(config: MoodleDriverConfig, call: string): string | null {
  if (!isMoodleCall(call)) return null;
  const base = config.basePath ?? "";
  const body = JSON.stringify([{ index: 0, ...JSON.parse(call) }]);
  return `(async () => {
    const empty = {status:0, data:null, isJson:false, redirectedToSso:false};
    const expired = {...empty, status:401, redirectedToSso:true};
    if (location.origin !== ${JSON.stringify(config.origin)} ||
        !location.pathname.startsWith(${JSON.stringify(base + "/my/")})) return empty;
    const key = document.querySelector('input[name="sesskey"]')?.value ??
      new URL(document.querySelector('a[href*="/login/logout.php?"]')?.href || location.href).searchParams.get("sesskey");
    if (!key) return expired;
    const url = new URL(${JSON.stringify(base + "/lib/ajax/service.php")},location.origin);
    url.searchParams.set("sesskey",key);
    const r = await fetch(url, {
      method:"POST", mode:"same-origin", credentials:"same-origin", redirect:"manual",
      headers:{"Content-Type":"application/json"}, body:${JSON.stringify(body)},signal:AbortSignal.timeout(20000)
    });
    if (r.type === "opaqueredirect" || r.status === 401) return expired;
    if (r.status !== 200 || !r.headers.get("content-type")?.includes("application/json") || !r.body)
      return {...empty,status:r.status};
    const reader = r.body.getReader();
    const decoder = new TextDecoder();
    let text = "", bytes = 0;
    for (;;) {
      const {value,done} = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 4 * 1024 * 1024) { await reader.cancel(); return empty; }
      text += decoder.decode(value,{stream:true});
    }
    return {...empty,status:200,isJson:true,data:JSON.parse(text + decoder.decode())};
  })()`;
}
