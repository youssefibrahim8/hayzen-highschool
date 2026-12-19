import type {
  ChatContextItem,
  ChatEvent,
  ChatMessage,
  RpcInput,
  ThreadId,
} from "@hayzen/contracts";
import { errorMessage, type RpcTransport } from "../rpc/client";

export const STOPPED = "Stopped.";
const STOP_GRACE_MS = 4000;

interface Turn {
  readonly prompt: string;
  readonly text: string;
  readonly tools: ReadonlyArray<{ id: string; name: string; summary: string | null }>;
  readonly proposed: ReadonlyArray<{ changeId: string; summary: string }>;
  readonly error: string | null;
  readonly running: boolean;
  readonly stopping: boolean;
  readonly startedAt: number;
  readonly contextItems: ReadonlyArray<ChatContextItem>;
}

interface Snapshot {
  readonly threadId: ThreadId | null;
  readonly messages: readonly ChatMessage[];
  readonly turn: Turn | null;
  readonly loadingThread: boolean;
  readonly loadError: string | null;
}

type SendInput = Omit<RpcInput<"chat.send">, "threadId" | "contextItems"> & {
  contextItems?: ChatContextItem[];
};

/**
 * A conversation owns its stream, not the route rendering it. Changing routes only
 * unsubscribes the view; Stop and explicit deletion are the cancellation paths.
 */
export class AskConversation {
  private state: Snapshot;
  private readonly listeners = new Set<() => void>();
  private revision = 0;
  private cancel?: () => void;
  private stopTimer?: ReturnType<typeof setTimeout>;
  onReply: ((message: ChatMessage) => void) | undefined;

  constructor(
    private readonly sessions: AskStreams,
    id: ThreadId | null,
  ) {
    this.state = { threadId: id, messages: [], turn: null, loadingThread: !!id, loadError: null };
  }

  snapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private update(patch: Partial<Snapshot>) {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  /** A send or a local exercise update supersedes any already pending history read. */
  load = async () => {
    const { threadId, turn } = this.state;
    if (!threadId || turn?.running) return;
    const revision = ++this.revision;
    if (!this.state.messages.length && !turn) this.update({ loadingThread: true, loadError: null });
    try {
      const { messages } = await this.sessions.transport.call("chat.thread.get", { threadId });
      if (revision === this.revision)
        this.update({ messages, loadingThread: false, loadError: null });
    } catch (err) {
      if (revision === this.revision)
        this.update({ loadingThread: false, loadError: errorMessage(err) });
    }
  };

  updateMessage(message: ChatMessage) {
    if (!this.state.turn?.running) ++this.revision;
    this.update({ messages: this.state.messages.map((m) => (m.id === message.id ? message : m)) });
  }

  send(input: SendInput, reloadThreads: () => void, recordAnswer: () => void): boolean {
    const { threadId, messages, turn, loadingThread } = this.state;
    if (turn?.running || loadingThread || !input.prompt.trim()) return false;
    const revision = ++this.revision;
    const at = messages.findIndex((m) => m.id === input.replaceFromMessageId);
    const startedAt = Date.now();
    this.update({
      messages: at < 0 ? messages : messages.slice(0, at),
      loadError: null,
      turn: {
        prompt: input.prompt,
        contextItems: input.contextItems ?? [],
        startedAt,
        running: true,
        stopping: false,
        text: "",
        tools: [],
        proposed: [],
        error: null,
      },
    });
    this.sessions.track(this);

    const finish = (error: string | null, answer?: ChatMessage) => {
      if (revision !== this.revision || !this.state.turn?.running) return;
      clearTimeout(this.stopTimer);
      delete this.cancel;
      this.sessions.release(this);
      if (answer) {
        // The authoritative user ID arrives in the history read below.
        const question: ChatMessage = {
          id: `local_${startedAt}` as ChatMessage["id"],
          threadId: answer.threadId,
          role: "user",
          content: input.prompt,
          createdAt: new Date(startedAt).toISOString(),
          verifiedSourceIds: [],
          unverifiedClaims: false,
          toolCalls: [],
          proposedChangeIds: [],
          contextItems: input.contextItems ?? [],
        };
        this.update({ turn: null, messages: [...this.state.messages, question, answer] });
        this.onReply?.(answer);
        if (!answer.stopped && answer.content.trim()) recordAnswer();
      } else {
        this.update({ turn: { ...this.state.turn, error, running: false, stopping: false } });
      }
      reloadThreads();
      void this.load();
    };

    const onEvent = (event: ChatEvent) => {
      const current = this.state.turn;
      if (revision !== this.revision || !current?.running) return;
      if (
        !this.state.threadId &&
        !event.threadId.startsWith("thr_unsaved_") &&
        event.threadId !== "unknown"
      ) {
        this.update({ threadId: event.threadId });
        reloadThreads();
      }
      switch (event.type) {
        case "text-delta":
          this.update({ turn: { ...current, text: current.text + event.delta } });
          break;
        case "tool-call":
          this.update({
            turn: {
              ...current,
              tools: [...current.tools, { id: event.toolCallId, name: event.name, summary: null }],
            },
          });
          break;
        case "tool-result":
          this.update({
            turn: {
              ...current,
              tools: current.tools.map((t) =>
                t.id === event.toolCallId ? { ...t, summary: event.summary } : t,
              ),
            },
          });
          break;
        case "change-proposed":
          this.update({
            turn: {
              ...current,
              proposed: [...current.proposed, { changeId: event.changeId, summary: event.summary }],
            },
          });
          break;
        case "error":
          finish(event.message);
          break;
        case "done":
          finish(null, event.message);
          break;
      }
    };

    const cancel = this.sessions.transport.stream(
      "chat.send",
      { ...input, ...(threadId ? { threadId } : {}) },
      {
        onEvent,
        onEnd: () => finish("The response ended unexpectedly. Try again."),
        onError: (err) => finish(errorMessage(err)),
      },
    );
    // Offline transports can report an error synchronously.
    if (revision === this.revision && this.state.turn?.running) this.cancel = cancel;
    return true;
  }

  stop() {
    const { threadId, turn } = this.state;
    if (!turn?.running || turn.stopping) return;
    const revision = this.revision;
    const detach = () => {
      if (revision !== this.revision || !this.state.turn?.running) return;
      this.dispose();
      this.update({
        turn: { ...this.state.turn, running: false, stopping: false, error: STOPPED },
      });
      void this.load();
    };
    if (!threadId) return detach();
    this.update({ turn: { ...turn, stopping: true } });
    this.stopTimer = setTimeout(detach, STOP_GRACE_MS);
    // Keep listening until the partial answer comes back saved.
    void this.sessions.transport.call("chat.cancel", { threadId }).then((result) => {
      if (!result.cancelled) detach();
    }, detach);
  }

  dispose() {
    ++this.revision;
    clearTimeout(this.stopTimer);
    this.cancel?.();
    delete this.cancel;
    this.sessions.release(this);
  }
}

/** Retain running conversations and the last view only. No chat text goes into browser storage. */
export class AskStreams {
  private readonly active = new Set<AskConversation>();
  private last?: { conversation: AskConversation; nonce: number };

  constructor(readonly transport: RpcTransport) {}

  /**
   * Plan / Study → Ask links to bare /ask. Resume the last view, including a
   * brand new turn still waiting for its first server ID. New chat increments
   * the nonce and explicit prompts intentionally request their own blank view.
   */
  open(id: ThreadId | null, nonce: number, fresh = false): AskConversation {
    const last = this.last;
    if (id) {
      if (last?.conversation.snapshot().threadId === id) return last.conversation;
      for (const chat of this.active) if (chat.snapshot().threadId === id) return chat;
      return new AskConversation(this, id);
    }
    if (!fresh && last?.nonce === nonce) return last.conversation;
    return new AskConversation(this, null);
  }

  select(conversation: AskConversation, nonce: number) {
    this.last = { conversation, nonce };
  }

  track(conversation: AskConversation) {
    this.active.add(conversation);
  }

  release(conversation: AskConversation) {
    this.active.delete(conversation);
  }

  forget(id: ThreadId) {
    for (const chat of this.active) if (chat.snapshot().threadId === id) chat.dispose();
    if (this.last?.conversation.snapshot().threadId === id) delete this.last;
  }

  reset() {
    for (const chat of this.active) chat.dispose();
    delete this.last;
    stores.delete(this.transport);
  }
}

const stores = new WeakMap<RpcTransport, AskStreams>();
export function askStreams(transport: RpcTransport): AskStreams {
  let store = stores.get(transport);
  if (!store) {
    store = new AskStreams(transport);
    stores.set(transport, store);
  }
  return store;
}
