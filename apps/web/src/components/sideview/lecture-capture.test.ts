import type { AnnotationId } from "@hayzen/contracts";
import { LECTURE_AUDIO_MAX_BYTES, LECTURE_AUDIO_MAX_MS } from "@hayzen/contracts/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startLectureCapture } from "./lecture-capture";

class FakeRecorder {
  static readonly isTypeSupported = vi.fn(() => true);
  static last: FakeRecorder;
  state: RecordingState = "inactive";
  ondataavailable: ((event: { data: Blob }) => void) | undefined;
  onstop: (() => void) | undefined;
  onerror: (() => void) | undefined;
  private final = new Blob(["synthetic tail"]);

  constructor(
    readonly stream: MediaStream,
    readonly options: MediaRecorderOptions,
  ) {
    FakeRecorder.last = this;
  }

  start() {
    this.state = "recording";
  }
  stop() {
    this.state = "inactive";
    queueMicrotask(() => {
      this.ondataavailable?.({ data: this.final });
      this.onstop?.();
    });
  }
}

function setup({ delayed = false, video = false } = {}) {
  const track = {
    stop: vi.fn(),
    addEventListener: vi.fn(),
    readyState: "live",
  };
  const stream = {
    getTracks: () => [track],
    getAudioTracks: () => [track],
    getVideoTracks: () => (video ? [track] : []),
  } as unknown as MediaStream;
  let grant = (): void => undefined;
  const state = new Promise<MediaStream>((resolve) => {
    grant = () => resolve(stream);
    if (!delayed) grant();
  });
  const getUserMedia = vi.fn(() => state);
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
  vi.stubGlobal("MediaRecorder", FakeRecorder);
  return { grant, track, getUserMedia };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("explicit lecture capture", () => {
  it("requests only audio, stamps at creation rather than eventual save, and stops hardware immediately", async () => {
    const { getUserMedia, track } = setup();
    const clock = vi.spyOn(performance, "now");
    clock.mockReturnValue(100);
    const started = vi.fn();
    const session = startLectureCapture(started, () => true);
    expect(getUserMedia).toHaveBeenCalledExactlyOnceWith({ audio: true, video: false });
    await Promise.resolve();
    expect(started).toHaveBeenCalledOnce();
    expect(() => startLectureCapture(started, () => true)).toThrow("other lecture recording");
    clock.mockReturnValue(1_600);
    let persist = (): void => undefined;
    session.mark(
      new Promise<AnnotationId>((resolve) => {
        persist = () => resolve("note_fixture" as AnnotationId);
      }),
    );
    session.mark(Promise.resolve(null));
    clock.mockReturnValue(4_050);
    session.stop("hidden");
    expect(track.stop).toHaveBeenCalled();
    persist();
    expect(await session.completed).toMatchObject({
      reason: "hidden",
      durationMs: 3_950,
      cues: [{ annotationId: "note_fixture", offsetMs: 1_500 }],
    });
    expect(FakeRecorder.last.state).toBe("inactive");
  });

  it("releases a stream granted after cancellation without ever starting capture", async () => {
    const { grant, track } = setup({ delayed: true });
    const started = vi.fn();
    const session = startLectureCapture(started, () => true);
    session.stop("hidden");
    grant();
    expect(await session.completed).toBeNull();
    expect(started).not.toHaveBeenCalled();
    expect(track.stop).toHaveBeenCalled();
  });

  it("fails safe if the runtime unexpectedly supplies a video track", async () => {
    const { track } = setup({ video: true });
    const started = vi.fn();
    const session = startLectureCapture(started, () => true);
    await expect(session.completed).rejects.toThrow("audio-only");
    expect(track.stop).toHaveBeenCalled();
    expect(started).not.toHaveBeenCalled();
  });

  it("stops and releases audio at the hard duration limit", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const { track } = setup();
    const session = startLectureCapture(vi.fn(), () => true);
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(LECTURE_AUDIO_MAX_MS);
    expect((await session.completed)?.durationMs).toBe(LECTURE_AUDIO_MAX_MS);
    expect(track.stop).toHaveBeenCalled();
  });

  it("drops over-budget data and releases the microphone instead of building an oversized clip", async () => {
    const { track } = setup();
    const session = startLectureCapture(vi.fn(), () => true);
    await Promise.resolve();
    FakeRecorder.last.ondataavailable?.({ data: { size: LECTURE_AUDIO_MAX_BYTES + 1 } as Blob });
    await expect(session.completed).rejects.toThrow("exceeded 12 MB");
    expect(track.stop).toHaveBeenCalled();
  });
});
