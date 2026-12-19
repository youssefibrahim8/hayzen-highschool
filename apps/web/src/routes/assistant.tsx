import { SessionBar } from "~/components/chat/SessionBar";
import type {
  ChatContextItem,
  ChatMessage,
  StudyRecord,
  MaterialId,
  ProviderConfig,
  SourceId,
  ThreadId,
} from "@hayzen/contracts";
import { HayzenMark } from "~/components/HayzenMark";
import { Mascot } from "~/components/Mascot";
import {
  evaluateCourseGrades,
  getLocalParts,
  selectToday,
  universityLetterGrade,
} from "@hayzen/core";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import {
  ArrowRight,
  FileText,
  Inbox,
  Pencil,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  X,
} from "lucide-react";
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { InlineError } from "~/components/bits";
import { Button } from "~/components/ui/button";
import { Skeleton } from "~/components/ui/skeleton";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { ChatMarkdown, type ChatMarkdownRenderers } from "~/components/chat/ChatMarkdown";
import { SendButton, StopButton } from "~/components/chat/ComposerActions";
import {
  ComposerContextChips,
  ComposerDropHint,
  MessageContextChips,
  useComposerDrop,
} from "~/components/chat/ComposerContextChips";
import { ComposerSlashMenu } from "~/components/chat/ComposerSlashMenu";
import { DictateButton } from "~/components/chat/DictateButton";
import { ToolActivityRow } from "~/components/chat/AskActivity";
import { citationOrder } from "~/components/chat/markdown";
import { composerMainSurfaceClassName, ComposerSurface } from "~/components/chat/ComposerSurface";
import { MessageCopyButton } from "~/components/chat/MessageCopyButton";
import { AttachMenu } from "~/components/chat/AttachMenu";
import { ModelPicker } from "~/components/chat/ModelPicker";
import { modelFullName } from "~/components/chat/modelName";
import {
  canRecall,
  PROMPT_HISTORY_IDLE,
  promptHistory,
  stepPromptHistory,
  type PromptHistoryState,
} from "~/components/chat/promptHistory";
import { EFFORTS, PROVIDER_SHORT, useProviders } from "~/components/chat/providers";
import {
  expandSlashCommand,
  filterSlashCommands,
  parseSlashQuery,
  type SlashCommand,
} from "~/components/chat/slashCommands";
import { ScrollToEndButton, useTimelineFollow } from "~/components/chat/TimelineFollow";
import { ChangeCard } from "~/components/ChangeCard";
import { ProviderLogo } from "~/components/ProviderLogo";
import { cx, formatDay } from "~/lib/format";
import { recordAnswer } from "~/lib/starPrompt";
import { upcomingExams } from "~/lib/schedule";
import { toast } from "~/lib/toast";
import { askStreams, STOPPED } from "~/state/askStreams";
import {
  ASK_DRAFT_STORAGE_KEY,
  useHayzen,
  useNow,
  useSemester,
  useStudy,
  useUi,
} from "~/state/store";

// ═════════════════════════════════════════════════════════════════════════════
// Rendering: small, safe markdown subset + [S:id] citation badges + [M:id:pN] material pills
// ═════════════════════════════════════════════════════════════════════════════
/** `[M:<materialId>:p<page>]` → a pill that opens that exact page in the Side View. */
function MaterialCitation({
  materialId,
  page,
}: {
  readonly materialId: string;
  readonly page: number;
}) {
  const { materials, openMaterialTab, sideView } = useStudy();
  const material = materials.find((m) => m.id === materialId);
  const tab = sideView.open ? sideView.tabs.find((t) => t.id === sideView.activeTabId) : undefined;
  const active =
    tab?.kind === "material" && tab.materialId === materialId && tab.pageNumber === page;
  const name = material?.fileName ?? "Course material";
  return (
    <button
      type="button"
      onClick={() => openMaterialTab(materialId as MaterialId, page)}
      title={`${material?.title ?? name} — page ${page}`}
      aria-label={`Open ${name} at page ${page}`}
      className={cx(
        "mx-0.5 inline-flex h-[1.15rem] max-w-[15rem] cursor-pointer items-center gap-1 rounded-md border px-1.5 align-[0.08em] text-[0.7rem] font-medium leading-none transition-colors",
        active
          ? "border-primary/50 bg-primary/12 text-primary"
          : "border-border/80 bg-muted/50 text-foreground/80 hover:border-primary/40 hover:text-primary",
      )}
    >
      <FileText className="size-3 shrink-0" />
      <span className="truncate">{name}</span>
      <span className="shrink-0 tabular-nums text-muted-foreground">p.{page}</span>
    </button>
  );
}

function Citation({
  id,
  index,
  verified,
}: {
  readonly id: string;
  readonly index: number;
  readonly verified: boolean | null;
}) {
  const { openEvidence, evidenceId } = useUi();
  const semester = useSemester();
  const src = semester.sources.find((s) => s.id === id);
  if (verified === false) {
    return (
      <span
        title="This citation didn't match any source Hayzen looked at in this turn, so it was not verified."
        className="nums mx-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded bg-warn-soft px-1 align-[0.12em] text-[0.62rem] font-semibold text-warn line-through"
      >
        {index}
      </span>
    );
  }
  return (
    <button
      type="button"
      onClick={() => openEvidence(id as SourceId)}
      title={src?.title ?? "Open source"}
      aria-label={`Source ${index}${src ? `: ${src.title}` : ""}`}
      className={cx(
        "nums mx-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded px-1 align-[0.12em] text-[0.62rem] font-semibold transition-colors",
        evidenceId === id
          ? "bg-brand text-brand-fg"
          : "bg-brand-soft text-brand-ink hover:bg-brand hover:text-brand-fg",
      )}
    >
      {index}
    </button>
  );
}

