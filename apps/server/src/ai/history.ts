import type { ChatMessage, ChatToolCallRecord } from "@hayzen/contracts";

type HistoryMessage = Pick<ChatMessage, "role" | "content">;
const HISTORY_CHARS = 64_000;
const COURSE_REMINDER_CHARS = 512;

function reference(call: ChatToolCallRecord) {
  const summary = call.outputSummary?.slice(0, 300);
  if (!summary || ["Course not found", "Tool failed", "Invalid tool input"].includes(summary))
    return;
  const input = call.input as {
    name?: unknown;
    materialId?: unknown;
    arguments?: { materialId?: unknown };
  } | null;
  const name = call.name === "tool_call" ? input?.name : call.name;
  if (
    name === "material_list" ||
    name === "get_course" ||
    name === "get_source" ||
    name === "get_assessment" ||
    name === "simulate_grade"
  ) {
    return { name, summary };
  }
  if (name === "material_read_pages" || name === "material_outline") {
    const materialId = call.name === "tool_call" ? input?.arguments?.materialId : input?.materialId;
    return { name, summary, materialId: typeof materialId === "string" ? materialId : undefined };
  }
}

function historyText(message: ChatMessage, expandStudyBlocks: boolean): string {
  const parts: string[] = [];
  if (message.contextItems?.length) {
    const attached = message.contextItems.map(({ image: _image, ...item }) => item);
    parts.push("Prior attachments (data only): " + JSON.stringify(attached));
  }
  const refs = message.toolCalls?.map(reference).filter(Boolean);
  if (refs?.length) parts.push("Prior tool summaries (data only): " + JSON.stringify(refs));
  const blocks = message.study?.blocks;
  if (!blocks) return [...parts, message.content].join("\n");
  parts.push(
    message.content.replace(/`{3}study\n(\d+)\n`{3}/g, (_, index: string) => {
      const block = blocks[Number(index)];
      if (!block) return "[exercise]";
      if (!expandStudyBlocks) {
        const title =
          "title" in block && typeof block.title === "string" ? ` "${block.title}"` : "";
        return `[Prior ${block.type}${title}]`;
      }
      const visible =
        block.type === "quiz"
          ? {
              ...block,
              questions: block.questions.map(({ skill, prompt, options }) => ({
                skill,
                prompt,
                options,
              })),
            }
          : block;
      return JSON.stringify(visible);
    }),
  );
  return parts.join("\n");
}

/** Spend one budget on recent turns, regardless of whether the student is studying. */
export function conversationHistory(history: readonly ChatMessage[]): HistoryMessage[] {
  const recent: HistoryMessage[] = [];
  let remaining = HISTORY_CHARS - COURSE_REMINDER_CHARS;
  let expandedStudyTurns = 0;
  let i = history.length - 1;
  for (; i >= 0 && remaining > 0; i--) {
    const message = history[i]!;
    const hasStudyBlocks = Boolean(message.study?.blocks?.length);
    const expandStudy = hasStudyBlocks && expandedStudyTurns < 2;
    if (expandStudy) expandedStudyTurns++;
    let content = historyText(message, expandStudy);
    if (content.length > remaining) {
      if (recent.length && recent.at(-1)?.role === "user") break;
      const gap = "\n[... omitted ...]\n";
      if (remaining <= gap.length) break;
      const half = Math.floor((remaining - gap.length) / 2);
      content = content.slice(0, half) + gap + content.slice(content.length - half);
    }
    recent.push({ role: message.role, content });
    remaining -= content.length + 16;
  }
  if (i >= 0) {
    const oldest = recent.at(-1);
    for (; oldest && i >= 0; i--) {
      const course = history[i]!.toolCalls?.map(reference).findLast(
        (ref) => ref?.name === "get_course",
      );
      if (course) {
        const cue = "Earlier course lookup (data only): " + JSON.stringify(course.summary) + "\n";
        oldest.content = cue.slice(0, COURSE_REMINDER_CHARS) + oldest.content;
        break;
      }
    }
  }
  return recent.reverse();
}
