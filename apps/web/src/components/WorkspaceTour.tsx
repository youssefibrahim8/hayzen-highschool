import { useNavigate } from "@tanstack/react-router";
import { useLayoutEffect, useRef, useState } from "react";
import { Button } from "~/components/ui/button";
import { useUi } from "~/state/store";
import { tourPosition } from "~/lib/onboarding";

const steps = [
  {
    target: "plan",
    title: "Start your day in Plan",
    body: "Today shows your next class, due work and free time. Open Calendar in the sidebar to see the rest of the week.",
  },
  {
    target: "courses",
    title: "Find your grades",
    body: "Open Courses in the Plan sidebar for all grades. Choose a course to see its files, assessments and deadlines.",
  },
  {
    target: "study",
    title: "Put your notes beside a lecture",
    body: "Study is your desk. Open a file from the library, then put a notebook beside it without switching apps.",
  },
  {
    target: "ask",
    title: "Ask about your semester",
    body: "Try “What do I need on the final?” after you connect an AI provider in Settings. Plan and Study work without one.",
  },
  {
    target: "settings",
    title: "Connect when you’re ready",
    body: "Open Settings → University to manage sign-in or replay this tour. Pick a model separately under AI providers.",
  },
] as const;

/** A tour of the real workspace. No loading courses, selecting tabs or changing sidebar preferences. */
export default function WorkspaceTour() {
  const navigate = useNavigate();
  const { sidebarOpen } = useUi();
  const [index, setIndex] = useState(0);
  const step = steps[index]!;
  const last = index === steps.length - 1;
  const dialog = useRef<HTMLDialogElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const [placement, setPlacement] = useState<ReturnType<typeof tourPosition> | null>(null);
  const finish = () => void navigate({ to: "/", search: {}, replace: true });

  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => {
      el.close();
      document.querySelector<HTMLElement>('[data-tour="plan"]')?.focus({ preventScroll: true });
    };
  }, []);

  useLayoutEffect(() => {
    const card = panel.current!;
    const sidebarTarget = step.target === "settings" || step.target === "courses";
    const id = sidebarTarget && !sidebarOpen ? "sidebar" : step.target;
    const target = document.querySelector<HTMLElement>(`[data-tour="${id}"]`);
    const measure = () => {
      const rect = target?.getBoundingClientRect();
      setPlacement(
        tourPosition(
          rect && rect.width > 0 && rect.height > 0 ? rect : null,
          card.getBoundingClientRect(),
          { width: window.innerWidth, height: window.innerHeight },
        ),
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    if (target) observer.observe(target);
    observer.observe(card);
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    card.scrollTop = 0;
    title.current?.focus({ preventScroll: true });
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  }, [step, sidebarOpen]);

  return (
    <dialog
      ref={dialog}
      aria-labelledby="tour-title"
      aria-describedby="tour-description"
      className="fixed inset-0 m-0 h-dvh max-h-none w-screen max-w-none overflow-hidden border-0 bg-transparent p-0 text-foreground backdrop:bg-transparent [-webkit-app-region:no-drag]"
      onCancel={(event) => {
        event.preventDefault();
        finish();
      }}
    >
      {placement?.focus ? (
        <div
          aria-hidden
          className="pointer-events-none absolute rounded-lg border-2 border-primary motion-safe:transition-[top,left,width,height] motion-safe:duration-200"
          style={{ ...placement.focus, boxShadow: "0 0 0 100vmax rgb(0 0 0 / 45%)" }}
        />
      ) : (
        <div aria-hidden className="pointer-events-none absolute inset-0 bg-black/45" />
      )}
      <div
        ref={panel}
        className="absolute max-h-[calc(100dvh-2rem)] w-[min(23rem,calc(100vw-2rem))] overflow-y-auto rounded-2xl border border-input bg-popover p-5 text-popover-foreground shadow-lg folder:border-[1.5px]"
        style={placement?.panel}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-medium tabular-nums text-muted-foreground">
            Step {index + 1} of {steps.length}
          </span>
          <Button size="sm" variant="ghost-muted" onClick={finish}>
            Skip tour
          </Button>
        </div>
        <div aria-hidden className="mt-3 flex gap-1">
          {steps.map((s, i) => (
            <span
              key={s.target}
              className={`h-1 flex-1 rounded-full ${i <= index ? "bg-primary" : "bg-muted"}`}
            />
          ))}
        </div>
        <h2
          id="tour-title"
          tabIndex={-1}
          ref={title}
          className="mt-5 text-xl font-semibold leading-tight outline-none folder:font-display folder:text-2xl folder:font-bold"
        >
          <span className="sr-only">
            Step {index + 1} of {steps.length}:{" "}
          </span>
          {step.title}
        </h2>
        <p id="tour-description" className="mt-2 text-sm leading-relaxed text-muted-foreground">
          {step.body}
        </p>
        <div className="mt-5 flex flex-wrap items-center justify-end gap-2">
          {index > 0 && (
            <Button variant="outline" onClick={() => setIndex(index - 1)}>
              Back
            </Button>
          )}
          <Button onClick={last ? finish : () => setIndex(index + 1)}>
            {last ? "Finish" : "Next"}
          </Button>
        </div>
      </div>
    </dialog>
  );
}
