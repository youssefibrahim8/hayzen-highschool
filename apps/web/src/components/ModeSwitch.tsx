import { Link, useRouterState } from "@tanstack/react-router";
import { MODES, modeOf } from "~/lib/modes";
import { cx } from "~/lib/format";

/** Plan · Study · Ask. The one control that says where you are in Hayzen. */
export function ModeSwitch() {
  const mode = useRouterState({ select: (s) => modeOf(s.location.pathname) });
  return (
    <nav
      aria-label="Mode"
      className="flex flex-none items-center rounded-lg bg-muted p-0.5 folder:-mb-[1.5px] folder:gap-0.5 folder:self-end folder:rounded-none folder:bg-transparent folder:p-0"
    >
      {MODES.map((m) => {
        const active = m.id === mode;
        return (
          <Link
            key={m.id}
            data-tour={m.id}
            to={m.to}
            search={{}}
            aria-current={active ? "page" : undefined}
            className={cx(
              "rounded-md px-3.5 py-1 text-[0.8125rem] font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
              "folder:rounded-none folder:rounded-t-[9px] folder:border-[1.5px] folder:border-b-0 folder:px-4 folder:pb-2 folder:pt-2.5 folder:font-display folder:text-[0.95rem] folder:font-bold",
              active
                ? "bg-background text-foreground shadow-xs/5 dark:bg-input/40 folder:border-input folder:bg-background folder:shadow-none dark:folder:bg-background"
                : "text-muted-foreground hover:text-foreground folder:border-transparent",
            )}
          >
            {m.label}
          </Link>
        );
      })}
    </nav>
  );
}
