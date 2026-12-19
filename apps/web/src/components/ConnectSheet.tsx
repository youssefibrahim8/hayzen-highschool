import type {
  Connection,
  ConnectionProvider,
  UniversityId,
  UniversityManifestSummary,
} from "@hayzen/contracts";
import { getUniversity, listUniversitySummaries } from "@hayzen/core";
import {
  AlertCircle,
  Check,
  CheckCircle2,
  GitPullRequest,
  KeyRound,
  LogIn,
  Minimize2,
  Minus,
  RefreshCw,
  Unplug,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Separator } from "~/components/ui/separator";
import { Spinner } from "~/components/ui/spinner";
import {
  CONNECTION_WORD,
  connectionOf,
  PROVIDER_LABEL,
  providerName,
  PROVIDER_ORDER,
  stateDot,
} from "~/lib/connections";
import { cx, relativeTime } from "~/lib/format";
import { errorMessage } from "~/rpc/client";
import { useHayzen, useNow, useSyncProgress, useUi } from "~/state/store";
import { Progress } from "./bits";
import { isSecondary, lmsName, schoolOptions } from "~/lib/schools";
import { ClassroomConnect } from "./ClassroomConnect";
import { Mascot } from "./Mascot";
import { FieldLabel, Select } from "./controls";

/** University manifests from the server, falling back to the bundled list on older servers. */
export function useUniversities(): ReadonlyArray<UniversityManifestSummary> {
  const { transport } = useHayzen();
  const [list, setList] = useState<ReadonlyArray<UniversityManifestSummary>>(() =>
    listUniversitySummaries(),
  );
  useEffect(() => {
    let alive = true;
    transport.call("university.list").then(
      (l) => alive && l.length > 0 && setList(l),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [transport]);
  return list;
}

const CAPABILITIES: ReadonlyArray<{
  readonly key: keyof UniversityManifestSummary["capabilities"];
  readonly label: string;
}> = [
  { key: "singleSso", label: "Single sign-on" },
  { key: "lms", label: "LMS" },
  { key: "timetable", label: "SIS timetable" },
  { key: "exams", label: "Official exams" },
  { key: "officialGrades", label: "Official grades" },
  { key: "degreeAudit", label: "Degree audit" },
];

export function CapabilityChips({
  summary,
}: {
  readonly summary: UniversityManifestSummary | undefined;
}) {
  if (!summary) return null;
  // High schools have no SIS, exams portal or degree audit in Hayzen; showing them as "off" is just noise.
  const chips = isSecondary(summary)
    ? [
        { key: "lms" as const, label: lmsName(summary) },
        { key: "googleClassroom" as const, label: "Google Classroom" },
      ]
    : CAPABILITIES;
  return (
    <ul className="flex flex-wrap gap-1.5">
      {chips.map(({ key, label }) => {
        const on = summary.capabilities[key];
        return (
          <li key={key}>
            <Badge variant={on ? "success" : "secondary"} size="sm">
              {on ? <Check className="size-3" /> : <Minus className="size-3" />}
              {key === "lms" && on ? `${providerName("brightspace", summary)} LMS` : label}
            </Badge>
          </li>
        );
      })}
    </ul>
  );
}

function PlatformRow(props: {
  readonly conn: Connection | undefined;
  readonly provider: ConnectionProvider;
  readonly providerLabel: string;
  readonly supported: boolean;
  readonly isActivelySyncing: boolean;
  readonly isSigningIn: boolean;
  readonly disabled: boolean;
  readonly onSignIn: (provider: ConnectionProvider) => void;
}) {
  const {
    conn,
    provider,
    providerLabel,
    supported,
    isActivelySyncing,
    isSigningIn,
    disabled,
    onSignIn,
  } = props;
  const now = useNow();
  const meta = PROVIDER_LABEL[provider];
  const rawState = conn?.state ?? "disconnected";
  const effectiveState = isSigningIn
    ? "waiting_for_signin"
    : isActivelySyncing
      ? "syncing"
      : rawState === "syncing"
        ? "connected"
        : rawState;

  const canSignInDirectly =
    supported &&
    !isActivelySyncing &&
    !isSigningIn &&
    (effectiveState === "needs_reauth" ||
      effectiveState === "disconnected" ||
      effectiveState === "error");

  const statusTone =
    effectiveState === "connected"
      ? "text-success"
      : effectiveState === "error" || effectiveState === "needs_reauth"
        ? "text-destructive-foreground"
        : effectiveState === "syncing" || effectiveState === "waiting_for_signin"
          ? "text-primary"
          : "text-muted-foreground";

  return (
    <li className="flex items-start gap-3 px-3.5 py-3">
      <span
        aria-hidden
        className={cx(
          "mt-1.5 size-2 flex-none rounded-full",
          supported ? stateDot(effectiveState) : "bg-muted",
        )}
      />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-sm font-medium text-foreground">{providerLabel}</p>
          {supported && (
            <span className={cx("text-xs font-medium", statusTone)}>
              {isSigningIn ? "Waiting for sign-in…" : CONNECTION_WORD[effectiveState]}
            </span>
          )}
          {supported && conn?.lastSuccessAt && effectiveState === "connected" && (
            <span className="text-xs tabular-nums text-muted-foreground">
              · {relativeTime(conn.lastSuccessAt, now)}
            </span>
          )}
        </div>
        <p className="mt-0.5 text-xs text-muted-foreground">
          {supported ? meta.what : "Not configured for this school yet"}
        </p>
        {supported &&
          conn?.error &&
          !isActivelySyncing &&
          (effectiveState === "error" || effectiveState === "needs_reauth") && (
            <p className="mt-1 text-xs leading-relaxed text-destructive-foreground">{conn.error}</p>
          )}
      </div>
      {canSignInDirectly && (
        <Button
          size="xs"
          variant={effectiveState === "needs_reauth" ? "default" : "outline"}
          disabled={disabled}
          onClick={() => onSignIn(provider)}
        >
          <LogIn />
          {effectiveState === "needs_reauth" ? "Sign in again" : "Sign in"}
        </Button>
      )}
      {isSigningIn && <Spinner size="xs" className="mt-1 text-muted-foreground" />}
    </li>
  );
}

export function ConnectSheet() {
  const { connectOpen, setConnectOpen } = useUi();
  const { semester, settings, transport, refresh, mode, syncAll, syncing, updateSettings } =
    useHayzen();
  const { syncProgress, syncLog } = useSyncProgress();
  const logEndRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    logEndRef.current?.scrollIntoView({ block: "nearest" });
  }, [syncLog.length]);
  const universities = useUniversities();
  const [university, setUniversity] = useState<UniversityId>(settings?.universityId ?? "carleton");
  const [signingInPlatform, setSigningInPlatform] = useState<ConnectionProvider | "all" | null>(
    null,
  );
  const [disconnecting, setDisconnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<{
    variant: "success" | "warning";
    title: string;
    detail: string;
  } | null>(null);
  const [freshBs, setFreshBs] = useState<Connection | null>(null);

  useEffect(() => {
    if (!connectOpen) return;
    let alive = true;
    setError(null);
    setOutcome(null);
    setUniversity(settings?.universityId ?? semester?.universityId ?? "carleton");
    transport.call("brightspace.status").then(
      (s) => alive && setFreshBs(s),
      () => undefined,
    );
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connectOpen, transport]);

  const summary = universities.find((u) => u.id === university);
  const profile = getUniversity(university);
  const connections = semester?.connections ?? [];
  const bsFromSemester = connectionOf(connections, "brightspace");
  const bs =
    freshBs && bsFromSemester
      ? Date.parse(freshBs.lastAttemptAt ?? "0") > Date.parse(bsFromSemester.lastAttemptAt ?? "0")
        ? freshBs
        : bsFromSemester
      : (bsFromSemester ?? freshBs ?? undefined);

  const supported: Record<ConnectionProvider, boolean> = {
    brightspace: summary?.capabilities.lms ?? true,
    banner_sis: summary?.capabilities.timetable ?? false,
    uachieve_audit: summary?.capabilities.degreeAudit ?? false,
    // Classroom has its own Google sign-in and its own row below; the school sign-in never covers it.
    google_classroom: false,
  };
  const secondary = isSecondary(summary);
  const hasSchoolLms = summary?.capabilities.lms ?? true;
  const listedProviders = secondary ? PROVIDER_ORDER.filter((p) => supported[p]) : PROVIDER_ORDER;

  const connFor = (p: ConnectionProvider): Connection | undefined =>
    p === "brightspace" ? bs : connectionOf(connections, p);

  const supportedProviders = PROVIDER_ORDER.filter((p) => supported[p]);
  const anyConnected = supportedProviders.some((p) => connFor(p)?.state === "connected");
  const anyNeedsReauth = supportedProviders.some((p) => connFor(p)?.state === "needs_reauth");
  const anyEverConnected = supportedProviders.some((p) => {
    const st = connFor(p)?.state;
    return st !== undefined && st !== "disconnected";
  });

  const busy = signingInPlatform !== null || disconnecting;
  const activeProgress = syncing && syncProgress ? syncProgress : null;
  const ratio =
    activeProgress && activeProgress.total > 0
      ? Math.min(1, activeProgress.done / activeProgress.total)
      : null;

  const connect = async (platform?: ConnectionProvider) => {
    setSigningInPlatform(platform ?? "all");
    setError(null);
    setOutcome(null);
    let signedIn = false;
    try {
      if (settings && settings.universityId !== university) {
        await updateSettings({ universityId: university });
      }
      const res = await transport.call("brightspace.connect", {
        universityId: university,
        ...(platform ? { platform } : {}),
      });
      if (!platform || platform === "brightspace") {
        setFreshBs(res);
      }
      signedIn = res.state === "connected";
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSigningInPlatform(null);
      await refresh();
    }
    // Seamless 1-click flow: once sign-in succeeds, immediately sync all platforms automatically.
    if (signedIn) {
      await sync();
    }
  };

  const disconnect = async () => {
    setDisconnecting(true);
    setError(null);
    setOutcome(null);
    try {
      setFreshBs(await transport.call("brightspace.disconnect"));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setDisconnecting(false);
      void refresh();
    }
  };

  const sync = async () => {
    setError(null);
    setOutcome(null);
    try {
      const s = await syncAll();
      const updatedConns = s.connections ?? [];
      const problemPlatforms = supportedProviders
        .map((p) => ({ p, conn: updatedConns.find((c) => c.provider === p) }))
        .filter(({ conn }) => conn && (conn.state === "error" || conn.state === "needs_reauth"));
      const okPlatforms = supportedProviders
        .map((p) => ({ p, conn: updatedConns.find((c) => c.provider === p) }))
        .filter(({ conn }) => conn?.state === "connected");

      const counts: string[] = [];
      if (s.coursesSynced > 0)
        counts.push(`${s.coursesSynced} course${s.coursesSynced === 1 ? "" : "s"}`);
      if (s.meetingsSynced && s.meetingsSynced > 0)
        counts.push(`${s.meetingsSynced} class meetings`);
      if (s.examsSynced && s.examsSynced > 0) counts.push(`${s.examsSynced} exams`);
      const countLine = counts.length > 0 ? `Synced ${counts.join(" · ")}` : "Sync finished";
      const inboxNote =
        s.changesProposed > 0
          ? ` — ${s.changesProposed} update${s.changesProposed === 1 ? "" : "s"} waiting in Inbox`
          : "";

      if (problemPlatforms.length === 0) {
        setOutcome({
          variant: "success",
          title: `${countLine}${inboxNote}.`,
          detail:
            okPlatforms.length > 0
              ? `Connected: ${okPlatforms.map((x) => providerName(x.p, summary)).join(", ")}.`
              : "Everything is up to date.",
        });
      } else if (okPlatforms.length > 0) {
        setOutcome({
          variant: "warning",
          title: `${countLine} (partial sync)`,
          detail: `${problemPlatforms.map((x) => providerName(x.p, summary)).join(" and ")} couldn't finish — click Sign in on the row above to refresh.`,
        });
      } else {
        setError(
          problemPlatforms[0]?.conn?.error ??
            "Couldn't sync right now. Click Sign in on a platform row above and try again.",
        );
      }
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  return (
    <Dialog open={connectOpen} onOpenChange={setConnectOpen}>
      <DialogPopup className="max-w-[560px]">
        <DialogHeader>
          <DialogTitle>Connect your school</DialogTitle>
          <DialogDescription>
            {secondary
              ? "Sign in through your school board's own login page, and connect Google Classroom if your teachers use it. Hayzen keeps your classes, work and grades on this computer — your password never touches Hayzen."
              : "Sign in once through your university's official login page. Hayzen syncs your courses, timetable, exams, and degree audit locally — your password never touches Hayzen."}
          </DialogDescription>
        </DialogHeader>

        <DialogPanel>
          <FieldLabel label="School">
            <Select
              label="School"
              value={university}
              options={schoolOptions(universities)}
              onChange={setUniversity}
              disabled={anyConnected || busy || syncing}
            />
          </FieldLabel>

          {anyNeedsReauth && !syncing && signingInPlatform === null && (
            <div className="flex items-center gap-3">
              <Mascot pose="reauth" className="size-16 flex-none" />
              <p className="text-[0.8125rem] text-muted-foreground">
                <span className="block font-medium text-foreground">Your sign-in expired.</span>
                Sign in again and Hayzen picks up where it left off.
              </p>
            </div>
          )}

          <CapabilityChips summary={summary} />

          {summary?.capabilities.singleSso && (
            <Alert variant="info" size="compact">
              <KeyRound />
              <AlertTitle>One sign-in, every platform</AlertTitle>
              <AlertDescription>
                {profile.shortName}'s SSO session can unlock {providerName("brightspace", summary)},{" "}
                {summary.portalName}, and degree audit together inside an isolated, encrypted
                browser profile.
              </AlertDescription>
            </Alert>
          )}

          {hasSchoolLms && summary?.signInProvider === "google" && (
            <Alert variant="warning" size="compact">
              <AlertCircle />
              <AlertTitle>{profile.shortName} signs in with Google</AlertTitle>
              <AlertDescription>
                Google sometimes refuses to sign in inside apps. If the sign-in window shows "This
                browser or app may not be secure", connect Google Classroom below instead, or add
                your work by hand.
              </AlertDescription>
            </Alert>
          )}

          {listedProviders.length > 0 && (
            <ul
              className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card"
              role="status"
              aria-live="polite"
            >
              {listedProviders.map((p) => (
                <PlatformRow
                  key={p}
                  provider={p}
                  providerLabel={providerName(p, summary)}
                  conn={connFor(p)}
                  supported={supported[p]}
                  isActivelySyncing={syncing && activeProgress?.platform === p}
                  isSigningIn={
                    signingInPlatform === p || (signingInPlatform === "all" && p === "brightspace")
                  }
                  disabled={busy || syncing || mode === "offline"}
                  onSignIn={(prov) => void connect(prov)}
                />
              ))}
            </ul>
          )}

          {summary?.capabilities.googleClassroom && (
            <div className="rounded-xl border border-border bg-card px-3.5 py-3">
              <ClassroomConnect />
            </div>
          )}

          {(syncing || syncLog.length > 0) && (
            <div className="space-y-2 rounded-xl border border-border bg-card px-3.5 py-3">
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-2 text-xs font-medium text-foreground">
                  {syncing ? (
                    <Mascot pose="sync" className="-my-3 size-12" />
                  ) : (
                    <CheckCircle2 className="size-3.5 text-success" />
                  )}
                  {syncing
                    ? (activeProgress?.message ?? `Syncing ${profile.shortName}…`)
                    : "Sync activity"}
                </span>
                {syncing && activeProgress && activeProgress.total > 0 && (
                  <span className="text-[11px] tabular-nums text-muted-foreground">
                    {activeProgress.done}/{activeProgress.total}
                  </span>
                )}
              </div>
              {syncing &&
                (ratio === null ? (
                  <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                    <div className="h-full w-2/5 rounded-full bg-primary [animation:hz-indeterminate_1.2s_ease-in-out_infinite]" />
                  </div>
                ) : (
                  <Progress value={ratio} />
                ))}
              {syncLog.length > 0 && (
                <ul className="max-h-36 space-y-1 overflow-y-auto border-t border-border/60 pt-2 text-xs">
                  {syncLog.map((entry, idx) => {
                    const isLatest = syncing && idx === syncLog.length - 1;
                    const isErr = entry.phase === "error" || entry.phase === "needs_reauth";
                    return (
                      <li key={entry.id} className="flex items-start gap-2 leading-snug">
                        {isLatest ? (
                          <Spinner size="xs" className="mt-0.5 flex-none text-primary" />
                        ) : isErr ? (
                          <AlertCircle className="mt-0.5 size-3 flex-none text-destructive-foreground" />
                        ) : (
                          <Check className="mt-0.5 size-3 flex-none text-success" />
                        )}
                        {entry.platform && (
                          <span className="flex-none rounded bg-muted px-1 py-px text-[10px] font-medium text-muted-foreground">
                            {providerName(entry.platform, summary)}
                          </span>
                        )}
                        <span
                          className={cx(
                            "min-w-0 flex-1",
                            isLatest
                              ? "text-foreground"
                              : isErr
                                ? "text-destructive-foreground"
                                : "text-muted-foreground",
                          )}
                        >
                          {entry.message}
                        </span>
                      </li>
                    );
                  })}
                  <div ref={logEndRef} />
                </ul>
              )}
            </div>
          )}

          {signingInPlatform !== null && (
            <Alert variant="default" size="compact">
              <Spinner size="xs" />
              <AlertDescription>
                Finish signing in to{" "}
                {signingInPlatform === "all"
                  ? profile.shortName
                  : providerName(signingInPlatform, summary)}{" "}
                in the browser window that opened.
              </AlertDescription>
            </Alert>
          )}

          {outcome && !syncing && (
            <Alert variant={outcome.variant} size="compact">
              {outcome.variant === "success" ? <CheckCircle2 /> : <AlertCircle />}
              <AlertTitle>{outcome.title}</AlertTitle>
              <AlertDescription>{outcome.detail}</AlertDescription>
            </Alert>
          )}

          {error && !syncing && (
            <Alert variant="error" size="compact">
              <AlertCircle />
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}

          {mode === "offline" && (
            <p className="text-xs text-muted-foreground">
              Connecting requires the Hayzen desktop app. This window is running in offline preview
              mode.
            </p>
          )}

          <Separator />

          <div className="flex gap-2.5 text-xs text-muted-foreground">
            <GitPullRequest className="mt-0.5 size-3.5 flex-none" />
            <p className="leading-relaxed">
              <span className="font-medium text-foreground">Don't see your school?</span> High
              schools can pick "Other high school (Google Classroom)".{" "}
              <a
                href="https://github.com/youssefibrahim8/hayzen-highschool/blob/main/CONTRIBUTING-UNIVERSITIES.md"
                target="_blank"
                rel="noreferrer noopener"
                className="underline decoration-current/40 underline-offset-2 hover:text-foreground"
              >
                Add your school
              </a>
              . Each one is a small file any student can contribute, and every student there
              benefits.
            </p>
          </div>
        </DialogPanel>

        <DialogFooter className="flex-wrap justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            {hasSchoolLms && (!anyConnected || anyNeedsReauth) && (
              <Button
                variant={anyConnected ? "outline" : "default"}
                disabled={busy || syncing || mode === "offline"}
                onClick={() => void connect()}
              >
                <LogIn />
                {signingInPlatform !== null
                  ? "Waiting for sign-in…"
                  : anyNeedsReauth
                    ? "Sign in & sync"
                    : `Sign in with ${profile.shortName}`}
              </Button>
            )}
            {anyConnected && (
              <Button disabled={busy || syncing || mode === "offline"} onClick={() => void sync()}>
                <RefreshCw className={syncing ? "animate-spin" : ""} />
                {syncing ? "Syncing…" : "Sync all"}
              </Button>
            )}
            {syncing && (
              <Button variant="outline" onClick={() => setConnectOpen(false)}>
                <Minimize2 />
                Minimize
              </Button>
            )}
          </div>
          {anyEverConnected && (
            <Button variant="ghost" disabled={busy || syncing} onClick={() => void disconnect()}>
              <Unplug />
              {disconnecting ? "Disconnecting…" : "Disconnect"}
            </Button>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
