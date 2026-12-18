import type { ProviderConfig } from "@hayzen/contracts";
import type { RpcTransport } from "~/rpc/client";

type Snapshot = {
  providers: readonly ProviderConfig[] | null;
  error: string | null;
};

const lists = new WeakMap<RpcTransport, ReturnType<typeof createProviderList>>();

export function providerList(transport: RpcTransport) {
  let list = lists.get(transport);
  if (!list) {
    list = createProviderList(transport);
    lists.set(transport, list);
  }
  return list;
}

function createProviderList(transport: RpcTransport) {
  const listeners = new Set<() => void>();
  let snapshot: Snapshot = { providers: transport.mode === "offline" ? [] : null, error: null };
  let revision = 0;
  function publish(next: Snapshot) {
    snapshot = next;
    for (const listener of listeners) listener();
  }
  async function refresh(saved?: ProviderConfig) {
    if (transport.mode === "offline") return;
    const request = ++revision;
    if (saved && snapshot.providers) {
      const providers = snapshot.providers.map((p) =>
        p.id === saved.id ? saved : saved.isDefault && p.isDefault ? { ...p, isDefault: false } : p,
      );
      publish({ providers, error: null });
    }
    try {
      const providers = await transport.call("ai.providers.list");
      if (request === revision) publish({ providers, error: null });
    } catch {
      if (request !== revision) return;
      publish({
        providers: snapshot.providers ?? [],
        error: snapshot.providers?.length
          ? "Couldn't refresh AI connections. Showing the last saved list."
          : "Couldn't load AI connections.",
      });
    }
  }
  return {
    refresh,
    clear() {
      revision++;
      publish({ providers: [], error: null });
    },
    snapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
