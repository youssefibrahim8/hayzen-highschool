import type { ClassroomStatus } from "@hayzen/contracts";
import { AlertCircle, LogIn, RefreshCw, Unplug, X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Alert, AlertDescription } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import { Spinner } from "~/components/ui/spinner";
import { CONNECTION_WORD, connectionOf, stateDot } from "~/lib/connections";
import { cx, relativeTime } from "~/lib/format";
import { errorMessage } from "~/rpc/client";
import { useHayzen, useNow, useSyncProgress } from "~/state/store";

/**
 * Google Classroom row. Unlike the school's own platforms, Classroom signs in through Google in the
 * student's default browser (Google blocks sign-in inside embedded windows) and reads the official
 * Classroom API. Many school Google accounts need an admin to approve the app first, so the waiting
 * state explains that instead of just spinning.
 */
export function ClassroomConnect({ className }: { readonly className?: string }) {
  const { transport, semester, refresh, mode, syncing } = useHayzen();
  const { syncProgress } = useSyncProgress();
  const now = useNow();
  const [status, setStatus] = useState<ClassroomStatus | null>(null);
  const [busy, setBusy] = useState<"connect" | "sync" | "disconnect" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setStatus(await transport.call("classroom.status"));
    } catch {
      setStatus(null);
    }
  }, [transport]);

  const liveConn = connectionOf(semester?.connections, "google_classroom");
  useEffect(() => {
    void load();
  }, [load, liveConn?.state, liveConn?.lastSuccessAt]);

  const conn = status?.connection ?? liveConn;
  const configured = status?.configured ?? false;
  const isSyncing = (syncing && syncProgress?.platform === "google_classroom") || busy === "sync";
  const state =
    busy === "connect"
      ? "waiting_for_signin"
      : isSyncing
        ? "syncing"
        : (conn?.state ?? "disconnected");
  const linked = state === "connected" || state === "syncing" || state === "error";

  const run = async (kind: "connect" | "sync" | "disconnect") => {
    setBusy(kind);
    setError(null);
    try {
      if (kind === "connect") setStatus(await transport.call("classroom.connect"));
      else if (kind === "sync") await transport.call("classroom.syncNow");
      else setStatus(await transport.call("classroom.disconnect"));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
      await refresh();
      await load();
    }
  };

  const cancel = async () => {
    try {
      setStatus(await transport.call("classroom.cancelConnect"));
    } catch {
      // The pending connect call reports the outcome.
    }
  };

  return (
    <div className={cx("space-y-2", className)}>
      <div className="flex flex-wrap items-center gap-3">
        <span className={cx("size-2 flex-none rounded-full", stateDot(state))} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium text-foreground">Google Classroom</span>
            <span
              className={cx(
                "text-xs",
                state === "connected"
                  ? "text-success"
                  : state === "needs_reauth" || state === "error"
                    ? "text-destructive-foreground"
                    : state === "syncing" || state === "waiting_for_signin"
                      ? "text-primary"
                      : "text-muted-foreground",
              )}
            >
              {CONNECTION_WORD[state]}
            </span>
            {conn?.lastSuccessAt && state !== "syncing" && (
              <span className="text-[0.7rem] tabular-nums text-muted-foreground">
                · Synced {relativeTime(conn.lastSuccessAt, now)}
              </span>
            )}
          </div>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {status?.email
              ? `Signed in as ${status.email}`
              : configured || mode !== "live"
                ? "Classes, classwork, returned grades and announcements. Read-only; Hayzen never sees classmates."
                : "Not available in this build of Hayzen (no Google sign-in configured)."}
          </p>
          {conn?.error && state !== "syncing" && busy === null && (
            <p className="mt-0.5 text-xs text-destructive-foreground">{conn.error}</p>
          )}
        </div>
        {mode === "live" && configured && busy === null && (
          <div className="flex flex-none items-center gap-1.5">
            {linked && (
              <Button size="xs" variant="ghost" disabled={syncing} onClick={() => void run("sync")}>
                <RefreshCw /> Sync
              </Button>
            )}
            {!linked ? (
              <Button
                size="xs"
                variant={state === "needs_reauth" ? "default" : "outline"}
                disabled={syncing}
                onClick={() => void run("connect")}
              >
                <LogIn /> {state === "needs_reauth" ? "Connect again" : "Connect"}
              </Button>
            ) : (
              <Button
                size="xs"
                variant="ghost"
                disabled={syncing}
                onClick={() => void run("disconnect")}
              >
                <Unplug /> Disconnect
              </Button>
            )}
          </div>
        )}
        {(busy === "sync" || busy === "disconnect" || (isSyncing && busy === null)) && (
          <Spinner className="size-3.5 text-primary" />
        )}
      </div>

      {busy === "connect" && (
        <Alert variant="default" size="compact">
          <Spinner size="xs" />
          <AlertDescription>
            <span className="block">
              Finish signing in to Google in your browser, then come back here.
            </span>
            <span className="mt-1 block text-muted-foreground">
              If Google says your school has to approve Hayzen, ask your school's IT team. Many
              school accounts for students under 18 can't use apps until an admin allows them.
            </span>
            <Button size="xs" variant="ghost" className="mt-1.5" onClick={() => void cancel()}>
              <X /> Cancel
            </Button>
          </AlertDescription>
        </Alert>
      )}

      {error && busy === null && (
        <Alert variant="error" size="compact">
          <AlertCircle />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
    </div>
  );
}
