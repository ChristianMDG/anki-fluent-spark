import { describe, it as test } from "node:test";
import { strict as assert } from "node:assert";
import {
  AudioRecordingController,
  MAX_RECORDING_MS,
  type MediaRecorderLike,
  type MediaStreamLike,
  type MediaTrackLike,
  type RecorderEnvironmentOverrides,
} from "./audio-recorder";
import { KeyedSingleFlight } from "./single-flight";
import {
  capturePronunciationAttemptContext,
  canNavigateFromPronunciationAttempt,
  isPronunciationAttemptLocked,
  PronunciationRecognitionCoordinator,
  RECOGNITION_STOP_GRACE_MS,
  resolvePracticeAttemptSaveOwner,
  resolvePronunciationAttemptFeedback,
  shouldApplyPracticeSaveResponse,
  type PronunciationAttemptLifecycleState,
} from "./pronunciation-attempt";
import type { PronunciationAnalysis } from "./pronunciation-analysis";
import {
  buildCompletedPracticeSessionInput,
  buildPracticeSessionInsertRow,
  createPendingPracticeAttempt,
  mapEvaluationToLexicalOutcome,
  markPracticeAttemptEvaluationFinal,
  markPracticeAttemptRecordingCompleted,
  markPracticeAttemptSaveFailed,
  markPracticeAttemptSaved,
  markPracticeAttemptSaving,
  type PendingPracticeAttempt,
  type PronunciationPracticeSessionInsertRow,
} from "./pronunciation-history";
import {
  savePronunciationPracticeSessionWithStore,
  type PronunciationHistoryStore,
  type StoredPracticeSessionRow,
} from "./pronunciation-history-data";
import { evaluateSpeechRecognitionEvent } from "./pronunciation-evaluation";
import type { PronunciationReferenceClientResult } from "./pronunciation-reference-view";

function recognitionEvent(transcript: string, isFinal = true) {
  return {
    resultIndex: 0,
    results: {
      length: 1,
      0: {
        isFinal,
        length: 1,
        0: { transcript, confidence: 0.9 },
      },
    },
  };
}

function sampleAnalysis(overrides: Partial<PronunciationAnalysis> = {}): PronunciationAnalysis {
  return {
    source: "ai_suggestion",
    generatedAt: "2026-12-27T12:00:00.000Z",
    analyzedWord: "thoroughly",
    challengeCategory: "th_sounds",
    ipaSuggestion: "/ˈθʌr.ə.li/",
    accent: "General American",
    syllables: ["thor", "ough", "ly"],
    stressSuggestion: "Stress the first syllable.",
    articulationExplanation: "Put the tongue tip between the teeth for /θ/.",
    placement: { tongue: null, lips: null, jaw: null, airflow: null },
    frenchSpeakerDifficulties: [],
    confusableAlternative: "thorough",
    contrastNote: null,
    practiceSentence: null,
    ambiguityNote: null,
    uncertaintyNote: null,
    ...overrides,
  };
}

function sampleReference(): PronunciationReferenceClientResult {
  return {
    status: "resolved",
    word: "thoroughly",
    resolvedEntryId: "entry-1",
    ambiguousCandidateIds: [],
    issues: [],
    providers: [],
    entries: [
      {
        id: "entry-1",
        word: "thoroughly",
        grammaticalVariant: "adverb",
        sense: "completely",
        accent: {
          originalLabel: "US",
          targetAccent: "general_american",
          classification: "classified",
          unclassifiedReason: null,
        },
        transcription: { ipa: "/ˈθɜːr.oʊ.li/", type: "phonemic" },
        audio: { status: "absent", reason: "not_in_source" },
        source: {
          provider: "wiktionary",
          providerLabel: "Wiktionary",
          sourceUrl: "https://en.wiktionary.org/wiki/thoroughly",
          revision: "rev-1",
          retrievedAt: "2026-12-27T12:00:00.000Z",
          license: null,
          attribution: null,
        },
        validation: {
          state: "verified_reference",
          method: "source_reviewed",
          checkedAt: null,
          issues: [],
        },
      },
    ],
  };
}

