import type { ReactNode } from "react";
import { Plus } from "lucide-react";
import { SECURITY_URL } from "@/lib/site";

const QA: { q: string; a: ReactNode }[] = [
  {
    q: "Is it really free?",
    a: "Yes. Hayzen is 100% free, MIT-licensed open source, and runs local-first on your computer with no paid tier. If you use a cloud AI, that provider's normal pricing applies. Use a subscription you already have, or run Ollama for free and fully offline.",
  },
  {
    q: "Does my university have to approve it?",
    a: "No. One click opens your university's normal sign-in page on your own laptop and syncs what you can already see as a student—Brightspace courses, grades, and files, Banner SIS timetables, exams, and CGPA, plus uAchieve degree audits. Companion Lab and Tutorial shells are merged into their parent course automatically.",
  },
  {
    q: "Where does my data go?",
    a: "Into a local SQLite database on your laptop. The only data that leaves it is what you send to the AI provider you pick when you ask a question. Choose Ollama and nothing leaves your computer at all.",
  },
  {
    q: "Does Hayzen see my password?",
    a: (
      <>
        No. You type it into your university's own page inside an isolated browser session. Hayzen
        checks whether a live session cookie exists without ever exposing raw cookies to the UI or
        AI, and stores API keys encrypted in your operating system's keychain. The details are in{" "}
        <a
          href={SECURITY_URL}
          className="text-foreground underline decoration-white/25 underline-offset-4"
        >
          SECURITY.md
        </a>
        .
      </>
    ),
  },
  {
    q: "Can I read my lectures inside Hayzen?",
    a: "Yes. Study opens the PDFs, slides, Word files and notes your courses posted, two side by side if you like. You can search across all of them, highlight and write on them, and drag one into Ask to ask about it.",
  },
  {
    q: "Does it work on iPad or my phone?",
    a: "Yes, through your laptop. Scan the pairing QR code from Settings on the same Wi-Fi, open it in Safari and tap Add to Home Screen. The iPad gets lectures beside a notebook for Apple Pencil, and a phone gets Today, your courses and Ask. There's no App Store app, and no Mac or developer account needed.",
  },
  {
    q: "Can the AI change my grades or submit things?",
    a: "No. The AI can read your semester and suggest changes. A suggestion only takes effect after you approve it in your Inbox, and you can undo it.",
  },
  {
    q: "My university isn't supported. What now?",
    a: "Request it with the form above, or add it yourself. Schools on Brightspace or Banner are mostly a config file.",
  },
];

export function Faq() {
  return (
    <section id="faq" className="mx-auto max-w-3xl scroll-mt-24 px-4 py-24 sm:py-32">
      <p className="eyebrow text-center">FAQ</p>
      <h2 className="mt-3 text-center font-display text-4xl font-bold sm:text-5xl">
        Questions students ask
      </h2>
      <div className="mt-12 divide-y-[1.5px] divide-border border-y-[1.5px] border-border">
        {QA.map(({ q, a }) => (
          <details key={q} className="group py-1">
            <summary className="flex cursor-pointer list-none items-center gap-4 py-4 text-[17px] font-medium [&::-webkit-details-marker]:hidden">
              {q}
              <Plus
                className="ml-auto size-4 shrink-0 text-muted-foreground transition-transform duration-200 group-open:rotate-45"
                aria-hidden
              />
            </summary>
            <div className="pb-5 pr-8 text-[15.5px] leading-relaxed text-muted-foreground">{a}</div>
          </details>
        ))}
      </div>
    </section>
  );
}
