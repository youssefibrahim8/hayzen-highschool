import type { CourseMaterial, CourseSyllabus } from "@hayzen/contracts";
import type { ExtractedPageDraft } from "@hayzen/core/materials";
import {
  canScanSyllabus,
  extractSyllabusDraft,
  isNamedSyllabus,
  isOutlineCandidate,
  SYLLABUS_PAGE_LIMIT,
} from "@hayzen/core/syllabus-draft";
import type { SemesterStore } from "../interfaces.js";

/** Existing material paths call this after saving pages. No models, network, or direct course writes. */
export async function proposeSyllabusFromMaterial(
  store: SemesterStore,
  material: CourseMaterial,
  extracted?: readonly ExtractedPageDraft[],
  signal?: AbortSignal,
) {
  if (signal?.aborted || !canScanSyllabus(material)) return;
  if (extracted ? !isOutlineCandidate(material, extracted) : !isNamedSyllabus(material)) return;
  try {
    const semester = await store.getSemester();
    if (signal?.aborted || semester.origin !== "real") return;
    const course = semester.courses.find((x) => x.id === material.courseId);
    if (!course || course.syllabus?.contentHash === material.sha256) return;
    if (
      semester.changes.some((c) => {
        if (c.field !== "syllabus" || c.entityId !== course.id) return false;
        const prior = c.newValue as CourseSyllabus;
        return (
          prior.contentHash === material.sha256 &&
          (prior.sourceTerm === undefined || prior.sourceTerm === course.term)
        );
      })
    )
      return;
    const pages =
      extracted?.slice(0, SYLLABUS_PAGE_LIMIT + 1) ??
      (await store.readMaterialPages(material.id, 1, SYLLABUS_PAGE_LIMIT + 1));
    if (signal?.aborted || !isOutlineCandidate(material, pages)) return;
    const assessments = semester.assessments.filter((x) => x.courseId === course.id);
    const { facts, plan, gradeWeightsNeedReview } = extractSyllabusDraft(pages, assessments);
    if (!facts.length || (course.syllabus?.plan && !plan) || signal?.aborted) return;
    const summary =
      plan?.components.map((c) => `${c.name} ${c.weight}%`).join(", ") ??
      (gradeWeightsNeedReview ? "Extracted facts; grading needs review" : "Extracted course facts");
    await store.proposeChange({
      courseId: course.id,
      entityType: "course",
      entityId: course.id,
      entityTitle: `${course.code} course outline`,
      field: "syllabus",
      oldValue: course.syllabus ?? null,
      newValue: {
        schemaVersion: 1,
        materialId: material.id,
        contentHash: material.sha256,
        consolidatedAt: new Date().toISOString(),
        sourceTerm: course.term,
        facts,
        ...(plan ? { plan } : {}),
      },
      oldDisplay: course.syllabus ? "Previous outline" : "Current course setup",
      newDisplay: summary.slice(0, 300),
      reason: (
        `Detected locally in ${material.title}. Every extracted fact links to its original page. ` +
        (plan
          ? "Grading rows matched existing assessments by title. Review them before applying."
          : "No new grade plan will be applied. Review the quoted facts before applying.")
      ).slice(0, 1000),
      proposedBy: "reconciler",
      sourceIds: [],
    });
  } catch {
    // Import/download remains usable if an outline is stale, ambiguous or changed during extraction.
  }
}
