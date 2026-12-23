export interface SpeechRecognitionResultLike {
  readonly length: number;
  [index: number]: {
    readonly transcript: string;
    readonly confidence: number;
  };
}

export interface SpeechRecognitionEventLike {
  readonly resultIndex: number;
  readonly results: {
    readonly length: number;
    [index: number]: SpeechRecognitionResultLike & {
      readonly isFinal?: boolean;
    };
  };
}

export interface SpeechRecognitionErrorEventLike {
  readonly error: string;
  readonly message?: string;
}

export interface SpeechRecognitionLike extends EventTarget {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  maxAlternatives: number;
  start: () => void;
  stop: () => void;
  abort: () => void;
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null;
  onend: (() => void) | null;
  onerror: ((ev: SpeechRecognitionErrorEventLike) => void) | null;
  onstart: (() => void) | null;
}

export interface SpeakEnglishCallbacks {
  onStart?: () => void;
  onEnd?: () => void;
  onError?: (message: string) => void;
}

export function getSpeechRecognitionCtor(): (new () => SpeechRecognitionLike) | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    SpeechRecognition?: new () => SpeechRecognitionLike;
    webkitSpeechRecognition?: new () => SpeechRecognitionLike;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export function isSpeechSynthesisSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.speechSynthesis !== "undefined" &&
    typeof SpeechSynthesisUtterance !== "undefined"
  );
}

/** Stop any speech currently being spoken by the browser voice. */
export function stopEnglishSpeech(): void {
  if (typeof window === "undefined" || !window.speechSynthesis) return;
  window.speechSynthesis.cancel();
}

/**
 * Speak an English word/sentence with the browser voice (no-op on the server).
 * Returns the utterance so callers can track playback, or null when unavailable.
 */
export function speakEnglish(
  text: string,
  rate = 0.9,
  callbacks: SpeakEnglishCallbacks = {},
): SpeechSynthesisUtterance | null {
  if (
    typeof window === "undefined" ||
    !window.speechSynthesis ||
    typeof SpeechSynthesisUtterance === "undefined" ||
    !text.trim()
  ) {
    return null;
  }
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = "en-US";
  utterance.rate = rate;
  if (callbacks.onStart) utterance.onstart = () => callbacks.onStart?.();
  if (callbacks.onEnd) utterance.onend = () => callbacks.onEnd?.();
  if (callbacks.onError) {
    utterance.onerror = (event) => {
      if (event.error === "interrupted" || event.error === "canceled") {
        callbacks.onEnd?.();
        return;
      }
      callbacks.onError?.(
        event.error === "not-allowed"
          ? "Speech playback was blocked by your browser. Try again."
          : "Speech playback failed in this browser.",
      );
    };
  }
  window.speechSynthesis.cancel();
  window.speechSynthesis.speak(utterance);
  return utterance;
}
