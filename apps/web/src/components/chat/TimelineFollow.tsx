import { ChevronDownIcon } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";

import { Button } from "~/components/ui/button";

/** Within this many pixels of the end counts as "at the end". */
const END_SLACK_PX = 72;

/**
 * Keeps the timeline pinned to the newest text only while the student is already at the end.
 * Scrolling up to re-read releases it; the pill (or sending a message) re-attaches it.
 * Idea from t3code apps/web/src/components/chat/useTimelineFollow.ts (MIT), much reduced.
 */
export function useTimelineFollow(scroller: RefObject<HTMLElement | null>, contentKey: unknown) {
  const following = useRef(true);
  const [showPill, setShowPill] = useState(false);

  const atEnd = useCallback(() => {
    const el = scroller.current;
    return !el || el.scrollHeight - el.scrollTop - el.clientHeight <= END_SLACK_PX;
  }, [scroller]);

  const scrollToEnd = useCallback(
    (smooth = false) => {
      const el = scroller.current;
      following.current = true;
      setShowPill(false);
      if (!el) return;
      el.scrollTo({ top: el.scrollHeight, behavior: smooth ? "smooth" : "auto" });
    },
    [scroller],
  );

  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    let lastTop = el.scrollTop;
    const onScroll = () => {
      const end = atEnd();
      // Only scrolling up lets go; the steps of a smooth jump down to the end never do.
      if (end) following.current = true;
      else if (el.scrollTop < lastTop) following.current = false;
      lastTop = el.scrollTop;
      setShowPill(!following.current && el.scrollHeight > el.clientHeight);
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, [scroller, atEnd]);

  // New content: follow if attached, otherwise just offer the pill.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    if (following.current) el.scrollTop = el.scrollHeight;
    else setShowPill(el.scrollHeight > el.clientHeight);
  }, [scroller, contentKey]);

  return { showPill, scrollToEnd };
}

export function ScrollToEndButton({
  onClick,
  label = "Scroll to end",
}: {
  readonly onClick: () => void;
  readonly label?: string;
}) {
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-2 z-10 flex justify-center">
      <Button
        type="button"
        size="xs"
        variant="glass"
        className="pointer-events-auto"
        // Keep focus in the composer while jumping.
        onPointerDown={(e) => e.preventDefault()}
        onClick={onClick}
      >
        <ChevronDownIcon className="size-3.5" />
        {label}
      </Button>
    </div>
  );
}
