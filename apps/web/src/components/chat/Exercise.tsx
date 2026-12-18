import { useState } from "react";
import type { ChatMessage, StudyBlock, StudyRecord, StudyState } from "@hayzen/contracts";
import { sortingRounds } from "@hayzen/core";
import { Text, type ChatMarkdownRenderers } from "./ChatMarkdown";
import { Plot, Diagram, Figure, Bisection } from "./Visuals";

export interface Lesson {
  message: ChatMessage;
  save: (input: StudyRecord) => Promise<void>;
  url?: (id: string) => string | null;
  ask?: (prompt: string) => void;
}
type Entry = StudyState["records"][number];
type Patch = Omit<StudyRecord, "messageId" | "threadId" | "block">;
type Quiz = Extract<StudyBlock, { type: "quiz" }>;
const button =
  "cursor-pointer rounded-md border border-line-strong px-3 py-1.5 text-xs font-medium hover:bg-hover disabled:cursor-default disabled:opacity-40";
const field = "w-full rounded-md border border-line-strong bg-background p-2 text-sm";

function Question({
  q,
  item,
  saved,
  save,
  r,
  busy,
}: {
  q: Quiz["questions"][number];
  item: number;
  saved: Entry | undefined;
  save: (p: Patch) => void;
  r: ChatMarkdownRenderers;
  busy: boolean;
}) {
  const [value, set] = useState<string | number[]>(q.options ? [] : "");
  const [hint, setHint] = useState(false);
  const [retry, setRetry] = useState(false);
  const result = retry ? undefined : saved;
  const current = result?.value ?? value;
  const multi = Array.isArray(q.answer) && q.answer.length > 1;
  const key = Array.isArray(q.answer)
    ? q.answer.map((i) => q.options![i]).join(" · ")
    : String(q.answer);
  const empty = Array.isArray(value)
    ? !value.length
    : !value.trim() || (typeof q.answer === "number" && !Number.isFinite(Number(value)));
  return (
    <fieldset className="space-y-2 border-t border-line py-4" disabled={busy}>
      <div className="whitespace-pre-wrap font-medium">
        {item + 1}. <Text text={q.prompt} r={r} />
      </div>
      {multi && <p className="text-xs text-fg-muted">Select all that apply</p>}
      {q.options?.map((option, i) => (
        <label key={i} className="flex items-start gap-2 py-0.5">
          <input
            className="mt-1.5"
            type={multi ? "checkbox" : "radio"}
            disabled={!!result}
            checked={Array.isArray(current) && current.includes(i)}
            onChange={() =>
              set(
                multi && Array.isArray(value)
                  ? value.includes(i)
                    ? value.filter((j) => i !== j)
                    : [...value, i]
                  : [i],
              )
            }
          />
          <span>
            <Text text={option} r={r} />
          </span>
        </label>
      )) ?? (
        <textarea
          className={field}
          aria-label={"Answer " + (item + 1)}
          rows={q.written ? 5 : 1}
          maxLength={6000}
          readOnly={!!result}
          value={String(current)}
          placeholder={q.written ? "Write your solution…" : "Your answer"}
          onChange={(e) => set(e.target.value)}
        />
      )}
      {hint && q.hint && (
        <div className="text-fg-muted">
          <Text text={q.hint} r={r} />
        </div>
      )}
      {!result ? (
        <div className="flex gap-2">
          <button
            className={button}
            disabled={empty}
            onClick={() => {
              save({ item, value, hint });
              setRetry(false);
            }}
          >
            {q.written ? "Compare with rubric" : "Check answer"}
          </button>
          {q.hint && !hint && (
            <button className={button} onClick={() => setHint(true)}>
              Hint
            </button>
          )}
        </div>
      ) : (
        <div className="space-y-2" aria-live="polite">
          <div className={result.correct ? "text-brand-ink" : "text-fg-muted"}>
            {result.correct === undefined ? "Rubric" : result.correct ? "Correct" : "Review"} ·{" "}
            <Text text={key} r={r} />
          </div>
          {q.why && <Text text={q.why} r={r} />}
          <div className="flex flex-wrap gap-2">
            {q.written &&
              result.correct === undefined &&
              [true, false].map((self) => (
                <button
                  key={String(self)}
                  className={button}
                  onClick={() => save({ item, value: result.value, hint: result.hint, self })}
                >
                  {self ? "I got it" : "Needs work"}
                </button>
              ))}
            <button
              className={button}
              onClick={() => {
                set(q.options ? [] : "");
                setHint(false);
                setRetry(true);
              }}
            >
              Retry
            </button>
            {r.lesson?.ask && (
              <button
                className={button}
                onClick={() =>
                  r.lesson?.ask?.(
                    "Review this attempt, then give me a similar exercise with less help.\n" +
                      q.prompt +
                      "\nMy answer: " +
                      (Array.isArray(current)
                        ? current.map((i) => q.options?.[i]).join(", ")
                        : current),
                  )
                }
              >
                Review with tutor
              </button>
            )}
          </div>
        </div>
      )}
    </fieldset>
  );
}