function MessageBody({
  content,
  verifiedIds,
  streaming,
  lesson,
}: {
  readonly lesson?: ChatMarkdownRenderers["lesson"];
  readonly content: string;
  readonly verifiedIds: ReadonlyArray<string> | null;
  readonly streaming?: boolean;
}) {
  const order = useMemo(() => citationOrder(content), [content]);
  const renderers = useMemo<ChatMarkdownRenderers>(
    () => ({
      lesson,
      cite: (id) => (
        <Citation
          id={id}
          index={order.indexOf(id) + 1}
          verified={verifiedIds === null ? null : verifiedIds.includes(id)}
        />
      ),
      material: (materialId, page) => <MaterialCitation materialId={materialId} page={page} />,
      copyCode: (code) => <MessageCopyButton text={code} label="Copy code" />,
    }),
    [order, verifiedIds, lesson],
  );
  return <ChatMarkdown content={content} renderers={renderers} streaming={streaming ?? false} />;
}

// ═════════════════════════════════════════════════════════════════════════════
// Tool activity, sources, proposals
// ═════════════════════════════════════════════════════════════════════════════
function SourcesFooter({
  content,
  verifiedIds,
}: {
  readonly content: string;
  readonly verifiedIds: ReadonlyArray<string>;
}) {
  const semester = useSemester();
  const { openEvidence } = useUi();
  const ids = citationOrder(content).filter((id) => verifiedIds.includes(id));
  if (ids.length === 0) return null;
  return (
    <div className="mt-3 flex flex-wrap items-center gap-1.5">
      <span className="flex items-center gap-1 text-[0.68rem] text-fg-subtle">
        <ShieldCheck size={12} className="text-ok" /> Verified sources
      </span>
      {ids.map((id, i) => {
        const src = semester.sources.find((s) => s.id === id);
        return (
          <button
            key={id}
            type="button"
            onClick={() => openEvidence(id as SourceId)}
            className="inline-flex max-w-[16rem] items-center gap-1.5 rounded-md border border-line bg-surface px-1.5 py-0.5 text-[0.7rem] text-fg-muted transition-colors hover:border-brand/50 hover:text-brand-ink"
          >
            <span className="nums font-semibold text-brand-ink">{i + 1}</span>
            <span className="truncate">{src?.title ?? "Source"}</span>
          </button>
        );
      })}
    </div>
  );
}

function ProposalCards({
  items,
}: {
  readonly items: ReadonlyArray<{ readonly changeId: string; readonly summary?: string }>;
}) {
  const semester = useSemester();
  if (items.length === 0) return null;
  return (
    <div className="mt-3 space-y-2">
      {items.map((p) => {
        const change = semester.changes.find((c) => c.id === p.changeId);
        if (!change) {
          return (
            <Link
              key={p.changeId}
              to="/inbox"
              search={{ change: p.changeId }}
              className="flex items-center gap-2 rounded-md border border-brand/30 bg-brand-soft px-3 py-2 text-[0.78rem] font-medium text-brand-ink"
            >
              <Inbox size={13} /> Proposed change waiting in Inbox
              {p.summary && (
                <span className="truncate font-normal text-fg-muted">· {p.summary}</span>
              )}
            </Link>
          );
        }
        return <ChangeCard key={p.changeId} change={change} compact />;
      })}
    </div>
  );
}

function AssistantAvatar() {
  return <HayzenMark className="mt-0.5 h-[18px] w-5 text-foreground" />;
}

function AssistantMessage({
  m,
  providers,
  onRegenerate,
  lesson,
}: {
  readonly lesson: ChatMarkdownRenderers["lesson"];
  readonly m: ChatMessage;
  readonly providers: ReadonlyArray<ProviderConfig>;
  /** Only the latest answer can be regenerated. */
  readonly onRegenerate?: (() => void) | undefined;
}) {
  const tools = m.toolCalls.map((t) => ({
    id: t.id,
    name: t.name,
    summary: t.outputSummary ?? null,
  }));
  const providerLabel = m.providerId
    ? (PROVIDER_SHORT[m.providerId] ?? providers.find((p) => p.id === m.providerId)?.label)
    : null;
  return (
    <div className="flex gap-3">
      <AssistantAvatar />
      <div className="min-w-0 flex-1">
        <ToolActivityRow tools={tools} running={false} />
        <MessageBody lesson={lesson} content={m.content} verifiedIds={m.verifiedSourceIds} />
        <SourcesFooter content={m.content} verifiedIds={m.verifiedSourceIds} />
        {m.unverifiedClaims && (
          <p className="mt-2 text-xs text-warn">
            Some references couldn't be verified. Check the original material before relying on this
            answer.
          </p>
        )}
        <ProposalCards items={m.proposedChangeIds.map((changeId) => ({ changeId }))} />
        <div className="mt-1.5 flex items-center gap-2 text-xs text-muted-foreground">
          <MessageCopyButton text={m.content} label="Copy answer" />
          {onRegenerate && (
            <IconAction
              label="Regenerate answer"
              onClick={onRegenerate}
              icon={<RefreshCw className="size-3" />}
            />
          )}
          {(providerLabel || m.model) && (
            <span className="flex min-w-0 items-center gap-1.5 truncate">
              {m.providerId && <ProviderLogo id={m.providerId} className="size-3" />}
              {providerLabel}
              {m.model && m.model !== "default" ? ` · ${modelFullName(m.model)}` : ""}
            </span>
          )}
          {m.stopped && <span className="flex-none text-fg-subtle">· Stopped early</span>}
        </div>
      </div>
    </div>
  );
}

/** Small ghost icon button for message actions, matching the copy button. */
function IconAction({
  label,
  onClick,
  icon,
}: {
  readonly label: string;
  readonly onClick: () => void;
  readonly icon: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            size="icon-xs"
            variant="ghost-muted"
            aria-label={label}
            onClick={onClick}
          />
        }
      >
        {icon}
      </TooltipTrigger>
      <TooltipPopup>{label}</TooltipPopup>
    </Tooltip>
  );
}

