import reauth from "~/assets/mascot/reauth.webp";
import syncJuggle from "~/assets/mascot/sync-juggle.webp";
import syncLoop from "~/assets/mascot/sync-loop.webp";
import thinking from "~/assets/mascot/thinking.webp";
import zen from "~/assets/mascot/zen.webp";
import { cx } from "~/lib/format";

const STILL = { zen, thinking, reauth, sync: syncJuggle } as const;

export type MascotPose = keyof typeof STILL;

/** The folder mascot. The art is greyscale line work, so dark themes invert it rather than ship a second set. */
export function Mascot({
  pose,
  className,
}: {
  readonly pose: MascotPose;
  readonly className?: string;
}) {
  const still = (
    <img
      src={STILL[pose]}
      alt=""
      draggable={false}
      className={cx("select-none dark:invert", className)}
    />
  );
  if (pose !== "sync") return still;
  return (
    <picture>
      <source srcSet={syncLoop} media="(prefers-reduced-motion: no-preference)" />
      {still}
    </picture>
  );
}
