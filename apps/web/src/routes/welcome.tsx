import type { AiProviderId, UniversityId, UniversityManifestSummary } from "@hayzen/contracts";
import { HayzenMark } from "~/components/HayzenMark";
import { getUniversity } from "@hayzen/core";
import { useNavigate } from "@tanstack/react-router";
import {
  AlertCircle,
  ArrowLeft,
  Check,
  ChevronDown,
  GraduationCap,
  LogIn,
  Plus,
  RotateCw,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useUniversities } from "~/components/ConnectSheet";
import { isReady, PROVIDER_SHORT, useProviderList } from "~/components/chat/providers";
import { Privacy } from "~/components/Privacy";
import { ProviderLogo } from "~/components/ProviderLogo";
import { Button } from "~/components/ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "~/components/ui/collapsible";
import { Input } from "~/components/ui/input";
import {
  Select,
  SelectGroup,
  SelectGroupLabel,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { ClassroomConnect } from "~/components/ClassroomConnect";
import { schoolGroup, sortSchools } from "~/lib/schools";
import { Spinner } from "~/components/ui/spinner";
import { providerName } from "~/lib/connections";
import { cx, relativeTime } from "~/lib/format";
import { hasOwnSemester } from "~/lib/onboarding";
import { errorMessage } from "~/rpc/client";
import { useHayzen, useNow, useSyncProgress } from "~/state/store";

const ADD_UNIVERSITY_URL =
  "https://github.com/omaribrahim6/hayzen/blob/main/CONTRIBUTING-UNIVERSITIES.md";

/** Keep setup optional. Only the explicit sample-data action may switch semester databases. */
export default function WelcomeRoute() {
  const { semester, settings, updateSettings, mutate, mode, syncing } = useHayzen();
  const navigate = useNavigate();
  const [finishing, setFinishing] = useState<"skip" | "tour" | "demo" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const own = semester ? hasOwnSemester(semester) : false;
  const offline = mode === "offline";
  // updateSettings is optimistic; keep the heading and actions stable while saving.
  const [reopened] = useState(() => Boolean(settings?.onboardingCompletedAt));
  const saving = finishing !== null;

  const finish = useCallback(
    async (how: "skip" | "tour" | "demo") => {
      if (saving) return;
      setFinishing(how);
      setError(null);
      try {
        if (how === "demo" && !own && semester?.origin !== "demo") await mutate("demo.load");
        if (!reopened && !offline)
          await updateSettings({ onboardingCompletedAt: new Date().toISOString() });
        await navigate({ to: "/", search: how === "tour" ? { tour: true } : {}, replace: true });
      } catch (e) {
        setError(errorMessage(e));
        setFinishing(null);
      }
    },
    [saving, own, semester?.origin, mutate, reopened, offline, updateSettings, navigate],
  );

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // Let an open select or API-key editor handle its own Escape first.
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.repeat)
        return;
      if (document.querySelector('[role="listbox"], [role="dialog"], input[type="password"]'))
        return;
      event.preventDefault();
      void finish("skip");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [finish]);

  return (
    <div className="mx-auto flex min-h-full w-full max-w-3xl flex-col px-6 pb-8 pt-6 sm:pt-10">
      <div className="mb-7 flex flex-wrap items-center justify-between gap-3">
        {reopened ? (
          <Button
            variant="ghost-muted"
            size="sm"
            className="-ml-2"
            onClick={() =>
              window.history.length > 1 ? window.history.back() : void navigate({ to: "/" })
            }
          >
            <ArrowLeft /> Back
          </Button>
        ) : (
          <HayzenMark className="h-7 w-8 text-foreground" />
        )}
        <Button
          variant="ghost-muted"
          size="sm"
          disabled={saving}
          onClick={() => void finish("skip")}
        >
          {finishing === "skip" && <Spinner />}
          {reopened ? "Go to Today" : "Skip setup"}
        </Button>
      </div>
      <h1 className="text-2xl font-semibold tracking-tight text-foreground folder:font-display folder:text-[2rem] folder:font-bold folder:tracking-normal">
        {reopened ? "Set up Hayzen" : "Welcome to Hayzen"}
      </h1>
      <p className="mt-2 max-w-xl text-sm leading-relaxed text-muted-foreground">
        Connect your school to bring in your semester, or take a quick tour first. No Hayzen account
        needed.
      </p>

      <div className="mt-8 border-t border-border/60">
        <UniversityBand offline={offline} />
        <Collapsible>
          <CollapsibleTrigger className="group flex w-full items-center gap-3 rounded-md py-4 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-medium">
                Connect an AI provider{" "}
                <span className="font-normal text-muted-foreground">(optional)</span>
              </span>
              <span className="mt-1 block text-xs leading-relaxed text-muted-foreground">
                For Ask, use a separate AI account or a local model. You can decide later.
              </span>
            </span>
            <ChevronDown className="size-4 flex-none text-muted-foreground motion-safe:transition-transform group-data-[panel-open]:rotate-180" />
          </CollapsibleTrigger>
          <CollapsiblePanel>
            <AssistantBand offline={offline} />
          </CollapsiblePanel>
        </Collapsible>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-4 border-y border-border/60 py-5">
        <div className="min-w-44 flex-1">
          <h2 className="text-sm font-medium">Find your way around</h2>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
            See where to plan, study and ask questions.{" "}
            {semester?.origin === "demo" && "You’ll see sample data until you connect."}
          </p>
        </div>
        <Button disabled={saving} onClick={() => void finish("tour")}>
          {finishing === "tour" && <Spinner />} Take the tour
        </Button>
      </div>

      {error && (
        <p role="alert" className="mt-4 flex items-start gap-2 text-sm text-destructive-foreground">
          <AlertCircle className="mt-0.5 size-4 flex-none" />
          {error}
        </p>
      )}
      {own && (
        <Button
          variant="outline"
          className="mt-5 self-end"
          disabled={saving}
          onClick={() => void finish("skip")}
        >
          Open my semester
        </Button>
      )}
      {!own && semester?.origin !== "demo" && (
        <Button
          variant="outline"
          className="mt-5 self-start"
          disabled={saving || syncing}
          onClick={() => void finish("demo")}
        >
          {finishing === "demo" && <Spinner />} Explore sample data
        </Button>
      )}
      <div className="mt-6">
        <Privacy notice />
      </div>
      <p className="mt-auto pt-8 text-xs leading-relaxed text-muted-foreground">
        Your semester is stored on this computer. Return here from Settings → University.
      </p>
    </div>
  );
}