function UserMessage({
  content,
  contextItems = [],
  onEdit,
}: {
  readonly content: string;
  readonly contextItems?: ReadonlyArray<ChatContextItem>;
  /** Only the latest question can be edited; sending replaces its answer. */
  readonly onEdit?: (() => void) | undefined;
}) {
  return (
    <div className="group flex flex-col items-end gap-1">
      <MessageContextChips items={contextItems} className="mb-0.5" />
      <div className="min-w-0 max-w-[80%] whitespace-pre-wrap break-words rounded-2xl bg-message p-3 text-[0.9375rem] leading-relaxed text-message-foreground">
        {content}
      </div>
      <div className="flex items-center opacity-0 transition-opacity duration-200 focus-within:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100">
        {onEdit && (
          <IconAction label="Edit message" onClick={onEdit} icon={<Pencil className="size-3" />} />
        )}
        <MessageCopyButton text={content} />
      </div>
    </div>
  );
}

// ═════════════════════════════════════════════════════════════════════════════
// Provider & model selection
// ═════════════════════════════════════════════════════════════════════════════
// ═════════════════════════════════════════════════════════════════════════════
// Empty state: a few asks built from the student's own week
// ═════════════════════════════════════════════════════════════════════════════
interface Starter {
  readonly title: string;
  readonly prompt: string;
}

function useStarters(): Starter[] {
  const semester = useSemester();
  const now = useNow();
  const { settings } = useHayzen();
  const tz = settings?.timezone ?? "America/Toronto";
  return useMemo(() => {
    const out: Starter[] = [];
    const today = selectToday(semester, now, tz);
    const localDate = getLocalParts(now, tz).date;
    const exam = upcomingExams(semester, localDate)[0];
    if (exam) {
      out.push({
        title: `Plan my study days for the ${exam.exam.courseCode} exam`,
        prompt: `Build me a day-by-day study plan for my ${exam.exam.courseCode} ${exam.exam.examType.toLowerCase()} exam on ${formatDay(exam.exam.date, { weekday: "long", month: "long", day: "numeric" })}, using my free time around classes.`,
      });
    }
    const first = today.urgentAssessments[0] ?? today.upcomingAssessments[0];
    if (first?.course) {
      out.push({
        title: `Fit ${first.assessment.title} into my week`,
        prompt: `How should I plan my time for ${first.assessment.title} in ${first.course.code}?`,
      });
    }
    const change = today.pendingChanges[0];
    if (change)
      out.push({
        title: `Why did ${change.entityTitle} change?`,
        prompt: `Why did "${change.entityTitle}" change, and where does it say so?`,
      });
    for (const course of semester.courses) {
      const items = semester.assessments.filter((a) => a.courseId === course.id);
      const res = evaluateCourseGrades(course, items);
      if (
        res.summary.complete &&
        res.summary.currentPercent !== null &&
        items.some((a) => a.score === null)
      ) {
        const letter = universityLetterGrade(
          Math.min(90, res.summary.currentPercent + 5),
          course.universityId,
        );
        out.push({
          title: `What do I need in ${course.code} for an ${letter}?`,
          prompt: `What do I need on the rest of ${course.code} to finish with an ${letter}?`,
        });
        break;
      }
    }
    if (semester.degreeAudit && semester.degreeAudit.requirements.length > 0) {
      out.push({
        title: "What's left for my degree?",
        prompt:
          "Using my degree audit, which requirements are still incomplete and which courses should I take next term?",
      });
    }
    if (semester.meetings.length > 0)
      out.push({
        title: "Find study blocks this week",
        prompt: "Find my free study blocks this week around my class timetable.",
      });
    if (semester.courses.length > 0)
      out.push({
        title: "What's due this week, heaviest first?",
        prompt: "What's due in the next seven days, heaviest first?",
      });
    return out.slice(0, 4);
  }, [semester, now, tz]);
}

