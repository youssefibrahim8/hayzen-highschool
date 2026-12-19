import { z } from "zod";
import { compactJsonSchema } from "./schema-compact.js";
import type { HayzenToolDef } from "./registry.js";

/**
 * T3 Code-style deferred tool exposure, adapted from `apps/server/src/mcp/McpToolExposure.ts` (MIT).
 *
 * Only the small eager core set is advertised upfront (~1,000 tokens). All specialized tools
 * (materials, annotations, flashcards, study ROI, workload heatmap, exam conflicts, degree audit,
 * CGPA simulation, etc.) are discovered on demand via `tool_search` (capped at 8 KB) and invoked
 * via `tool_call`, keeping prompt overhead tiny and accuracy high across small and large models.
 */

export const MAX_SEARCH_RESULTS = 10;
export const MAX_SEARCH_SCHEMA_BYTES = 8_000;

export const EAGER_TOOL_NAMES: ReadonlySet<string> = new Set([
  "get_today",
  "search_semester",
  "get_course",
  "get_source",
  "simulate_grade",
  "material_search",
  "material_list",
  "material_read_pages",
  "tool_search",
  "tool_call",
]);

const QUERY_SYNONYMS: Readonly<Record<string, readonly string[]>> = {
  prerequisite: ["prereq_chain_check"],
  prerequisites: ["prereq_chain_check"],
  elective: ["elective_gap_analyze"],
  electives: ["elective_gap_analyze"],
  graduation: ["prereq_chain_check", "elective_gap_analyze", "get_degree_audit"],
  syllabus: ["consolidate_course", "material_list", "material_read_pages"],
  outline: ["consolidate_course", "material_outline", "material_read_pages"],
  pdf: ["material_list", "material_outline", "material_search", "material_read_pages"],
  slide: ["material_list", "material_outline", "material_search", "material_read_pages"],
  slides: ["material_list", "material_outline", "material_search", "material_read_pages"],
  notes: ["material_list", "material_read_pages", "annotations_list", "annotation_add_ai_note"],
  highlight: ["annotations_list", "annotation_add_ai_note", "compile_study_sheet"],
  highlights: ["annotations_list", "annotation_add_ai_note", "compile_study_sheet"],
  ipad: ["annotations_list", "annotation_add_ai_note", "material_read_pages"],
  confused: ["annotations_list", "compile_study_sheet"],
  anki: ["flashcard_create_batch", "flashcard_due_list", "flashcard_review_record"],
  quiz: ["flashcard_create_batch", "compile_study_sheet"],
  study: ["optimize_study_roi", "find_study_slots", "workload_heatmap", "compile_study_sheet"],
  cheat: ["compile_study_sheet"],
  formula: ["compile_study_sheet", "annotations_list"],
  crunch: ["workload_heatmap", "optimize_study_roi"],
  conflict: ["exam_conflict_check", "get_exam_schedule"],
  exam: ["get_exam_schedule", "exam_conflict_check", "compile_study_sheet"],
  gpa: ["get_transcript_and_cgpa", "simulate_cgpa"],
  cgpa: ["get_transcript_and_cgpa", "simulate_cgpa"],
  graduate: ["get_degree_audit", "get_transcript_and_cgpa"],
  email: ["draft_professor_email"],
  prof: ["draft_professor_email"],
  schedule: ["get_class_schedule", "find_study_slots", "workload_heatmap"],
  timetable: ["get_class_schedule", "find_study_slots"],
  archive: ["list_terms"],
  archived: ["list_terms"],
  past: ["list_terms"],
  previous: ["list_terms"],
  history: ["list_terms"],
  historical: ["list_terms"],
  term: ["list_terms"],
  terms: ["list_terms"],
  retake: ["list_terms"],
};

const compactedSchemaCache = new WeakMap<z.ZodType, Record<string, unknown>>();

export function compactToolSchema(schema: z.ZodType): Record<string, unknown> {
  const cached = compactedSchemaCache.get(schema);
  if (cached) return cached;
  const raw = z.toJSONSchema(schema, { io: "input" }) as Record<string, unknown>;
  const compacted = compactJsonSchema(raw);
  compactedSchemaCache.set(schema, compacted);
  return compacted;
}

function scoreTool(
  tool: Pick<HayzenToolDef, "name" | "description">,
  terms: ReadonlyArray<string>,
): number {
  const name = tool.name.toLowerCase();
  const desc = tool.description.toLowerCase();
  let total = 0;
  for (const term of terms) {
    if (term === name) total += 100;
    else if (name.includes(term)) total += 5;
    else if (desc.includes(term)) total += 2;
    const boosted = Object.hasOwn(QUERY_SYNONYMS, term) ? QUERY_SYNONYMS[term] : undefined;
    if (boosted && boosted.includes(name)) total += 6;
  }
  return total;
}

export interface SearchableToolSummary {
  readonly name: string;
  readonly description: string;
  readonly readOnly: boolean;
  readonly inputSchema?: Record<string, unknown>;
}

/** Searches the full tool catalog and fits compact schemas comfortably inside the 8 KB budget. */
export function searchToolCatalog(
  allTools: ReadonlyArray<HayzenToolDef>,
  query: string,
): SearchableToolSummary[] {
  const terms = query
    .toLowerCase()
    .split(/[^a-z0-9_]+/u)
    .filter(Boolean);

  const candidates = allTools
    .filter((t) => t.name !== "tool_search" && t.name !== "tool_call")
    .map((tool) => ({ tool, score: terms.length === 0 ? 1 : scoreTool(tool, terms) }))
    .filter((m) => m.score > 0)
    .sort((a, b) => b.score - a.score || a.tool.name.localeCompare(b.tool.name))
    .slice(0, MAX_SEARCH_RESULTS)
    .map((m) => m.tool);

  const results: SearchableToolSummary[] = [];
  let bytes = 0;
  for (const tool of candidates) {
    const withSchema: SearchableToolSummary = {
      name: tool.name,
      description: tool.description,
      readOnly: tool.readOnly,
      inputSchema: compactToolSchema(tool.inputSchema),
    };
    const size = Buffer.byteLength(JSON.stringify(withSchema), "utf8");
    if (bytes + size <= MAX_SEARCH_SCHEMA_BYTES) {
      results.push(withSchema);
      bytes += size;
    } else {
      // Fall back to name+description if schema budget is full
      results.push({ name: tool.name, description: tool.description, readOnly: tool.readOnly });
    }
  }
  return results;
}
