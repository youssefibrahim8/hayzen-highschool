import { randomUUID } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  AnalyticsModel,
  AnalyticsReport,
  type AnalyticsKind,
  type ChatMessage,
  type Connection,
} from "@hayzen/contracts";

type AI = AnalyticsKind<"ai">;
type Campus = AnalyticsKind<"campus">["school"];
type Link = Pick<Connection, "state" | "universityId" | "lastSuccessAt">;
const school = (value: unknown): value is Campus => value === "carleton" || value === "uottawa";
const clock = () => new Date().toISOString().slice(0, 10);
const ids = () => ({
  month: clock().slice(0, 7),
  active: randomUUID(),
  carleton: randomUUID(),
  uottawa: randomUUID(),
});
const endpoint = "https://analytics.hayzen.ca/v1/report";

export class Analytics {
  private readonly file: string;
  private timer?: NodeJS.Timeout;
  private controller?: AbortController;
  private identity?: ReturnType<typeof ids>;
  private day = "";
  private companion = false;
  private errors = 0;
  private readonly startup = Math.round(process.uptime() * 1000);
  private readonly reportedSchools = new Set<Campus>();
  private readonly batches = new Map<string, AnalyticsReport>();
  private readonly threads = new Map<string, Set<string>>();
  private retry: AnalyticsReport[] = [];
  private sending = false;
  readonly available: boolean;
  constructor(
    dir: string,
    private version: string | undefined,
    private readonly post: typeof fetch = fetch,
  ) {
    this.file = join(dir, "reporting.json");
    this.available =
      !!version &&
      process.env.DO_NOT_TRACK !== "1" &&
      process.env.HAYZEN_TELEMETRY_ENABLED !== "false" &&
      !process.env.CI &&
      !process.env.HAYZEN_BENCHMARK_EXIT;
  }