function Sorting({ values }: { values: number[] }) {
  const [method, choose] = useState<"Bubble" | "Selection" | "Insertion">("Bubble");
  const [source, set] = useState(values.join(", "));
  const [round, go] = useState(0);
  const nums = source
    .trim()
    .split(/[,\s]+/)
    .map(Number);
  const rounds =
    nums.length >= 2 && nums.length <= 16 && nums.every(Number.isFinite)
      ? sortingRounds(nums, method)
      : [];
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        {(["Bubble", "Selection", "Insertion"] as const).map((m) => (
          <button
            className={button + " aria-pressed:bg-brand-soft"}
            aria-pressed={m === method}
            key={m}
            onClick={() => {
              choose(m);
              go(0);
            }}
          >
            {m}
          </button>
        ))}
      </div>
      <input
        className={field}
        aria-label="Values to sort"
        value={source}
        maxLength={160}
        onChange={(e) => {
          set(e.target.value);
          go(0);
        }}
      />
      {!rounds.length ? (
        "Enter 2 to 16 numbers."
      ) : (
        <>
          <div className="flex flex-wrap justify-center gap-1">
            {rounds[round]?.map((n, i) => {
              const done =
                round === rounds.length - 1 ||
                (method === "Bubble"
                  ? i >= nums.length - round
                  : method === "Selection"
                    ? i < round
                    : i <= round);
              return (
                <span
                  key={i}
                  className={
                    "rounded border px-3 py-2 font-mono " +
                    (done ? "border-brand bg-brand-soft text-brand-ink" : "border-line")
                  }
                >
                  {n}
                </span>
              );
            })}
          </div>
          <p>
            {method === "Bubble"
              ? "The largest remaining value moves right."
              : method === "Selection"
                ? "The smallest remaining value moves left."
                : "The highlighted prefix is sorted so far. Its values may move again."}
          </p>
          <div className="flex items-center gap-2">
            <button className={button} onClick={() => go(0)}>
              Reset
            </button>
            <button className={button} disabled={!round} onClick={() => go(round - 1)}>
              Previous
            </button>
            <span className="flex-1 text-center text-xs">
              Round {round}/{nums.length - 1}
            </span>
            <button
              className={button}
              disabled={round >= nums.length - 1}
              onClick={() => go(round + 1)}
            >
              Next round
            </button>
          </div>
          <details>
            <summary>History</summary>
            {rounds.slice(0, round + 1).map((a, i) => (
              <div key={i}>
                {i} · {a.join(", ")}
              </div>
            ))}
          </details>
        </>
      )}
    </div>
  );
}

export default function Exercise({
  b,
  index,
  lesson,
  r,
}: {
  b: StudyBlock;
  index: number;
  lesson: Lesson;
  r: ChatMarkdownRenderers;
}) {
  const [error, setError] = useState("");
  const [busy, wait] = useState(false);
  const [count, reveal] = useState(1);
  const { message } = lesson;
  const records = message.study!.records.filter((record) => record.block === index);
  const entry = (i: number) => records.find((x) => x.item === i);
  async function save(p: Patch) {
    wait(true);
    setError("");
    try {
      await lesson.save({ ...p, messageId: message.id, threadId: message.threadId, block: index });
    } catch {
      setError("Couldn’t save progress. Try again.");
    } finally {
      wait(false);
    }
  }
  return (
    <section className="space-y-3 rounded-lg border border-line bg-surface-2/50 p-4 text-sm">
      {"title" in b && <h3 className="font-semibold">{b.title}</h3>}
      {error && <p role="alert">{error}</p>}
      {b.type === "plan" &&
        b.modules.map((m, item) => {
          const done = Number(entry(item)?.value ?? 0);
          return (
            <div key={item} className="space-y-1">
              <div className="flex items-center justify-between gap-3">
                <span>
                  {m.name} · {done}/{m.sections}
                </span>
                <div className="flex gap-1">
                  <button
                    className={button}
                    disabled={busy || !done}
                    onClick={() => save({ item, value: done - 1 })}
                  >
                    Back
                  </button>
                  <button
                    className={button}
                    disabled={busy || done === m.sections}
                    onClick={() => save({ item, value: done + 1 })}
                  >
                    {done === m.sections
                      ? "Done"
                      : m.sections === 1
                        ? "Mark covered"
                        : "Finish section"}
                  </button>
                </div>
              </div>
              <progress
                className="block h-1.5 w-full accent-current"
                value={done}
                max={m.sections}
              />
            </div>
          );
        })}
      {b.type === "quiz" && (
        <>
          <p className="text-xs text-fg-muted">
            {records.filter((r) => r.correct).length} correct{" "}
            {records.filter((r) => r.correct !== undefined).length === b.questions.length &&
              "(" +
                Math.round((1000 * records.filter((r) => r.correct).length) / b.questions.length) /
                  10 +
                "%)"}{" "}
            · {records.filter((r) => r.correct !== undefined).length}/{b.questions.length} marked ·
            practice only
          </p>
          {b.questions.map((q, i) => (
            <Question key={i} q={q} item={i} saved={entry(i)} save={save} busy={busy} r={r} />
          ))}
        </>
      )}
      {b.type === "steps" && (
        <>
          {b.steps.slice(0, count).map((s, i) => (
            <div key={i} className="whitespace-pre-wrap">
              {i + 1}. <Text text={s} r={r} />
            </div>
          ))}
          <button
            className={button}
            onClick={() => reveal(count === b.steps.length ? 1 : count + 1)}
          >
            {count === b.steps.length ? "Start over" : "Reveal next step"}
          </button>
        </>
      )}
      {b.type === "timeline" &&
        b.events.map(([date, event], i) => (
          <details className="border-l-2 border-brand pl-3" key={i}>
            <summary className="cursor-pointer font-medium">{date}</summary>
            <Text text={event} r={r} />
          </details>
        ))}
      {b.type === "bisection" && <Bisection b={b} />}
      {b.type === "sorting" && <Sorting values={b.values} />}
      {b.type === "plot" && <Plot b={b} />}
      {b.type === "diagram" && <Diagram b={b} />}
      {b.type === "figure" && (
        <>
          {r.material(b.materialId, b.page)}
          <Figure b={b} url={lesson.url?.(b.materialId)} />
        </>
      )}
    </section>
  );
}
