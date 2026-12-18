import { useState } from "react";
import ask from "@/assets/shots/ask.webp";
import plan from "@/assets/shots/plan.webp";
import study from "@/assets/shots/study.webp";
import { cn } from "@/lib/utils";

const MODES = [
  {
    id: "plan",
    label: "Plan",
    title: "Know what's next.",
    body: "Today opens on one sentence: your next class, where it is, and what's due after it. Below it, a timeline of today and tomorrow with your free gaps, and the changes waiting for your OK.",
    shot: plan,
    alt: "The Plan page: a sentence about the next class, a timeline of today and tomorrow, and upcoming deadlines.",
  },
  {
    id: "study",
    label: "Study",
    title: "Your lectures, open.",
    body: "Every lecture, slide deck and note your courses posted sits in the library. Open two side by side, mark them up, and drag one into a question when you get stuck.",
    shot: study,
    alt: "The Study page: a lecture open with highlights and handwritten marks, the course library in the sidebar.",
  },
  {
    id: "ask",
    label: "Ask",
    title: "Ask about your semester.",
    body: "Ask what you need on the final, when you can study this week, or what a slide means. Answers come from your real grades and timetable, and the numbers are computed, not guessed.",
    shot: ask,
    alt: "The Ask page: an answer about what's needed on a final, with a table of remaining work and the model picker.",
  },
] as const;

export function Modes() {
  const [active, setActive] = useState<(typeof MODES)[number]["id"]>("plan");
  const mode = MODES.find((m) => m.id === active)!;

  return (
    <section id="modes" className="mx-auto max-w-6xl scroll-mt-24 px-4 py-24 sm:py-32">
      <p className="eyebrow">The app</p>
      <h2 className="mt-3 max-w-3xl font-display text-4xl font-bold text-balance sm:text-6xl">
        Three tabs. That's the whole app.
      </h2>

      <div
        role="tablist"
        aria-label="Hayzen modes"
        className="mt-12 flex items-end gap-1 border-b-[1.5px] border-border"
      >
        {MODES.map((m) => (
          <button
            key={m.id}
            type="button"
            role="tab"
            id={`tab-${m.id}`}
            aria-selected={m.id === active}
            aria-controls="mode-panel"
            onClick={() => setActive(m.id)}
            className={cn(
              "-mb-[1.5px] rounded-t-xl border-[1.5px] px-5 py-2.5 font-display text-[19px] font-bold transition-colors sm:px-7",
              m.id === active
                ? "border-border border-b-black bg-black text-foreground"
                : "border-transparent text-muted-foreground hover:text-foreground",
            )}
          >
            {m.label}
          </button>
        ))}
      </div>

      <div id="mode-panel" role="tabpanel" aria-labelledby={`tab-${mode.id}`} className="pt-10">
        <div className="grid gap-3 lg:grid-cols-[1fr_1.3fr] lg:items-end lg:gap-12">
          <h3 className="font-display text-3xl font-bold sm:text-4xl">{mode.title}</h3>
          <p className="max-w-[56ch] text-[16px] leading-relaxed text-muted-foreground">
            {mode.body}
          </p>
        </div>
        <img
          key={mode.id}
          src={mode.shot}
          width={1440}
          height={900}
          alt={mode.alt}
          className="shot mt-10 animate-rise [animation-duration:0.5s]"
        />
      </div>
    </section>
  );
}