  configure(share: boolean | null) {
    if (!share || !this.available) {
      this.close();
      if (share === false)
        try {
          rmSync(this.file, { force: true });
        } catch {}
      return;
    }
    if (this.controller) return;
    this.controller = new AbortController();
    this.activity();
    this.runtime();
    this.timer = setInterval(() => {
      this.activity();
      void this.flush();
    }, 120000);
    this.timer.unref();
  }
  close() {
    clearInterval(this.timer);
    this.controller?.abort();
    delete this.controller;
    delete this.identity;
    this.day = "";
    this.errors = 0;
    this.companion = false;
    this.batches.clear();
    this.threads.clear();
    this.reportedSchools.clear();
    this.retry = [];
  }
  get enabled() {
    return !!this.controller;
  }
  private activity() {
    if (!this.enabled) return;
    const day = clock();
    if (day === this.day) return;
    this.day = day;
    this.companion = false;
    const month = day.slice(0, 7);
    if (this.identity?.month !== month) {
      this.identity = ids();
      try {
        const saved = JSON.parse(readFileSync(this.file, "utf8"));
        if (
          saved.month === month &&
          ["active", "carleton", "uottawa"].every((k) => typeof saved[k] === "string")
        )
          this.identity = saved;
      } catch {}
      try {
        writeFileSync(this.file, JSON.stringify(this.identity), { mode: 0o600 });
      } catch {}
      this.retry = this.retry.filter((r) => r.kind !== "active" && r.kind !== "campus");
      this.reportedSchools.clear();
      this.batches.delete("carleton");
      this.batches.delete("uottawa");
    }
    this.activeReport();
  }
  private activeReport() {
    if (!this.identity || !this.version) return;
    const p = process.platform;
    this.batches.set("active", {
      kind: "active",
      id: this.identity.active,
      version: this.version,
      companion: this.companion,
      platform: p === "linux" || p === "darwin" || p === "win32" ? p : "other",
    });
  }
  paired() {
    if (!this.enabled || this.companion) return;
    this.companion = true;
    this.activeReport();
  }
  private runtime() {
    this.batches.set("runtime", {
      kind: "runtime",
      id: randomUUID(),
      startupMs: this.startup,
      rssMiB: Math.round(process.memoryUsage.rss() / 1048576),
      errors: this.errors,
    });
  }
  error() {
    if (!this.enabled) return;
    this.errors++;
    const current = this.batches.get("runtime");
    if (current?.kind === "runtime") current.errors = this.errors;
    else this.batches.set("runtime", { kind: "runtime", id: randomUUID(), errors: this.errors });
  }
  campuses(origin: string, links: readonly Link[]) {
    if (!this.identity || origin !== "real") return;
    for (const { universityId: id, lastSuccessAt } of links) {
      if (!lastSuccessAt || !school(id) || this.reportedSchools.has(id)) continue;
      this.reportedSchools.add(id);
      this.batches.set(id, { kind: "campus", id: this.identity[id], school: id });
    }
  }
  sync(id: unknown, links: readonly Link[], ms: number) {
    if (!this.enabled || !school(id)) return;
    const key = "sync:" + id;
    const old = this.batches.get(key);
    const r =
      old?.kind === "sync"
        ? old
        : {
            kind: "sync" as const,
            id: randomUUID(),
            school: id,
            ok: 0,
            reauth: 0,
            failed: 0,
            ms: 0,
          };
    if (links.some((c) => c.state === "needs_reauth")) r.reauth++;
    else if (
      !links.length ||
      links.some((c) => c.state === "error") ||
      !links.some((c) => c.state === "connected")
    )
      r.failed++;
    else r.ok++;
    r.ms += Math.round(ms);
    this.batches.set(key, r);
  }
  turn(
    provider: AI["provider"],
    modelName: string,
    thread: string,
    usage: NonNullable<ChatMessage["usage"]>,
    tools: number,
    ms: number,
    firstMs: number | undefined,
    status: "ok" | "failed" | "stopped" | "limit",
  ) {
    if (!this.enabled) return;
    const model = AnalyticsModel.safeParse(modelName || "default").data ?? "custom";
    const effort = usage.effort ?? "default";
    const key = [provider, model, effort].join("/");
    const old = this.batches.get(key);
    const r: AI =
      old?.kind === "ai"
        ? old
        : {
            kind: "ai",
            id: randomUUID(),
            provider,
            model,
            effort,
            turns: 0,
            sessions: this.threads.has(key) ? 0 : 1,
            conversations: 0,
            failures: 0,
            stopped: 0,
            limits: 0,
            tools: 0,
            toolErrors: 0,
            ms: 0,
            firstMs: 0,
            firstCount: 0,
            input: 0,
            inputs: 0,
            output: 0,
            outputs: 0,
            cached: 0,
            cacheReports: 0,
            reasoning: 0,
            reasoningReports: 0,
            images: 0,
            imageTokens: 0,
            imageReports: 0,
          };
    const threads = this.threads.get(key) ?? new Set<string>();
    if (!threads.has(thread)) r.conversations++;
    threads.add(thread);
    this.threads.set(key, threads);
    r.turns++;
    if (status === "failed" || status === "limit") r.failures++;
    if (status === "limit") r.limits++;
    if (status === "stopped") r.stopped++;
    r.tools += tools;
    r.toolErrors += usage.toolErrors;
    r.images += usage.images;
    r.ms += Math.round(ms);
    if (firstMs !== undefined) {
      r.firstMs += Math.round(firstMs);
      r.firstCount++;
    }
    for (const [field, count] of [
      ["input", "inputs"],
      ["output", "outputs"],
      ["cached", "cacheReports"],
      ["reasoning", "reasoningReports"],
      ["imageTokens", "imageReports"],
    ] as const) {
      if (usage[field] !== undefined) {
        r[field] += usage[field];
        r[count]++;
      }
    }
    this.batches.set(key, r);
  }
  preview() {
    return {
      available: this.available,
      enabled: this.enabled,
      pending: [...this.retry, ...this.batches.values()].flatMap((r) => {
        const result = AnalyticsReport.safeParse(r);
        return result.success ? [result.data] : [];
      }),
    };
  }
  async flush() {
    const controller = this.controller;
    if (!controller || this.sending) return;
    this.sending = true;
    const reports = this.preview().pending;
    this.retry = [];
    this.batches.clear();
    this.errors = 0;
    try {
      for (const r of reports) {
        if (controller.signal.aborted) break;
        try {
          const response = await this.post(endpoint, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(r),
            redirect: "error",
            credentials: "omit",
            signal: AbortSignal.any([controller.signal, AbortSignal.timeout(6000)]),
          });
          await response.body?.cancel();
          if (response.ok || response.status === 400) continue;
        } catch {}
        if (!controller.signal.aborted && this.retry.length < 20) this.retry.push(r);
      }
    } finally {
      this.sending = false;
    }
  }
}
