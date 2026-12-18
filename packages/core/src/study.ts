import type { ChatMessage, StudyBlock, StudyRecord, StudyState } from "@hayzen/contracts";

export function recordStudyAnswer(
  state: StudyState,
  input: StudyRecord,
  now: Date,
): StudyState | null {
  const { block, item, value, hint, self } = input;
  const b = state.blocks[block];
  const previous = state.records.find((r) => r.block === block && r.item === item);
  let correct: boolean | undefined;
  if (b?.type === "plan") {
    const m = b.modules[item];
    if (!m || typeof value !== "number" || value > m.sections) return null;
  } else if (b?.type === "quiz") {
    const q = b.questions[item];
    if (!q) return null;
    if (Array.isArray(q.answer)) {
      if (
        !Array.isArray(value) ||
        !value.length ||
        new Set(value).size !== value.length ||
        value.some((i) => i >= q.options!.length)
      )
        return null;
      correct = value.length === q.answer.length && q.answer.every((i) => value.includes(i));
    } else {
      if (typeof value !== "string" || !value.trim()) return null;
      if (q.written) correct = self;
      else if (typeof q.answer === "number") {
        if (!Number.isFinite(Number(value))) return null;
        correct = Math.abs(Number(value) - q.answer) <= (q.tolerance ?? 0);
      } else correct = value.trim().toLowerCase() === q.answer.trim().toLowerCase();
    }
  } else return null;
  const records = state.records.filter((r) => r !== previous);
  records.push({
    block,
    item,
    value,
    hint,
    self,
    correct,
    attempts:
      previous && previous.correct === undefined && self !== undefined
        ? previous.attempts
        : (previous?.attempts ?? 0) + 1,
    at: now.toISOString(),
  });
  return { blocks: state.blocks, records };
}

type Plan = Extract<StudyBlock, { type: "plan" }>;
export function studyProgress(messages: readonly ChatMessage[], now: Date) {
  let plan: { message: ChatMessage; block: number; data: Plan } | undefined;
  const skills = new Map<
    string,
    {
      skill: string;
      mode: string;
      correct: boolean | undefined;
      assisted: boolean;
      attempts: number;
      at: string;
      mistake?: string;
    }
  >();
  for (const message of messages) {
    const state = message.study;
    if (!state) continue;
    state.blocks.forEach((b, block) => {
      if (b.type === "plan") plan = { message, block, data: b };
    });
    for (const r of state.records) {
      const b = state.blocks[r.block];
      if (b?.type !== "quiz") continue;
      const q = b.questions[r.item];
      if (!q) continue;
      const mode = q.written ? "written/self" : q.options ? "recognition" : "recall";
      const key = mode + ":" + q.skill;
      if ((skills.get(key)?.at ?? "") > r.at) continue;
      const answer = Array.isArray(r.value)
        ? r.value.map((i) => q.options?.[i]).join(", ")
        : String(r.value);
      skills.set(key, {
        skill: q.skill,
        mode,
        correct: r.correct,
        assisted: !!r.hint,
        attempts: r.attempts,
        at: r.at,
        ...(r.correct ? {} : { mistake: q.prompt.slice(0, 180) + " → " + answer.slice(0, 140) }),
      });
    }
  }
  const evidence = [...skills.values()].sort((a, b) => b.at.localeCompare(a.at));
  const remaining = plan?.data.until
    ? Math.max(0, Math.floor((Date.parse(plan.data.until) - now.getTime()) / 60000))
    : null;
  const modules =
    plan?.data.modules.map((m, i) => {
      const record = plan!.message.study!.records.find(
        (r) => r.block === plan!.block && r.item === i,
      );
      const done = typeof record?.value === "number" ? record.value : 0;
      const weak = evidence.some(
        (e) =>
          e.skill.toLowerCase() === m.name.toLowerCase() &&
          (!e.correct || e.assisted || e.attempts > 1),
      );
      const weight = m.minutes * (1 - done / m.sections) * (weak ? 1.5 : 1);
      return { ...m, done, weak, weight };
    }) ?? [];
  const total = modules.reduce((n, m) => n + m.weight, 0);
  const budget = Math.min(remaining ?? Infinity, Math.ceil(total));
  let sum = 0;
  const schedule = modules.map(({ weight, ...m }) => {
    const start = sum;
    sum += weight;
    return {
      ...m,
      minutes: total
        ? Math.round((budget * sum) / total) - Math.round((budget * start) / total)
        : 0,
    };
  });
  return { plan, schedule, remaining, evidence };
}

export function sortingRounds(values: number[], method: "Bubble" | "Selection" | "Insertion") {
  const a = [...values];
  const rounds = [[...a]];
  for (let i = 0; i < a.length - 1; i++) {
    if (method === "Bubble") {
      for (let j = 0; j < a.length - 1 - i; j++)
        if (a[j]! > a[j + 1]!) [a[j], a[j + 1]] = [a[j + 1]!, a[j]!];
    } else if (method === "Selection") {
      const j = a.indexOf(Math.min(...a.slice(i)), i);
      [a[i], a[j]] = [a[j]!, a[i]!];
    } else {
      let j = i + 1;
      while (j > 0 && a[j - 1]! > a[j]!) {
        [a[j], a[j - 1]] = [a[j - 1]!, a[j]!];
        j--;
      }
    }
    rounds.push([...a]);
  }
  return rounds;
}
