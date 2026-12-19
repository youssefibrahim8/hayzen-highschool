import type { AnnotationId, MaterialId, RpcInput, RpcOutput } from "@hayzen/contracts";
import { Headphones, Mic, Square, Trash2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "~/components/ui/button";
import type { RpcTransport } from "~/rpc/client";
import {
  audioFromBase64,
  canCaptureLecture,
  formatAudioOffset,
  startLectureCapture,
  toAudioBase64,
  type LectureCapture,
} from "./lecture-capture";

type ClipStatus = RpcOutput<"lectureAudio.status">;
type PendingClip = RpcInput<"lectureAudio.save">;
type RecorderState = "idle" | "permission" | "recording" | "saving";

const message = (error: unknown) =>
  error instanceof Error ? error.message : "Lecture audio is temporarily unavailable.";

export function useLectureAudio(
  transport: RpcTransport,
  materialId: MaterialId | undefined,
  visible: boolean,
) {
  const capability = materialId !== undefined;
  const [open, setOpen] = useState(false);
  const [version, setVersion] = useState(0);
  const [status, setStatus] = useState<ClipStatus>();
  const [phase, setPhase] = useState<RecorderState>("idle");
  const [time, setTime] = useState(0);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [retry, setRetry] = useState<PendingClip>();
  const [deletePending, setDeletePending] = useState(false);
  const [loadingAudio, setLoadingAudio] = useState(false);
  const [objectUrl, setObjectUrl] = useState<string>();
  const objectRef = useRef<string>(undefined);
  const player = useRef<HTMLAudioElement>(null);
  const request = useRef(0);
  const pendingSeek = useRef(0);
  const capture = useRef<LectureCapture>(null);
  const scope = useRef(materialId);
  scope.current = materialId;
  const foreground = useRef(visible);
  foreground.current = visible;

  const clearPlayback = useCallback(() => {
    request.current++;
    player.current?.pause();
    if (objectRef.current) URL.revokeObjectURL(objectRef.current);
    objectRef.current = undefined;
    setObjectUrl(undefined);
    setLoadingAudio(false);
  }, []);

  useEffect(() => {
    setStatus(undefined);
    setPhase("idle");
    setRetry(undefined);
    setNotice("");
    setError("");
    setDeletePending(false);
    clearPlayback();
    return () => {
      capture.current?.stop("hidden");
      capture.current = null;
      request.current++;
      if (objectRef.current) URL.revokeObjectURL(objectRef.current);
      objectRef.current = undefined;
    };
  }, [materialId, clearPlayback]);

  useEffect(() => {
    if (!materialId || !visible) return;
    let active = true;
    void transport.call("lectureAudio.status", { materialId }).then(
      (next) => {
        if (active) setStatus(next);
      },
      (err: unknown) => {
        if (active) setError(message(err));
      },
    );
    return () => {
      active = false;
    };
  }, [materialId, transport, visible, version]);

  useEffect(() => {
    if (!visible) {
      capture.current?.stop("hidden");
      clearPlayback();
    }
  }, [visible, clearPlayback]);

  useEffect(() => {
    const stop = () => {
      capture.current?.stop("hidden");
      player.current?.pause();
    };
    const onVisibility = () => {
      if (document.hidden) stop();
    };
    // The native permission prompt can blur the window before capture. Never continue after it
    // when the page isn't focused, and stop immediately on window blur while recording.
    const blur = () => {
      if (phase === "recording") stop();
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("blur", blur);
    window.addEventListener("pagehide", stop);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("blur", blur);
      window.removeEventListener("pagehide", stop);
    };
  }, [phase]);

  useEffect(() => {
    if (phase !== "recording") return;
    const timer = setInterval(() => setTime(capture.current?.elapsed() ?? 0), 250);
    return () => clearInterval(timer);
  }, [phase]);

  const save = async (payload: PendingClip, reason: string) => {
    const current = () => scope.current === payload.materialId;
    if (current()) {
      setPhase("saving");
      setError("");
    }
    try {
      const clip = await transport.call("lectureAudio.save", payload);
      if (!current()) return;
      setRetry(undefined);
      setStatus({ generation: payload.generation, clip });
      setNotice(reason);
    } catch (err) {
      if (!current()) return;
      // A stale workspace must not retain a way to reapply its prior recording.
      const code = (err as { code?: string } | undefined)?.code;
      if (code === "Conflict" || code === "NotFound") {
        setRetry(undefined);
        setVersion((n) => n + 1);
      } else {
        setRetry(payload);
      }
      setError(message(err));
    } finally {
      if (current()) setPhase("idle");
    }
  };

  const start = () => {
    if (!status || !materialId || status.clip || capture.current || retry || phase !== "idle")
      return;
    setTime(0);
    setError("");
    setNotice("");
    try {
      const id = crypto.randomUUID();
      const session = startLectureCapture(
        () => setPhase("recording"),
        () =>
          scope.current === materialId &&
          foreground.current &&
          !document.hidden &&
          document.hasFocus(),
      );
      capture.current = session;
      setPhase("permission");
      void session.completed
        .then(async (draft) => {
          if (scope.current === materialId && draft) setPhase("saving");
          if (capture.current === session) capture.current = null;
          if (!draft) {
            if (scope.current === materialId) {
              setPhase("idle");
              setNotice("No audio was saved.");
            }
            return;
          }
          const content = await toAudioBase64(draft.audio);
          await save(
            {
              materialId,
              id,
              generation: status.generation,
              durationMs: draft.durationMs,
              cues: draft.cues,
              content,
            },
            draft.reason === "hidden"
              ? "Recording stopped when you left the document and was saved on this device."
              : draft.reason === "limit"
                ? "Recording reached its limit and was saved on this device."
                : draft.reason === "device"
                  ? "The microphone disconnected. The recorded part was saved on this device."
                  : "Recording saved on this device.",
          );
        })
        .catch((err: unknown) => {
          if (capture.current === session) capture.current = null;
          if (scope.current === materialId) {
            setPhase("idle");
            setError(message(err));
          }
        });
    } catch (err) {
      setError(message(err));
    }
  };

  const clip = status?.clip;
  const seekPlayer = () => {
    const audio = player.current;
    if (!audio) return;
    try {
      const seconds = pendingSeek.current / 1_000;
      audio.currentTime = Number.isFinite(audio.duration)
        ? Math.min(seconds, audio.duration)
        : seconds;
      void audio.play().catch(() => {
        setNotice("Use the Play button on the local audio player to start listening.");
      });
    } catch {
      setError("This audio player could not jump to that timestamp.");
    }
  };

  const play = async (offsetMs = 0) => {
    if (!clip || !materialId) return;
    setOpen(true);
    setError("");
    setNotice("");
    setDeletePending(false);
    pendingSeek.current = offsetMs;
    if (objectRef.current && player.current) {
      seekPlayer();
      return;
    }
    const token = ++request.current;
    setLoadingAudio(true);
    try {
      const data = await transport.call("lectureAudio.playback", { materialId, id: clip.id });
      if (token !== request.current) return;
      const url = URL.createObjectURL(audioFromBase64(data.content));
      if (objectRef.current) URL.revokeObjectURL(objectRef.current);
      objectRef.current = url;
      setObjectUrl(url);
    } catch (err) {
      if (token === request.current) setError(message(err));
    } finally {
      if (token === request.current) setLoadingAudio(false);
    }
  };

  const deleteClip = async () => {
    if (!clip || !materialId) return;
    clearPlayback();
    setDeletePending(false);
    setError("");
    try {
      const result = await transport.call("lectureAudio.delete", { materialId, id: clip.id });
      if (scope.current !== materialId) return;
      setNotice(
        result.deleted
          ? "Recording and timestamps deleted. Your notes were kept."
          : "That recording no longer exists.",
      );
    } catch (err) {
      if (scope.current === materialId) setError(message(err));
    } finally {
      if (scope.current === materialId) setVersion((n) => n + 1);
    }
  };

  return {
    capability,
    open,
    busy: phase !== "idle",
    toggle: () => {
      if (phase !== "idle") return;
      if (open) clearPlayback();
      setOpen(!open);
    },
    mark: (created: Promise<RpcOutput<"annotations.upsert">>) => {
      capture.current?.mark(
        created.then(
          (response) => response.annotation.id,
          () => null,
        ),
      );
    },
    cueFor: (id: AnnotationId) => clip?.cues.find((cue) => cue.annotationId === id)?.offsetMs,
    play,
    panel: capability && open && (
      <section
        aria-label="Lecture audio"
        className="border-b border-border/75 bg-muted/25 px-3 py-2.5"
      >
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
          <div className="flex min-w-0 items-start gap-2.5">
            <span className="grid size-8 shrink-0 place-items-center rounded-lg border border-border bg-card text-muted-foreground">
              {clip ? <Headphones className="size-4" /> : <Mic className="size-4" />}
            </span>
            <div className="min-w-0">
              <h3 className="text-xs font-semibold">Lecture audio</h3>
              {phase === "recording" ? (
                <p
                  role="status"
                  className="mt-0.5 flex items-center gap-1.5 text-xs font-medium text-destructive-foreground"
                >
                  <span
                    aria-hidden
                    className="size-2 rounded-full bg-destructive motion-safe:animate-pulse"
                  />
                  Recording microphone audio
                  <span aria-hidden className="ml-1 font-mono tabular-nums">
                    {formatAudioOffset(time)}
                  </span>
                </p>
              ) : (
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {phase === "permission"
                    ? "Waiting for microphone access…"
                    : phase === "saving"
                      ? "Saving on this device…"
                      : clip
                        ? `${formatAudioOffset(clip.durationMs)} · On this device · ${clip.cues.length} ${clip.cues.length === 1 ? "timestamp" : "timestamps"}`
                        : "Get permission to record first. One audio clip per document, up to 60 minutes."}
                </p>
              )}
            </div>
          </div>
          {phase === "recording" || phase === "permission" ? (
            <Button
              size="sm"
              variant="outline"
              onClick={() => capture.current?.stop("user")}
              className="text-destructive-foreground"
            >
              <Square className="fill-current" />{" "}
              {phase === "permission" ? "Cancel request" : "Stop recording"}
            </Button>
          ) : clip ? (
            <div className="flex items-center gap-1.5">
              {!objectUrl && (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => void play()}
                  disabled={loadingAudio}
                >
                  {loadingAudio ? "Loading…" : "Listen"}
                </Button>
              )}
              <Button
                size="icon-sm"
                variant="ghost-destructive"
                title="Delete recording"
                aria-label="Delete recording"
                onClick={() => setDeletePending(true)}
              >
                <Trash2 />
              </Button>
            </div>
          ) : retry ? (
            <div className="flex items-center gap-1.5">
              <Button
                size="sm"
                variant="secondary"
                onClick={() => void save(retry, "Recording saved on this device.")}
                disabled={phase === "saving"}
              >
                Retry save
              </Button>
              <Button
                size="sm"
                variant="ghost-muted"
                onClick={() => {
                  setRetry(undefined);
                  setError("");
                }}
                disabled={phase === "saving"}
              >
                Discard clip
              </Button>
            </div>
          ) : (
            <Button
              size="sm"
              variant="secondary"
              onClick={start}
              disabled={phase !== "idle" || !status || !canCaptureLecture()}
            >
              <Mic /> Start recording
            </Button>
          )}
        </div>
        {!clip && phase === "idle" && !retry && (
          <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
            Audio stays on this device. Desktop notes and highlights made while recording get a
            timestamp. Leaving this document stops the microphone.
          </p>
        )}
        {objectUrl && (
          <audio
            ref={player}
            src={objectUrl}
            controls
            preload="metadata"
            aria-label="Local lecture recording"
            className="mt-2 h-9 w-full max-w-sm"
            onLoadedMetadata={seekPlayer}
            onError={() => setError("This local recording could not be played.")}
          />
        )}
        {deletePending && (
          <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-border/70 pt-2">
            <p className="mr-auto text-xs text-muted-foreground">
              Delete the audio and its timestamps? Your notes stay.
            </p>
            <Button size="xs" variant="ghost-muted" onClick={() => setDeletePending(false)}>
              Keep recording
            </Button>
            <Button size="xs" variant="ghost-destructive" onClick={() => void deleteClip()}>
              Delete audio and timestamps
            </Button>
          </div>
        )}
        {error && (
          <p role="alert" className="mt-2 text-xs text-destructive-foreground">
            {error}
          </p>
        )}
        {!error && notice && (
          <p role="status" className="mt-2 text-xs text-muted-foreground">
            {notice}
          </p>
        )}
      </section>
    ),
  };
}
