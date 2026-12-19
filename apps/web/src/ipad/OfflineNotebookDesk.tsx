import { useEffect, useRef, useState } from "react";
import { BookOpen, Download, Undo2, X } from "lucide-react";
import type {
  AnnotationId,
  MaterialAnnotation,
  MaterialId,
  OfflineStroke,
} from "@hayzen/contracts";
import { Button } from "~/components/ui/button";
import { errorMessage, type RpcTransport } from "~/rpc/client";
import { InkSurface, type FinishedStroke } from "./InkSurface";
import { NOTEBOOK_ASPECT, paperBackground } from "~/lib/paper";
import { observeResize } from "~/lib/observeResize";
import {
  appendOfflineStroke,
  forgetOfflineNotebook,
  installPublicOfflineShell,
  pinOfflineNotebook,
  readOfflineNotebook,
  removeOfflineStroke,
  type OfflineNotebookVault,
} from "./offline-notebook-vault";

function downloadDraft(v: OfflineNotebookVault) {
  const data = JSON.stringify({ version: 1, title: v.notebook.title, draft: v.draft }, null, 2);
  const url = URL.createObjectURL(new Blob([data], { type: "application/json" }));
  const el = document.createElement("a");
  el.download = "hayzen-offline-ink.json";
  el.href = url;
  document.body.append(el);
  el.click();
  el.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
const specimenAt = "2000-01-01T00:00:00.000Z";

/** The offline surface has no access to semester, auth, chat, PDF, or connector data. */
export function OfflineNotebookDesk({
  transport,
  currentNotebook,
  online,
  onClose,
  onForgetDevice,
}: {
  transport: RpcTransport;
  currentNotebook: MaterialId | null;
  online: boolean;
  onClose: () => void;
  onForgetDevice: () => Promise<void>;
}) {
  const [vault, setVault] = useState<OfflineNotebookVault | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [page, setPage] = useState(1);
  const [error, setError] = useState("");
  const [toast, setToast] = useState("");
  const [verifiedBinding, setVerifiedBinding] = useState<string | null>(null);
  const accessible = Boolean(vault && (!online || verifiedBinding === vault.binding));

  const [confirmForget, setConfirmForget] = useState<"notebook" | "device" | null>(null);
  const widthRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const element = widthRef.current;
    if (!element || !accessible) return;
    setWidth(element.clientWidth);
    return observeResize(element, () => setWidth(element.clientWidth));
  }, [accessible]);
  const mounted = useRef(true);
  const drawWork = useRef(Promise.resolve());
  useEffect(() => {
    mounted.current = true;
    void readOfflineNotebook().then(
      ({ vault }) => {
        if (mounted.current) {
          setVault(vault);
          setLoaded(true);
        }
      },
      (e) => {
        if (mounted.current) {
          setError(errorMessage(e));
          setLoaded(true);
        }
      },
    );
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (!online || !vault?.binding) return;
    let live = true;
    // The old notebook is never replayed into a new desktop/device generation.
    void transport.call("notebooks.offlineBinding", {}).then(
      ({ binding }) => {
        if (!live) return;
        if (binding === vault.binding) {
          setVerifiedBinding(binding);
          return;
        }
        setVerifiedBinding(null);
        void forgetOfflineNotebook().then(
          () => {
            if (live) {
              setVault(null);
              setError(
                "The paired workspace changed. The previous device’s offline copy was cleared.",
              );
            }
          },
          (e) => {
            if (live) setError(errorMessage(e));
          },
        );
      },
      () => {
        if (live)
          setError(
            "Couldn’t verify which desktop is connected. The offline copy stays locked while online.",
          );
      },
    );
    return () => {
      live = false;
    };
  }, [online, transport, vault?.binding]);
  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    setToast("");
    try {
      await drawWork.current;
      await action();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  const pin = () =>
    void run(async () => {
      if (!currentNotebook) return;
      const current = await readOfflineNotebook();
      if (current.vault?.draft.length)
        throw new Error("Apply or save the existing ink draft before pinning another notebook.");
      const { notebook, binding } = await transport.call("notebooks.offlineSnapshot", {
        id: currentNotebook,
      });
      const saved = await pinOfflineNotebook({ epoch: current.epoch, binding, notebook });
      setPage(1);
      setVault(saved);
      setToast(
        (await installPublicOfflineShell())
          ? "Notebook saved. This browser can reopen the companion shell offline at this address."
          : "Notebook saved on this device. Keep the companion tab open before leaving this connection.",
      );
    });
  const append = (s: FinishedStroke) => {
    if (!vault || busy || s.tool.kind !== "pen") return;
    const key = vault.notebook.pages[page - 1]?.key;
    if (!key) return;
    const raw: OfflineStroke = {
      id: `off_${Array.from(crypto.getRandomValues(new Uint8Array(16)), (v) => v.toString(16).padStart(2, "0")).join("")}` as AnnotationId,
      page,
      pageKey: key,
      stroke: { color: s.tool.color, width: s.tool.width, points: s.points },
    };
    drawWork.current = drawWork.current
      .then(async () => {
        const next = await appendOfflineStroke(vault, raw);
        if (mounted.current) setVault(next);
      })
      .catch((e) => {
        if (mounted.current) setError(errorMessage(e));
      });
  };
  const apply = () =>
    void run(async () => {
      let { vault: current } = await readOfflineNotebook();
      if (!current?.draft.length) return;
      const { binding } = await transport.call("notebooks.offlineBinding", {});
      if (binding !== current.binding)
        throw new Error("This draft belongs to a different paired workspace.");
      for (const entry of current.draft) {
        if (transport.status.kind !== "open")
          throw new Error("Connection dropped. Remaining ink is still saved locally.");
        await transport.call("notebooks.replayOfflineInk", {
          ...entry,
          binding,
          materialId: current.notebook.materialId,
          layout: current.notebook.layout,
        });
        current = await removeOfflineStroke(current, entry.id);
        setVault(current);
      }
      setToast("Draft ink applied. Open the synced notebook to see it.");
    });
  const forget = () =>
    void run(async () => {
      if (confirmForget === "device") {
        await onForgetDevice();
        return;
      }
      await forgetOfflineNotebook();
      setVault(null);
      setConfirmForget(null);
      setPage(1);
      setToast("Offline copy and all its drafts are cleared from this device.");
    });
  const paper = vault?.notebook.pages[page - 1]?.paper ?? "blank";
  const w = Math.max(0, Math.min(720, width - 16));
  const rendered: MaterialAnnotation[] =
    accessible && vault
      ? [
          ...vault.notebook.ink,
          ...vault.draft.map((s) => ({
            page: s.page,
            color: "purple" as const,
            strokes: [s.stroke],
            rects: [],
          })),
        ]
          .filter((row) => row.page === page)
          .map((row, i) => ({
            id: `offline_preview_${i}` as AnnotationId,
            materialId: vault.notebook.materialId,
            pageNumber: page,
            kind: "ink",
            layer: "student",
            color: row.color,
            tag: "note",
            strokes: row.strokes,
            rects: row.rects,
            createdAt: specimenAt,
            updatedAt: specimenAt,
          }))
      : [];
  return (
    <div className="absolute inset-0 z-50 flex flex-col overflow-auto bg-background text-foreground">
      <header className="hz-safe-top flex items-center gap-3 border-b border-border px-4 py-2.5">
        <BookOpen className="size-4" />
        <h2 className="grow text-sm font-semibold">Offline notebook</h2>
        <Button
          variant="ghost"
          size="compact"
          onClick={onClose}
          aria-label="Close offline notebook"
        >
          <X size={16} />
        </Button>
      </header>
      <section className="space-y-3 border-b border-border px-4 py-3 text-sm">
        <p className="text-fg-muted">
          Optional. Keep one notebook’s title, paper, handwriting and highlights on this device. No
          PDFs, courses, grades, notes text, chats or pairing secrets are copied. Anyone with access
          to this browser profile can read the copy.
        </p>
        {!window.isSecureContext && (
          <p className="text-fg-muted">
            On ordinary LAN HTTP, the browser can’t reopen Hayzen offline. Keep this tab open. You
            can still keep and draft ink for the pinned notebook here.
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          {currentNotebook && (
            <Button
              variant="outline"
              size="compact"
              disabled={!loaded || !online || busy || Boolean(vault?.draft.length)}
              onClick={pin}
            >
              Pin current notebook
            </Button>
          )}
          {accessible && vault && (
            <>
              <Button
                variant="outline"
                size="compact"
                disabled={!online || busy || !vault.draft.length}
                onClick={apply}
              >
                Apply {vault.draft.length} drafted {vault.draft.length === 1 ? "stroke" : "strokes"}
              </Button>
              <Button
                variant="ghost"
                size="compact"
                disabled={!vault.draft.length}
                onClick={() => downloadDraft(vault)}
              >
                <Download size={13} /> Save draft copy
              </Button>
              <Button variant="ghost" size="compact" onClick={() => setConfirmForget("notebook")}>
                Forget offline copy
              </Button>
            </>
          )}
          <Button variant="ghost" size="compact" onClick={() => setConfirmForget("device")}>
            Forget this device
          </Button>
        </div>
        {confirmForget && (
          <div className="rounded border border-border p-2" role="alert">
            <p>
              {confirmForget === "device"
                ? "Clear the local pairing, offline copy and all unsynced ink on this device?"
                : "Clear this notebook and its local draft? The notebook on the computer won’t change."}
            </p>
            <div className="mt-2 flex gap-2">
              <Button size="compact" variant="outline" disabled={busy} onClick={forget}>
                Clear local data
              </Button>
              <Button size="compact" variant="ghost" onClick={() => setConfirmForget(null)}>
                Cancel
              </Button>
            </div>
          </div>
        )}
        {error && (
          <p role="alert" className="text-destructive-foreground">
            {error}
          </p>
        )}
        {toast && <p role="status">{toast}</p>}
      </section>
      {accessible && vault ? (
        <section className="grow space-y-2 px-3 py-3">
          <p className="text-sm font-medium">{vault.notebook.title}</p>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <label>
              Page{" "}
              <select
                aria-label="Offline page"
                value={page}
                onChange={(e) => setPage(Number(e.target.value))}
                className="field"
              >
                {vault.notebook.pages.map((p, i) => (
                  <option value={i + 1} key={p.key}>
                    {i + 1}
                  </option>
                ))}
              </select>
            </label>
            <span>Pen only · layout and synced ink are read-only here</span>
            <Button
              size="compact"
              variant="ghost"
              disabled={busy || !vault.draft.length}
              onClick={() =>
                void run(async () => {
                  const tail = (await readOfflineNotebook()).vault?.draft.at(-1);
                  if (tail) setVault(await removeOfflineStroke(vault, tail.id));
                })
              }
            >
              <Undo2 size={13} /> Undo last draft stroke
            </Button>
          </div>
          <div ref={widthRef} className="flex justify-center pb-5">
            {w > 0 && (
              <div
                className="hz-paper relative"
                style={{
                  width: w,
                  height: Math.round(w * NOTEBOOK_ASPECT),
                  ...paperBackground(paper, w),
                }}
              >
                <InkSurface
                  annotations={rendered}
                  width={w}
                  height={Math.round(w * NOTEBOOK_ASPECT)}
                  tool={{ kind: "pen", color: "#1d4ed8", width: 0.003 }}
                  fingerDraws
                  onStroke={append}
                  onErase={() => undefined}
                />
              </div>
            )}
          </div>
        </section>
      ) : (
        <p className="p-4 text-sm text-fg-muted">
          {loaded && vault && online
            ? "Checking the paired workspace…"
            : loaded
              ? "No notebook pinned. Open a handwritten notebook on the paired connection and choose Pin current notebook."
              : "Reading local storage…"}
        </p>
      )}
    </div>
  );
}
