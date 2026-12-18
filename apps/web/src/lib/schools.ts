import type { UniversityManifestSummary } from "@hayzen/contracts";

export const isSecondary = (s: Pick<UniversityManifestSummary, "level"> | undefined): boolean =>
  s?.level === "secondary";

/** Picker heading for a school: universities, then high schools by region, then the catch-all profiles. */
export function schoolGroup(s: UniversityManifestSummary): string {
  if (!isSecondary(s)) return "Universities";
  if (s.region) return `${s.region} high schools (VLE)`;
  return "Other high schools";
}

/** Universities first, then high-school regions alphabetically, catch-alls last; names A→Z inside each. */
export function sortSchools(
  list: ReadonlyArray<UniversityManifestSummary>,
): UniversityManifestSummary[] {
  const rank = (s: UniversityManifestSummary) => (!isSecondary(s) ? 0 : s.region ? 1 : 2);
  return [...list].sort(
    (a, b) =>
      rank(a) - rank(b) ||
      schoolGroup(a).localeCompare(schoolGroup(b)) ||
      a.name.localeCompare(b.name),
  );
}

export function schoolOptions(list: ReadonlyArray<UniversityManifestSummary>) {
  return sortSchools(list).map((s) => ({ value: s.id, label: s.name, group: schoolGroup(s) }));
}

/** "Brightspace (VLE)" for Ontario boards, where students know the LMS as the VLE. */
export function lmsName(s: UniversityManifestSummary | undefined): string {
  return isSecondary(s) && s?.region === "Ontario" ? "Brightspace (VLE)" : "Brightspace";
}
