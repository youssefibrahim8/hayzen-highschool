import type {
  AnnotationId,
  CourseId,
  MaterialAnnotation,
  MaterialId,
  NotebookPageId,
  RpcInput,
} from "@hayzen/contracts";
import { HayzenRpcError } from "@hayzen/contracts/protocol";
import { useCallback, useSyncExternalStore } from "react";
import { COMPANION_OFFLINE_PURGED } from "./offline-notebook-vault";
import { isUnavailable, type RpcTransport } from "~/rpc/client";

type UpsertInput = RpcInput<"annotations.upsert">;
type QueueItem =
  | { readonly op: "upsert"; readonly params: UpsertInput; readonly recovery?: true }
  | { readonly op: "delete"; readonly id: string; readonly materialId: string };

const QUEUE_KEY = "hayzen.ipad.pendingInk";
const EMPTY: ReadonlyArray<MaterialAnnotation> = [];

function loadQueue(): QueueItem[] {
  try {
    const raw = localStorage.getItem(QUEUE_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(parsed) ? (parsed as QueueItem[]) : [];
  } catch {
    return [];
  }
}

function newId(): AnnotationId {
  const rand =
    typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
  return `ann_${rand.replace(/-/g, "").slice(0, 16)}` as AnnotationId;
}

/**
 * Annotations per open document, live from the desktop, with optimistic writes.
 * Writes made while the Wi-Fi drops wait in localStorage and replay in order on reconnect, so ink
 * written in a dead zone of the lecture hall isn't lost.
 */
export class AnnotationSync {
  private readonly docs = new Map<
    string,
    {
      items: Map<string, MaterialAnnotation>;
      snapshot: ReadonlyArray<MaterialAnnotation>;
      listeners: Set<() => void>;
      stop: (() => void) | null;
    }
  >();
  private queue: QueueItem[] = loadQueue();
  private flushing = false;
  /** The write the desktop is handling right now; it can't be taken back out of the queue. */
  private inFlight: QueueItem | null = null;
  private forgotten = false;
  private offStatus: (() => void) | undefined;
  private readonly forgetSession = () => {
    this.forgotten = true;
    this.queue = [];
    for (const [id, doc] of this.docs) {
      doc.items.clear();
      this.emit(id);
    }
    for (const l of this.queueListeners) l();
  };
  private readonly queueListeners = new Set<() => void>();

  constructor(private readonly transport: RpcTransport) {}

  start() {
    if (this.offStatus) return;
    this.offStatus = this.transport.onStatus((s) => {
      if (s.kind === "open") {
        void this.flush();
        for (const id of this.docs.keys()) void this.reload(id);
      }
    });
    if (typeof window !== "undefined")
      window.addEventListener(COMPANION_OFFLINE_PURGED, this.forgetSession);
  }

  close() {
    this.offStatus?.();
    this.offStatus = undefined;
    if (typeof window !== "undefined")
      window.removeEventListener(COMPANION_OFFLINE_PURGED, this.forgetSession);
    for (const doc of this.docs.values()) {
      doc.stop?.();
      doc.stop = null;
    }
  }

  get pending(): number {
    return this.queue.filter((q) => q.op === "delete" || !q.recovery).length;
  }

  get recoveryCount(): number {
    return this.queue.filter((q) => q.op === "upsert" && q.recovery).length;
  }
  /** Never reattach blocked legacy strokes to an arbitrary page; explicit local export preserves the payload. */
  recoveryJson(): string {
    return JSON.stringify(
      {
        version: 1,
        ink: this.queue.flatMap((q) => (q.op === "upsert" && q.recovery ? [q.params] : [])),
      },
      null,
      2,
    );
  }

  clearRecovery(): void {
    const next = this.queue.filter((q) => q.op !== "upsert" || !q.recovery);
    if (next.length === this.queue.length) return;
    this.queue = next;
    this.persist();
  }

  onQueue(listener: () => void): () => void {
    this.queueListeners.add(listener);
    return () => this.queueListeners.delete(listener);
  }

  private doc(materialId: string) {
    let d = this.docs.get(materialId);
    if (!d) {
      d = { items: new Map(), snapshot: EMPTY, listeners: new Set(), stop: null };
      this.docs.set(materialId, d);
    }
    return d;
  }

  private emit(materialId: string): void {
    const d = this.docs.get(materialId);
    if (!d) return;
    d.snapshot = [...d.items.values()];
    for (const l of d.listeners) l();
  }

  snapshot(materialId: string): ReadonlyArray<MaterialAnnotation> {
    return this.docs.get(materialId)?.snapshot ?? EMPTY;
  }

  watch(materialId: string, listener: () => void): () => void {
    const d = this.doc(materialId);
    d.listeners.add(listener);
    if (!d.stop) {
      void this.reload(materialId);
      d.stop = this.transport.subscribe(
        "annotations.subscribe",
        { materialId: materialId as MaterialId },
        (op) => {
          if (this.forgotten) return;
          if (op.opType === "delete") d.items.delete(op.annotationId);
          else if (op.annotation) d.items.set(op.annotation.id, op.annotation);
          this.emit(materialId);
        },
      );
    }
    return () => {
      d.listeners.delete(listener);
      if (d.listeners.size === 0) {
        d.stop?.();
        d.stop = null;
      }
    };
  }

  private async reload(materialId: string): Promise<void> {
    try {
      const list = await this.transport.call("annotations.list", {
        materialId: materialId as MaterialId,
      });
      if (this.forgotten) return;
      const d = this.doc(materialId);
      d.items = new Map(list.map((a) => [a.id, a]));
      // Writes still waiting for the desktop stay on the page.
      for (const q of this.queue) {
        if (q.op === "upsert" && !q.recovery && q.params.materialId === materialId && q.params.id)
          d.items.set(q.params.id, this.optimistic(q.params));
        if (q.op === "delete" && q.materialId === materialId) d.items.delete(q.id);
      }
      this.emit(materialId);
    } catch {
      // Offline: keep what's on screen; the next reconnect reloads.
    }
  }

  private optimistic(p: UpsertInput): MaterialAnnotation {
    const now = new Date().toISOString();
    return {
      id: p.id as AnnotationId,
      materialId: p.materialId as MaterialId,
      ...(p.courseId ? { courseId: p.courseId as CourseId } : {}),
      pageNumber: p.pageNumber,
      ...(p.pageId ? { pageId: p.pageId as NotebookPageId } : {}),
      kind: p.kind,
      layer: "student",
      color: p.color ?? "yellow",
      tag: p.tag ?? "key",
      ...(p.quote ? { quote: p.quote } : {}),
      ...(p.comment ? { comment: p.comment } : {}),
      rects: p.rects ?? [],
      strokes: p.strokes ?? [],
      createdAt: now,
      updatedAt: now,
    };
  }

  /** Adds (or restores, when `params.id` is an erased annotation's id) an annotation. */
  add(params: Omit<UpsertInput, "id"> & { readonly id?: AnnotationId }): MaterialAnnotation {
    const full: UpsertInput = { ...params, id: params.id ?? newId() };
    const local = this.optimistic(full);
    this.doc(full.materialId).items.set(local.id, local);
    this.emit(full.materialId);
    this.enqueue({ op: "upsert", params: full });
    return local;
  }

  remove(materialId: string, id: string): void {
    const d = this.doc(materialId);
    if (!d.items.delete(id)) return;
    this.emit(materialId);
    // Never sent yet? Then nothing to delete on the desktop.
    const unsent = (q: QueueItem) => q !== this.inFlight && q.op === "upsert" && q.params.id === id;
    const before = this.queue.length;
    this.queue = this.queue.filter((q) => !unsent(q));
    const reachedDesktop =
      this.queue.length === before ||
      (this.inFlight?.op === "upsert" && this.inFlight.params.id === id);
    if (reachedDesktop) this.enqueue({ op: "delete", id, materialId });
    else this.persist();
  }

  private enqueue(item: QueueItem): void {
    this.queue.push(item);
    this.persist();
    void this.flush();
  }

  private persist(): void {
    if (this.forgotten) return;
    try {
      localStorage.setItem(QUEUE_KEY, JSON.stringify(this.queue));
    } catch {
      // Storage full or private mode: the queue still lives in memory.
    }
    for (const l of this.queueListeners) l();
  }

  private async flush(): Promise<void> {
    if (this.flushing) return;
    this.flushing = true;
    try {
      while (this.transport.status.kind === "open") {
        const item = this.queue.find((q) => q.op === "delete" || !q.recovery);
        if (!item) break;
        this.inFlight = item;
        let retain = false;
        try {
          if (item.op === "upsert") {
            const res = await this.transport.call("annotations.upsert", item.params);
            const doc = this.docs.get(item.params.materialId);
            if (!this.forgotten && doc && res?.annotation) {
              if (res.annotation.pageHidden) doc.items.delete(res.annotation.id);
              else doc.items.set(res.annotation.id, res.annotation);
              this.emit(item.params.materialId);
            }
          } else {
            await this.transport.call("annotations.delete", { id: item.id as AnnotationId });
          }
        } catch (err) {
          if (isUnavailable(err)) break;
          if (
            item.op === "upsert" &&
            err instanceof HayzenRpcError &&
            (err.code === "Conflict" || (err.code === "NotFound" && Boolean(item.params.pageId)))
          ) {
            retain = true;
            const doc = this.doc(item.params.materialId);
            if (item.params.id) doc.items.delete(item.params.id);
            this.emit(item.params.materialId);
          }
        } finally {
          this.inFlight = null;
        }
        this.queue = this.queue.flatMap((q) =>
          q !== item ? [q] : retain && q.op === "upsert" ? [{ ...q, recovery: true as const }] : [],
        );
        this.persist();
      }
    } finally {
      this.flushing = false;
    }
  }
}

export function useAnnotations(
  sync: AnnotationSync,
  materialId: string | null,
): ReadonlyArray<MaterialAnnotation> {
  const subscribe = useCallback(
    (cb: () => void) => (materialId ? sync.watch(materialId, cb) : () => undefined),
    [sync, materialId],
  );
  return useSyncExternalStore(subscribe, () => (materialId ? sync.snapshot(materialId) : EMPTY));
}

export function usePendingCount(sync: AnnotationSync): number {
  const subscribe = useCallback((cb: () => void) => sync.onQueue(cb), [sync]);
  return useSyncExternalStore(subscribe, () => sync.pending);
}

export function useInkRecoveryCount(sync: AnnotationSync): number {
  const subscribe = useCallback((cb: () => void) => sync.onQueue(cb), [sync]);
  return useSyncExternalStore(subscribe, () => sync.recoveryCount);
}
