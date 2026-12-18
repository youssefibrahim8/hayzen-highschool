import type { MaterialId } from "@hayzen/contracts";
import { BookOpen, CalendarClock, FileText, GraduationCap, Plus, Upload } from "lucide-react";
import { useMemo, useRef, type MutableRefObject } from "react";

import { MOD_KEY } from "~/components/bits";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuShortcut,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "~/components/ui/menu";
import { attachMenuModel, type AttachOption } from "~/lib/attachMenu";
import { dueLabel } from "~/lib/format";
import { materialContextItem } from "~/lib/studyContext";
import { toast } from "~/lib/toast";
import { useHayzen, useNow, useStudy } from "~/state/store";
import { ComposerControl } from "./ComposerControl";

const ACCEPT = ".pdf,.md,.markdown,.txt,.csv,.json,.tex,.png,.jpg,.jpeg,.gif,.webp,.docx,.pptx";

function OptionRow({
  option,
  onPick,
}: {
  readonly option: AttachOption;
  readonly onPick: (o: AttachOption) => void;
}) {
  return (
    <MenuItem onClick={() => onPick(option)} className="min-w-0 items-start py-1.5">
      <span className="flex min-w-0 flex-col">
        <span className="flex min-w-0 items-baseline gap-1.5">
          {option.code && (
            <span className="flex-none font-mono text-xs text-muted-foreground">{option.code}</span>
          )}
          <span className="min-w-0 truncate">{option.title}</span>
        </span>
        {option.hint && <span className="text-xs text-muted-foreground">{option.hint}</span>}
      </span>
    </MenuItem>
  );
}

/**
 * The composer's + menu: what's relevant right now first, then lectures, deadlines and courses to
 * pick from, then a file from the computer. Everything lands as a chip above the message.
 */
export function AttachMenu({
  disabled,
  uploadRef,
}: {
  readonly disabled: boolean;
  readonly uploadRef: MutableRefObject<(() => void) | null>;
}) {
  const { semester, settings } = useHayzen();
  const { materials, importFiles, addContextItem, sideView } = useStudy();
  const now = useNow();
  const tz = settings?.timezone ?? "America/Toronto";
  const input = useRef<HTMLInputElement>(null);
  uploadRef.current = () => input.current?.click();

  const activeTab = sideView.open
    ? sideView.tabs.find((t) => t.id === sideView.activeTabId)
    : undefined;
  const openMaterialId: MaterialId | null =
    activeTab?.kind === "material" ? (activeTab.materialId ?? null) : null;
  const model = useMemo(
    () =>
      semester
        ? attachMenuModel({
            semester,
            materials,
            openMaterialId,
            now,
            tz,
            dueLabel: (due) => dueLabel(due, now, tz),
          })
        : null,
    [semester, materials, openMaterialId, now, tz],
  );

  const pick = (o: AttachOption) => {
    if (!addContextItem(o.item))
      toast({ message: "That's already attached, or the message is full.", tone: "error" });
  };

  const upload = async (files: File[]) => {
    const res = await importFiles(files);
    for (const m of res.imported)
      addContextItem(
        materialContextItem(
          m,
          semester?.courses.find((c) => c.id === m.courseId),
        ),
      );
    for (const err of res.errors) toast({ message: err, tone: "error" });
  };

  return (
    <>
      <input
        ref={input}
        type="file"
        multiple
        accept={ACCEPT}
        className="hidden"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = "";
          if (files.length > 0) void upload(files);
        }}
      />
      <Menu>
        <MenuTrigger
          disabled={disabled}
          render={
            <ComposerControl
              size="sm"
              aria-label="Attach lectures, deadlines or files"
              className="size-8 rounded-full px-0"
            />
          }
        >
          <Plus className="size-4.5" />
        </MenuTrigger>
        <MenuPopup side="top" align="start" sideOffset={8} className="w-72">
          {model && model.suggested.length > 0 && (
            <>
              <MenuGroup>
                <MenuGroupLabel>Suggested</MenuGroupLabel>
                {model.suggested.map((o) => (
                  <OptionRow key={o.key} option={o} onPick={pick} />
                ))}
              </MenuGroup>
              <MenuSeparator />
            </>
          )}
          {model && model.files.length > 0 && (
            <MenuSub>
              <MenuSubTrigger>
                <FileText /> Lectures and notes
              </MenuSubTrigger>
              <MenuSubPopup className="w-80">
                {model.files.map((o) => (
                  <OptionRow key={o.key} option={o} onPick={pick} />
                ))}
              </MenuSubPopup>
            </MenuSub>
          )}
          {model && model.deadlines.length > 0 && (
            <MenuSub>
              <MenuSubTrigger>
                <CalendarClock /> Deadlines and exams
              </MenuSubTrigger>
              <MenuSubPopup className="w-80">
                {model.deadlines.map((o) => (
                  <OptionRow key={o.key} option={o} onPick={pick} />
                ))}
              </MenuSubPopup>
            </MenuSub>
          )}
          {model && model.courses.length > 0 && (
            <MenuSub>
              <MenuSubTrigger>
                <GraduationCap /> Courses
              </MenuSubTrigger>
              <MenuSubPopup className="w-80">
                {model.courses.map((o) => (
                  <OptionRow key={o.key} option={o} onPick={pick} />
                ))}
              </MenuSubPopup>
            </MenuSub>
          )}
          <MenuSeparator />
          <MenuItem onClick={() => input.current?.click()}>
            <Upload /> Upload from computer
            <MenuShortcut>{MOD_KEY === "⌘" ? "⌘U" : "Ctrl+U"}</MenuShortcut>
          </MenuItem>
          <p className="flex items-center gap-1.5 px-2 pt-1.5 pb-1 text-xs text-muted-foreground">
            <BookOpen className="size-3.5 flex-none" /> Or drag a file or an open document into the
            chat
          </p>
        </MenuPopup>
      </Menu>
    </>
  );
}
