/** A material or annotation link is only actionable if it contributed evidence this turn. */
export function validateMaterialCitations(
  content: string,
  pages: ReadonlySet<string>,
  annotations: ReadonlySet<string> = new Set(),
): {
  content: string;
  hasUnverified: boolean;
} {
  let hasUnverified = false;
  const checked = content.replace(
    /\[M:([A-Za-z0-9_.-]+):p(\d+)\]|\[A:([A-Za-z0-9_.-]+)\]/g,
    (token: string, id?: string, page?: string, annotationId?: string) => {
      if (annotationId ? annotations.has(annotationId) : pages.has(id + ":" + Number(page)))
        return token;
      hasUnverified = true;
      return annotationId ? "(annotation reference not verified)" : "(page reference not verified)";
    },
  );
  return { content: checked, hasUnverified };
}
