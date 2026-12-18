import { useId, useState, type FormEvent } from "react";
import { Bug, GraduationCap, Lightbulb, MessageCircle, Send, ShieldAlert } from "lucide-react";
import { ISSUES_URL } from "@/lib/site";
import { cn } from "@/lib/utils";

const KINDS = [
  {
    id: "bug",
    label: "Something broke",
    icon: Bug,
    prefix: "[Bug]",
    hint: "What did you do, what did you expect, and what happened instead?",
  },
  {
    id: "idea",
    label: "Idea",
    icon: Lightbulb,
    prefix: "[Idea]",
    hint: "What would make Hayzen more useful for your semester?",
  },
  {
    id: "university",
    label: "My university",
    icon: GraduationCap,
    prefix: "[University]",
    hint: "Which school, and which systems does it use (Brightspace, Canvas, Banner…)?",
  },
  {
    id: "other",
    label: "Something else",
    icon: MessageCircle,
    prefix: "[Feedback]",
    hint: "Anything at all.",
  },
] as const;

type Kind = (typeof KINDS)[number]["id"];

/**
 * No backend: the form builds a pre-filled GitHub issue and opens it, so the student
 * reviews exactly what gets posted before anything is public.
 */
export function Feedback() {
  const [kind, setKind] = useState<Kind>("idea");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const titleId = useId();
  const bodyId = useId();
  const active = KINDS.find((k) => k.id === kind)!;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const params = new URLSearchParams({
      title: `${active.prefix} ${title.trim()}`,
      body: `${body.trim()}\n\n---\n_Sent from the feedback form on hayzen.ca_`,
    });
    window.open(`${ISSUES_URL}/new?${params.toString()}`, "_blank", "noopener,noreferrer");
  };

  return (
    <section id="feedback" className="relative scroll-mt-24 border-t border-white/[0.06]">
      <div className="mx-auto grid max-w-6xl gap-12 px-4 py-24 sm:py-32 lg:grid-cols-[1fr_1.2fr]">
        <div>
          <p className="eyebrow">Feedback</p>
          <h2 className="mt-3 font-display text-4xl font-bold text-balance sm:text-5xl">
            Tell us what's broken, missing, or great.
          </h2>
          <p className="mt-4 max-w-[44ch] text-[16px] leading-relaxed text-muted-foreground">
            Hayzen is built with students, in the open. Every report is read, and most of what's in
            the app started as one.
          </p>
          <div className="mt-8 flex items-start gap-3 rounded-2xl border border-warn/20 bg-warn/[0.05] p-4 text-[13.5px] leading-relaxed text-white/70">
            <ShieldAlert className="mt-0.5 size-4 shrink-0 text-warn" aria-hidden />
            <p>
              Feedback is posted publicly on GitHub. Leave out grades, student numbers, passwords
              and screenshots with personal details.
            </p>
          </div>
        </div>

        <form onSubmit={submit} className="card p-5 sm:p-7">
          <fieldset>
            <legend className="text-[13px] text-muted-foreground">What's it about?</legend>
            <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
              {KINDS.map((k) => {
                const Icon = k.icon;
                const on = k.id === kind;
                return (
                  <label
                    key={k.id}
                    className={cn(
                      "flex cursor-pointer flex-col items-start gap-2 rounded-xl border px-3 py-3 text-[13px] transition-colors has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-highlight",
                      on
                        ? "border-highlight/50 bg-highlight/10 text-foreground"
                        : "border-white/10 text-muted-foreground hover:border-white/20",
                    )}
                  >
                    <input
                      type="radio"
                      name="kind"
                      value={k.id}
                      checked={on}
                      onChange={() => setKind(k.id)}
                      className="sr-only"
                    />
                    <Icon className={cn("size-4", on && "text-highlight")} aria-hidden />
                    {k.label}
                  </label>
                );
              })}
            </div>
          </fieldset>

          <label htmlFor={titleId} className="mt-6 block text-[13px] text-muted-foreground">
            Short summary
          </label>
          <input
            id={titleId}
            required
            maxLength={120}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={
              kind === "university" ? "Add support for McGill" : "Calendar shows my lab twice"
            }
            className="mt-2 h-11 w-full rounded-xl border border-white/10 bg-black/30 px-3.5 text-[15px] placeholder:text-white/25 focus:border-highlight/60 focus:outline-none"
          />

          <label htmlFor={bodyId} className="mt-5 block text-[13px] text-muted-foreground">
            Details
          </label>
          <textarea
            id={bodyId}
            required
            rows={5}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            placeholder={active.hint}
            className="mt-2 w-full resize-y rounded-xl border border-white/10 bg-black/30 px-3.5 py-3 text-[15px] leading-relaxed placeholder:text-white/25 focus:border-highlight/60 focus:outline-none"
          />

          <div className="mt-5 flex flex-wrap items-center gap-3">
            <button type="submit" className="btn-primary">
              <Send className="size-4" aria-hidden /> Continue on GitHub
            </button>
            <p className="text-[12.5px] text-muted-foreground">
              You'll see the issue before it's posted.
            </p>
          </div>
        </form>
      </div>
    </section>
  );
}
