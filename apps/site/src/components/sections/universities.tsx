import { ArrowUpRight, Plus } from "lucide-react";
import { ISSUES_URL, UNIVERSITIES, UNIVERSITIES_GUIDE_URL } from "@/lib/site";

const REQUEST_URL = `${ISSUES_URL}/new?${new URLSearchParams({
  title: "[University] Add support for <your university>",
  body: "University:\nLMS (e.g. Brightspace, Canvas, Moodle):\nStudent portal (e.g. Banner, PeopleSoft):\nDoes one sign-in cover both? (yes / no / not sure):\n\nAnything else:",
}).toString()}`;

export function Universities() {
  return (
    <section id="universities" className="mx-auto max-w-6xl scroll-mt-24 px-4 py-24 sm:py-32">
      <div className="grid gap-12 lg:grid-cols-[1fr_1.1fr] lg:gap-16">
        <div>
          <p className="eyebrow">Universities</p>
          <h2 className="mt-3 font-display text-4xl font-bold text-balance sm:text-5xl">
            Carleton and uOttawa today. <span className="text-muted-foreground">Yours next.</span>
          </h2>
          <p className="mt-4 max-w-[46ch] text-[16px] leading-relaxed text-muted-foreground">
            Hayzen talks to the systems universities already use. Adding a school is a short config
            file, not a rewrite. If your school runs Brightspace or Banner, most of the work is
            already done.
          </p>

          <ul className="mt-8 space-y-3">
            {UNIVERSITIES.map((u) => (
              <li key={u.id} className="card flex items-start gap-4 p-5">
                <span className="mt-1 size-2 shrink-0 rounded-full bg-foreground" />
                <div className="min-w-0">
                  <div className="font-medium">{u.name}</div>
                  <div className="mt-1 flex flex-wrap gap-1.5">
                    {u.systems.map((s) => (
                      <span
                        key={s}
                        className="rounded-md border border-white/10 px-1.5 py-0.5 font-mono text-[11px] text-white/60"
                      >
                        {s}
                      </span>
                    ))}
                  </div>
                  <p className="mt-2 text-[13.5px] text-muted-foreground">{u.note}</p>
                </div>
              </li>
            ))}
          </ul>

          <div className="mt-6 flex flex-wrap gap-3">
            <a href={REQUEST_URL} target="_blank" rel="noreferrer" className="btn-primary">
              <Plus className="size-4" aria-hidden /> Request your university
            </a>
            <a href={UNIVERSITIES_GUIDE_URL} target="_blank" rel="noreferrer" className="btn-ghost">
              Add it yourself <ArrowUpRight className="size-4 opacity-60" aria-hidden />
            </a>
          </div>
        </div>

        <div className="relative">
          <div className="overflow-hidden rounded-xl border-[1.5px] border-border bg-surface">
            <div className="flex items-center gap-2 border-b border-white/[0.06] px-4 py-2.5 font-mono text-[11px] text-white/40">
              packages/core/src/universities.ts
            </div>
            <pre className="overflow-x-auto p-5 font-mono text-[12.5px] leading-[1.7] text-white/70">
              <code>
                <span className="text-white/35">{"// a new school is mostly this\n"}</span>
                <span className="font-semibold text-foreground">yourschool</span>
                {": {\n"}
                {"  name: "}
                <span className="text-ok">"Your University"</span>
                {",\n"}
                {"  gpaMaximum: "}
                <span className="text-warn">12</span>
                {",\n"}
                {"  letterGrades: [["}
                <span className="text-ok">"A+"</span>
                {", "}
                <span className="text-warn">90</span>
                {"], …],\n"}
                {"  lms: {\n"}
                {"    driver: "}
                <span className="text-ok">"brightspace_d2l"</span>
                {",\n"}
                {"    origin: "}
                <span className="text-ok">"https://brightspace.yourschool.ca"</span>
                {",\n  },\n"}
                {"  sis: {\n"}
                {"    driver: "}
                <span className="text-ok">"ellucian_banner_ssb"</span>
                {",\n"}
                {"    origin: "}
                <span className="text-ok">"https://banner.yourschool.ca"</span>
                {",\n  },\n},"}
              </code>
            </pre>
          </div>
        </div>
      </div>
    </section>
  );
}
