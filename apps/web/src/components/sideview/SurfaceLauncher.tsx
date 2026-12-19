import { getUniversity } from "@hayzen/core";
import {
  ArrowLeft,
  ChevronDown,
  FilePlus2,
  Globe,
  Layers,
  Library,
  NotebookPen,
  Plus,
} from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Button } from "~/components/ui/button";
import { Kbd } from "~/components/ui/kbd";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import { errorMessage } from "~/rpc/client";
import { useHayzen, useStudy } from "~/state/store";
import { MaterialRow } from "./MaterialRow";

function NotebookList() {
  const { materials, openMaterialTab, reloadMaterials } = useStudy();
  const { transport } = useHayzen();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const notebooks = materials.filter((m) => m.sourceKind === "notebook");

  async function create(title: string) {
    if (busy) return;
    if (!title) {
      setError("Give it a title.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const book = await transport.call("notebooks.create", { title, paper: "lined" });
      await reloadMaterials();
      openMaterialTab(book.id);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-3">
      <form
        className="mb-3 flex items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void create(String(new FormData(e.currentTarget).get("title") ?? "").trim());
        }}
      >
        <input
          name="title"
          required
          maxLength={300}
          placeholder="Notebook title"
          aria-label="Notebook title"
          className="h-8 min-w-0 flex-1 rounded-md border bg-background px-2 text-sm"
        />
        <Button type="submit" size="sm" variant="outline" disabled={busy}>
          <Plus /> New notebook
        </Button>
      </form>
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
      {notebooks.map((book) => (
        <MaterialRow key={book.id} material={book} />
      ))}
    </div>
  );
}

export function SurfaceLauncher({
  library,
  onDismiss,
}: {
  library: ReactNode;
  onDismiss: () => void;
}) {
  const { openBrowser, openFlashcardsTab, openMaterialTab, importFiles } = useStudy();
  const { settings, semester } = useHayzen();
  const universityId = settings?.universityId ?? semester?.universityId;
  const [page, setPage] = useState<"Course materials" | "Notebooks" | null>(null);
  const [error, setError] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);
  const region = useRef<HTMLDivElement>(null);
  const desktop = !!window.hayzen?.browser;
  const actions = [
    { label: "Browser", key: "B", icon: Globe, run: () => openBrowser(), disabled: !desktop },
    { label: "Open file", key: "F", icon: FilePlus2, run: () => fileInput.current?.click() },
    { label: "Course materials", key: "C", icon: Library, run: () => setPage("Course materials") },
    { label: "Notebooks", key: "N", icon: NotebookPen, run: () => setPage("Notebooks") },
    { label: "Flashcards", key: "S", icon: Layers, run: () => openFlashcardsTab() },
  ];

  useEffect(() => {
    region.current?.focus({ preventScroll: true });
  }, [page]);

  function handleKey(event: KeyboardEvent<HTMLDivElement>) {
    if (
      event.defaultPrevented ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey ||
      event.nativeEvent.isComposing ||
      !event.currentTarget.contains(event.target as Node)
    )
      return;
    if (event.key === "Escape") {
      event.preventDefault();
      if (page) setPage(null);
      else onDismiss();
      return;
    }
    if (page || event.repeat) return;
    const action = actions.find((a) => !a.disabled && a.key === event.key.toUpperCase());
    if (action) {
      event.preventDefault();
      action.run();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const rows = Array.from(
        event.currentTarget.querySelectorAll<HTMLButtonElement>("[data-surface]:enabled"),
      );
      const index = rows.indexOf(document.activeElement as HTMLButtonElement);
      const next = event.key === "ArrowDown" ? index + 1 : index <= 0 ? rows.length - 1 : index - 1;
      rows[next % rows.length]?.focus();
    }
  }

  return (
    <div
      role="region"
      aria-label={page ?? "Open a surface"}
      ref={region}
      tabIndex={-1}
      onKeyDown={handleKey}
      className="flex min-h-0 flex-1 flex-col outline-none"
    >
      {page ? (
        <>
          <div className="flex h-10 shrink-0 items-center gap-2 border-b px-3 text-sm font-medium">
            <Button
              variant="ghost-muted"
              size="icon-xs"
              aria-label="Back to surfaces"
              onClick={() => setPage(null)}
            >
              <ArrowLeft />
            </Button>
            {page}
          </div>
          {page === "Course materials" ? library : <NotebookList />}
        </>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-6 pb-10">
          <div className="mx-auto my-auto w-full max-w-xs py-6">
            <h3 className="mb-3 text-center text-sm font-medium">Open a surface</h3>
            <div className="flex flex-col gap-0.5">
              {actions.map(({ label, key, icon: Icon, run, disabled }) => (
                <div key={key} className="group relative">
                  <button
                    type="button"
                    data-surface={key}
                    aria-label={label}
                    aria-keyshortcuts={key}
                    disabled={disabled}
                    title={disabled ? "Available in Hayzen Desktop" : undefined}
                    onClick={run}
                    className="flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-md px-2.5 text-left text-sm transition-colors group-hover:bg-accent/60 focus-visible:bg-accent focus-visible:outline-none disabled:cursor-default disabled:opacity-50"
                  >
                    <Icon className="size-4 shrink-0" />
                    <span className="min-w-0 flex-1 truncate">{label}</span>
                    <Kbd>{key}</Kbd>
                  </button>
                  {key === "B" && desktop && (
                    <Menu>
                      <MenuTrigger
                        render={
                          <Button
                            size="icon-xs"
                            variant="ghost-muted"
                            aria-label="Browser destinations"
                            className="absolute top-1/2 right-9 -translate-y-1/2"
                          />
                        }
                      >
                        <ChevronDown />
                      </MenuTrigger>
                      <MenuPopup align="end" sideOffset={4}>
                        <MenuItem onClick={() => openBrowser()}>New browser tab</MenuItem>
                        <MenuItem onClick={() => openBrowser("https://www.youtube.com/")}>
                          YouTube
                        </MenuItem>
                        {universityId &&
                          semester?.origin === "real" &&
                          getUniversity(universityId).brightspaceOrigin && (
                            <MenuItem
                              onClick={() => {
                                const origin = getUniversity(universityId).brightspaceOrigin;
                                if (origin) openBrowser(origin, universityId);
                              }}
                            >
                              Brightspace
                            </MenuItem>
                          )}
                      </MenuPopup>
                    </Menu>
                  )}
                </div>
              ))}
            </div>
            <input
              ref={fileInput}
              type="file"
              multiple
              hidden
              onChange={async (e) => {
                const files = Array.from(e.target.files ?? []);
                e.target.value = "";
                if (!files.length) return;
                const { imported, errors } = await importFiles(files);
                if (imported[0]) openMaterialTab(imported[0].id);
                setError(errors.join(" "));
              }}
            />
            {error && (
              <p role="alert" className="mt-2 text-xs text-destructive">
                {error}
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
