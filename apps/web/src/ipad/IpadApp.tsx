import { forgetOfflineNotebook, purgeCompanionOfflineSession } from "./offline-notebook-vault";
import { Loader2, Share, SquarePlus } from "lucide-react";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { HayzenMark } from "~/components/HayzenMark";
import { cx } from "~/lib/format";
import { LiveRpcClient } from "~/rpc/client";
import {
  cleanUrl,
  clearToken,
  forgetInstallLink,
  getToken,
  isStandalone,
  prepareInstall,
  redeem,
  shouldOfferInstall,
  skipInstall,
} from "./session";
import { PhoneApp, usePhone } from "./Phone";
import { Workspace } from "./Workspace";
import { Mascot } from "~/components/Mascot";

type Phase =
  | { readonly kind: "booting" }
  | { readonly kind: "pair"; readonly message?: string }
  | { readonly kind: "install"; readonly token: string }
  | { readonly kind: "ready"; readonly token: string };

async function boot(): Promise<Phase> {
  const params = new URLSearchParams(location.search);
  const code = params.get("code");
  const previouslyPaired = getToken();
  const installTicket = params.get("install");
  let message: string | undefined;

  if (installTicket && !getToken()) {
    try {
      await redeem({ installTicket });
    } catch (err) {
      message = err instanceof Error ? err.message : String(err);
    }
  } else if (code) {
    try {
      await redeem({ code });
    } catch (err) {
      // A stale QR on a tablet that's already paired just opens the app.
      if (!getToken()) message = err instanceof Error ? err.message : String(err);
    }
  }
  const token = getToken();
  if (token && token !== previouslyPaired) {
    try {
      localStorage.removeItem("hayzen.ipad.pendingInk");
      await forgetOfflineNotebook();
    } catch {
      clearToken();
      return {
        kind: "pair",
        message:
          "Couldn’t clear the previous local copy. Clear Hayzen’s site storage before pairing.",
      };
    }
  }
  if (!token) {
    cleanUrl();
    return { kind: "pair", ...(message ? { message } : {}) };
  }
  if (shouldOfferInstall()) return { kind: "install", token };
  if (!isStandalone()) cleanUrl();
  return { kind: "ready", token };
}

export function IpadApp() {
  const [phase, setPhase] = useState<Phase>({ kind: "booting" });
  const unpaired = useCallback((message: string) => setPhase({ kind: "pair", message }), []);
  useEffect(() => {
    void boot().then(setPhase);
  }, []);

  switch (phase.kind) {
    case "booting":
      return (
        <Centered>
          <Loader2 className="size-5 animate-spin text-muted-foreground" />
        </Centered>
      );
    case "pair":
      return <PairScreen message={phase.message} onPaired={() => void boot().then(setPhase)} />;
    case "install":
      return (
        <InstallScreen
          token={phase.token}
          onSkip={() => setPhase({ kind: "ready", token: phase.token })}
        />
      );
    case "ready":
      return <Session token={phase.token} onUnpaired={unpaired} />;
  }
}

function Session({
  token,
  onUnpaired,
}: {
  readonly token: string;
  readonly onUnpaired: (message: string) => void;
}) {
  const transport = useMemo(() => {
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    return new LiveRpcClient(async () => ({ wsUrl: `${proto}//${location.host}/rpc`, token }));
  }, [token]);
  useEffect(() => {
    transport.start();
    const off = transport.onStatus((s) => {
      if (s.kind === "unauthorized") {
        clearToken();
        void purgeCompanionOfflineSession().then(
          () => onUnpaired("This iPad isn't paired anymore. Local offline data was cleared."),
          () =>
            onUnpaired(
              "This iPad was unpaired. To remove any remaining offline data, clear Hayzen’s site storage.",
            ),
        );
      }
    });
    const changed = (e: StorageEvent) => {
      if (e.key === "hayzen.ipad.deviceToken" && getToken() !== token) {
        transport.stop();
        onUnpaired("Pairing changed in another tab. Reopen Hayzen to continue.");
      }
    };
    window.addEventListener("storage", changed);
    return () => {
      off();
      transport.stop();
    };
  }, [transport, onUnpaired]);
  const phone = usePhone();
  const forgetDevice = async () => {
    transport.stop();
    clearToken();
    await purgeCompanionOfflineSession();
    onUnpaired("This device was forgotten. Pair it again to reconnect.");
  };
  return phone ? (
    <PhoneApp transport={transport} />
  ) : (
    <Workspace transport={transport} onForgetDevice={forgetDevice} />
  );
}

function Centered({ children }: { readonly children: ReactNode }) {
  return (
    <div className="hz-safe-top flex h-full items-center justify-center p-8 text-foreground">
      {children}
    </div>
  );
}