function createAttempt(overrides: Partial<PendingPracticeAttempt> = {}): PendingPracticeAttempt {
  const context = capturePronunciationAttemptContext({
    word: "thoroughly",
    context: { accent: "ssbe", grammaticalVariant: "verb", sense: "to examine" },
    analysis: sampleAnalysis(),
    reference: sampleReference(),
    confusablePair: "thorough",
    tip: "Stress the first syllable.",
  });
  return {
    ...createPendingPracticeAttempt({
      attemptId: 1,
      clientEventId: "client-event-1",
      word: "thoroughly",
      snapshot: context.practiceSnapshot,
      recognitionAvailable: true,
    }),
    ...overrides,
  };
}

class FakeTrack implements MediaTrackLike {
  addEventListener(): void {}
  removeEventListener(): void {}
  stop(): void {}
}

class FakeStream implements MediaStreamLike {
  constructor(private readonly track: FakeTrack) {}
  getTracks(): MediaTrackLike[] {
    return [this.track];
  }
  getAudioTracks(): MediaTrackLike[] {
    return [this.track];
  }
}

class FakeMediaRecorder implements MediaRecorderLike {
  state: "inactive" | "recording" | "paused" = "inactive";
  readonly mimeType = "audio/webm";
  ondataavailable: MediaRecorderLike["ondataavailable"] = null;
  onstop: MediaRecorderLike["onstop"] = null;
  onerror: MediaRecorderLike["onerror"] = null;

  start(): void {
    this.state = "recording";
  }

  stop(): void {
    this.state = "inactive";
  }

  flushStop(): void {
    this.ondataavailable?.({ data: new Blob(["captured audio"], { type: this.mimeType }) });
    this.onstop?.();
  }
}

function createRecorderHarness() {
  const stream = new FakeStream(new FakeTrack());
  const timers = new Map<number, { handler: () => void; delay: number }>();
  let timerCounter = 0;
  const recorderHolder: { current: FakeMediaRecorder | null } = { current: null };

  class HarnessRecorder extends FakeMediaRecorder {
    constructor(_stream: MediaStreamLike, _options?: { mimeType?: string }) {
      super();
      recorderHolder.current = this;
    }
    static isTypeSupported(): boolean {
      return true;
    }
  }

  const environment: RecorderEnvironmentOverrides = {
    getUserMedia: async () => stream,
    MediaRecorder: HarnessRecorder,
    createObjectURL: () => "blob:test",
    revokeObjectURL: () => {},
    setTimeout: (handler, delay) => {
      const id = ++timerCounter;
      timers.set(id, { handler, delay });
      return id;
    },
    clearTimeout: (handle) => {
      timers.delete(handle as number);
    },
  };

  return {
    environment,
    timers,
    getRecorder: () => recorderHolder.current,
    runTimers: () => {
      const entries = [...timers.values()];
      timers.clear();
      for (const timer of entries) timer.handler();
    },
  };
}

interface FakeStoreOptions {
  initial?: StoredPracticeSessionRow[];
  insertFailure?: { message: string } | null;
  insertDelayMs?: number;
}

function createFakeStore(options: FakeStoreOptions = {}) {
  const rows: StoredPracticeSessionRow[] = [...(options.initial ?? [])];
  const calls: string[] = [];
  let insertFailure = options.insertFailure ?? null;
  let sequence = rows.length;

  const store: PronunciationHistoryStore = {
    async insertSession(row) {
      calls.push("insert");
      if (options.insertDelayMs) {
        await new Promise((resolve) => setTimeout(resolve, options.insertDelayMs));
      }
      if (insertFailure) return { data: null, error: insertFailure };
      sequence += 1;
      const saved: StoredPracticeSessionRow = {
        ...row,
        id: `session-${sequence}`,
        practiced_at: "2026-12-27T12:00:00.000Z",
      };
      rows.push(saved);
      return { data: saved, error: null };
    },
    async findSessionByClientEventId(userId, clientEventId) {
      calls.push("find");
      const found =
        rows.find((row) => row.user_id === userId && row.client_event_id === clientEventId) ?? null;
      return { data: found, error: null };
    },
    async listSessions(userId) {
      calls.push("list");
      return { data: rows.filter((row) => row.user_id === userId), error: null };
    },
  };

  return {
    store,
    rows,
    calls,
    setInsertFailure(error: { message: string } | null) {
      insertFailure = error;
    },
  };
}

