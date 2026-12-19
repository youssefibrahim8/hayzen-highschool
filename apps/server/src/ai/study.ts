import {
  StudyBlockSchema,
  type ChatMessage,
  type StudyBlock,
  type StudyState,
} from "@hayzen/contracts";
import { studyProgress } from "@hayzen/core";

export function parseLesson(
  text: string,
  pages: ReadonlySet<string>,
  history: readonly ChatMessage[] = [],
): { content: string; study?: StudyState } {
  const blocks: StudyBlock[] = [];
  const content = text.replace(
    /^ {0,3}\x60{3}study[ \t]*\r?\n([\s\S]*?)^ {0,3}\x60{3}[ \t]*\r?$/gm,
    (_, body: string) => {
      try {
        if (body.length > 48000 || blocks.length >= 16) throw new Error();
        const block = StudyBlockSchema.parse(JSON.parse(body));
        if (block.type === "figure" && !pages.has(block.materialId + ":" + block.page))
          return "The requested figure could not be verified against the pages read this turn.";
        if (
          block.type === "diagram" &&
          block.edges.some(([a, b]) => !block.nodes[a] || !block.nodes[b])
        )
          throw new Error();
        if (block.type === "plot" && !block.points && !block.formula) throw new Error();
        blocks.push(block);
        return "```study\n" + (blocks.length - 1) + "\n```";
      } catch {
        return "This exercise couldn't be displayed. Ask Hayzen to regenerate it.";
      }
    },
  );
  if (!blocks.length) return { content };
  const records: StudyState["records"] = [];
  const index = blocks.findIndex((b) => b.type === "plan");
  const replacement = blocks[index];
  if (replacement?.type === "plan") {
    const { plan } = studyProgress(history, new Date());
    if (
      plan &&
      (replacement.examId
        ? replacement.examId === plan.data.examId
        : replacement.title === plan.data.title)
    ) {
      replacement.modules.forEach((m, item) => {
        const old = plan.data.modules.findIndex(
          (p) => p.name === m.name && p.sections === m.sections,
        );
        const record = plan.message.study?.records.find(
          (r) => r.block === plan.block && r.item === old,
        );
        if (record) records.push({ ...record, item, block: index });
      });
    }
  }
  return { content, study: { blocks, records } };
}

export function rememberPages(pages: Set<string>, name: string, args: unknown, result: unknown) {
  const tool = name === "tool_call" ? (args as { name?: string })?.name : name;
  const data = result as {
    hits?: { materialId: string; pageNumber: number }[];
    material?: { id: string };
    pages?: { pageNumber: number }[];
  };
  if (!data) return;
  if (tool === "material_search")
    for (const hit of data.hits ?? []) pages.add(hit.materialId + ":" + hit.pageNumber);
  if (tool === "material_read_pages" && data.material)
    for (const p of data.pages ?? []) pages.add(data.material.id + ":" + p.pageNumber);
}

const teaching = [
  "Interactive study aids are optional. Use ordinary prose for conversation, explanations and resource requests. Only start a plan for requested planning or a guided session. Follow the student when they change topics.",
  "Reply in the student's language. For a hint, give one small clue and stop before the answer. If still stuck, explain the same step another way. For a misconception, point to the first wrong step and invite a retry. When asked for one question at a time, wait for the student's attempt.",
  "Use the current question and attempt for follow-ups, not a new exercise. If several quizzes fit, use the conversation to resolve which one or ask one short clarification. Don't assume the latest quiz.",
  "During guided study, teach one section at a time. Use relevant course evidence, exam schedule and free slots. Keep the plan unless asked to replan. Preserve title, examId and exact module names and section counts for checkpoints. Use until only for an agreed stop with timezone. Match practice to the exam format, reuse module names as quiz skills and revisit misses. Distinguish recognition from independent work.",
  "Use fenced study blocks (three backticks then study, newline, one strict JSON object, newline, closing fence). No HTML. Available shapes, ? means optional:",
  "plan: {type:'plan',title,examId?,until?:ISO,modules:[{name,minutes,sections}]}",
  "quiz: {type:'quiz',title,questions:[{skill,prompt,options?:string[],answer,hint?,why?,tolerance?,written?}]} answer is array of zero-based correct indices for choices, number for numeric, string for exact recall, or rubric string with written:true for self-marked code/essays. Never reveal keys outside.",
  "steps: {type:'steps',title,steps:string[]} for progressive solutions. bisection: {type:'bisection',formula:'x**2-4',domain:[0,3]}. sorting: {type:'sorting',values:number[]}. timeline: {type:'timeline',title,events:[[date,text]]}. diagram: {type:'diagram',title,nodes:string[],edges:[[fromIndex,toIndex,label]]} use short labels.",
  "plot: {type:'plot',title,kind:'line'|'scatter'|'bar'|'histogram',points?:[[x,y]],formula?:'a*x**2',domain?:[min,max],parameter?:number,shade?:[x1,x2]}. Python math expressions with x,a,pi,sin,cos,sqrt,exp,log,abs. For code use python fences, local runner supports simple arithmetic, lists, assignments, loops, functions, print; no imports.",
  "For lecture visuals call material_search or material_read_pages first. Use {type:'figure',materialId,page,caption?:exact nearby caption,hide?:string[] of exact labels to mask for recall}. Never imply you inspected unseen pixels. For requested external images use browser search engine images, list images and focus_image by ref. Cite the source URL. Never send student data.",
].join("\n");