function Title({
  eyebrow,
  mark,
  children,
}: {
  readonly eyebrow?: ReactNode;
  readonly mark?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <>
      {mark ?? <HayzenMark className="h-8 w-[38px] text-foreground" />}
      {eyebrow}
      <h1
        className={cx(
          "font-display text-[1.9rem] leading-tight font-bold",
          eyebrow ? "mt-1.5" : "mt-5",
        )}
      >
        {children}
      </h1>
    </>
  );
}

function PairScreen({
  message,
  onPaired,
}: {
  readonly message?: string | undefined;
  readonly onPaired: () => void;
}) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(message ?? null);
  const submit = async () => {
    if (!code.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await redeem({ code });
      onPaired();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Centered>
      <div className="w-full max-w-[470px]">
        <Title
          mark={message ? <Mascot pose="reauth" className="-mb-2 -ml-3 size-24" /> : undefined}
        >
          {message ? "Pair this iPad again" : "Connect to your computer"}
        </Title>
        <ol className="mt-6 space-y-3.5 text-[0.9rem] text-foreground/85">
          <li className="flex items-center gap-3">
            <Step n={1} />
            <span>
              On your computer, open Hayzen, then{" "}
              <span className="font-bold text-foreground">Settings → iPad & Tablets</span>
            </span>
          </li>
          <li className="flex items-center gap-3">
            <Step n={2} />
            <span>
              Click <span className="font-bold text-foreground">Show QR code</span>
            </span>
          </li>
          <li className="flex items-center gap-3">
            <Step n={3} /> Point this iPad's Camera at it
          </li>
        </ol>
        {isStandalone() && (
          <form
            className="mt-8 space-y-2"
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
          >
            <label className="block text-xs font-medium text-muted-foreground" htmlFor="pair-code">
              Or type the pairing code shown under the QR code
            </label>
            <input
              id="pair-code"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={7}
              placeholder="123 456"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              className="h-11 w-full rounded-[10px] border-[1.5px] border-input bg-background px-3 font-mono text-base tracking-widest outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
            <button
              type="submit"
              disabled={busy || !code.trim()}
              className="inline-flex h-11 w-full cursor-pointer items-center justify-center gap-2 rounded-[10px] border-[1.5px] border-(--button-edge) bg-(--button) text-sm font-semibold text-(--button-foreground) disabled:opacity-60"
            >
              {busy && <Loader2 className="size-4 animate-spin" />} Connect
            </button>
          </form>
        )}
        {error && <p className="mt-4 text-sm text-destructive-foreground">{error}</p>}
      </div>
    </Centered>
  );
}

function InstallScreen({ token, onSkip }: { readonly token: string; readonly onSkip: () => void }) {
  const [state, setState] = useState<"preparing" | "ready" | "failed">("preparing");
  useEffect(() => {
    const ac = new AbortController();
    void prepareInstall(token, ac.signal).then(
      (ok) => !ac.signal.aborted && setState(ok ? "ready" : "failed"),
    );
    return () => ac.abort();
  }, [token]);
  return (
    <Centered>
      <div className="w-full max-w-[470px]">
        <Title
          eyebrow={
            <p className="mt-5 text-sm font-semibold text-success-foreground">
              Paired with your computer
            </p>
          }
        >
          Add Hayzen to your Home Screen
        </Title>
        <p className="mt-2.5 text-sm leading-relaxed text-muted-foreground">
          It opens full screen, without Safari's address bar, and stays paired.
        </p>
        <ol className="mt-6 space-y-3.5 text-[0.9rem] text-foreground/85">
          <li className="flex items-center gap-3">
            <Step n={1} />
            <span>
              Tap <Share className="mx-0.5 inline size-4 align-[-3px]" aria-label="Share" /> in
              Safari's toolbar
            </span>
          </li>
          <li className="flex items-center gap-3">
            <Step n={2} />
            <span>
              Choose <SquarePlus className="mx-0.5 inline size-4 align-[-3px]" aria-hidden />{" "}
              <span className="font-bold text-foreground">Add to Home Screen</span>
            </span>
          </li>
          <li className="flex items-center gap-3">
            <Step n={3} /> Open Hayzen from your Home Screen
          </li>
        </ol>
        {state === "preparing" && (
          <p className="mt-6 flex items-center gap-2 text-xs text-muted-foreground">
            <Loader2 className="size-3.5 animate-spin" /> Getting the install link ready…
          </p>
        )}
        {state === "failed" && (
          <p className="mt-6 text-xs text-destructive-foreground">
            Couldn't prepare the install link. Reload this page to try again.
          </p>
        )}
        <button
          type="button"
          onClick={() => {
            forgetInstallLink();
            skipInstall();
            onSkip();
          }}
          className="mt-9 cursor-pointer text-sm text-muted-foreground underline-offset-4 hover:underline"
        >
          Keep using it in Safari
        </button>
      </div>
    </Centered>
  );
}

function Step({ n }: { readonly n: number }) {
  return (
    <span className="grid size-[26px] flex-none place-items-center rounded-lg border-[1.5px] border-input bg-(--surface-raised) text-xs font-bold tabular-nums">
      {n}
    </span>
  );
}
