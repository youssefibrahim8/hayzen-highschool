import { Github } from "lucide-react";
import peeker from "@/assets/mascot/peeker.webp";
import plan from "@/assets/shots/plan.webp";
import { PROVIDERS } from "@/lib/providers";
import { REPO_URL } from "@/lib/site";
import { DownloadButton } from "./download-button";

export function Hero() {
  return (
    <section id="top" className="relative pt-32 sm:pt-40">
      <div className="mx-auto max-w-6xl px-4 text-center">
        <a
          href={REPO_URL}
          target="_blank"
          rel="noreferrer"
          className="inline-flex animate-rise items-center gap-2 rounded-lg border-[1.5px] border-border py-1 pl-1 pr-3 text-[13px] text-muted-foreground transition-colors hover:border-border-strong hover:text-foreground"
        >
          <span className="rounded-md bg-foreground px-2 py-0.5 font-mono text-[10.5px] font-semibold uppercase tracking-wider text-black">
            Alpha
          </span>
          Free and open source, MIT licensed
        </a>

        <h1 className="mx-auto mt-7 max-w-4xl animate-rise font-display text-[46px] font-bold leading-[1] tracking-[-0.01em] text-balance [animation-delay:80ms] sm:text-7xl md:text-[92px]">
          Your university life, <span className="marker">understood.</span>
        </h1>

        <p className="mx-auto mt-6 max-w-2xl animate-rise text-[17px] leading-relaxed text-muted-foreground text-pretty [animation-delay:160ms] sm:text-lg">
          Hayzen signs in to your university once and brings your courses, grades, timetable, exams
          and degree audit onto your laptop. Then the AI you already use can help you plan around
          them.
        </p>

        <div className="mt-9 flex animate-rise flex-col items-center justify-center gap-3 [animation-delay:240ms] sm:flex-row">
          <DownloadButton />
          <a href={REPO_URL} target="_blank" rel="noreferrer" className="btn-ghost">
            <Github className="size-4" aria-hidden />
            View on GitHub
          </a>
        </div>

        <div className="mt-10 flex animate-rise flex-wrap items-center justify-center gap-x-6 gap-y-3 text-muted-foreground [animation-delay:320ms]">
          <span className="text-[13px]">Works with the AI you already use</span>
          <ul className="flex items-center gap-5">
            {PROVIDERS.map((p) => (
              <li
                key={p.name}
                title={p.name}
                className="size-5 text-foreground/80"
                dangerouslySetInnerHTML={{ __html: p.svg }}
              />
            ))}
          </ul>
        </div>
      </div>

      <div className="relative mx-auto mt-20 max-w-6xl animate-rise px-4 [animation-delay:420ms] sm:mt-28">
        <img
          src={peeker}
          alt=""
          width={256}
          height={256}
          className="mascot absolute -top-[102px] right-[9%] z-10 w-28 sm:-top-[137px] sm:w-[150px]"
        />
        <img
          src={plan}
          width={1440}
          height={900}
          className="shot relative"
          alt="Hayzen's Plan page: the next class in one sentence, a timeline of today and tomorrow, and changes waiting for your OK."
        />
      </div>
    </section>
  );
}
