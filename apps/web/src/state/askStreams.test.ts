import { describe, expect, it, vi } from "vitest";
import type { ChatMessage, RpcInput, ThreadId } from "@hayzen/contracts";
import type { RpcTransport, StreamHandlers } from "../rpc/client";
import { askStreams, STOPPED } from "./askStreams";

const A = "thr_a" as ThreadId;
const B = "thr_b" as ThreadId;

function message(
  threadId: ThreadId,
  content: string,
  role: ChatMessage["role"] = "assistant",
): ChatMessage {
  return {
    id: `msg_${threadId}_${role}` as ChatMessage["id"],
    threadId,
    role,
    content,
    contextItems: [],
    toolCalls: [],
    proposedChangeIds: [],
    verifiedSourceIds: [],
    unverifiedClaims: false,
    createdAt: "2026-01-01T00:00:00Z",
  };
}

function harness() {
  const requests: {
    input: RpcInput<"chat.send">;
    events: StreamHandlers<"chat.send">;
    cancel: () => void;
  }[] = [];
  const call = vi.fn(async (method: string, _input: unknown): Promise<unknown> =>
    method === "chat.cancel" ? { cancelled: true } : { messages: [] },
  );
  const transport = {
    call,
    stream(_method: string, input: RpcInput<"chat.send">, events: StreamHandlers<"chat.send">) {
      const cancel = vi.fn();
      requests.push({ input, events, cancel });
      return cancel;
    },
  } as unknown as RpcTransport;
  const store = askStreams(transport);
  const reload = vi.fn();
  const record = vi.fn();
  const open = (id: ThreadId | null, nonce = 0, fresh = false) => {
    const view = store.open(id, nonce, fresh);
    store.select(view, nonce);
    return view;
  };
  const delta = (index: number, threadId: ThreadId, text: string) =>
    requests[index]!.events.onEvent({
      type: "text-delta",
      threadId,
      messageId: message(threadId, text).id,
      delta: text,
    });
  return { requests, call, transport, store, open, delta, reload, record };
}

