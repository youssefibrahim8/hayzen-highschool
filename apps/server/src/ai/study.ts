import { StudyBlockSchema, type ChatMessage, type StudyBlock, type StudyState } from "@hayzen/contracts";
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
        if (block.type === "diagram" && block.edges.some(([a, b]) => !block.nodes[a] || !block.nodes[b]))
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
      (replacement.examId ? replacement.examId === plan.data.examId : replacement.title === plan.data.title)
    ) {
      replacement.modules.forEach((m, item) => {
        const old = plan.data.modules.findIndex((p) => p.name === m.name && p.sections === m.sections);
        const record = plan.message.study?.records.find((r) => r.block === plan.block && r.item === old);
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
  "Teach one short section at a time. For course prep find the course, exam schedule, coverage, labs, review slides and free slots using tools. Ask only for missing constraints. Cite pages. No pasting required.",
  "Begin a session with one plan and the first lesson. Keep the same plan unless asked to replace it. When replanning preserve title, examId and exact module names/section counts to carry checkpoints forward. Use examId from schedule. Use until only for an agreed study stop with timezone. Offer a mock final matching the actual format. Reuse module names as quiz skills. Revisit misses, distinguish recognition from independent work, fade hints. When short on time prioritize weak examinable topics and a rapid check. Never claim completion by reading.",
  'Example payload: {"type":"quiz","title":"Check","questions":[{"skill":"Powers","prompt":"2**3?","options":["6","8"],"answer":[1]}]}',
  "Use fenced study blocks (three backticks then study, newline, one strict JSON object, newline, closing fence). No HTML. Available shapes, ? means optional:",
  "plan: {type:'plan',title,examId?,until?:ISO,modules:[{name,minutes,sections}]}",
  "quiz: {type:'quiz',title,questions:[{skill,prompt,options?:string[],answer,hint?,why?,tolerance?,written?}]} answer is array of zero-based correct indices for choices, number for numeric, string for exact recall, or rubric string with written:true for self-marked code/essays. Never reveal keys outside.",
  "steps: {type:'steps',title,steps:string[]} for progressive solutions. bisection: {type:'bisection',formula:'x**2-4',domain:[0,3]}. sorting: {type:'sorting',values:number[]}. timeline: {type:'timeline',title,events:[[date,text]]}. diagram: {type:'diagram',title,nodes:string[],edges:[[fromIndex,toIndex,label]]} use short labels.",
  "plot: {type:'plot',title,kind:'line'|'scatter'|'bar'|'histogram',points?:[[x,y]],formula?:'a*x**2',domain?:[min,max],parameter?:number,shade?:[x1,x2]}. Python math expressions with x,a,pi,sin,cos,sqrt,exp,log,abs. For code use python fences, local runner supports simple arithmetic, lists, assignments, loops, functions, print; no imports.",
  "For lecture visuals call material_search or material_read_pages first. Use {type:'figure',materialId,page,caption?:exact nearby caption,hide?:string[] of exact labels to mask for recall}. Never imply you inspected unseen pixels. For requested external images use browser search engine images, list images and focus_image by ref. Cite the source URL. Never send student data.",
].join("\n");

export function lessonContext(history: readonly ChatMessage[], prompt: string, now: Date) {
  const { plan, schedule, remaining, evidence } = studyProgress(history, now);
  const reference = /(?:\bq(?:uestion)?\s*#?|#)\s*(\d{1,2})\b/i.exec(prompt);
  const question = reference
    ? history
        .flatMap((m) => m.study?.blocks ?? [])
        .filter((b) => b.type === "quiz")
        .at(-1)?.questions[Number(reference[1]) - 1]
    : undefined;
  const active =
    !!question ||
    !!plan ||
    history.slice(-4).some((m) => m.study) ||
    /\b(stud(?:y|ying)|prep(?:are|aring)?|teach|learn|practice|quiz|mock|simulat\w*|draw|plot|diagram|graph|visual\w*|timeline|figure|illustrat\w*|explain|tutor|revise|revision|walk me through)\b/i.test(
      prompt,
    );
  if (!active) return null;
  const memory = {
    question: question && {
      prompt: question.prompt,
      options: question.options?.map((s) => s.slice(0, 220)),
      why: question.why?.slice(0, 420),
    },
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
  const recent = history.slice(-6).map((m) => ({
    ...m,
    content: m.content.replace(/\x60{3}study\n\d+\n\x60{3}/g, "[interactive exercise]").slice(-1800),
  }));
  return { recent, examId: plan?.data.examId, instructions: teaching, memory: JSON.stringify(memory) };
}
