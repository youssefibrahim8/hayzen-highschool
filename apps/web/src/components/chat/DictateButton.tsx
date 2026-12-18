import { Mic, Square } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";

interface SpeechRecognitionAlternativeLike {
  readonly transcript: string;
}

interface SpeechRecognitionResultLike {
  readonly isFinal: boolean;
  readonly 0?: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  readonly resultIndex: number;
  readonly results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionErrorEventLike {
  readonly error?: string;
}

interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

/**
 * Voice dictation button styled after t3code's VoiceInputPill + composer icon controls (MIT).
 * Streams recognized speech directly into the chat composer draft via Web Speech API.
 */
export function DictateButton(props: {
  readonly disabled?: boolean;
  /** Why the button is off, shown in its tooltip. */
  readonly disabledReason?: string | undefined;
  readonly onTranscript: (text: string) => void;
}) {
  const { disabled, disabledReason, onTranscript } = props;
  const [listening, setListening] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const recRef = useRef<SpeechRecognitionLike | null>(null);
  const onTranscriptRef = useRef(onTranscript);
  onTranscriptRef.current = onTranscript;

  const stop = useCallback(() => {
    const rec = recRef.current;
    recRef.current = null;
    if (rec) {
      try {
        rec.stop();
      } catch {
        // ignore
      }
    }
    setListening(false);
  }, []);

  useEffect(() => () => stop(), [stop]);

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 4000);
    return () => clearTimeout(t);
  }, [notice]);

  const start = useCallback(() => {
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      setNotice("Voice dictation isn't supported in this browser runtime.");
      return;
    }
    setNotice(null);
    try {
      const rec = new Ctor();
      rec.continuous = true;
      rec.interimResults = false;
      rec.lang = navigator.language || "en-US";
      rec.onresult = (event) => {
        const chunks: string[] = [];
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const res = event.results[i];
          if (res?.isFinal && res[0]?.transcript) {
            chunks.push(res[0].transcript.trim());
          }
        }
        const joined = chunks.filter(Boolean).join(" ");
        if (joined) onTranscriptRef.current(joined);
      };
      // A stopped recognizer still fires onend/onerror later; it must not clear a newer one's state.
      rec.onerror = (ev) => {
        if (recRef.current !== rec) return;
        if (ev.error === "not-allowed" || ev.error === "service-not-allowed") {
          setNotice("Microphone permission was denied.");
        } else if (ev.error && ev.error !== "aborted" && ev.error !== "no-speech") {
          setNotice(`Dictation stopped (${ev.error}).`);
        }
        recRef.current = null;
        setListening(false);
      };
      rec.onend = () => {
        if (recRef.current !== rec) return;
        recRef.current = null;
        setListening(false);
      };
      recRef.current = rec;
      setListening(true);
      rec.start();
    } catch {
      recRef.current = null;
      setListening(false);
      setNotice("Could not start microphone dictation.");
    }
  }, []);

  if (listening) {
    return (
      <div
        data-slot="voice-input-pill"
        className="flex h-8 items-center gap-1.5 rounded-full bg-muted/60 pl-2.5 pr-1 text-xs text-foreground ring-1 ring-inset ring-border"
        role="status"
      >
        <span className="size-1.5 animate-pulse rounded-full bg-destructive" aria-hidden="true" />
        <span className="font-medium">Listening</span>
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                onClick={stop}
                aria-label="Stop dictation"
                className="flex size-6 cursor-pointer items-center justify-center rounded-full bg-foreground/10 text-foreground transition-colors hover:bg-destructive hover:text-white"
              />
            }
          >
            <Square className="size-2.5 fill-current" />
          </TooltipTrigger>
          <TooltipPopup>Stop dictation</TooltipPopup>
        </Tooltip>
      </div>
    );
  }

  return (
    <Tooltip>
      <TooltipTrigger render={<span className="inline-flex" />}>
        <button
          type="button"
          disabled={disabled}
          onClick={start}
          aria-label={notice ?? "Dictate"}
          className={cn(
            "flex h-9 w-9 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-50 sm:h-8 sm:w-8",
            notice && "text-destructive-foreground",
          )}
        >
          <Mic className="size-4" />
        </button>
      </TooltipTrigger>
      <TooltipPopup>
        {notice ?? (disabled && disabledReason ? disabledReason : "Dictate")}
      </TooltipPopup>
    </Tooltip>
  );
}
