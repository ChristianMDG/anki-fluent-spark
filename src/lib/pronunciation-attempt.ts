import type { RecorderStatus } from "./audio-recorder";
import type { PronunciationAnalysis } from "./pronunciation-analysis";
import type { PronunciationPracticeContextSnapshot } from "./pronunciation-history";
import { buildPracticeContextSnapshot } from "./pronunciation-history";
import {
  evaluateRecognitionError,
  evaluateSpeechRecognitionEvent,
  type PronunciationEvaluation,
} from "./pronunciation-evaluation";
import type {
  PronunciationReferenceClientResult,
  PronunciationReferenceContext,
} from "./pronunciation-reference-view";

/**
 * Pure lifecycle helpers for one pronunciation recording attempt.
 *
 * MediaRecorder is the source of truth for the end of a take. SpeechRecognition
 * may finish before or after the recorder; its result is captured but never
 * finalised until the recorded take has actually completed.
 */

/** Grace period after a completed recording before a stuck recognizer is abandoned. */
export const RECOGNITION_STOP_GRACE_MS = 2_500;

export interface PronunciationRecognitionCoordinatorOptions {
  word: string;
  confusable?: string | null;
  recognitionAvailable: boolean;
}

export interface PronunciationRecognitionFinalization {
  finalized: boolean;
  /** Null only when SpeechRecognition is not available for this take. */
  evaluation: PronunciationEvaluation | null;
}

/**
 * Coordinates recognition events with the real end of the audio recording.
 * It is framework-agnostic so ordering, silence, no-speech, errors and stop
 * edge cases can be tested deterministically without browser APIs.
 */
export class PronunciationRecognitionCoordinator {
  readonly word: string;
  readonly confusable: string | null;
  readonly recognitionAvailable: boolean;

  private recordingCompleted = false;
  private recognitionEnded = false;
  private capturedEvaluation: PronunciationEvaluation | null = null;
  private finalized = false;
  private finalEvaluation: PronunciationEvaluation | null = null;

  constructor(options: PronunciationRecognitionCoordinatorOptions) {
    this.word = options.word.trim();
    this.confusable = options.confusable?.trim() || null;
    this.recognitionAvailable = options.recognitionAvailable;
  }

  onRecognitionResult(event: unknown): PronunciationRecognitionFinalization {
    if (!this.finalized && this.recognitionAvailable && !this.recognitionEnded) {
      const evaluation = evaluateSpeechRecognitionEvent(event, this.word, {
        confusable: this.confusable,
      });
      // Keep an already usable lexical result over a later empty/interim-only
      // event, while still letting a later final result replace an empty one.
      const hadUsableResult =
        this.capturedEvaluation !== null && this.capturedEvaluation.outcome !== "inconclusive";
      if (!hadUsableResult || evaluation.outcome !== "inconclusive") {
        this.capturedEvaluation = evaluation;
      }
    }
    return this.getFinalization();
  }

  onRecognitionError(error: unknown): PronunciationRecognitionFinalization {
    if (!this.finalized && this.recognitionAvailable) {
      this.capturedEvaluation = evaluateRecognitionError(error, this.word, {
        confusable: this.confusable,
      });
      this.recognitionEnded = true;
      this.tryFinalize();
    }
    return this.getFinalization();
  }

  onRecognitionEnd(): PronunciationRecognitionFinalization {
    if (!this.finalized && this.recognitionAvailable) {
      this.recognitionEnded = true;
      this.tryFinalize();
    }
    return this.getFinalization();
  }

  /**
   * Called after the recorder completed but recognition did not emit its end
   * event within the grace period. Any usable result/error already captured is
   * kept; otherwise the take is explicitly inconclusive.
   */
  onRecognitionStopTimeout(): PronunciationRecognitionFinalization {
    if (!this.finalized && this.recognitionAvailable) {
      this.recognitionEnded = true;
      this.tryFinalize();
    }
    return this.getFinalization();
  }

  onRecordingCompleted(): PronunciationRecognitionFinalization {
    if (!this.finalized) {
      this.recordingCompleted = true;
      this.tryFinalize();
    }
    return this.getFinalization();
  }

  getFinalization(): PronunciationRecognitionFinalization {
    return {
      finalized: this.finalized,
      evaluation: this.finalized ? this.finalEvaluation : null,
    };
  }

  private tryFinalize(): void {
    if (this.finalized || !this.recordingCompleted) return;
    if (this.recognitionAvailable && !this.recognitionEnded) return;

    this.finalized = true;
    if (!this.recognitionAvailable) {
      this.finalEvaluation = null;
      return;
    }
    this.finalEvaluation =
      this.capturedEvaluation ??
      evaluateSpeechRecognitionEvent(null, this.word, { confusable: this.confusable });
  }
}

export interface PronunciationAttemptFeedbackContext {
  targetWord: string;
  confusablePair: string | null;
  tip: string;
}

export interface PronunciationAttemptContext {
  practiceSnapshot: PronunciationPracticeContextSnapshot;
  feedback: PronunciationAttemptFeedbackContext;
}

