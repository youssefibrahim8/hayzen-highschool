import type { DesktopUpdateChannel, DesktopUpdateState } from "@hayzen/contracts";
import { useCallback, useEffect, useState } from "react";
import type { UpdateAction } from "./updates";

function bridge() {
  return typeof window !== "undefined" ? window.hayzen : undefined;
}

/** Live desktop update state; null in the browser preview or on a desktop build without an updater. */
export function useDesktopUpdate() {
  const [state, setState] = useState<DesktopUpdateState | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const b = bridge();
    if (!b?.getUpdateState) return;
    let alive = true;
    b.getUpdateState()
      .then((s) => {
        if (alive) setState(s);
      })
      .catch(() => undefined);
    const off = b.onUpdateState?.((s) => {
      if (alive) setState(s);
    });
    return () => {
      alive = false;
      off?.();
    };
  }, []);

  const run = useCallback(async (action: UpdateAction) => {
    const b = bridge();
    if (!b) return;
    setError(null);
    try {
      if (action === "check") await b.checkForUpdate?.();
      else if (action === "download" || action === "open-release") await b.downloadUpdate?.();
      else if (action === "install") await b.installUpdate?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong.");
    }
  }, []);

  const setChannel = useCallback(async (channel: DesktopUpdateChannel) => {
    const b = bridge();
    if (!b?.setUpdateChannel) return;
    setError(null);
    try {
      setState(await b.setUpdateChannel(channel));
    } catch (e) {
      // ipcRenderer.invoke prefixes "Error invoking remote method '…': Error: ".
      const msg =
        e instanceof Error
          ? e.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "")
          : "";
      setError(msg || "Couldn't switch update track.");
    }
  }, []);

  return { state, error, run, setChannel };
}