function completedPendingAttempt(
  overrides: Partial<PendingPracticeAttempt> = {},
): PendingPracticeAttempt {
  let attempt = createAttempt(overrides);
  attempt = markPracticeAttemptRecordingCompleted(attempt);
  if (attempt.recognitionAvailable) {
    attempt = markPracticeAttemptEvaluationFinal(
      attempt,
      evaluateSpeechRecognitionEvent(recognitionEvent("thoroughly"), "thoroughly"),
    );
  }
  return attempt;
}

function insertRowFromAttempt(
  attempt: PendingPracticeAttempt,
  userId = "user-a",
): PronunciationPracticeSessionInsertRow {
  const input = buildCompletedPracticeSessionInput(attempt);
  assert.ok(input);
  return buildPracticeSessionInsertRow(userId, input);
}

describe("Pronunciation attempt synchronization and persistence", () => {
  test("1. SpeechRecognition ending before MediaRecorder is captured but not finalized early", () => {
    const coordinator = new PronunciationRecognitionCoordinator({
      word: "think",
      confusable: "sink",
      recognitionAvailable: true,
    });

    const afterResult = coordinator.onRecognitionResult(recognitionEvent("think"));
    assert.equal(afterResult.finalized, false);
    assert.equal(afterResult.evaluation, null);

    const afterEnd = coordinator.onRecognitionEnd();
    assert.equal(afterEnd.finalized, false);
    assert.equal(afterEnd.evaluation, null);

    const afterRecording = coordinator.onRecordingCompleted();
    assert.equal(afterRecording.finalized, true);
    assert.equal(afterRecording.evaluation?.outcome, "recognized_correctly");
    assert.equal(afterRecording.evaluation?.reason, "exact_match");
    assert.equal(
      mapEvaluationToLexicalOutcome(afterRecording.evaluation, true),
      "recognized_correctly",
    );

    // Repeated completion events never double-finalize or change the result.
    assert.deepEqual(coordinator.onRecordingCompleted(), afterRecording);
    assert.deepEqual(coordinator.onRecognitionEnd(), afterRecording);
  });

  test("2. MediaRecorder ending before SpeechRecognition waits for recognition completion", () => {
    const coordinator = new PronunciationRecognitionCoordinator({
      word: "think",
      confusable: "sink",
      recognitionAvailable: true,
    });

    const afterRecording = coordinator.onRecordingCompleted();
    assert.equal(afterRecording.finalized, false);

    const afterResult = coordinator.onRecognitionResult(recognitionEvent("think"));
    assert.equal(afterResult.finalized, false);

    const afterEnd = coordinator.onRecognitionEnd();
    assert.equal(afterEnd.finalized, true);
    assert.equal(afterEnd.evaluation?.outcome, "recognized_correctly");
  });

  test("3. SpeechRecognition no-speech yields an inconclusive take after recording finishes", () => {
    const coordinator = new PronunciationRecognitionCoordinator({
      word: "think",
      recognitionAvailable: true,
    });

    const errored = coordinator.onRecognitionError("no-speech");
    assert.equal(errored.finalized, false);
    assert.equal(errored.evaluation, null);

    const finalized = coordinator.onRecordingCompleted();
    assert.equal(finalized.finalized, true);
    assert.equal(finalized.evaluation?.outcome, "inconclusive");
    assert.equal(finalized.evaluation?.reason, "recognition_error");
    assert.equal(finalized.evaluation?.recognitionError, "no-speech");
    assert.equal(mapEvaluationToLexicalOutcome(finalized.evaluation, true), "inconclusive");
  });

  test("4. SpeechRecognition errors stay unavailable and never finalize before Recording", () => {
    const beforeStop = new PronunciationRecognitionCoordinator({
      word: "think",
      recognitionAvailable: true,
    });
    const earlyError = beforeStop.onRecognitionError("network");
    assert.equal(earlyError.finalized, false);
    const finalized = beforeStop.onRecordingCompleted();
    assert.equal(finalized.finalized, true);
    assert.equal(finalized.evaluation?.outcome, "inconclusive");
    assert.equal(finalized.evaluation?.reason, "recognition_error");
    assert.equal(finalized.evaluation?.recognitionError, "network");
    assert.equal(mapEvaluationToLexicalOutcome(finalized.evaluation, true), "unavailable");

    const afterStop = new PronunciationRecognitionCoordinator({
      word: "think",
      recognitionAvailable: true,
    });
    assert.equal(afterStop.onRecordingCompleted().finalized, false);
    const lateError = afterStop.onRecognitionError("audio-capture");
    assert.equal(lateError.finalized, true);
    assert.equal(lateError.evaluation?.recognitionError, "audio-capture");
    assert.equal(mapEvaluationToLexicalOutcome(lateError.evaluation, true), "unavailable");
  });

  test("5. no usable final lexical result yields inconclusive after completion or timeout", () => {
    const noResult = new PronunciationRecognitionCoordinator({
      word: "think",
      recognitionAvailable: true,
    });
    assert.equal(noResult.onRecordingCompleted().finalized, false);
    const ended = noResult.onRecognitionEnd();
    assert.equal(ended.finalized, true);
    assert.equal(ended.evaluation?.outcome, "inconclusive");
    assert.equal(ended.evaluation?.reason, "empty_transcript");
    assert.equal(mapEvaluationToLexicalOutcome(ended.evaluation, true), "inconclusive");

    const timedOut = new PronunciationRecognitionCoordinator({
      word: "think",
      recognitionAvailable: true,
    });
    assert.equal(timedOut.onRecordingCompleted().finalized, false);
    const afterTimeout = timedOut.onRecognitionStopTimeout();
    assert.equal(afterTimeout.finalized, true);
    assert.equal(afterTimeout.evaluation?.outcome, "inconclusive");
    assert.equal(mapEvaluationToLexicalOutcome(afterTimeout.evaluation, true), "inconclusive");

    const interimOnly = new PronunciationRecognitionCoordinator({
      word: "think",
      recognitionAvailable: true,
    });
    interimOnly.onRecognitionResult(recognitionEvent("think", false));
    interimOnly.onRecognitionEnd();
    const afterRecording = interimOnly.onRecordingCompleted();
    assert.equal(afterRecording.finalized, true);
    assert.equal(afterRecording.evaluation?.reason, "no_final_result");
    assert.equal(mapEvaluationToLexicalOutcome(afterRecording.evaluation, true), "inconclusive");
  });

  test("6. manual stop finalizes exactly once only after the recorder reports ready", () => {
    let attempt = createAttempt({ attemptId: 6 });
    const coordinator = new PronunciationRecognitionCoordinator({
      word: attempt.word,
      confusable: "thorough",
      recognitionAvailable: true,
    });

    const recordingState = { recorderStatus: "recording" as const, savePhase: "idle" as const };
    assert.equal(isPronunciationAttemptLocked(recordingState), true);
    assert.equal(canNavigateFromPronunciationAttempt(recordingState), false);

    coordinator.onRecognitionResult(recognitionEvent("thoroughly"));
    assert.equal(coordinator.onRecognitionEnd().finalized, false);

    // The user requests a manual stop, but the take is not complete yet.
    const stoppingState = {
      recorderStatus: "stopping" as const,
      savePhase: "idle" as const,
    };
    assert.equal(isPronunciationAttemptLocked(stoppingState), true);
    assert.equal(coordinator.getFinalization().finalized, false);
    assert.equal(buildCompletedPracticeSessionInput(attempt), null);

    attempt = markPracticeAttemptRecordingCompleted(attempt);
    assert.equal(buildCompletedPracticeSessionInput(attempt), null);

    const finalized = coordinator.onRecordingCompleted();
    assert.equal(finalized.finalized, true);
    assert.ok(finalized.evaluation);
    attempt = markPracticeAttemptEvaluationFinal(attempt, finalized.evaluation);
    const input = buildCompletedPracticeSessionInput(attempt);
    assert.ok(input);
    assert.equal(input.lexicalOutcome, "recognized_correctly");
  });

  test("7. automatic 30-second stop waits for the recorder to finish before finalizing", async () => {
    const harness = createRecorderHarness();
    const controller = new AudioRecordingController({ environment: harness.environment });
    assert.equal(await controller.start(), true);
    const recorder = harness.getRecorder();
    assert.ok(recorder);
    assert.equal(controller.getSnapshot().status, "recording");
    assert.equal([...harness.timers.values()][0]?.delay, MAX_RECORDING_MS);

    const coordinator = new PronunciationRecognitionCoordinator({
      word: "think",
      recognitionAvailable: true,
    });
    coordinator.onRecognitionResult(recognitionEvent("think"));
    coordinator.onRecognitionEnd();
    assert.equal(coordinator.getFinalization().finalized, false);

    // The max-duration timer only moves to stopping; the recorder has not
    // produced its result yet, so the evaluation must still wait.
    harness.runTimers();
    assert.equal(controller.getSnapshot().status, "stopping");
    assert.equal(coordinator.getFinalization().finalized, false);
    assert.equal(
      isPronunciationAttemptLocked({ recorderStatus: "stopping", savePhase: "idle" }),
      true,
    );

    recorder.flushStop();
    assert.equal(controller.getSnapshot().status, "ready");
    const finalized = coordinator.onRecordingCompleted();
    assert.equal(finalized.finalized, true);
    assert.equal(finalized.evaluation?.outcome, "recognized_correctly");
    controller.dispose();
  });

  test("8. context controls stay locked during recording and saving and unlock once resolved", () => {
    const lockedStates: PronunciationAttemptLifecycleState[] = [
      { recorderStatus: "requesting", savePhase: "idle" },
      { recorderStatus: "recording", savePhase: "idle" },
      { recorderStatus: "stopping", savePhase: "idle" },
      { recorderStatus: "ready", savePhase: "idle" },
      { recorderStatus: "ready", savePhase: "finalizing" },
      { recorderStatus: "ready", savePhase: "saving" },
      { recorderStatus: "ready", savePhase: "error" },
    ];
    for (const state of lockedStates) {
      assert.equal(isPronunciationAttemptLocked(state), true);
      assert.equal(canNavigateFromPronunciationAttempt(state), false);
      assert.equal(RECOGNITION_STOP_GRACE_MS > 0, true);
    }
    const unlockedStates: PronunciationAttemptLifecycleState[] = [
      { recorderStatus: "ready", savePhase: "saved" },
      { recorderStatus: "idle", savePhase: "idle" },
      { recorderStatus: "error", savePhase: "idle" },
    ];
    for (const state of unlockedStates) {
      assert.equal(isPronunciationAttemptLocked(state), false);
      assert.equal(canNavigateFromPronunciationAttempt(state), true);
    }

    const mutableContext = {
      accent: "ssbe" as const,
      grammaticalVariant: "verb",
      sense: "to examine",
    };
    const captured = capturePronunciationAttemptContext({
      word: "thoroughly",
      context: mutableContext,
      analysis: sampleAnalysis(),
      reference: sampleReference(),
      confusablePair: "thorough",
      tip: "Stress the first syllable.",
    });
    mutableContext.grammaticalVariant = "noun";
    mutableContext.sense = "changed";
    assert.equal(captured.practiceSnapshot.selectedAccent, "ssbe");
    assert.equal(captured.practiceSnapshot.grammaticalVariant, "verb");
    assert.equal(captured.practiceSnapshot.sense, "to examine");
  });

  test("9. the same frozen context feeds evaluation feedback and practice history", () => {
    const captured = capturePronunciationAttemptContext({
      word: "thoroughly",
      context: { accent: "ssbe", grammaticalVariant: "verb", sense: "to examine" },
      analysis: sampleAnalysis(),
      reference: sampleReference(),
      confusablePair: "thorough",
      tip: "Stress the first syllable.",
    });

    // Feedback uses the captured confusable/tip even if the live screen changed.
    const feedback = resolvePronunciationAttemptFeedback({ attemptId: 9, context: captured }, 9, {
      targetWord: "another-word",
      confusablePair: "other",
      tip: "Other tip",
    });
    assert.deepEqual(feedback, captured.feedback);
    const fallback = resolvePronunciationAttemptFeedback({ attemptId: 9, context: captured }, 10, {
      targetWord: "another-word",
      confusablePair: "other",
      tip: "Other tip",
    });
    assert.deepEqual(fallback, {
      targetWord: "another-word",
      confusablePair: "other",
      tip: "Other tip",
    });

    const evaluation = evaluateSpeechRecognitionEvent(recognitionEvent("thorough"), "thoroughly", {
      confusable: feedback.confusablePair,
    });
    assert.equal(evaluation.outcome, "recognized_differently");
    assert.equal(evaluation.matchedConfusable, true);

    let attempt = createPendingPracticeAttempt({
      attemptId: 9,
      clientEventId: "client-event-9",
      word: feedback.targetWord,
      snapshot: captured.practiceSnapshot,
      recognitionAvailable: true,
    });
    attempt = markPracticeAttemptRecordingCompleted(attempt);
    attempt = markPracticeAttemptEvaluationFinal(attempt, evaluation);
    const input = buildCompletedPracticeSessionInput(attempt);
    assert.ok(input);
    assert.equal(input.selectedAccent, "ssbe");
    assert.equal(input.grammaticalVariant, "verb");
    assert.equal(input.sense, "to examine");
    assert.equal(input.referenceStatus, "verified_reference");
    assert.equal(input.referenceSource, "Wiktionary");
    assert.equal(input.aiSuggestionAvailable, true);
    assert.equal(input.aiSuggestionIpa, "/ˈθʌr.ə.li/");
    assert.equal(input.lexicalOutcome, "recognized_differently");
    assert.equal(input.selectedAccent, captured.practiceSnapshot.selectedAccent);
    assert.equal(input.sense, captured.practiceSnapshot.sense);
  });

  test("10. navigation during an in-flight or failed save is blocked until saved", () => {
    const phases = ["idle", "finalizing", "saving", "error", "saved"] as const;
    const resolvable = phases.map((savePhase) => ({
      savePhase,
      canNavigate: canNavigateFromPronunciationAttempt({
        recorderStatus: "ready",
        savePhase,
      }),
    }));
    assert.deepEqual(
      resolvable.filter((entry) => entry.canNavigate).map((entry) => entry.savePhase),
      ["saved"],
    );
  });

  test("11. network failure during save keeps the attempt unsaved with no false confirmation", async () => {
    const fake = createFakeStore({ insertFailure: { message: "network unavailable" } });
    let attempt = completedPendingAttempt({ attemptId: 11, clientEventId: "client-event-11" });
    const row = insertRowFromAttempt(attempt);

    attempt = markPracticeAttemptSaving(attempt);
    assert.equal(attempt.saved, false);
    await assert.rejects(
      savePronunciationPracticeSessionWithStore(fake.store, row, new KeyedSingleFlight()),
      /network unavailable/,
    );
    attempt = markPracticeAttemptSaveFailed(attempt);
    assert.equal(attempt.saved, false);
    assert.equal(attempt.saving, false);
    assert.equal(fake.rows.length, 0);
    assert.ok(buildCompletedPracticeSessionInput(attempt));

    fake.setInsertFailure(null);
    const retryRow = insertRowFromAttempt(attempt);
    const retried = await savePronunciationPracticeSessionWithStore(
      fake.store,
      retryRow,
      new KeyedSingleFlight(),
    );
    attempt = markPracticeAttemptSaved(attempt);
    assert.equal(retried.alreadyExists, false);
    assert.equal(attempt.saved, true);
    assert.equal(fake.rows.length, 1);
  });

  test("12. retry reuses the same client_event_id without duplicating the session", async () => {
    const fake = createFakeStore({ insertFailure: { message: "temporary failure" } });
    let attempt = completedPendingAttempt({ attemptId: 12, clientEventId: "client-event-retry" });
    const firstRow = insertRowFromAttempt(attempt);
    const coordinator = new KeyedSingleFlight();

    await assert.rejects(
      savePronunciationPracticeSessionWithStore(fake.store, firstRow, coordinator),
      /temporary failure/,
    );
    attempt = markPracticeAttemptSaveFailed(markPracticeAttemptSaving(attempt));
    const retryInput = buildCompletedPracticeSessionInput(attempt);
    assert.ok(retryInput);
    assert.equal(retryInput.clientEventId, "client-event-retry");
    const retryRow = buildPracticeSessionInsertRow("user-a", retryInput);
    assert.equal(retryRow.client_event_id, firstRow.client_event_id);

    fake.setInsertFailure(null);
    const firstSuccess = await savePronunciationPracticeSessionWithStore(
      fake.store,
      retryRow,
      coordinator,
    );
    const duplicateAttempt = await savePronunciationPracticeSessionWithStore(
      fake.store,
      retryRow,
      coordinator,
    );
    assert.equal(fake.rows.length, 1);
    assert.equal(firstSuccess.session.id, duplicateAttempt.session.id);
    assert.equal(duplicateAttempt.alreadyExists, true);
  });

  test("13. a late server response after changing word or attempt is ignored", () => {
    const base = {
      attemptId: 1,
      attemptWord: "thoroughly",
      activeAttemptId: 1,
      pendingAttemptId: 1,
      currentWord: "thoroughly",
    };
    assert.equal(shouldApplyPracticeSaveResponse(base), true);
    assert.equal(shouldApplyPracticeSaveResponse({ ...base, currentWord: "particularly" }), false);
    assert.equal(shouldApplyPracticeSaveResponse({ ...base, activeAttemptId: 2 }), false);
    assert.equal(shouldApplyPracticeSaveResponse({ ...base, pendingAttemptId: null }), false);
    assert.equal(shouldApplyPracticeSaveResponse({ ...base, pendingAttemptId: 2 }), false);
    assert.equal(shouldApplyPracticeSaveResponse({ ...base, currentWord: "  thoroughly  " }), true);
  });

  test("14. logout or account switch during save cannot attribute the attempt elsewhere", async () => {
    const stored = await resolvePracticeAttemptSaveOwner({
      attemptId: 14,
      storedBinding: null,
      getAuthenticatedUserId: async () => "user-a",
    });
    assert.deepEqual(stored, { attemptId: 14, userId: "user-a" });

    const sameOwner = await resolvePracticeAttemptSaveOwner({
      attemptId: 14,
      storedBinding: stored,
      getAuthenticatedUserId: async () => "user-a",
    });
    assert.deepEqual(sameOwner, stored);

    let saves = 0;
    const retryAs = async (authenticatedUserId: string | null) => {
      await resolvePracticeAttemptSaveOwner({
        attemptId: 14,
        storedBinding: stored,
        getAuthenticatedUserId: async () => authenticatedUserId,
      });
      saves += 1;
    };

    await assert.rejects(retryAs(null), /signed in/i);
    await assert.rejects(retryAs("user-b"), /another account/i);
    assert.equal(saves, 0);

    // A binding from an old attempt id cannot leak into a new attempt.
    const otherAttempt = await resolvePracticeAttemptSaveOwner({
      attemptId: 15,
      storedBinding: stored,
      getAuthenticatedUserId: async () => "user-b",
    });
    assert.deepEqual(otherAttempt, { attemptId: 15, userId: "user-b" });
  });

  test("15. duplicate/in-flight saves never show success before the server confirms", async () => {
    const fake = createFakeStore({ insertDelayMs: 15 });
    let attempt = completedPendingAttempt({ attemptId: 15, clientEventId: "client-event-15" });
    const row = insertRowFromAttempt(attempt);
    const coordinator = new KeyedSingleFlight();

    attempt = markPracticeAttemptSaving(attempt);
    assert.equal(attempt.saved, false);
    assert.equal(buildCompletedPracticeSessionInput(attempt), null);

    const [first, second] = await Promise.all([
      savePronunciationPracticeSessionWithStore(fake.store, row, coordinator),
      savePronunciationPracticeSessionWithStore(fake.store, row, coordinator),
    ]);
    assert.equal(attempt.saved, false);
    assert.equal(first.session.id, second.session.id);
    assert.equal(fake.rows.length, 1);
    assert.equal(fake.calls.filter((call) => call === "insert").length, 1);

    attempt = markPracticeAttemptSaved(attempt);
    assert.equal(attempt.saved, true);
    assert.equal(attempt.saving, false);
  });
});
