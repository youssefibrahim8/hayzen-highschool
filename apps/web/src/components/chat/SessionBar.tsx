import { memo, useMemo, useState } from "react";
import { modelFullName } from "./modelName";
import type { ChatMessage, StudyRecord } from "@hayzen/contracts";
import { studyProgress } from "@hayzen/core";
import { useNow, useSemester } from "~/state/store";
import { PROVIDER_SHORT } from "./providers";

export const SessionBar = memo(function SessionBar({
  messages,
  send,
  disabled,
  save,
}: {
  save: (input: StudyRecord) => Promise<void>;
  messages: readonly ChatMessage[];
  send: (s: string) => void;
  disabled: boolean;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(false);
  const now = useNow();
  const semester = useSemester();
  const { plan, schedule, remaining, evidence } = useMemo(
    () => studyProgress(messages, now),
    [messages, now],
  );
  const turns = useMemo(() => messages.filter((m) => m.usage), [messages]);
  if (!turns.length && !plan) return null;
  const next = schedule.find((m) => m.done < m.sections && m.minutes > 0);
  async function advance() {
    if (!plan || !next) return;
    setSaving(true);
    setError(false);
    try {
      await save({
        threadId: plan.message.threadId,
        messageId: plan.message.id,
        block: plan.block,
        item: schedule.indexOf(next),
        value: next.done + 1,
      });
    } catch {
      setError(true);
    } finally {
      setSaving(false);
    }
  }
  const exam = semester.exams.find((e) => e.id === plan?.data.examId);
  const total = (key: "input" | "output" | "images" | "imageTokens" | "toolErrors") => {
    const known = turns.flatMap((m) => (m.usage?.[key] === undefined ? [] : [m.usage[key]]));
    return known.length
      ? known.reduce((a, b) => a + b, 0).toLocaleString() +
          (known.length < turns.length ? " (partial)" : "")
      : "unreported";
  };
  return (
    <details className="mx-auto max-h-[35vh] w-full max-w-(--chat-content-max-width) overflow-auto border-b border-line px-(--workspace-gutter-start) text-xs text-fg-muted">
      <summary className="cursor-pointer truncate py-2">
        {plan
          ? plan.data.title +
            " · " +
            (next
              ? next.name + " · section " + (next.done + 1)
              : remaining === 0
                ? "Time up"
                : "Review")
          : "Conversation usage"}
        {remaining !== null ? " · " + remaining + " min left" : ""}
      </summary>
      {plan && (
        <div className="space-y-2 pb-3">
          {exam && (
            <span>
              {exam.courseCode} · {exam.date}{" "}
              {exam.deferral?.status === "submitted" ? "(tentative)" : ""}
            </span>
          )}
          {schedule.map((m, i) => (
            <div key={i} className="flex items-center gap-2">
              <span className="flex-1">
                {m.name} {m.weak ? "· revisit" : ""}
              </span>
              <progress max={m.sections} value={m.done} className="h-1.5 w-1/4" />
              {m.done}/{m.sections} · {m.minutes} min
            </div>
          ))}
          {evidence.slice(0, 5).map((e) => (
            <p key={e.mode + e.skill}>
              {e.skill} · {e.mode} ·{" "}
              {e.correct ? (e.assisted ? "with help" : "correct") : "needs practice"}
            </p>
          ))}
          {error && <p role="alert">Couldn’t save this section.</p>}
          <div className="flex flex-wrap gap-4 text-brand-ink">
            {next && (
              <button disabled={saving} onClick={advance}>
                Mark section {next.done + 1} covered
              </button>
            )}
            <button
              disabled={disabled || saving}
              onClick={() =>
                send(
                  next
                    ? "Continue with " +
                        next.name +
                        ", section " +
                        (next.done + 1) +
                        ". Use my saved progress and check my understanding."
                    : "Give me a rapid review of my weak skills.",
                )
              }
            >
              Continue
            </button>
            <button
              disabled={disabled || saving}
              onClick={() =>
                send(
                  "Replan my remaining study time using my latest exam schedule, free slots and practice results. Retain completed work.",
                )
              }
            >
              Replan
            </button>
            <button
              disabled={disabled || saving}
              onClick={() =>
                send("Give me a mock exam using the actual course format and saved weak skills.")
              }
            >
              Mock exam
            </button>
          </div>
        </div>
      )}
      <p>
        {total("input")} input tokens · {total("output")} output tokens · {total("images")} images ·{" "}
        {total("imageTokens")} image tokens · {total("toolErrors")} tool errors
      </p>
      <p className="py-2">
        Totals include every model call. Tool results and chat history can count again on each step.
        Deleting the chat clears its local usage and study progress. Optional analytics shares
        aggregate counts.
      </p>
      {turns.map((m, i) => (
        <p key={m.id}>
          {i + 1}. {m.providerId ? (PROVIDER_SHORT[m.providerId] ?? m.providerId) : "?"} /{" "}
          {m.model ? modelFullName(m.model) : "Unknown model"} · requested effort{" "}
          {m.usage?.effort ?? "default"} · {m.usage?.input?.toLocaleString() ?? "?"} in /{" "}
          {m.usage?.output?.toLocaleString() ?? "?"} out
          {m.usage?.cached !== undefined && ` · ${m.usage.cached.toLocaleString()} cached`}
          {!!m.usage?.toolErrors &&
            ` · ${m.usage.toolErrors} tool error${m.usage.toolErrors === 1 ? "" : "s"}`}
        </p>
      ))}
    </details>
  );
});
