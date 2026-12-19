import type { CourseMaterial, MaterialAnnotation } from "@hayzen/contracts";
import { pageIdentityAt } from "@hayzen/core";
import { useCallback, useRef, useState } from "react";
import type { AnnotationSync } from "./annotations";
import { eraserHits, HIGHLIGHTERS, type Point } from "./ink";
import type { FinishedStroke } from "./InkSurface";

const ERASER_RADIUS = 0.01;

type Step = { readonly kind: "add" | "remove"; readonly annotation: MaterialAnnotation };

/**
 * Turns strokes and eraser swipes into annotations, with undo and redo for this session.
 * `onStep` hears about every new undoable step (to mirror it into the system's undo stack).
 */
export function useInkActions(sync: AnnotationSync, onStep?: () => void) {
  const onStepRef = useRef(onStep);
  onStepRef.current = onStep;
  const [undo, setUndo] = useState<ReadonlyArray<Step>>([]);
  const [redo, setRedo] = useState<ReadonlyArray<Step>>([]);
  const erased = useRef(new Set<string>());

  const stroke = useCallback(
    (
      doc: Pick<CourseMaterial, "id" | "courseId" | "notebook">,
      pageNumber: number,
      s: FinishedStroke,
    ) => {
      if (s.tool.kind !== "pen" && s.tool.kind !== "highlighter") return;
      const hl =
        s.tool.kind === "highlighter" ? (HIGHLIGHTERS[s.tool.index] ?? HIGHLIGHTERS[0]!) : null;
      const annotation = sync.add({
        materialId: doc.id,
        ...(doc.courseId ? { courseId: doc.courseId } : {}),
        pageNumber,
        pageId: pageIdentityAt(doc, pageNumber),
        kind: hl ? "highlight" : "ink",
        color: hl ? hl.color : "purple",
        tag: hl ? hl.tag : "note",
        strokes: [
          {
            color: hl ? hl.ink : (s.tool as { color: string }).color,
            width: hl ? 0.016 : (s.tool as { width: number }).width,
            points: s.points,
          },
        ],
      });
      setUndo((u) => [...u.slice(-199), { kind: "add", annotation }]);
      setRedo([]);
      onStepRef.current?.();
    },
    [sync],
  );

  const erase = useCallback(
    (onPage: ReadonlyArray<MaterialAnnotation>, at: Point, aspect: number) => {
      for (const a of onPage) {
        if (
          a.layer !== "student" ||
          erased.current.has(a.id) ||
          !eraserHits(a, at, ERASER_RADIUS, aspect)
        )
          continue;
        erased.current.add(a.id);
        sync.remove(a.materialId, a.id);
        setUndo((u) => [...u.slice(-199), { kind: "remove", annotation: a }]);
        setRedo([]);
        onStepRef.current?.();
      }
    },
    [sync],
  );

  const apply = (step: Step, reverse: boolean) => {
    const adding = (step.kind === "add") !== reverse;
    const a = step.annotation;
    if (adding) {
      erased.current.delete(a.id);
      sync.add({
        id: a.id,
        materialId: a.materialId,
        ...(a.courseId ? { courseId: a.courseId } : {}),
        pageNumber: a.pageNumber,
        pageId: a.pageId,
        kind: a.kind,
        color: a.color,
        tag: a.tag,
        ...(a.quote ? { quote: a.quote } : {}),
        ...(a.comment ? { comment: a.comment } : {}),
        rects: [...a.rects],
        strokes: [...a.strokes],
      });
    } else {
      sync.remove(a.materialId, a.id);
    }
  };

  const doUndo = () => {
    const step = undo[undo.length - 1];
    if (!step) return;
    apply(step, true);
    setUndo(undo.slice(0, -1));
    setRedo([...redo, step]);
  };
  const doRedo = () => {
    const step = redo[redo.length - 1];
    if (!step) return;
    apply(step, false);
    setRedo(redo.slice(0, -1));
    setUndo([...undo, step]);
  };

  return {
    stroke,
    erase,
    undo: doUndo,
    redo: doRedo,
    canUndo: undo.length > 0,
    canRedo: redo.length > 0,
  };
}