describe("Ask stream ownership", () => {
  it("survives unmount before the first token and resumes from a bare Ask tab without resending", async () => {
    const { open, delta, reload, record, requests, store, transport, call } = harness();
    const first = open(null);
    const listener = vi.fn();
    const leave = first.subscribe(listener);
    first.send(
      { prompt: "Explain this", contextItems: [{ kind: "course", id: "c", label: "Course" }] },
      reload,
      record,
    );
    leave();
    expect(open(null)).toBe(first);
    const events = requests[0]!.events;
    events.onEvent({
      type: "tool-call",
      threadId: A,
      toolCallId: "t",
      name: "get_course",
      input: {},
    });
    events.onEvent({
      type: "tool-result",
      threadId: A,
      toolCallId: "t",
      name: "get_course",
      summary: "Found",
    });
    delta(0, A, "Step ");
    expect(askStreams(transport)).toBe(store);
    const back = open(null);
    await back.load();
    expect(call).not.toHaveBeenCalled();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(back.snapshot()).toMatchObject({
      threadId: A,
      messages: [],
      turn: {
        prompt: "Explain this",
        text: "Step ",
        running: true,
        contextItems: [{ label: "Course" }],
        tools: [{ summary: "Found" }],
      },
    });
    expect(open(A)).toBe(back);
    expect(back.send({ prompt: "Duplicate" }, reload, record)).toBe(false);
    delta(0, A, "one");
    expect(back.snapshot().turn?.text).toBe("Step one");
    expect(requests).toHaveLength(1);
    expect(requests[0]!.cancel).not.toHaveBeenCalled();

    const answer = message(A, "Step one");
    const expected = [message(A, "Explain this", "user"), answer];
    call.mockResolvedValueOnce({ messages: expected });
    events.onEvent({ type: "done", message: answer, threadId: A });
    events.onEnd?.();
    await Promise.resolve();
    expect(back.snapshot()).toMatchObject({ turn: null, messages: expected });
    expect(record).toHaveBeenCalledTimes(1);
  });

  it("keeps two active chats independent; Stop belongs only to the restored chat", async () => {
    const { open, call, requests, reload, record, delta } = harness();
    const a = open(A);
    await a.load();
    a.send({ prompt: "First" }, reload, record);
    delta(0, A, "alpha");
    const b = open(null, 1);
    expect(b.snapshot().turn).toBeNull();
    b.send({ prompt: "Second" }, reload, record);
    delta(1, B, "beta");
    delta(0, A, " plus");
    const back = open(A, 1);
    expect(back.snapshot().turn?.text).toBe("alpha plus");
    back.stop();
    back.stop();
    expect(call).toHaveBeenLastCalledWith("chat.cancel", { threadId: A });
    expect(back.snapshot().turn?.stopping).toBe(true);
    const answer = { ...message(A, "alpha plus"), stopped: true };
    call.mockResolvedValueOnce({ messages: [message(A, "First", "user"), answer] });
    requests[0]!.events.onEvent({ type: "done", threadId: A, message: answer });
    await Promise.resolve();
    expect(back.snapshot().messages.at(-1)?.stopped).toBe(true);
    expect(open(B, 1).snapshot().turn).toMatchObject({
      text: "beta",
      running: true,
      stopping: false,
    });
    expect(record).not.toHaveBeenCalled();
    expect(requests[1]!.cancel).not.toHaveBeenCalled();
  });

  it("does not adopt a temporary NoProvider ID or let a late event replace the retry", () => {
    const { open, delta, requests, reload, record } = harness();
    const session = open(null);
    session.send({ prompt: "Quiz me" }, reload, record);
    requests[0]!.events.onEvent({
      type: "error",
      code: "NoProvider",
      message: "Connect",
      threadId: "thr_unsaved_x" as ThreadId,
    });
    expect(session.snapshot()).toMatchObject({
      threadId: null,
      turn: { running: false, error: "Connect" },
    });
    expect(session.send({ prompt: "Quiz me" }, reload, record)).toBe(true);
    expect(requests[1]!.input).not.toHaveProperty("threadId");
    requests[0]!.events.onEnd?.();
    delta(0, A, "late");
    delta(1, B, "Which?");
    expect(session.snapshot()).toMatchObject({
      threadId: B,
      turn: { text: "Which?", running: true },
    });
  });

  it("never redirects a newer explicit prompt to an unresolved older stream", () => {
    const { open, delta, reload, record, requests, store } = harness();
    const a = open(null);
    a.send({ prompt: "Old" }, reload, record);
    const b = open(null, 0, true);
    b.send({ prompt: "New" }, reload, record);
    delta(0, A, "A");
    expect(open(null)).toBe(b);
    delta(1, B, "B");
    expect(open(A)).toBe(a);
    store.forget(A);
    expect(requests[0]!.cancel).toHaveBeenCalledOnce();
    expect(open(null).snapshot().threadId).toBeNull();
    expect(open(B).snapshot().turn?.text).toBe("B");
  });

  it("forgets active and unresolved views when switching semester databases", () => {
    const { open, delta, requests, reload, record, store, transport } = harness();
    open(null).send({ prompt: "A" }, reload, record);
    delta(0, A, "alpha");
    open(null, 1).send({ prompt: "B" }, reload, record);
    store.reset();
    expect(requests.every((r) => vi.mocked(r.cancel).mock.calls.length === 1)).toBe(true);
    delta(1, B, "late");
    expect(askStreams(transport).open(null, 1).snapshot()).toMatchObject({
      turn: null,
      threadId: null,
      messages: [],
    });
    expect(askStreams(transport).open(A, 1).snapshot().turn).toBeNull();
  });

  it("clears an unassigned Stop without cancelling a subsequent question", () => {
    const { open, delta, requests, reload, record } = harness();
    const a = open(null);
    a.send({ prompt: "One" }, reload, record);
    a.stop();
    expect(requests[0]!.cancel).toHaveBeenCalledOnce();
    expect(a.snapshot().turn?.error).toBe(STOPPED);
    a.send({ prompt: "Two" }, reload, record);
    delta(0, A, "old");
    delta(1, B, "new");
    expect(a.snapshot().turn?.text).toBe("new");
  });
});
