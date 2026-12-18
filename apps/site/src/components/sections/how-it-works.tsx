import syncLoop from "../../../../web/src/assets/mascot/sync-loop.webp";
import syncStill from "../../../../web/src/assets/mascot/sync-juggle.webp";
import thinking from "../../../../web/src/assets/mascot/thinking.webp";
import welcome from "@/assets/mascot/welcome.webp";

const STEPS = [
  {
    n: "01",
    title: "Install",
    body: "Download the desktop app. There's no account to make, no card, and nothing to host.",
    still: welcome,
  },
  {
    n: "02",
    title: "Sign in once",
    body: "Hayzen opens your university's own login page. Brightspace, your timetable and your degree audit sync together, and labs and tutorials fold into their course.",
    still: syncStill,
    moving: syncLoop,
  },
  {
    n: "03",
    title: "Plan, study, ask",
    body: "Open Today to see what's next, read your lectures, or ask Claude, ChatGPT, Gemini or a local model. Every answer says where it came from.",
    still: thinking,
  },
];

export function HowItWorks() {
  return (
    <section id="how" className="mx-auto max-w-6xl scroll-mt-24 px-4 py-24 sm:py-32">
      <p className="eyebrow">How it works</p>
      <h2 className="mt-3 max-w-2xl font-display text-4xl font-bold text-balance sm:text-5xl">
        Three steps, then it keeps itself up to date.
      </h2>

      <ol className="mt-14 grid gap-4 md:grid-cols-3">
        {STEPS.map((s) => (
          <li key={s.n} className="card flex flex-col p-6">
            <picture className="block">
              {s.moving && (
                <source srcSet={s.moving} media="(prefers-reduced-motion: no-preference)" />
              )}
              <img src={s.still} alt="" width={256} height={256} className="mascot -ml-2 w-24" />
            </picture>
            <div className="mt-4 flex items-baseline gap-3">
              <span className="font-mono text-[12px] text-muted-foreground">{s.n}</span>
              <h3 className="font-display text-2xl font-bold">{s.title}</h3>
            </div>
            <p className="mt-2 text-[15px] leading-relaxed text-muted-foreground">{s.body}</p>
          </li>
        ))}
      </ol>
    </section>
  );
}
