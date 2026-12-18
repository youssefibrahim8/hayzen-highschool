import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, Check, Copy, Download as DownloadIcon } from "lucide-react";
import { PLATFORM_NAME, useLatestRelease, type Platform } from "@/lib/release";
import { REPO_URL, RELEASES_URL, USER_GUIDE_URL } from "@/lib/site";
import celebrate from "@/assets/mascot/celebrate.webp";
import { OsIcon } from "./download-button";

const FROM_SOURCE = `git clone ${REPO_URL}.git
cd hayzen
pnpm install
pnpm build
pnpm --filter @hayzen/desktop start`;

function CopyBlock({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    },
    [],
  );
  return (
    <div className="relative">
      <pre className="overflow-x-auto rounded-xl border-[1.5px] border-border bg-black p-5 pr-14 font-mono text-[13px] leading-7 text-white/75">
        {text.split("\n").map((line) => (
          <div key={line}>
            <span className="select-none text-highlight">$ </span>
            {line}
          </div>
        ))}
      </pre>
      <button
        type="button"
        onClick={() => {
          void navigator.clipboard
            ?.writeText(text)
            .then(() => {
              setCopied(true);
              if (timerRef.current) clearTimeout(timerRef.current);
              timerRef.current = setTimeout(() => setCopied(false), 1600);
            })
            .catch(() => undefined);
        }}
        className="absolute right-3 top-3 inline-flex size-9 items-center justify-center rounded-lg border-[1.5px] border-border bg-black text-white/60 transition-colors hover:text-white"
        aria-label={copied ? "Copied" : "Copy commands"}
      >
        {copied ? <Check className="size-4 text-ok" /> : <Copy className="size-4" />}
      </button>
    </div>
  );
}

export function Download() {
  const release = useLatestRelease();
  const order: Platform[] = ["windows", "mac", "linux"];

  return (
    <section id="download" className="relative scroll-mt-24 border-t border-white/[0.06]">
      <div className="mx-auto max-w-4xl px-4 py-24 text-center sm:py-32">
        <img src={celebrate} alt="" width={256} height={256} className="mascot mx-auto mb-4 w-32" />
        <p className="eyebrow">Download</p>
        <h2 className="mt-3 font-display text-4xl font-bold sm:text-6xl">Get Hayzen.</h2>
        <p className="mx-auto mt-4 max-w-[52ch] text-[16px] leading-relaxed text-muted-foreground">
          Free for every student, forever. Windows, macOS and Linux.
        </p>

        {release.status === "ready" ? (
          <div className="mt-10 grid gap-3 text-left sm:grid-cols-3">
            {order.map((p) => {
              const assets = release.release.assets.filter((a) => a.platform === p);
              return (
                <div key={p} className="card p-5">
                  <div className="flex items-center gap-2 font-medium">
                    <OsIcon platform={p} /> {PLATFORM_NAME[p]}
                  </div>
                  <div className="mt-4 space-y-2">
                    {assets.length === 0 && (
                      <p className="text-[13px] text-muted-foreground">Not in this release yet.</p>
                    )}
                    {assets.map((a) => (
                      <a
                        key={a.url}
                        href={a.url}
                        className="flex items-center gap-2 rounded-lg border-[1.5px] border-border px-3 py-2.5 text-[13.5px] transition-colors hover:border-white/25 hover:bg-white/[0.04]"
                      >
                        <DownloadIcon className="size-3.5 text-highlight" aria-hidden />
                        {a.label}
                        <span className="ml-auto font-mono text-[11px] text-white/35">
                          {a.sizeMb} MB
                        </span>
                      </a>
                    ))}
                  </div>
                </div>
              );
            })}
            <p className="text-center text-[13px] text-muted-foreground sm:col-span-3">
              {release.release.tag} ·{" "}
              <a
                href={release.release.url}
                className="underline decoration-white/20 underline-offset-4 hover:text-foreground"
              >
                Release notes
              </a>{" "}
              ·{" "}
              <a
                href={USER_GUIDE_URL}
                className="underline decoration-white/20 underline-offset-4 hover:text-foreground"
              >
                Setup guide
              </a>
            </p>
          </div>
        ) : (
          <div className="mx-auto mt-10 max-w-2xl text-left">
            <div className="card p-6 sm:p-7">
              <div className="flex flex-wrap items-center gap-3">
                <span className="rounded-md border-[1.5px] border-border px-2.5 py-1 font-mono text-[11px] text-foreground">
                  {release.status === "loading"
                    ? "Checking for releases…"
                    : "First installer coming soon"}
                </span>
                <a
                  href={RELEASES_URL}
                  target="_blank"
                  rel="noreferrer"
                  className="ml-auto inline-flex items-center gap-1 text-[13.5px] text-muted-foreground hover:text-foreground"
                >
                  Watch releases <ArrowUpRight className="size-3.5" aria-hidden />
                </a>
              </div>
              <p className="mt-4 text-[15px] leading-relaxed text-muted-foreground">
                Until the first installer is published you can run Hayzen from source. You'll need{" "}
                <span className="text-foreground">Node 22.16+</span> and{" "}
                <span className="text-foreground">pnpm 10</span>.
              </p>
              <div className="mt-5">
                <CopyBlock text={FROM_SOURCE} />
              </div>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
