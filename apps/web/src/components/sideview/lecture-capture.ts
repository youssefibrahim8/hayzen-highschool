import type { AnnotationId, LectureAudioSave } from "@hayzen/contracts";
import { LECTURE_AUDIO_MAX_BYTES, LECTURE_AUDIO_MAX_MS } from "@hayzen/contracts/protocol";

export const LECTURE_AUDIO_MIME = "audio/webm;codecs=opus";
export type CaptureEnd = "user" | "hidden" | "limit" | "device";
export interface CaptureDraft {
  readonly audio: Blob;
  readonly durationMs: number;
  readonly cues: LectureAudioSave["cues"];
  readonly reason: CaptureEnd;
}
export interface LectureCapture {
  readonly completed: Promise<CaptureDraft | null>;
  readonly stop: (reason: CaptureEnd) => void;
  readonly elapsed: () => number;
  readonly mark: (created: Promise<AnnotationId | null>) => void;
}

let captureInUse = false;

export function canCaptureLecture(): boolean {
  return (
    typeof MediaRecorder !== "undefined" &&
    typeof navigator.mediaDevices?.getUserMedia === "function" &&
    MediaRecorder.isTypeSupported(LECTURE_AUDIO_MIME)
  );
}

export function formatAudioOffset(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1_000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function releaseStream(stream: MediaStream | undefined): void {
  stream?.getTracks().forEach((track) => track.stop());
}

/** Must be called from the user's Start button. No fallback to speech recognition, display audio or video. */
export function startLectureCapture(
  onStarted: () => void,
  isForeground: () => boolean,
): LectureCapture {
  if (!canCaptureLecture())
    throw new Error("Microphone recording is not supported on this device.");
  if (captureInUse) throw new Error("Stop the other lecture recording before starting a new one.");
  if (!isForeground()) throw new Error("Open this document to start a recording.");
  captureInUse = true;

  let release: (result: CaptureDraft | null) => void = () => undefined;
  let fail: (error: unknown) => void = () => undefined;
  const completed = new Promise<CaptureDraft | null>((resolve, reject) => {
    release = resolve;
    fail = reject;
  });

  let stream: MediaStream | undefined;
  let recorder: MediaRecorder | undefined;
  let startedAt: number | undefined;
  let ending: CaptureEnd | undefined;
  let elapsedAtStop = 0;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let finished = false;
  let totalBytes = 0;
  let captureError: Error | undefined;
  const chunks: Blob[] = [];
  const pendingCues: Array<Promise<LectureAudioSave["cues"][number] | null>> = [];

  const elapsed = () =>
    startedAt === undefined
      ? 0
      : Math.min(LECTURE_AUDIO_MAX_MS, Math.round(performance.now() - startedAt));

  const finish = (error?: unknown) => {
    if (finished) return;
    finished = true;
    captureInUse = false;
    if (timeout) clearTimeout(timeout);
    releaseStream(stream);
    if (error) {
      fail(error);
    } else if (totalBytes < 1) {
      release(null);
    } else {
      const durationMs = Math.max(1, elapsedAtStop);
      const audio = new Blob(chunks, { type: "audio/webm" });
      void Promise.all(pendingCues).then((cues) => {
        release({
          audio,
          durationMs,
          cues: cues.filter((cue) => cue !== null).filter((cue) => cue.offsetMs < durationMs),
          reason: ending ?? "device",
        });
      });
    }
  };

  const stop = (reason: CaptureEnd) => {
    if (ending || finished) return;
    ending = reason;
    elapsedAtStop = elapsed();
    if (timeout) clearTimeout(timeout);
    try {
      if (recorder?.state === "recording") recorder.stop();
    } catch {
      finish(new Error("The microphone could not finish this recording."));
    } finally {
      // Stop the hardware immediately rather than waiting for the final encoder frame / disk write.
      releaseStream(stream);
    }
  };

  // Do not await anything before getUserMedia: preserve the explicit Start gesture.
  void navigator.mediaDevices.getUserMedia({ audio: true, video: false }).then(
    (granted) => {
      stream = granted;
      if (ending || !isForeground()) {
        finish();
        return;
      }
      if (
        !granted.getAudioTracks().some((track) => track.readyState === "live") ||
        granted.getVideoTracks().length
      ) {
        finish(new Error("An audio-only microphone stream was not available."));
        return;
      }
      try {
        const recording = new MediaRecorder(granted, {
          mimeType: LECTURE_AUDIO_MIME,
          audioBitsPerSecond: 24_000,
        });
        recorder = recording;
        recording.ondataavailable = ({ data }) => {
          if (!data.size || captureError) return;
          if (data.size > LECTURE_AUDIO_MAX_BYTES - totalBytes) {
            captureError = new Error("The recording exceeded 12 MB and could not be saved.");
            stop("limit");
            return;
          }
          totalBytes += data.size;
          chunks.push(data);
          // Reserve room for at least the final encoder packet. A hard cap still applies above.
          if (totalBytes >= LECTURE_AUDIO_MAX_BYTES - 512 * 1024) stop("limit");
        };
        recording.onerror = () => {
          captureError = new Error(
            "The microphone stopped unexpectedly. The recording was not saved.",
          );
          stop("device");
          finish(captureError);
        };
        recording.onstop = () => {
          if (!ending) stop("device");
          finish(captureError);
        };
        for (const track of granted.getAudioTracks()) {
          track.addEventListener("ended", () => stop("device"), { once: true });
        }
        recording.start(1_000);
        startedAt = performance.now();
        timeout = setTimeout(() => stop("limit"), LECTURE_AUDIO_MAX_MS);
        onStarted();
      } catch {
        finish(new Error("The microphone could not start a WebM recording."));
      }
    },
    (error: unknown) => {
      if (ending) {
        finish();
        return;
      }
      const name = error instanceof DOMException ? error.name : "";
      finish(
        new Error(
          name === "NotAllowedError"
            ? "Microphone access was denied. Check your system permissions and try again."
            : name === "NotFoundError"
              ? "No microphone was found. Connect a microphone and try again."
              : "The microphone could not be opened.",
        ),
      );
    },
  );

  return {
    completed,
    stop,
    elapsed,
    mark: (created) => {
      if (ending || finished || startedAt === undefined || pendingCues.length >= 1_000) return;
      const offsetMs = elapsed();
      pendingCues.push(
        created.then(
          (annotationId) => (annotationId === null ? null : { annotationId, offsetMs }),
          () => null,
        ),
      );
    },
  };
}

export function toAudioBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result);
      const split = result.indexOf(",");
      if (split < 0) reject(new Error("Could not prepare the local recording."));
      else resolve(result.slice(split + 1));
    };
    reader.onerror = () => reject(new Error("Could not prepare the local recording."));
    reader.readAsDataURL(blob);
  });
}

export function audioFromBase64(base64: string): Blob {
  const bytes = Uint8Array.from(atob(base64), (letter) => letter.charCodeAt(0));
  return new Blob([bytes], { type: "audio/webm" });
}
