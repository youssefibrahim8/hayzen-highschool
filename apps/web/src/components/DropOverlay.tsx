import type { CourseId } from "@hayzen/contracts";
import { useRouterState } from "@tanstack/react-router";
import { AlertCircle, FileUp, Loader2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { cx } from "~/lib/format";
import { materialContextItem, MAX_IMPORT_BYTES } from "~/lib/studyContext";
import { isThemeFileName } from "~/lib/themePacks";
import { toast } from "~/lib/toast";
import { useThemeGallery } from "~/lib/useThemeGallery";
import { useHayzen, useStudy } from "~/state/store";

function hasFiles(e: DragEvent): boolean {
  return Array.from(e.dataTransfer?.types ?? []).includes("Files");
}

type Phase =
  | { readonly kind: "idle" }
  | { readonly kind: "over" }
  | { readonly kind: "importing"; readonly count: number };

/**
 * Window-level drop zone for files from Explorer / Finder. Dropping imports each file through
 * `materials.import`, opens the first one in the Side View, and attaches every import to the
 * AI composer as a context chip. Files dropped on a course page are filed under that course.
 * `.hayzen-theme.json` files are theme packs instead: they're validated and installed, never imported.
 */
export function DropOverlay() {
  const { semester } = useHayzen();
  const { importFiles, openMaterialTab, addContextItem } = useStudy();
  const { importThemeFiles } = useThemeGallery();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [errors, setErrors] = useState<ReadonlyArray<string>>([]);
  const depth = useRef(0);

  const courseMatch = /^\/courses\/([^/]+)/.exec(pathname);
  const courseIdParam = courseMatch
    ? (() => {
        try {
          return decodeURIComponent(courseMatch[1] ?? "");
        } catch {
          return courseMatch[1] ?? "";
        }
      })()
    : null;
  const course = courseIdParam ? semester?.courses.find((c) => c.id === courseIdParam) : undefined;

  // Latest values for the window listeners without re-binding them on every render.
  const latest = useRef({
    course,
    semester,
    importFiles,
    importThemeFiles,
    openMaterialTab,
    addContextItem,
    busy: false,
  });
  latest.current = {
    course,
    semester,
    importFiles,
    importThemeFiles,
    openMaterialTab,
    addContextItem,
    busy: phase.kind === "importing",
  };

  useEffect(() => {
    const onEnter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth.current += 1;
      if (!latest.current.busy) setPhase({ kind: "over" });
    };
    const onOver = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = latest.current.busy ? "none" : "copy";
    };
    const onLeave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth.current = Math.max(0, depth.current - 1);
      if (depth.current === 0 && !latest.current.busy) setPhase({ kind: "idle" });
    };
    const onDrop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth.current = 0;
      const dropped = Array.from(e.dataTransfer?.files ?? []);
      const themes = dropped.filter((f) => isThemeFileName(f.name));
      const files = dropped.filter((f) => !isThemeFileName(f.name));
      if (themes.length > 0) {
        void latest.current.importThemeFiles(themes).then(
          (res) => {
            const last = res.installed.at(-1);
            if (last)
              toast({
                message:
                  res.installed.length === 1
                    ? `Installed the ${last.name} theme`
                    : `Installed ${res.installed.length} themes`,
              });
            for (const err of res.errors) toast({ message: err, tone: "error" });
          },
          (err: unknown) =>
            toast({ message: err instanceof Error ? err.message : String(err), tone: "error" }),
        );
      }
      const {
        busy,
        importFiles: run,
        course: target,
        openMaterialTab: open,
        addContextItem: attach,
        semester: sem,
      } = latest.current;
      if (busy || files.length === 0) {
        if (!busy) setPhase({ kind: "idle" });
        return;
      }
      setErrors([]);
      setPhase({ kind: "importing", count: files.length });
      void run(files, target?.id as CourseId | undefined)
        .then((res) => {
          res.imported.forEach((m, i) => {
            if (i === 0) open(m.id);
            attach(
              materialContextItem(
                m,
                sem?.courses.find((c) => c.id === m.courseId),
              ),
            );
          });
          setErrors(res.errors);
        })
        .finally(() => setPhase({ kind: "idle" }));
    };
    const onReset = () => {
      depth.current = 0;
      if (!latest.current.busy) setPhase({ kind: "idle" });
    };
    window.addEventListener("dragenter", onEnter);
    window.addEventListener("dragover", onOver);
    window.addEventListener("dragleave", onLeave);
    window.addEventListener("drop", onDrop);
    window.addEventListener("dragend", onReset);
    window.addEventListener("blur", onReset);
    return () => {
      window.removeEventListener("dragenter", onEnter);
      window.removeEventListener("dragover", onOver);
      window.removeEventListener("dragleave", onLeave);
      window.removeEventListener("drop", onDrop);
      window.removeEventListener("dragend", onReset);
      window.removeEventListener("blur", onReset);
    };
  }, []);

  useEffect(() => {
    if (errors.length === 0) return;
    const t = setTimeout(() => setErrors([]), 8000);
    return () => clearTimeout(t);
  }, [errors]);

  return (
    <>
      {phase.kind !== "idle" && (
        <div
          aria-live="polite"
          className="pointer-events-none fixed inset-0 z-[120] flex items-center justify-center bg-background/55 p-6 backdrop-blur-[3px] [-webkit-app-region:no-drag]"
        >
          <div
            className={cx(
              "enter flex w-full max-w-md flex-col items-center gap-3 rounded-2xl border-2 border-dashed px-8 py-10 text-center shadow-lg/10",
              "border-primary/50 bg-popover/90",
            )}
          >
            <span className="grid size-11 place-items-center rounded-xl bg-primary/12 text-primary">
              {phase.kind === "importing" ? (
                <Loader2 className="size-5 animate-spin" />
              ) : (
                <FileUp className="size-5" />
              )}
            </span>
            <div>
              <p className="text-sm font-semibold text-foreground">
                {phase.kind === "importing"
                  ? `Importing ${phase.count} file${phase.count === 1 ? "" : "s"}…`
                  : "Drop to add to Hayzen"}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                {phase.kind === "importing"
                  ? "Indexing pages so you can search, annotate and ask about them."
                  : `${course ? `Filed under ${course.code}. ` : ""}Opens in the Side View and attaches to your next message. PDF, Markdown, text, CSV and images up to ${Math.round(MAX_IMPORT_BYTES / 1024 / 1024)} MB.`}
              </p>
            </div>
          </div>
        </div>
      )}
      {errors.length > 0 && (
        <div
          role="alert"
          className="enter fixed bottom-4 right-4 z-[121] flex max-w-sm items-start gap-2 rounded-lg border border-destructive/30 bg-popover px-3 py-2.5 text-xs text-destructive-foreground shadow-lg/10"
        >
          <AlertCircle className="mt-0.5 size-3.5 shrink-0" />
          <div className="min-w-0 flex-1 space-y-0.5">
            <p className="font-medium">Some files weren't imported</p>
            {errors.map((err) => (
              <p key={err} className="break-words text-muted-foreground">
                {err}
              </p>
            ))}
          </div>
          <button
            type="button"
            aria-label="Dismiss"
            onClick={() => setErrors([])}
            className="cursor-pointer rounded-sm p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <X className="size-3.5" />
          </button>
        </div>
      )}
    </>
  );
}