function quizFocus(history: readonly ChatMessage[], prompt: string) {
  // A short follow-up can refer to an older quiz. Don't carry it past a new exercise.
  const followUp =
    /^(?:why|again|another hint|one more hint|hint(?: only)?|simpler|try again|ليه|تلميح|pourquoi)[?!.؟\s]*$/i;
  let text = prompt;
  for (let i = history.length - 1; i >= 0 && followUp.test(text.trim()); i--) {
    const message = history[i]!;
    if (message.study) break;
    if (message.role === "user") text = message.content;
  }
  const normalized = text.toLowerCase().replace(/[٠-٩]/gu, (d) => String(d.charCodeAt(0) - 0x660));
  const questions =
    /(?:\bq(?:uestion)?|(?:^|\s)(?:س|(?:ال|لل)?سؤال|#))\s*(?:(?:#|رقم)\s*)?([1-9]\d?)(?![\p{L}\p{N}_])/gu;
  const reference = questions.exec(normalized);
  if (!reference || questions.test(normalized)) return;
  const number = Number(reference[1]);
  const quizzes = history.flatMap(
    (m) =>
      m.study?.blocks.flatMap((quiz, block) =>
        quiz.type === "quiz" ? [{ quiz, block, records: m.study!.records }] : [],
      ) ?? [],
  );
  if (!quizzes.length) return;

  const named = quizzes.filter(
    ({ quiz }) => quiz.title.length > 2 && normalized.includes(quiz.title.toLowerCase()),
  );
  const ordinal = /\b(first|second|previous|last|latest) quiz\b/.exec(normalized)?.[1];
  const position: Record<string, number> = {
    first: 0,
    second: 1,
    previous: -2,
    last: -1,
    latest: -1,
  };
  const matches = named.length ? named : quizzes;
  const selected = ordinal
    ? quizzes.at(position[ordinal]!)
    : matches.length === 1
      ? matches[0]
      : undefined;
  const q = selected?.quiz.questions[number - 1];
  if (!selected || !q) {
    return {
      questionNumber: number,
      quizChoices: matches
        .slice(-4)
        .map(({ quiz }) => ({ title: quiz.title, count: quiz.questions.length })),
    };
  }
  // Skill summaries can refer to a different question. Only replay this attempt, never the key or rationale.
  const attempt = selected.records.find((r) => r.block === selected.block && r.item === number - 1);
  const response = Array.isArray(attempt?.value)
    ? attempt.value.map((i) => q.options?.[i]).join(", ")
    : attempt?.value;
  return {
    question: {
      quiz: selected.quiz.title,
      number,
      prompt: q.prompt,
      options: q.options?.map((s) => s.slice(0, 220)),
      attempt: attempt && {
        correct: attempt.correct,
        usedHint: !!attempt.hint,
        response: attempt.correct ? undefined : String(response).slice(0, 420),
      },
    },
  };
}

export function lessonContext(history: readonly ChatMessage[], prompt: string, now: Date) {
  const { plan, schedule, remaining, evidence } = studyProgress(history, now);
  const focus = quizFocus(history, prompt);
  const active =
    !!focus ||
    !!plan ||
    evidence.length > 0 ||
    history.slice(-4).some((m) => m.study) ||
    /\b(?:hint only|give me a hint|interroge-moi|un indice)\b|اختبرني|تلميح|من غير الحل/i.test(
      prompt,
    ) ||
    /\b(stud(?:y|ying)|prep(?:are|aring)?|teach|practice|quiz|mock|test me|sample (?:exam|final)|simulat\w*|draw|plot|diagram|graph|visual\w*|timeline|figure|illustrat\w*|tutor|revise|revision|walk me through)\b/i.test(
      prompt,
    );
  if (!active) return null;
  const memory = {
    ...focus,
    plan: plan?.data.title,
    examId: plan?.data.examId,
    until: plan?.data.until,
    remaining,
    schedule,
    skills: evidence.slice(0, 14),
    last: history
      .filter((m) => m.study)
      .at(-1)
      ?.study?.blocks.map((b) => ("title" in b ? b.title : b.type)),
  };
  return {
    examId: plan?.data.examId,
    instructions: teaching,
    memory: memory.last ? JSON.stringify(memory) : "",
  };
}
