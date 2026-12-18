import type { StudyBlock } from "@hayzen/contracts";
import { useEffect, useId, useRef, useState } from "react";
import { bisect, practice } from "@hayzen/core/practice";
import { acquirePdf, loadPdfJs, pageTextRuns } from "~/pdf/pdfjs";

type Block<T> = Extract<StudyBlock, { type: T }>;
export function Bisection({ b }: { b: Block<"bisection"> }) {
  const [domain, set] = useState(b.domain);
  const [round, go] = useState(0);
  const [left, right] = domain;
  let result;
  try {
    result = bisect(b.formula, left, right, round);
  } catch (err) {
    result = err instanceof Error ? err.message : "Cannot evaluate this expression.";
  }
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-4">
        {domain.map((value, i) => (
          <label key={i}>
            {i ? "Right" : "Left"}{" "}
            <input
              aria-label={i ? "Right endpoint" : "Left endpoint"}
              type="number"
              step="any"
              value={value}
              className="w-24 rounded border border-line bg-background p-1"
              onChange={(e) => {
                const v = Number(e.target.value);
                set(i ? [left, v] : [v, right]);
                go(0);
              }}
            />
          </label>
        ))}
      </div>
      {typeof result === "string" ? (
        <p>{result}</p>
      ) : (
        <>
          <Plot
            b={{
              type: "plot",
              kind: "line",
              title: "Bisection",
              formula: b.formula,
              domain,
              shade: [result.lo, result.hi],
            }}
          />
          <p>
            Round {result.round} · [{result.lo}, {result.hi}]
          </p>
          <p>
            Midpoint {result.mid} · f(m) = {Number(result.value.toPrecision(6))}
            {result.value === 0 ? " · Root found" : ""}
          </p>
          <div className="flex gap-4 text-brand-ink">
            <button onClick={() => go(0)}>Reset</button>
            <button disabled={round === 0} onClick={() => go(round - 1)}>
              Previous
            </button>
            <button
              disabled={round >= 40 || result.value === 0 || result.round < round}
              onClick={() => go(round + 1)}
            >
              Keep the sign-changing half
            </button>
          </div>
        </>
      )}
      <p className="text-xs text-fg-muted">
        Requires a continuous function on the selected interval.
      </p>
    </div>
  );
}

export function Plot({ b }: { b: Block<"plot"> }) {
  const [a, set] = useState(b.parameter ?? 1);
  const [min, max] = b.domain ?? [-5, 5];
  const points: Array<[number, number] | null> = [...(b.points ?? [])];
  if (b.formula) {
    try {
      const fn = practice(b.formula, true);
      for (let i = 0; i <= 120; i++) {
        const x = min + ((max - min) * i) / 120;
        try {
          points.push([x, fn.sample(x, a)]);
        } catch {
          points.push(null);
        }
      }
    } catch {
      return <p>Check the expression · {b.formula}</p>;
    }
  }
  const data = points.filter((p): p is [number, number] => !!p);
  if (!data.length) return <p>No finite samples for {b.formula}.</p>;
  const xs = data.map((p) => p[0]),
    ys = data.map((p) => p[1]);
  const low = Math.min(...xs),
    high = Math.max(...xs),
    bottom = Math.min(0, ...ys),
    top = Math.max(0, ...ys);
  const bar = b.kind === "bar" || b.kind === "histogram";
  const width = bar ? 436 / data.length : 0;
  const x = (n: number) =>
    low === high ? 268 : 50 + width / 2 + ((n - low) / (high - low)) * (436 - width);
  const y = (n: number) => 210 - (184 * (n - bottom)) / (top - bottom || 1);
  const fmt = (n: number) => String(Number(n.toPrecision(4)));
  const shade = b.shade;
  return (
    <>
      <svg className="w-full text-brand-ink" viewBox="0 0 540 246" role="img" aria-label={b.title}>
        <g stroke="currentColor" opacity=".3">
          <path d={`M50 26V210H486 M50 ${y(0)}H486`} />
          {low < 0 && high > 0 && <path d={`M${x(0)} 26V210`} />}
        </g>
        <g fill="currentColor" fontSize="12">
          <text x="46" y="27" textAnchor="end">
            {fmt(top)}
          </text>
          <text x="46" y="210" textAnchor="end">
            {fmt(bottom)}
          </text>
          <text x="50" y="232">
            {fmt(low)}
          </text>
          <text x="486" textAnchor="end" y="232">
            {fmt(high)}
          </text>
        </g>
        {b.kind === "line" && (
          <path
            stroke="currentColor"
            strokeWidth="2.5"
            fill="none"
            d={points
              .map((p, i) => (p ? (points[i - 1] ? "L" : "M") + x(p[0]) + " " + y(p[1]) : ""))
              .join(" ")}
          />
        )}
        {data.map(([u, v], i) => {
          const w = b.kind === "bar" ? width * 0.72 : width;
          return (
            <g key={i} fill="currentColor">
              <title>
                {fmt(u)}, {fmt(v)}
              </title>
              {shade && u >= shade[0] && u <= shade[1] && (
                <path
                  d={`M${x(u)} ${y(0)}V${y(v)}`}
                  opacity=".18"
                  stroke="currentColor"
                  strokeWidth={436 / data.length + 1}
                />
              )}
              {bar ? (
                <rect
                  x={x(u) - w / 2}
                  width={w}
                  y={Math.min(y(v), y(0))}
                  height={Math.abs(y(v) - y(0))}
                  stroke="var(--background)"
                  strokeWidth=".7"
                />
              ) : (
                <circle
                  cx={x(u)}
                  cy={y(v)}
                  r={b.kind === "scatter" ? 4 : 3}
                  className={b.formula ? "opacity-0 hover:opacity-100" : ""}
                />
              )}
            </g>
          );
        })}
      </svg>
      {b.formula && (
        <div className="flex flex-wrap items-center gap-3">
          <code>{b.formula}</code>
          {/\ba\b/.test(b.formula) && (
            <label className="flex items-center gap-2">
              a = {a}
              <input
                type="range"
                min={Math.min(-10, a)}
                max={Math.max(10, a)}
                step=".1"
                value={a}
                onChange={(e) => set(Number(e.target.value))}
              />
            </label>
          )}
        </div>
      )}
    </>
  );
}

