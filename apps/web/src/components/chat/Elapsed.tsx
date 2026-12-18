import { useEffect, useState } from "react";

export function formatElapsed(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, "0")}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}

/**
 * Seconds since `startedAt`, ticking once a second. Hidden for the first few seconds:
 * it exists to answer "is it still working?" on slow providers, not to decorate quick answers.
 */
export function Elapsed({
  startedAt,
  showAfterSeconds = 3,
}: {
  readonly startedAt: number;
  readonly showAfterSeconds?: number;
}) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, []);
  const seconds = (now - startedAt) / 1000;
  if (seconds < showAfterSeconds) return null;
  return <span className="tabular-nums text-fg-subtle">{formatElapsed(seconds)}</span>;
}
