import type { CourseMaterial, MaterialAnnotation } from "@hayzen/contracts";
import { useEffect, useState, type MouseEvent } from "react";
import { Search } from "lucide-react";
import { useHayzen, useStudy } from "~/state/store";
import {
  eligibleAnnotationQuote,
  exactQuoteCandidate,
  MAX_QUOTE_REVIEW_PAGES,
} from "~/lib/quote-candidates";

type Review =
  | { readonly kind: "loading" | "unavailable" | "ambiguous" | "not-found" }
  | { readonly kind: "unique"; readonly pageNumber: number };

function canReview(material: CourseMaterial, ann: MaterialAnnotation) {
  return (
    material.mimeType === "application/pdf" &&
    material.downloadState === "indexed" &&
    Boolean(material.sha256) &&
    (material.pdfTextVersion ?? 0) >= 1 &&
    material.pageCount > 0 &&
    material.pageCount <= MAX_QUOTE_REVIEW_PAGES &&
    material.id === ann.materialId &&
    ann.layer === "student" &&
    (ann.kind === "note" || ann.kind === "highlight") &&
    eligibleAnnotationQuote(ann.quote)
  );
}

export function QuoteCandidateReview({
  material,
  ann,
}: {
  readonly material: CourseMaterial;
  readonly ann: MaterialAnnotation;
}) {
  const { transport, mode } = useHayzen();
  if (mode !== "live" || !canReview(material, ann)) return null;
  return (
    <QuoteLookup
      key={`${material.id}:${material.sha256}:${material.courseId}:${ann.id}:${ann.updatedAt}`}
      material={material}
      ann={ann}
      transport={transport}
    />
  );
}

function QuoteLookup({
  material,
  ann,
  transport,
}: {
  readonly material: CourseMaterial;
  readonly ann: MaterialAnnotation;
  readonly transport: ReturnType<typeof useHayzen>["transport"];
}) {
  const [review, setReview] = useState<Review>();
  const { openMaterialTab } = useStudy();
  useEffect(() => {
    if (review?.kind !== "loading" || !ann.quote) return;
    let active = true;
    const exactVersion = (latest: CourseMaterial) =>
      latest.sha256 === material.sha256 &&
      latest.courseId === material.courseId &&
      latest.pageCount === material.pageCount &&
      canReview(latest, ann);
    void (async () => {
      if (!exactVersion(await transport.call("materials.get", { id: material.id })))
        return { kind: "unavailable" as const };
      const pages = await transport.call("materials.readPages", {
        materialId: material.id,
        startPage: 1,
        endPage: material.pageCount,
      });
      if (
        !exactVersion(await transport.call("materials.get", { id: material.id })) ||
        pages.some((p) => p.materialId !== material.id)
      )
        return { kind: "unavailable" as const };
      return exactQuoteCandidate(ann.quote!, pages, material.pageCount);
    })().then(
      (result) => {
        if (active) setReview(result);
      },
      () => {
        if (active) setReview({ kind: "unavailable" });
      },
    );
    return () => {
      active = false;
    };
  }, [ann, material, review?.kind, transport]);
  const message =
    review?.kind === "unique"
      ? review.pageNumber === ann.pageNumber
        ? "The quote is still on this page."
        : `One exact match on page ${review.pageNumber}. Original annotation unchanged.`
      : review
        ? {
            loading: "Looking for exact text…",
            ambiguous: "More than one exact match. Nothing was moved.",
            "not-found": "No exact text match. Nothing was moved.",
            unavailable: "Couldn’t verify the current slide text.",
          }[review.kind]
        : "";
  const navigate = (e: MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    if (review?.kind === "unique") openMaterialTab(material.id, review.pageNumber);
  };
  return (
    <div className="mt-2 border-t border-border/60 pt-1.5">
      <button
        type="button"
        disabled={review?.kind === "loading"}
        onClick={(e) => {
          e.stopPropagation();
          setReview({ kind: "loading" });
        }}
        className="inline-flex items-center gap-1 text-[0.7rem] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
      >
        <Search aria-hidden className="size-3" /> Find exact quote
      </button>
      <p role="status" className="text-[0.7rem] text-muted-foreground">
        {message}
      </p>
      {review?.kind === "unique" && review.pageNumber !== ann.pageNumber && (
        <button
          type="button"
          onClick={navigate}
          className="text-[0.7rem] text-primary underline underline-offset-2"
        >
          Review page {review.pageNumber}
        </button>
      )}
    </div>
  );
}