export function EmptyStateView({
  termLabel,
  starters,
  onStarter,
  blocked,
}: {
  readonly termLabel: string;
  readonly starters: ReadonlyArray<Starter>;
  readonly onStarter: (prompt: string) => void;
  readonly blocked: ReactNode | null;
}) {
  return (
    <div className="enter flex min-h-full w-full flex-col px-5 py-4">
      <div className="mx-auto my-auto flex w-full max-w-[var(--chat-width)] flex-col">
        <HayzenMark className="mb-4 h-7 w-8 text-foreground" />
        <h2 className="text-[1.4rem] font-semibold tracking-tight folder:font-display folder:font-bold folder:tracking-normal folder:text-[2.15rem] folder:leading-tight">
          What should Hayzen do?
        </h2>
        <p className="mt-1 text-[0.8125rem] text-fg-muted">
          Answers cite your {termLabel || "semester"} data. Edits wait in your Inbox.
        </p>
        {blocked}
        {starters.length > 0 && !blocked && (
          <ul className="mt-5 divide-y divide-line border-y border-line folder:divide-y-[1.5px] folder:border-y-[1.5px]">
            {starters.map((s) => (
              <li key={s.title}>
                <button
                  type="button"
                  title={s.prompt}
                  onClick={() => onStarter(s.prompt)}
                  className="group flex w-full items-center gap-2 py-2.5 text-left text-[0.8125rem] text-fg-muted transition-colors hover:text-foreground folder:py-3 folder:text-sm"
                >
                  <span className="min-w-0 flex-1 truncate">{s.title}</span>
                  <ArrowRight
                    size={14}
                    className="flex-none opacity-0 transition-opacity group-hover:opacity-100 folder:opacity-40"
                  />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function EmptyState({
  onStarter,
  blocked,
}: {
  readonly onStarter: (prompt: string) => void;
  readonly blocked: ReactNode | null;
}) {
  const starters = useStarters();
  const semester = useSemester();
  return (
    <EmptyStateView
      termLabel={semester.termLabel}
      starters={starters}
      onStarter={onStarter}
      blocked={blocked}
    />
  );
}

const EMPTY_PROVIDERS: ReadonlyArray<ProviderConfig> = [];

const CompletedMessages = memo(function CompletedMessages({
  shown,
  canMutate,
  editingId,
  lastUserIndex,
  lastAssistantIndex,
  materials,
  fileUrl,
  providers,
  providerReady,
  onStartEdit,
  onRegenerate,
  onSend,
  onSaveProgress,
}: {
  readonly shown: ReadonlyArray<ChatMessage>;
  readonly canMutate: boolean;
  readonly editingId: string | null;
  readonly lastUserIndex: number;
  readonly lastAssistantIndex: number;
  readonly materials: ReadonlyArray<import("@hayzen/contracts").CourseMaterial>;
  readonly fileUrl: (sha256: string) => string | null;
  readonly providers: ReadonlyArray<ProviderConfig>;
  readonly providerReady: boolean | null;
  readonly onStartEdit: (m: ChatMessage) => void;
  readonly onRegenerate: (index: number) => void;
  readonly onSend: (prompt: string) => void;
  readonly onSaveProgress: (input: StudyRecord) => Promise<void>;
}) {
  const pdfUrlByMatId = useMemo(() => {
    const map = new Map<string, string>();
    for (const mat of materials) {
      if (mat.sha256 && /\.pdf$/i.test(mat.fileName)) {
        const url = fileUrl(mat.sha256);
        if (url) map.set(mat.id, url);
      }
    }
    return map;
  }, [materials, fileUrl]);

  const lookupUrl = useCallback((id: string) => pdfUrlByMatId.get(id) ?? null, [pdfUrlByMatId]);

  return (
    <>
      {shown.map((m, i) => (
        <li key={m.id}>
          {m.role === "user" ? (
            <UserMessage
              content={m.content}
              contextItems={m.contextItems}
              onEdit={
                canMutate && i === lastUserIndex && editingId !== m.id
                  ? () => onStartEdit(m)
                  : undefined
              }
            />
          ) : (
            <AssistantMessage
              m={m}
              lesson={
                m.study
                  ? {
                      message: m,
                      ask: onSend,
                      url: lookupUrl,
                      save: onSaveProgress,
                    }
                  : undefined
              }
              providers={providers}
              onRegenerate={
                canMutate && i === lastAssistantIndex && i === shown.length - 1 && providerReady
                  ? () => onRegenerate(i)
                  : undefined
              }
            />
          )}
        </li>
      ))}
    </>
  );
});

function ThreadSkeleton({ visible }: { readonly visible: boolean }) {
  if (!visible) return <div className="h-full" aria-busy="true" />;
  return (
    <div
      role="status"
      aria-label="Loading conversation"
      aria-busy="true"
      className="enter mx-auto w-full max-w-(--chat-content-max-width) space-y-6 px-(--workspace-gutter-start) pb-6 pt-6"
    >
      <div className="flex justify-end">
        <Skeleton shape="card" className="h-11 w-56 rounded-2xl" />
      </div>
      <div className="flex gap-3">
        <Skeleton shape="block" className="mt-0.5 size-5 flex-none rounded-[5px]" />
        <div className="min-w-0 flex-1 space-y-2.5 pt-0.5">
          <Skeleton className="h-3.5 w-3/4" />
          <Skeleton className="h-3.5 w-full" />
          <Skeleton className="h-3.5 w-2/3" />
        </div>
      </div>
      <div className="flex justify-end">
        <Skeleton shape="card" className="h-10 w-44 rounded-2xl" />
      </div>
      <div className="flex gap-3">
        <Skeleton shape="block" className="mt-0.5 size-5 flex-none rounded-[5px]" />
        <div className="min-w-0 flex-1 space-y-2.5 pt-0.5">
          <Skeleton className="h-3.5 w-5/6" />
          <Skeleton className="h-3.5 w-1/2" />
        </div>
      </div>
    </div>
  );
}

// ═════════════════════════════════════════════════════════════════════════════
// Page
// ═════════════════════════════════════════════════════════════════════════════
interface SendOptions {
  /** Regenerate / edit / retry: this user message and everything after it are replaced. */
  readonly replace?: ChatMessage | undefined;
  readonly contextItems?: ReadonlyArray<ChatContextItem> | undefined;
}

/** Wait briefly before painting a skeleton so fast local SQLite reads never flicker. */
const THREAD_SKELETON_DELAY_MS = 120;

function readSavedDraft(): string {
  try {
    return sessionStorage.getItem(ASK_DRAFT_STORAGE_KEY) ?? "";
  } catch {
    return "";
  }
}

function saveDraft(text: string): void {
  try {
    if (text.trim()) sessionStorage.setItem(ASK_DRAFT_STORAGE_KEY, text);
    else sessionStorage.removeItem(ASK_DRAFT_STORAGE_KEY);
  } catch {
    // Storage can be unavailable (private mode); the draft then lives only while the page is open.
  }
}

export default function AssistantPage() {
  const { transport, mode, reloadThreads } = useHayzen();
  const { newChatNonce, requestNewChat } = useUi();
  const {
    composerContext,
    clearContextItems,
    composerFocusNonce,
    materials,
    fileUrl,
    openMaterialTab,
  } = useStudy();
  const drop = useComposerDrop();
  const search = useSearch({ from: "/ask" });
  const navigate = useNavigate({ from: "/ask" });
  const routeId = (search.thread ?? null) as ThreadId | null;
  const providerState = useProviders();

  const streams = askStreams(transport);
  // A New chat click increments the nonce before navigation clears the previous ID.
  // Keep the old conversation selected until that URL change actually lands.
  const blankNonce = routeId ? null : newChatNonce;
  const conversation = useMemo(
    () => streams.open(routeId, blankNonce ?? 0, !!search.q),
    [streams, routeId, blankNonce, search.q],
  );
  const { threadId, messages, turn, loadingThread, loadError } = useSyncExternalStore(
    conversation.subscribe,
    conversation.snapshot,
  );
  const saveProgress = useCallback(
    async (input: StudyRecord) => {
      conversation.updateMessage(await transport.call("study.record", input));
    },
    [conversation, transport],
  );
  const [showSkeleton, setShowSkeleton] = useState(false);
  const [draft, setDraft] = useState(search.send ? "" : (search.q ?? readSavedDraft()));
  /** Set while the composer holds an edit of the latest question. */
  const [editing, setEditing] = useState<ChatMessage | null>(null);
  // An unsent question survives a trip to Calendar and a reload (an edit of an old one doesn't).
  useEffect(() => {
    if (!editing) saveDraft(draft);
  }, [draft, editing]);
  const [history, setHistory] = useState<PromptHistoryState>(PROMPT_HISTORY_IDLE);
  const [slashDismissed, setSlashDismissed] = useState(false);
  const [slashIndex, setSlashIndex] = useState(0);
  const scroller = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const uploadRef = useRef<(() => void) | null>(null);
  const autoSent = useRef(false);

  const waitingForModels =
    providerState.selected?.id === "chatgpt_oauth" && !providerState.chatGpt.catalog;
  const providerReady =
    providerState.providers === null || waitingForModels ? null : !!providerState.model;
  const running = turn?.running ?? false;

  const { showPill, scrollToEnd } = useTimelineFollow(
    scroller,
    `${threadId}:${messages.length}:${turn?.text.length}:${turn?.tools.length}:${turn?.proposed.length}:${turn?.error}`,
  );

  /** Focus the composer without stealing focus from sidebar rename/filter or open modals (t3code pattern, MIT). */
  const focusComposerIfSafe = useCallback(() => {
    const active = document.activeElement;
    if (active?.closest("[data-side-view]")) return;
    if (active?.matches("[data-sidebar-row] input, [data-sidebar-filter]")) return;
    if (
      document.querySelector(
        '[role="dialog"], [role="menu"], [role="listbox"]:not(#composer-slash-menu)',
      )
    )
      return;
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    streams.select(conversation, newChatNonce);
    // An active conversation already owns the exact pre-turn history. A fresh
    // query would return the in-flight prompt and render it a second time.
    void conversation.load();
    setEditing(null);
    setHistory(PROMPT_HISTORY_IDLE);
    const snap = conversation.snapshot();
    if (snap.messages.length > 0 || snap.turn) scrollToEnd();
    else if (scroller.current) scroller.current.scrollTop = 0;
    // Only select on a change of view, never on a nonce change in the old URL.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversation, streams, scrollToEnd]);

  // Only the mounted view may navigate or open a figure. No background stream
  // is allowed to pull a student out of a different course or chat.
  useEffect(() => {
    if (threadId && !routeId && !search.q)
      void navigate({ search: { thread: threadId }, replace: true });
  }, [navigate, routeId, threadId, search.q]);

  useEffect(() => {
    conversation.onReply = (message) => {
      const figure = message.study?.blocks.find((b) => b.type === "figure");
      if (figure?.type === "figure") openMaterialTab(figure.materialId, figure.page);
    };
    return () => {
      conversation.onReply = undefined;
    };
  }, [conversation, openMaterialTab]);

  useEffect(() => {
    if (!loadingThread) {
      setShowSkeleton(false);
      return;
    }
    const timer = window.setTimeout(() => setShowSkeleton(true), THREAD_SKELETON_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [loadingThread]);

  // Focus the composer whenever the student switches threads or opens a fresh chat.
  useEffect(() => {
    const frame = window.requestAnimationFrame(focusComposerIfSafe);
    return () => window.cancelAnimationFrame(frame);
  }, [threadId, focusComposerIfSafe]);

  const stop = useCallback(() => {
    conversation.stop();
    inputRef.current?.focus();
  }, [conversation]);

  // A new chat changes the view, never the lifetime of another reply.
  const firstNonce = useRef(newChatNonce);
  useEffect(() => {
    if (newChatNonce === firstNonce.current) return;
    firstNonce.current = newChatNonce;
    setDraft("");
    setEditing(null);
    inputRef.current?.focus();
  }, [newChatNonce]);

  const send = useCallback(
    (prompt: string, opts: SendOptions = {}) => {
      const text = prompt.trim();
      if (text && providerReady === false) {
        toast({
          message: "Choose an AI provider first.",
          action: { label: "Set up AI", run: () => void navigate({ to: "/settings", hash: "ai" }) },
        });
        return;
      }
      if (!text || !providerReady) return;
      const selected = providerState.selected;
      const overrideModel = providerState.model;
      const effort =
        selected && EFFORTS[selected.id] ? providerState.prefs.efforts[selected.id] : undefined;
      const contextItems = [...(opts.contextItems ?? composerContext)];
      const sent = conversation.send(
        {
          prompt: text,
          ...(selected ? { providerId: selected.id } : {}),
          ...(overrideModel ? { model: overrideModel } : {}),
          ...(effort ? { effort } : {}),
          ...(contextItems.length > 0 ? { contextItems } : {}),
          ...(opts.replace && threadId ? { replaceFromMessageId: opts.replace.id } : {}),
        },
        reloadThreads,
        recordAnswer,
      );
      if (!sent) return;
      if (!opts.contextItems) clearContextItems();
      setDraft("");
      setEditing(null);
      setHistory(PROMPT_HISTORY_IDLE);
      scrollToEnd();
    },
    [
      conversation,
      providerReady,
      threadId,
      providerState.selected,
      providerState.model,
      providerState.prefs,
      navigate,
      reloadThreads,
      composerContext,
      clearContextItems,
      scrollToEnd,
    ],
  );

  // "Attach page to AI" (Side View) and other attach actions ask the composer to take focus.
  const firstFocusNonce = useRef(composerFocusNonce);
  useEffect(() => {
    if (composerFocusNonce === firstFocusNonce.current) return;
    requestAnimationFrame(() => inputRef.current?.focus());
  }, [composerFocusNonce]);

  // "Ask Hayzen: …" from the command palette.
  useEffect(() => {
    if (!search.q) return;
    if (!search.send) {
      setDraft(search.q);
      inputRef.current?.focus();
      return;
    }
    if (autoSent.current || providerReady === null || loadingThread) return;
    autoSent.current = true;
    const q = search.q;
    void navigate({ search: threadId ? { thread: threadId } : {}, replace: true });
    if (providerReady && !running) send(q);
    else setDraft(q);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search.q, search.send, providerReady, loadingThread, running]);
  useEffect(() => {
    if (!search.send) autoSent.current = false;
  }, [search.send]);

  // Esc stops an answer when streaming, or returns focus to the composer when idle on the page.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || e.isComposing) return;
      if (document.querySelector('[role="dialog"], [role="menu"], [role="listbox"]')) return;
      if (running) {
        e.preventDefault();
        stop();
        return;
      }
      const active = document.activeElement;
      if (active?.matches("input, textarea, select, [contenteditable='true']")) return;
      if (active !== inputRef.current) {
        e.preventDefault();
        inputRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [running, stop]);

  // The latest question that never got an answer (provider error, or stopped before any text).
  const last = messages.at(-1);
  const unanswered = !running && last?.role === "user" ? last : null;
  // While a failed turn is on screen it already shows that question, so the timeline doesn't repeat it.
  const turnShowsUnanswered =
    turn !== null && unanswered !== null && unanswered.content.trim() === turn.prompt;
  const shown = turnShowsUnanswered ? messages.slice(0, -1) : messages;
  const shownRef = useRef(shown);
  shownRef.current = shown;
  const lastUserIndex = shown.findLastIndex((m) => m.role === "user");
  const lastAssistantIndex = shown.findLastIndex((m) => m.role === "assistant");

  const startEdit = useCallback((m: ChatMessage) => {
    setEditing(m);
    setDraft(m.content);
    setHistory(PROMPT_HISTORY_IDLE);
    requestAnimationFrame(() => {
      const el = inputRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    });
  }, []);
  const cancelEdit = () => {
    setEditing(null);
    setDraft("");
    inputRef.current?.focus();
  };
  const regenerate = useCallback(
    (answerIndex: number) => {
      const question = shownRef.current[answerIndex - 1];
      if (question?.role !== "user") return;
      send(question.content, { replace: question, contextItems: question.contextItems });
    },
    [send],
  );
  const retry = (prompt: string, contextItems: ReadonlyArray<ChatContextItem>) => {
    send(prompt, { replace: unanswered ?? undefined, contextItems });
  };

  const recallable = useMemo(
    () => promptHistory(messages.filter((m) => m.role === "user").map((m) => m.content)),
    [messages],
  );
  const slashQuery = !editing && !running ? parseSlashQuery(draft) : null;
  const slashItems = useMemo(
    () => (slashQuery !== null && !slashDismissed ? filterSlashCommands(slashQuery) : []),
    [slashQuery, slashDismissed],
  );
  const slashOpen = slashItems.length > 0;
  useEffect(() => {
    setSlashIndex(0);
  }, [slashQuery]);

  const applySlashCommand = useCallback(
    (cmd: SlashCommand, mode: "enter" | "tab") => {
      setSlashDismissed(false);
      if (cmd.mode === "action") {
        setDraft("");
        requestNewChat();
        void navigate({ search: {} });
        return;
      }
      if (mode === "enter" && cmd.mode === "send" && providerReady) {
        send(cmd.prompt);
        return;
      }
      setDraft(cmd.prompt);
      setHistory(PROMPT_HISTORY_IDLE);
      window.requestAnimationFrame(() => {
        const el = inputRef.current;
        if (!el) return;
        el.focus();
        el.setSelectionRange(el.value.length, el.value.length);
      });
    },
    [navigate, providerReady, requestNewChat, send],
  );

  const empty = !loadingThread && loadError === null && messages.length === 0 && !turn;

  const blocked: ReactNode | null =
    providerReady === null ? (
      <p className="mt-4 text-sm text-fg-muted">
        {waitingForModels ? "Loading ChatGPT models…" : "Loading AI connections…"}
      </p>
    ) : !providerReady ? (
      <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-[10px] border border-dashed border-line-strong px-4 py-3 text-[0.8125rem] text-fg-muted">
        {mode === "offline" ? (
          <span>
            Chatting needs the Hayzen desktop app. This window is an offline preview — explore the
            views from the sidebar.
          </span>
        ) : providerState.selected?.id === "chatgpt_oauth" ? (
          <>
            <span>
              {providerState.chatGpt.catalog?.error ?? "No ChatGPT models available."} You can
              choose another provider.
            </span>
            <Button size="xs" variant="outline" onClick={providerState.chatGpt.retry}>
              Retry
            </Button>
          </>
        ) : providerState.error || providerState.unavailable ? (
          <>
            <span>
              {providerState.error ??
                "Couldn't check your selected connection. You can choose another provider."}
            </span>
            <Button size="xs" variant="outline" onClick={() => void providerState.refresh()}>
              Retry
            </Button>
          </>
        ) : (
          <>
            <span>
              Connect an AI provider to start — ChatGPT, Claude Code, Antigravity, Codex, Ollama or
              any API key.
            </span>
            <Link to="/settings" hash="ai" className="btn btn-primary btn-sm">
              Set up AI
            </Link>
          </>
        )}
      </div>
    ) : null;

  const retryActions = (prompt: string, contextItems: ReadonlyArray<ChatContextItem>) => (
    <div className="mt-2 flex gap-2">
      <Button
        size="xs"
        variant="outline"
        disabled={!providerReady}
        onClick={() => retry(prompt, contextItems)}
      >
        <RotateCcw /> Try again
      </Button>
      {unanswered && (
        <Button size="xs" variant="ghost" onClick={() => startEdit(unanswered)}>
          <Pencil /> Edit message
        </Button>
      )}
    </div>
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="relative flex min-h-0 flex-1 flex-col">
        {!loadingThread && (
          <SessionBar
            save={saveProgress}
            messages={messages}
            send={send}
            disabled={!!turn?.running || !providerReady}
          />
        )}
        <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto">
          {loadingThread ? (
            <ThreadSkeleton visible={showSkeleton} />
          ) : loadError && messages.length === 0 && !turn ? (
            <div className="mx-auto flex w-full max-w-(--chat-content-max-width) flex-col items-start gap-2.5 px-(--workspace-gutter-start) pt-8">
              <InlineError message={loadError} />
              <Button size="xs" variant="outline" onClick={() => void conversation.load()}>
                <RotateCcw /> Try again
              </Button>
            </div>
          ) : empty ? (
            <EmptyState onStarter={send} blocked={blocked} />
          ) : (
            <ol className="mx-auto w-full max-w-(--chat-content-max-width) space-y-6 px-(--workspace-gutter-start) pb-6 pt-6">
              <CompletedMessages
                shown={shown}
                canMutate={!running && !turn}
                editingId={editing?.id ?? null}
                lastUserIndex={lastUserIndex}
                lastAssistantIndex={lastAssistantIndex}
                materials={materials}
                fileUrl={fileUrl}
                providers={providerState.providers ?? EMPTY_PROVIDERS}
                providerReady={providerReady}
                onStartEdit={startEdit}
                onRegenerate={regenerate}
                onSend={send}
                onSaveProgress={saveProgress}
              />
              {!turn && unanswered && (
                <li className="flex gap-3">
                  <AssistantAvatar />
                  <div className="min-w-0 flex-1 text-[0.8125rem] text-fg-muted">
                    <p>This question didn't get an answer.</p>
                    {retryActions(unanswered.content, unanswered.contextItems)}
                  </div>
                </li>
              )}
              {turn && (
                <>
                  <li>
                    <UserMessage content={turn.prompt} contextItems={turn.contextItems} />
                  </li>
                  <li className="flex gap-3">
                    {turn.running && !turn.stopping && !turn.text && turn.tools.length === 0 ? (
                      <Mascot pose="thinking" className="-mx-2.5 -my-2 size-10 flex-none" />
                    ) : (
                      <AssistantAvatar />
                    )}
                    <div className="min-w-0 flex-1">
                      <ToolActivityRow
                        tools={turn.tools}
                        running={turn.running}
                        startedAt={turn.startedAt}
                        hasText={!!turn.text}
                        stopping={turn.stopping}
                        error={turn.error}
                      />
                      {turn.text && (
                        <div aria-live="polite" aria-busy={turn.running}>
                          <MessageBody
                            content={turn.text}
                            verifiedIds={null}
                            streaming={turn.running}
                          />
                        </div>
                      )}
                      {turn.text && turn.running && !turn.stopping && (
                        <p className="mt-2 text-[0.68rem] text-fg-subtle">
                          Citations are verified when the answer finishes.
                        </p>
                      )}
                      <ProposalCards items={turn.proposed} />
                      {turn.error === STOPPED ? (
                        <p className="text-[0.8125rem] text-fg-subtle">Stopped.</p>
                      ) : (
                        <InlineError message={turn.error} />
                      )}
                      {turn.error && !turn.running && retryActions(turn.prompt, turn.contextItems)}
                    </div>
                  </li>
                </>
              )}
              {loadError && (
                <li>
                  <InlineError message={loadError} />
                </li>
              )}
            </ol>
          )}
        </div>
        {showPill && !empty && !loadingThread && (
          <ScrollToEndButton onClick={() => scrollToEnd(true)} />
        )}
      </div>

      <div className="flex-none px-(--workspace-gutter-start) pb-3 sm:pb-4">
        <ComposerSurface.Shell {...drop.handlers}>
          {slashOpen && (
            <ComposerSlashMenu
              items={slashItems}
              activeIndex={slashIndex}
              onHover={setSlashIndex}
              onSelect={applySlashCommand}
            />
          )}
          {drop.over && <ComposerDropHint full={drop.full} />}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!editing) {
                const expanded = expandSlashCommand(draft);
                if (expanded?.kind === "action") {
                  setDraft("");
                  setSlashDismissed(false);
                  requestNewChat();
                  void navigate({ search: {} });
                  return;
                }
                if (expanded?.kind === "prompt") {
                  send(expanded.prompt);
                  return;
                }
              }
              send(
                draft,
                editing
                  ? {
                      replace: editing,
                      ...(composerContext.length > 0 ? {} : { contextItems: editing.contextItems }),
                    }
                  : {},
              );
            }}
          >
            <ComposerSurface.Host>
              <div
                data-chat-composer-main-surface="true"
                className={composerMainSurfaceClassName()}
              >
                <div className="rounded-2xl">
                  {editing && (
                    <div className="flex items-center gap-2 px-3 pt-2.5 text-xs text-muted-foreground sm:px-4">
                      <Pencil className="size-3 flex-none" aria-hidden="true" />
                      <span className="min-w-0 flex-1 truncate">
                        Editing your last message — sending replaces its answer.
                      </span>
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost-muted"
                        aria-label="Cancel editing (Esc)"
                        title="Cancel editing (Esc)"
                        onClick={cancelEdit}
                      >
                        <X className="size-3" />
                      </Button>
                    </div>
                  )}
                  <ComposerContextChips className="-mb-1 px-3 pt-3 sm:px-4" />
                  <div className="px-3 pt-3 sm:px-4">
                    <textarea
                      ref={inputRef}
                      rows={1}
                      value={draft}
                      maxLength={16000}
                      aria-expanded={slashOpen || undefined}
                      aria-controls={slashOpen ? "composer-slash-menu" : undefined}
                      aria-activedescendant={
                        slashOpen && slashItems[slashIndex]
                          ? `composer-slash-${slashItems[slashIndex].command}`
                          : undefined
                      }
                      onChange={(e) => {
                        setDraft(e.target.value);
                        setSlashDismissed(false);
                        if (history.index !== null && recallable[history.index] !== e.target.value)
                          setHistory(PROMPT_HISTORY_IDLE);
                      }}
                      onKeyDown={(e) => {
                        if (e.nativeEvent.isComposing) return;
                        if (slashOpen) {
                          if (e.key === "ArrowDown") {
                            e.preventDefault();
                            setSlashIndex((i) => (i + 1) % slashItems.length);
                            return;
                          }
                          if (e.key === "ArrowUp") {
                            e.preventDefault();
                            setSlashIndex((i) => (i - 1 + slashItems.length) % slashItems.length);
                            return;
                          }
                          if (e.key === "Tab") {
                            e.preventDefault();
                            const item = slashItems[slashIndex];
                            if (item) applySlashCommand(item, "tab");
                            return;
                          }
                          if (e.key === "Enter" && !e.shiftKey) {
                            e.preventDefault();
                            const item = slashItems[slashIndex];
                            if (item) applySlashCommand(item, "enter");
                            return;
                          }
                          if (e.key === "Escape") {
                            e.preventDefault();
                            setSlashDismissed(true);
                            return;
                          }
                        }
                        if (e.key === "Enter" && !e.shiftKey) {
                          e.preventDefault();
                          e.currentTarget.form?.requestSubmit();
                          return;
                        }
                        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "u" && !running) {
                          e.preventDefault();
                          uploadRef.current?.();
                          return;
                        }
                        if (e.key === "Escape" && editing && !running) {
                          e.preventDefault();
                          cancelEdit();
                          return;
                        }
                        // ↑ / ↓ walk through this chat's earlier questions, like a terminal.
                        if (
                          (e.key === "ArrowUp" || e.key === "ArrowDown") &&
                          !e.shiftKey &&
                          !e.altKey &&
                          !e.metaKey &&
                          !e.ctrlKey &&
                          !editing
                        ) {
                          const el = e.currentTarget;
                          const older = e.key === "ArrowUp";
                          // On the first line going up, or the last line going down, like a terminal.
                          const atEdge = older
                            ? !el.value.slice(0, el.selectionStart).includes("\n")
                            : !el.value.slice(el.selectionEnd).includes("\n");
                          if (!atEdge || !canRecall(recallable, history, draft)) return;
                          const step = stepPromptHistory(
                            recallable,
                            history,
                            draft,
                            older ? "older" : "newer",
                          );
                          if (!step) return;
                          e.preventDefault();
                          setHistory(step.state);
                          setDraft(step.draft);
                          requestAnimationFrame(() => {
                            const len = inputRef.current?.value.length ?? 0;
                            inputRef.current?.setSelectionRange(older ? 0 : len, older ? 0 : len);
                          });
                        }
                      }}
                      placeholder={
                        providerReady === false
                          ? "Choose an AI provider to start…"
                          : composerContext.length > 0
                            ? "Ask about what you attached…"
                            : "Ask anything. + to attach, / for commands"
                      }
                      aria-label={editing ? "Edit your message" : "Message Hayzen"}
                      className="block max-h-52 min-h-[calc(2lh)] w-full resize-none bg-transparent text-(length:--font-size-prompt,var(--text-sm)) leading-relaxed text-foreground outline-none [field-sizing:content] placeholder:text-muted-foreground"
                    />
                  </div>
                  <div
                    data-chat-composer-footer="true"
                    className="flex min-w-0 flex-nowrap items-center gap-2 px-2 pb-2"
                  >
                    <div className="flex min-w-0 flex-1 items-center">
                      <AttachMenu disabled={running} uploadRef={uploadRef} />
                    </div>
                    <div className="flex min-w-0 items-center gap-1.5">
                      <ModelPicker
                        state={providerState}
                        disabled={running || providerState.offline}
                      />
                      <DictateButton
                        disabled={running || providerReady === false || providerState.offline}
                        disabledReason={
                          providerReady === false ? "Choose an AI provider first" : undefined
                        }
                        onTranscript={(spoken) => {
                          setDraft((prev) =>
                            prev.trim() ? `${prev.trimEnd()} ${spoken}` : spoken,
                          );
                          inputRef.current?.focus();
                        }}
                      />
                      {running ? (
                        <StopButton onStop={stop} stopping={turn?.stopping ?? false} />
                      ) : (
                        <SendButton
                          disabled={!draft.trim() || !providerReady || loadingThread}
                          label={
                            providerReady === false
                              ? "Choose an AI provider first"
                              : editing
                                ? "Send edited message"
                                : "Send"
                          }
                        />
                      )}
                    </div>
                  </div>
                </div>
              </div>
            </ComposerSurface.Host>
          </form>
        </ComposerSurface.Shell>
        <p className="mx-auto mt-2 hidden max-w-(--chat-content-max-width) items-center justify-center gap-1 text-center text-xs text-muted-foreground sm:flex">
          <ShieldCheck className="size-3" aria-hidden="true" /> Hayzen reads your data with
          read-only tools. Any change waits for your approval.
        </p>
      </div>
    </div>
  );
}