export function Diagram({ b }: { b: Block<"diagram"> }) {
  const id = useId().replace(/[^a-z0-9]/gi, "");
  const levels = b.nodes.map(() => 0);
  const pending = new Set(b.nodes.map((_, i) => i));
  while (pending.size) {
    const ready = [...pending].filter((i) => !b.edges.some(([a, z]) => z === i && pending.has(a)));
    if (!ready.length) {
      for (const i of pending) levels[i] = i;
      break;
    }
    for (const i of ready) {
      pending.delete(i);
      levels[i] = Math.max(0, ...b.edges.filter(([, z]) => z === i).map(([a]) => levels[a]! + 1));
    }
  }
  const cols = levels.map((l) => levels.filter((n) => n === l).length);
  const width = Math.max(360, Math.max(...cols) * 190);
  const xy = levels.map((l, i) => ({
    x: ((levels.slice(0, i).filter((n) => n === l).length + 0.5) * width) / cols[i]!,
    y: 32 + l * 108,
  }));
  return (
    <div className="overflow-x-auto">
      <svg
        role="img"
        aria-label={b.title}
        className="mx-auto text-fg-muted"
        width={width}
        height={Math.max(...levels) * 108 + 66}
      >
        <defs>
          <marker id={id} markerWidth="8" markerHeight="8" refX="7" refY="3" orient="auto">
            <path d="M0 0L7 3L0 6Z" fill="currentColor" />
          </marker>
        </defs>
        {b.edges.map(([i, j, label], k) => {
          const a = xy[i]!,
            z = xy[j]!,
            middle = (a.y + z.y) / 2;
          return (
            <g key={k}>
              <path
                d={`M${a.x} ${a.y + 22} V${middle} H${z.x} V${z.y - 24}`}
                stroke="currentColor"
                fill="none"
                markerEnd={"url(#" + id + ")"}
              />
              <text x={(a.x + z.x) / 2 + 4} y={middle - 5} fontSize="12" fill="currentColor">
                {label}
              </text>
            </g>
          );
        })}
        {xy.map(({ x, y }, i) => (
          <g key={i}>
            <rect
              x={x - 86}
              y={y - 22}
              width="172"
              height="44"
              rx="7"
              fill="var(--background)"
              stroke="currentColor"
            />
            <foreignObject x={x - 82} y={y - 21} width="164" height="42">
              <div className="flex h-full items-center justify-center overflow-auto text-center text-xs text-fg">
                {b.nodes[i]}
              </div>
            </foreignObject>
          </g>
        ))}
      </svg>
      <details className="text-xs">
        <summary>Relationships</summary>
        {b.edges.map(([i, j, label], k) => (
          <p key={k}>
            {b.nodes[i]} → {label} → {b.nodes[j]}
          </p>
        ))}
      </details>
    </div>
  );
}

