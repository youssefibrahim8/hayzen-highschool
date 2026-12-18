import {
  CONTRIBUTING_URL,
  ISSUES_URL,
  LICENSE_URL,
  REPO_URL,
  SECURITY_URL,
  UNIVERSITIES_GUIDE_URL,
  USER_GUIDE_URL,
} from "@/lib/site";
import { HayzenMark, Logo } from "../mark";

const COLS = [
  {
    h: "Product",
    links: [
      { l: "Download", href: "#download" },
      { l: "Features", href: "#features" },
      { l: "User guide", href: USER_GUIDE_URL },
      { l: "FAQ", href: "#faq" },
    ],
  },
  {
    h: "Community",
    links: [
      { l: "GitHub", href: REPO_URL },
      { l: "Send feedback", href: "#feedback" },
      { l: "Report a bug", href: `${ISSUES_URL}/new` },
      { l: "Contribute", href: CONTRIBUTING_URL },
    ],
  },
  {
    h: "Project",
    links: [
      { l: "Add your university", href: UNIVERSITIES_GUIDE_URL },
      { l: "Security", href: SECURITY_URL },
      { l: "Usage privacy", href: "https://analytics.hayzen.ca/privacy" },
      { l: "MIT License", href: LICENSE_URL },
    ],
  },
];

export function Footer() {
  return (
    <footer className="relative overflow-hidden border-t-[1.5px] border-border bg-black">
      <div className="mx-auto grid max-w-6xl gap-10 px-4 pt-16 sm:grid-cols-2 lg:grid-cols-[1.4fr_1fr_1fr_1fr]">
        <div>
          <Logo />
          <p className="mt-4 max-w-[34ch] text-[14.5px] leading-relaxed text-muted-foreground">
            A free, open-source AI workspace for university students. Built in the open, for
            students.
          </p>
        </div>
        {COLS.map((c) => (
          <div key={c.h}>
            <h3 className="eyebrow">{c.h}</h3>
            <ul className="mt-4 space-y-2.5">
              {c.links.map((l) => (
                <li key={l.l}>
                  <a
                    href={l.href}
                    {...(l.href.startsWith("http") ? { target: "_blank", rel: "noreferrer" } : {})}
                    className="text-[14.5px] text-foreground/80 transition-colors hover:text-foreground"
                  >
                    {l.l}
                  </a>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>

      <div className="mx-auto mt-14 flex max-w-6xl flex-wrap items-center justify-between gap-3 border-t border-white/[0.06] px-4 py-5 font-mono text-[11px] uppercase tracking-[0.16em] text-muted-foreground">
        <span>© {new Date().getFullYear()} Hayzen contributors</span>
        <a href="#top" className="hover:text-foreground">
          Back to top ↑
        </a>
      </div>

      <div
        aria-hidden
        className="mx-auto flex max-w-6xl select-none items-end gap-[3vw] overflow-hidden px-4 pt-6 text-foreground"
      >
        <HayzenMark className="h-[13vw] max-h-[190px] w-auto translate-y-[6%]" />
        <span className="translate-y-[16%] font-display text-[16vw] font-bold leading-[0.8] lg:text-[230px]">
          Hayzen
        </span>
      </div>
    </footer>
  );
}