// Each part of the page is one band: its label on the left, its rows on the right.
function Band({ title, children }: { readonly title: string; readonly children: ReactNode }) {
  return (
    <section className="grid gap-x-10 border-b border-border/60 py-4 sm:grid-cols-[6rem_minmax(0,1fr)]">
      <h2 className="text-sm leading-10 text-muted-foreground">{title}</h2>
      <div className="min-w-0">{children}</div>
    </section>
  );
}

// Rows share one icon column, so names, checks and progress line up down the page.
function RowIcon({ children }: { readonly children: ReactNode }) {
  return (
    <span className="flex size-5 flex-none items-center justify-center text-muted-foreground">
      {children}
    </span>
  );
}

function Row(props: {
  readonly icon: ReactNode;
  readonly title: ReactNode;
  readonly detail?: ReactNode;
  readonly action?: ReactNode;
  readonly className?: string;
}) {
  return (
    <div className={cx("flex min-h-10 items-center gap-3 py-1.5", props.className)}>
      <RowIcon>{props.icon}</RowIcon>
      <div className="min-w-0 flex-1">
        <div className="text-sm text-foreground">{props.title}</div>
        {props.detail && (
          <div className="text-xs leading-normal text-muted-foreground">{props.detail}</div>
        )}
      </div>
      {props.action && <div className="flex flex-none items-center gap-2">{props.action}</div>}
    </div>
  );
}

const ReadyDot = () => <Check className="size-4 text-success" aria-label="Ready" />;
const EmptyDot = () => (
  <span aria-hidden className="size-2 rounded-full border border-muted-foreground/60" />
);

// ── University ───────────────────────────────────────────────────────────────