async function imageRegions(page: import("pdfjs-dist").PDFPageProxy, scale: number) {
  const { OPS } = await loadPdfJs();
  const ops = await page.getOperatorList();
  const viewport = page.getViewport({ scale });
  let transform = new DOMMatrix(viewport.transform);
  const stack: DOMMatrix[] = [];
  const images: DOMRect[] = [];
  for (let i = 0; i < ops.fnArray.length; i++) {
    const fn = ops.fnArray[i];
    if (fn === OPS.save) stack.push(transform);
    if (fn === OPS.restore) transform = stack.pop() ?? transform;
    if (fn === OPS.transform) transform = transform.multiply(new DOMMatrix(ops.argsArray[i]));
    if (fn !== OPS.paintImageXObject && fn !== OPS.paintInlineImageXObject) continue;
    const bounds = [
      [0, 0],
      [0, 1],
      [1, 0],
      [1, 1],
    ].map(([x, y]) => transform.transformPoint({ x: x!, y: y! }));
    const xs = bounds.map((p) => p.x),
      ys = bounds.map((p) => p.y);
    const rect = new DOMRect(
      Math.min(...xs),
      Math.min(...ys),
      Math.max(...xs) - Math.min(...xs),
      Math.max(...ys) - Math.min(...ys),
    );
    const ratio = (rect.width * rect.height) / (viewport.width * viewport.height);
    if (
      ratio > 0.045 &&
      ratio < 0.85 &&
      rect.top >= 0 &&
      rect.left >= 0 &&
      rect.bottom <= viewport.height &&
      rect.right <= viewport.width
    )
      images.push(rect);
  }
  return images;
}

export function Figure({ b, url }: { b: Block<"figure">; url: string | null | undefined }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [status, setStatus] = useState("");
  const [show, reveal] = useState(false);
  const [whole, expand] = useState(false);
  useEffect(() => {
    if (!url) return;
    let cancelled = false;
    const doc = acquirePdf(url);
    const render = async () => {
      const page = await (await doc.promise).getPage(b.page);
      if (cancelled) return;
      const runs = await pageTextRuns(page);
      const raw = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({
        scale: Math.min(3, 1450 / Math.max(raw.width, raw.height)),
      });
      const tmp = document.createElement("canvas");
      const w = (tmp.width = Math.ceil(viewport.width)),
        h = (tmp.height = Math.ceil(viewport.height));
      await page.render({ canvas: tmp, viewport }).promise;
      if (cancelled || !canvas.current) return;
      const anchor = b.caption?.toLowerCase();
      const caption = anchor && runs.find((r) => r.text.toLowerCase().includes(anchor));
      let top = 0,
        bottom = h,
        left = 0,
        right = w;
      const regions = whole ? [] : await imageRegions(page, viewport.scale).catch(() => []);
      if (cancelled || !canvas.current) return;
      const image = caption
        ? regions
            .filter((rect) => Math.abs(rect.bottom - caption.y * h) < h * 0.14)
            .sort(
              (a, b) => Math.abs(a.bottom - caption.y * h) - Math.abs(b.bottom - caption.y * h),
            )[0]
        : regions.length === 1
          ? regions[0]
          : undefined;
      if (image) {
        top = Math.max(0, Math.floor(image.top) - 5);
        bottom = Math.min(h, Math.ceil(image.bottom) + 5);
        left = Math.max(0, Math.floor(image.left) - 5);
        right = Math.min(w, Math.ceil(image.right) + 5);
      } else if (!whole && caption) {
        bottom = Math.min(h, Math.ceil((caption.y + caption.h + 0.035) * h));
        top = Math.max(0, bottom - Math.round(h * 0.58));
        if (bottom < h * 0.32) {
          top = 0;
          bottom = Math.round(h * 0.72);
        }
      }
      const out = canvas.current;
      out.width = right - left;
      out.height = bottom - top;
      const ctx = out.getContext("2d")!;
      ctx.drawImage(tmp, -left, -top);
      let hidden = 0;
      if (!show)
        for (const r of runs)
          if (
            b.hide?.some((s) => r.text.trim().toLowerCase() === s.toLowerCase()) &&
            r.y * h >= top &&
            r.y * h < bottom
          ) {
            ctx.fillStyle = "#293746";
            ctx.fillRect(r.x * w - left - 2, r.y * h - top - 2, r.w * w + 4, r.h * h + 4);
            hidden++;
          }
      setStatus(
        (image ? "Embedded figure" : caption && !whole ? "Caption area" : "Full page") +
          (hidden ? " · " + hidden + " labels hidden" : ""),
      );
    };
    void render().catch(() => {
      if (!cancelled) setStatus("Preview unavailable. Open the original page.");
    });
    return () => {
      cancelled = true;
      doc.release();
    };
  }, [url, b, show, whole]);
  if (!url) return null;
  return (
    <div className="space-y-2">
      <canvas
        ref={canvas}
        className="max-h-[30rem] max-w-full"
        aria-label={b.caption ?? "Lecture page"}
      />
      <div className="flex gap-3 text-xs text-fg-muted">
        {status}
        <button onClick={() => expand(!whole)}>{whole ? "Focus figure" : "Full page"}</button>
        {!!b.hide?.length && (
          <button onClick={() => reveal(!show)}>{show ? "Hide labels" : "Reveal labels"}</button>
        )}
      </div>
    </div>
  );
}
