/**
 * The number the AI quotes (what's needed on the final for a B+), set large, next to the
 * deterministic breakdown that produced it.
 */

const ROWS = [
  { k: "Assignments", w: 30, s: 88.0, note: "lowest dropped" },
  { k: "Midterm", w: 20, s: 74.0 },
  { k: "Final project", w: 20, s: 81.0 },
] as const;
const TARGET = 77; // Carleton B+ cut-off
const FINAL_WEIGHT = 30;
const earned = ROWS.reduce((sum, r) => sum + (r.w * r.s) / 100, 0);
const needed = ((TARGET - earned) / FINAL_WEIGHT) * 100;

export function Computes() {
  return (
    <section className="relative border-y-[1.5px] border-border">
      <div className="mx-auto grid max-w-6xl items-center gap-10 px-4 py-24 sm:py-28 lg:grid-cols-[1.25fr_1fr]">
        <div className="card relative flex aspect-[16/10] w-full flex-col items-center justify-center bg-black">
          <span className="absolute left-4 top-4 rounded-md border-[1.5px] border-border px-2 py-1 font-mono text-[10.5px] text-muted-foreground">
            needed on the final for a B+
          </span>
          <span className="font-display text-[19vw] font-bold leading-none tabular sm:text-[120px] lg:text-[148px]">
            {needed.toFixed(1)}%
          </span>
        </div>

        <div>
          <p className="eyebrow">Code computes, AI interprets</p>
          <h2 className="mt-3 font-display text-4xl font-bold text-balance sm:text-5xl">
            The AI never does the math.
          </h2>
          <p className="mt-4 max-w-[48ch] text-[16px] leading-relaxed text-muted-foreground">
            Grades, CGPA what-ifs, free study slots and deadlines are calculated by tested code,
            using your university's grading scale. The model explains the result and cites where
            every number came from.
          </p>

          <div className="mt-8 rounded-xl border-[1.5px] border-border font-mono text-[12.5px]">
            {ROWS.map((r) => (
              <div
                key={r.k}
                className="flex items-center gap-3 border-b border-white/[0.06] px-4 py-2.5"
              >
                <span className="text-white/80">{r.k}</span>
                {"note" in r && <span className="text-[10.5px] text-white/35">{r.note}</span>}
                <span className="ml-auto tabular text-white/45">
                  {r.s.toFixed(1)} × {r.w}%
                </span>
                <span className="w-12 text-right tabular text-white/85">
                  {((r.s * r.w) / 100).toFixed(1)}
                </span>
              </div>
            ))}
            <div className="flex items-center gap-3 border-b border-white/[0.06] px-4 py-2.5">
              <span className="text-white/80">Target B+</span>
              <span className="ml-auto tabular text-white/45">
                {TARGET} − {earned.toFixed(1)}
              </span>
              <span className="w-12 text-right tabular text-white/85">
                {(TARGET - earned).toFixed(1)}
              </span>
            </div>
            <div className="flex items-center gap-3 px-4 py-3">
              <span className="font-semibold text-foreground">Final exam needed</span>
              <span className="ml-auto tabular text-white/45">÷ {FINAL_WEIGHT}%</span>
              <span className="w-12 text-right font-semibold tabular text-foreground">
                {needed.toFixed(1)}%
              </span>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