/** "Courses and grades from Brightspace, your timetable and exams from Carleton Central, and your degree audit." */
function whatSyncs(summary: UniversityManifestSummary | undefined): string | null {
  if (!summary) return null;
  const c = summary.capabilities;
  const parts: string[] = [];
  if (c.lms) parts.push(`courses and grades from ${providerName("brightspace", summary)}`);
  if (c.timetable)
    parts.push(`your timetable${c.exams ? " and exams" : ""} from ${summary.portalName}`);
  if (c.degreeAudit) parts.push("your degree audit");
  if (c.googleClassroom)
    parts.push(
      c.lms
        ? "Google Classroom if your teachers use it"
        : "your classes and classwork from Google Classroom",
    );
  if (parts.length === 0) return null;
  const sentence =
    parts.length === 1
      ? parts[0]!
      : `${parts.slice(0, -1).join(", ")}${parts.length > 2 ? "," : ""} and ${parts.at(-1)}`;
  return `${sentence.charAt(0).toUpperCase()}${sentence.slice(1)}.`;
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

function UniversityBand({ offline }: { readonly offline: boolean }) {
  const { semester, settings, updateSettings, signInAndSync, syncing } = useHayzen();
  const { syncProgress } = useSyncProgress();
  const now = useNow();
  const universities = useUniversities();
  const [university, setUniversity] = useState<UniversityId>(settings?.universityId ?? "carleton");
  const [signingIn, setSigningIn] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const summary = universities.find((u) => u.id === university);
  const profile = getUniversity(university);
  const own = semester ? hasOwnSemester(semester) : false;
  const connections = semester?.origin === "real" ? semester.connections : [];
  const problems = connections.filter((c) => c.state === "needs_reauth" || c.state === "error");
  const lastSuccess = connections
    .map((c) => c.lastSuccessAt)
    .filter((t): t is string => t !== undefined)
    .sort()
    .at(-1);

  const connect = async () => {
    setSigningIn(true);
    setError(null);
    try {
      if (settings && settings.universityId !== university)
        await updateSettings({ universityId: university });
      const result = await signInAndSync(university);
      if (result === null) setError(`Sign-in wasn't finished. Try again when you're ready.`);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSigningIn(false);
    }
  };

  const busy = signingIn || syncing;
  const ratio =
    syncing && syncProgress && syncProgress.total > 0
      ? Math.min(1, syncProgress.done / syncProgress.total)
      : null;

  let status: ReactNode;
  if (syncing) {
    status = (
      <div role="status" className="py-1.5">
        <Row
          icon={<Spinner size="sm" className="text-primary" />}
          title={syncProgress?.message ?? `Syncing ${profile.shortName}…`}
          detail={syncProgress?.platform ? providerName(syncProgress.platform, summary) : undefined}
          action={
            syncProgress && syncProgress.total > 0 ? (
              <span className="text-xs tabular-nums text-muted-foreground">
                {syncProgress.done}/{syncProgress.total}
              </span>
            ) : undefined
          }
        />
        <div className="ml-8 h-1 overflow-hidden rounded-full bg-muted">
          {ratio === null ? (
            <div className="h-full w-1/3 rounded-full bg-primary [animation:hz-indeterminate_1.2s_ease-in-out_infinite]" />
          ) : (
            <div
              className="h-full rounded-full bg-primary transition-[width] duration-300"
              style={{ width: `${Math.max(4, ratio * 100)}%` }}
            />
          )}
        </div>
      </div>
    );
  } else if (signingIn) {
    status = (
      <Row
        icon={<Spinner size="sm" className="text-primary" />}
        title="Waiting for you to sign in"
        detail={`Finish signing in to ${profile.shortName} in the window that opened.`}
      />
    );
  } else if (own && semester) {
    const counts = [
      plural(semester.courses.length, "course"),
      semester.meetings.length > 0 ? plural(semester.meetings.length, "class meeting") : null,
      semester.exams.length > 0 ? plural(semester.exams.length, "exam") : null,
    ].filter(Boolean);
    status = (
      <Row
        icon={<ReadyDot />}
        title={`${profile.shortName} connected`}
        detail={`${counts.join(" · ")}${lastSuccess ? ` · synced ${relativeTime(lastSuccess, now)}` : ""}`}
      />
    );
  }

  return (
    <Band title="School">
      <div className="flex min-h-10 flex-wrap items-center gap-x-3 gap-y-2">
        <RowIcon>
          <GraduationCap className="size-4" />
        </RowIcon>
        <div className="min-w-56 flex-1 sm:max-w-72 sm:flex-none">
          <Select
            value={university}
            disabled={own || busy || offline}
            onValueChange={(v) => v && setUniversity(v as UniversityId)}
          >
            <SelectTrigger size="sm" aria-label="School">
              <SelectValue>{summary?.name ?? profile.name}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {sortSchools(universities)
                .reduce<Array<{ label: string; items: UniversityManifestSummary[] }>>(
                  (groups, u) => {
                    const label = schoolGroup(u);
                    const last = groups[groups.length - 1];
                    if (last?.label === label) last.items.push(u);
                    else groups.push({ label, items: [u] });
                    return groups;
                  },
                  [],
                )
                .map((g) => (
                  <SelectGroup key={g.label}>
                    <SelectGroupLabel>{g.label}</SelectGroupLabel>
                    {g.items.map((u) => (
                      <SelectItem key={u.id} value={u.id}>
                        {u.name}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                ))}
            </SelectPopup>
          </Select>
        </div>
        {!own && !busy && (summary?.capabilities.lms ?? true) && (
          <Button
            size="sm"
            className="ml-8 sm:ml-auto"
            disabled={offline}
            onClick={() => void connect()}
          >
            <LogIn />
            Sign in with {profile.shortName}
          </Button>
        )}
      </div>

      {!own && !busy && (
        <p className="ml-8 mt-1 max-w-xl text-xs leading-relaxed text-muted-foreground">
          {whatSyncs(summary)}{" "}
          {(summary?.capabilities.lms ?? true)
            ? `Sign in once on ${profile.shortName}’s own page. Hayzen reuses that session until it expires and never sees your password.`
            : "You sign in on Google’s own page; Hayzen never sees your password."}
        </p>
      )}

      {summary?.capabilities.googleClassroom && !offline && !busy && (
        <ClassroomConnect className="ml-8 mt-2" />
      )}

      {status && (
        <div className="mt-1" aria-live={syncing ? undefined : "polite"}>
          {status}
        </div>
      )}

      {!busy &&
        problems.map((c) => (
          <Row
            key={c.provider}
            icon={<AlertCircle className="size-4 text-warning-foreground" />}
            title={`${providerName(c.provider, summary)} didn't finish`}
            detail={c.error ?? "Sign in again to sync it."}
            action={
              <Button size="xs" variant="outline" onClick={() => void connect()}>
                Sign in again
              </Button>
            }
          />
        ))}

      {error && !busy && (
        <Row
          icon={<AlertCircle className="size-4 text-destructive-foreground" />}
          title={
            <span role="alert" className="text-destructive-foreground">
              {error}
            </span>
          }
        />
      )}

      {offline && (
        <p className="ml-8 mt-1 text-xs text-muted-foreground">
          Connecting needs the Hayzen desktop app.
        </p>
      )}

      {!own && !busy && (
        <p className="ml-8 mt-2 text-xs text-muted-foreground">
          Not listed?{" "}
          <a
            href={ADD_UNIVERSITY_URL}
            target="_blank"
            rel="noreferrer noopener"
            className="underline decoration-current/40 underline-offset-2 hover:text-foreground"
          >
            Add your school
          </a>{" "}
          — each one is a small file any student can contribute.
        </p>
      )}
    </Band>
  );
}

// ── AI ───────────────────────────────────────────────────────────────────────

const LOCAL_CLIS = [
  "claude_cli",
  "codex_cli",
  "agy_cli",
] as const satisfies readonly AiProviderId[];
type LocalCli = (typeof LOCAL_CLIS)[number];
const isLocalCli = (id: AiProviderId): id is LocalCli =>
  (LOCAL_CLIS as readonly string[]).includes(id);
const KEY_PROVIDERS = [
  "anthropic",
  "gemini",
  "openai_compat",
] as const satisfies readonly AiProviderId[];

const DETAIL: Partial<Record<AiProviderId, string>> = {
  claude_cli: "Found on this computer. Uses your Claude plan.",
  codex_cli: "Found on this computer. Uses your ChatGPT plan through Codex.",
  agy_cli: "Found on this computer. Uses your Google plan.",
  chatgpt_oauth: "Use your ChatGPT plan. No API key needed.",
  ollama: "Free, and runs entirely on this computer.",
  anthropic: "Claude models with your own API key.",
  gemini: "Gemini models with your own API key.",
  openai_compat: "OpenAI, OpenRouter, Groq or another compatible API.",
};

type Detection = "checking" | "found" | "missing";

function AssistantBand({ offline }: { readonly offline: boolean }) {
  const { transport, status } = useHayzen();
  const { providers, refresh, error } = useProviderList();
  const [detected, setDetected] = useState<Partial<Record<LocalCli, Detection>>>({});
  const [busy, setBusy] = useState<Partial<Record<AiProviderId, boolean>>>({});
  const [errors, setErrors] = useState<Partial<Record<AiProviderId, string>>>({});
  const [keyFor, setKeyFor] = useState<AiProviderId | null>(null);
  const [key, setKey] = useState("");
  const [moreOpen, setMoreOpen] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const detect = useCallback(
    (ids: readonly LocalCli[]) => {
      setDetected((d) => ({ ...d, ...Object.fromEntries(ids.map((id) => [id, "checking"])) }));
      for (const id of ids) {
        transport.call("ai.provider.test", { id }).then(
          (r) => alive.current && setDetected((d) => ({ ...d, [id]: r.ok ? "found" : "missing" })),
          () => alive.current && setDetected((d) => ({ ...d, [id]: "missing" })),
        );
      }
    },
    [transport],
  );

  useEffect(() => {
    if (offline || status.kind !== "open") return;
    detect(LOCAL_CLIS);
  }, [offline, status.kind, detect]);

  const setError = (id: AiProviderId, message: string | null) =>
    setErrors((e) => {
      const next = { ...e };
      if (message === null) delete next[id];
      else next[id] = message;
      return next;
    });

  /** Runs one provider action, then reloads the list so every row reflects the server. */
  const run = async (id: AiProviderId, action: () => Promise<string | null>) => {
    setBusy((b) => ({ ...b, [id]: true }));
    setError(id, null);
    try {
      const problem = await action();
      if (problem) setError(id, problem);
    } catch (e) {
      setError(id, errorMessage(e));
    } finally {
      void refresh();
      if (alive.current) setBusy((b) => ({ ...b, [id]: false }));
    }
  };

  const enable = (id: AiProviderId) =>
    run(id, async () => {
      // Check before turning it on, so a provider only shows as ready when it can answer.
      const probe = await transport.call("ai.provider.test", { id });
      if (!probe.ok) return probe.message;
      await transport.call("ai.provider.save", { id, enabled: true });
      return null;
    });

  const signInChatGpt = () =>
    run("chatgpt_oauth", async () => {
      const status = await transport.call("ai.chatgpt.signIn");
      return status.signedIn ? null : "Sign-in wasn't finished. Try again when you're ready.";
    });

  const saveKey = (id: AiProviderId) =>
    run(id, async () => {
      const value = key.trim();
      if (!value) return "Paste a key first.";
      await transport.call("ai.provider.save", { id, apiKey: value, enabled: true });
      setKey(""); // write-only: never kept in the renderer
      setKeyFor(null);
      const probe = await transport.call("ai.provider.test", { id });
      return probe.ok ? null : `Key saved, but the test failed: ${probe.message}`;
    });

  if (offline) {
    return (
      <Band title="AI">
        <p className="text-sm leading-10 text-muted-foreground">
          AI is set up in the Hayzen desktop app.
        </p>
      </Band>
    );
  }

  const byId = new Map((providers ?? []).map((p) => [p.id, p]));
  const ready = (providers ?? []).filter(isReady);
  const anyReady = ready.length > 0;
  const checking = LOCAL_CLIS.some((id) => (detected[id] ?? "checking") === "checking");
  const found = LOCAL_CLIS.filter((id) => detected[id] === "found");
  const readyIds = new Set(ready.map((p) => p.id));
  const missing = LOCAL_CLIS.filter((id) => detected[id] === "missing" && !readyIds.has(id));

  // Up front: what's ready, what was found here, and ChatGPT (the plan most students already have).
  const primaryIds: AiProviderId[] = [];
  const add = (id: AiProviderId) => !primaryIds.includes(id) && primaryIds.push(id);
  ready.forEach((p) => add(p.id));
  found.forEach(add);
  add("chatgpt_oauth");
  const moreIds: AiProviderId[] = (
    ["ollama", ...KEY_PROVIDERS, ...missing] as AiProviderId[]
  ).filter((id) => !primaryIds.includes(id));

  const actionFor = (id: AiProviderId): ReactNode => {
    const p = byId.get(id);
    if (p && isReady(p)) {
      return p.isDefault && ready.length > 1 ? (
        <span className="text-xs text-muted-foreground">Default</span>
      ) : null;
    }
    const pending = !!busy[id];
    if (id === "chatgpt_oauth") {
      return (
        <Button size="xs" variant="outline" disabled={pending} onClick={() => void signInChatGpt()}>
          {pending ? <Spinner /> : <LogIn />}
          {pending ? "Waiting for browser…" : "Sign in"}
        </Button>
      );
    }
    if (isLocalCli(id) && detected[id] !== "found") {
      return (
        <Button
          size="xs"
          variant="ghost-muted"
          disabled={detected[id] === "checking"}
          onClick={() => detect([id])}
        >
          <RotateCw className={cx(detected[id] === "checking" && "animate-spin")} />
          Check again
        </Button>
      );
    }
    if ((KEY_PROVIDERS as readonly AiProviderId[]).includes(id)) {
      return keyFor === id ? null : (
        <Button
          size="xs"
          variant="outline"
          disabled={pending}
          onClick={() => {
            setKey("");
            setKeyFor(id);
          }}
        >
          Add key
        </Button>
      );
    }
    return (
      <Button size="xs" variant="outline" disabled={pending} onClick={() => void enable(id)}>
        {pending && <Spinner />}
        {pending ? "Checking…" : "Use"}
      </Button>
    );
  };

  const detailFor = (id: AiProviderId): ReactNode => {
    const p = byId.get(id);
    if (errors[id]) return <span className="text-destructive-foreground">{errors[id]}</span>;
    if (id === "chatgpt_oauth" && p?.accountEmail && isReady(p))
      return `Signed in as ${p.accountEmail}.`;
    if (isLocalCli(id) && detected[id] === "missing")
      return "Not found on this computer. Install it and sign in, then check again.";
    if (p && isReady(p) && !isLocalCli(id)) return "Ready.";
    return DETAIL[id];
  };

  const row = (id: AiProviderId) => {
    const p = byId.get(id);
    return (
      <div key={id}>
        <Row
          icon={p && isReady(p) ? <ReadyDot /> : <EmptyDot />}
          title={
            <span className="flex items-center gap-2">
              <ProviderLogo id={id} />
              {PROVIDER_SHORT[id]}
            </span>
          }
          detail={detailFor(id)}
          action={actionFor(id)}
        />
        {keyFor === id && (
          <form
            className="mb-2 ml-8 flex flex-wrap items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void saveKey(id);
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") setKeyFor(null);
            }}
          >
            <Input
              type="password"
              size="sm"
              font="mono"
              autoFocus
              autoComplete="off"
              spellCheck={false}
              aria-label={`${PROVIDER_SHORT[id].replace(/ API$/, "")} API key`}
              placeholder="Paste your key"
              value={key}
              onChange={(e) => setKey(e.target.value)}
              className="min-w-0 flex-1"
            />
            <Button size="xs" type="submit" disabled={busy[id] || key.trim() === ""}>
              {busy[id] && <Spinner />}
              Save
            </Button>
            <Button size="xs" variant="ghost-muted" type="button" onClick={() => setKeyFor(null)}>
              Cancel
            </Button>
            <p className="w-full text-[0.6875rem] text-muted-foreground">
              Encrypted with your system keychain. Never shown again.
              {id === "openai_compat" &&
                " This connects to OpenAI. For OpenRouter, Groq or another service, set its address in Settings → AI providers."}
            </p>
          </form>
        )}
      </div>
    );
  };

  return (
    <Band title="AI">
      {error && (
        <p className="text-sm">
          {error}{" "}
          <button type="button" className="underline" onClick={() => void refresh()}>
            Retry
          </button>
        </p>
      )}
      {providers === null ? (
        <Row
          icon={<Spinner size="sm" />}
          title={<span className="text-muted-foreground">Looking for AI on this computer…</span>}
        />
      ) : (
        <>
          {primaryIds.map(row)}
          {checking && found.length === 0 && (
            <Row
              icon={<Spinner size="sm" />}
              title={
                <span className="text-muted-foreground">
                  Checking for Claude Code, Codex and Antigravity…
                </span>
              }
            />
          )}
          <Collapsible open={moreOpen} onOpenChange={setMoreOpen}>
            <CollapsibleTrigger className="group flex min-h-10 w-full items-center gap-3 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset">
              <RowIcon>
                <Plus className="size-4" />
              </RowIcon>
              <span className="text-sm text-muted-foreground group-hover:text-foreground">
                {anyReady ? "Add another" : "Other ways to connect AI"}
              </span>
              {!moreOpen && (
                <span className="hidden truncate text-xs text-muted-foreground/70 sm:inline">
                  {moreIds.map((id) => PROVIDER_SHORT[id]).join(", ")}
                </span>
              )}
              <ChevronDown className="ml-auto size-4 text-muted-foreground transition-transform group-data-[panel-open]:rotate-180" />
            </CollapsibleTrigger>
            <CollapsiblePanel>{moreIds.map(row)}</CollapsiblePanel>
          </Collapsible>
          {!anyReady && (
            <p className="ml-8 mt-1 text-xs text-muted-foreground">
              Optional. Today, Calendar and Grades work without AI; you can add one later in
              Settings.
            </p>
          )}
        </>
      )}
    </Band>
  );
}