/**
 * Freeze the context of a take once, before recording starts. The same object
 * feeds both the session history row and the lexical feedback shown for it.
 */
export function capturePronunciationAttemptContext(input: {
  word: string;
  context?: PronunciationReferenceContext | null;
  analysis?: PronunciationAnalysis | null;
  reference?: PronunciationReferenceClientResult | null;
  confusablePair?: string | null;
  tip?: string | null;
}): PronunciationAttemptContext {
  return {
    practiceSnapshot: buildPracticeContextSnapshot({
      context: input.context,
      analysis: input.analysis,
      reference: input.reference,
    }),
    feedback: {
      targetWord: input.word.trim(),
      confusablePair: input.confusablePair?.trim() || null,
      tip: input.tip?.trim() ?? "",
    },
  };
}

export type PronunciationPracticeSavePhase = "idle" | "finalizing" | "saving" | "saved" | "error";

export interface PronunciationAttemptLifecycleState {
  recorderStatus: RecorderStatus;
  savePhase: PronunciationPracticeSavePhase;
}

/**
 * Context and navigation stay locked for the whole take until its history save
 * is resolved. A failed save remains locked with an explicit retry so it can
 * never disappear silently through in-app navigation.
 */
export function isPronunciationAttemptLocked(state: PronunciationAttemptLifecycleState): boolean {
  if (
    state.recorderStatus === "requesting" ||
    state.recorderStatus === "recording" ||
    state.recorderStatus === "stopping"
  ) {
    return true;
  }
  if (
    state.savePhase === "finalizing" ||
    state.savePhase === "saving" ||
    state.savePhase === "error"
  ) {
    return true;
  }
  // Recorder has just produced its result, before the completion effect moves
  // the attempt into finalizing/saving.
  return state.recorderStatus === "ready" && state.savePhase === "idle";
}

export function canNavigateFromPronunciationAttempt(
  state: PronunciationAttemptLifecycleState,
): boolean {
  return !isPronunciationAttemptLocked(state);
}

/**
 * Bind a save attempt to the account that started it. After a logout or an
 * account switch, retries are refused instead of being attributed to the new
 * authenticated user.
 */
export function resolvePracticeAttemptOwnerUserId(
  storedOwnerUserId: string | null | undefined,
  authenticatedUserId: string | null | undefined,
): string {
  const owner = storedOwnerUserId?.trim() || null;
  const authenticated = authenticatedUserId?.trim() || null;
  if (!authenticated) {
    throw new Error("You need to be signed in to save pronunciation history.");
  }
  if (owner && owner !== authenticated) {
    throw new Error(
      "This practice session belongs to another account and was not saved. Sign back in to retry it.",
    );
  }
  return owner ?? authenticated;
}

export interface PracticeAttemptOwnerBinding {
  attemptId: number;
  userId: string;
}

/**
 * Resolve and bind the account allowed to persist an attempt. The first save
 * binds the completed take to the authenticated account; later retries must
 * match that same account, so a logout or account switch cannot attribute the
 * take to another user.
 */
export async function resolvePracticeAttemptSaveOwner(args: {
  attemptId: number;
  storedBinding: PracticeAttemptOwnerBinding | null | undefined;
  getAuthenticatedUserId: () => Promise<string | null | undefined>;
}): Promise<PracticeAttemptOwnerBinding> {
  const authenticated = await args.getAuthenticatedUserId();
  const stored =
    args.storedBinding && args.storedBinding.attemptId === args.attemptId
      ? args.storedBinding.userId
      : null;
  const userId = resolvePracticeAttemptOwnerUserId(stored, authenticated);
  return { attemptId: args.attemptId, userId };
}

/**
 * Use the frozen feedback context of the current attempt when available; the
 * live challenge is only a fallback before any take has started.
 */
export function resolvePronunciationAttemptFeedback(
  stored: { attemptId: number; context: PronunciationAttemptContext } | null | undefined,
  activeAttemptId: number,
  fallback: {
    targetWord: string;
    confusablePair?: string | null;
    tip?: string | null;
  },
): PronunciationAttemptFeedbackContext {
  if (stored && stored.attemptId === activeAttemptId) return stored.context.feedback;
  return {
    targetWord: fallback.targetWord.trim(),
    confusablePair: fallback.confusablePair?.trim() || null,
    tip: fallback.tip?.trim() ?? "",
  };
}

/**
 * A late save response may only update the UI for the still-current attempt
 * and word. Anything else is ignored rather than mutating a newer screen.
 */
export function shouldApplyPracticeSaveResponse(input: {
  attemptId: number;
  attemptWord: string;
  activeAttemptId: number;
  pendingAttemptId: number | null;
  currentWord: string;
}): boolean {
  const normalizeWord = (value: string) => value.normalize("NFKC").replace(/\s+/g, " ").trim();
  return (
    input.attemptId === input.activeAttemptId &&
    input.attemptId === input.pendingAttemptId &&
    normalizeWord(input.attemptWord) === normalizeWord(input.currentWord)
  );
}
