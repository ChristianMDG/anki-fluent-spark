import { describe, it as test } from "node:test";
import { strict as assert } from "node:assert";
import {
  aggregatePronunciationHistory,
  buildCompletedPracticeSessionInput,
  buildPracticeContextSnapshot,
  buildPracticeSessionInsertRow,
  createPendingPracticeAttempt,
  mapEvaluationToLexicalOutcome,
  markPracticeAttemptEvaluationFinal,
  markPracticeAttemptRecordingCompleted,
  parsePracticeSessionRow,
  resolvePronunciationPracticeResume,
  type PronunciationPracticeContextSnapshot,
  type PronunciationPracticeSessionRecord,
} from "./pronunciation-history";
import type { PronunciationAnalysis } from "./pronunciation-analysis";
import {
  evaluateRecognitionError,
  evaluateSpeechRecognitionEvent,
  evaluateTranscript,
} from "./pronunciation-evaluation";
import type {
  PronunciationReferenceClientResult,
  PronunciationReferenceValidationState,
} from "./pronunciation-reference-view";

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
    frenchSpeakerDifficulties: ["Replacing /θ/ with /s/."],
    confusableAlternative: null,
    contrastNote: null,
    practiceSentence: "Check this thoroughly.",
    ambiguityNote: null,
    uncertaintyNote: null,
    ...overrides,
  };
}

function referenceResult(
  state: PronunciationReferenceValidationState,
  options: {
    status?: PronunciationReferenceClientResult["status"];
    resolvedEntryId?: string | null;
    providerLabel?: string;
  } = {},
): PronunciationReferenceClientResult {
  const status = options.status ?? "resolved";
  const resolvedEntryId =
    options.resolvedEntryId === undefined ? "entry-1" : options.resolvedEntryId;
  return {
    status,
    word: "thoroughly",
    resolvedEntryId,
    ambiguousCandidateIds: [],
    issues: [],
    providers: [],
    entries: [
      {
        id: "entry-1",
        word: "thoroughly",
        grammaticalVariant: null,
        sense: null,
        accent: {
          originalLabel: "US",
          targetAccent: "general_american",
          classification: "classified",
          unclassifiedReason: null,
        },
        transcription: { ipa: "/ˈθʌr.ə.li/", type: "phonemic" },
        audio: { status: "absent", reason: "not_in_source" },
        source: {
          provider: "wiktionary",
          providerLabel: options.providerLabel ?? "Wiktionary",
          sourceUrl: "https://en.wiktionary.org/wiki/thoroughly",
          revision: "rev-1",
          retrievedAt: "2026-12-27T12:00:00.000Z",
          license: null,
          attribution: null,
        },
        validation: {
          state,
          method: state === "verified_reference" ? "source_reviewed" : "derived_conversion",
          checkedAt: null,
          issues: [],
        },
      },
    ],
  };
}

function snapshot(
  overrides: Partial<PronunciationPracticeContextSnapshot> = {},
): PronunciationPracticeContextSnapshot {
  return {
    selectedAccent: null,
    grammaticalVariant: null,
    sense: null,
    referenceStatus: null,
    referenceSource: null,
    aiSuggestionAvailable: false,
    aiSuggestionIpa: null,
    ...overrides,
  };
}

function completedInput(args: {
  word?: string;
  clientEventId?: string;
  recognitionAvailable?: boolean;
  evaluation?: ReturnType<typeof evaluateTranscript> | null;
  snapshot?: PronunciationPracticeContextSnapshot;
}) {
  let attempt = createPendingPracticeAttempt({
    attemptId: 1,
    clientEventId: args.clientEventId ?? "event-valid-1",
    word: args.word ?? "thoroughly",
    snapshot: args.snapshot ?? snapshot(),
    recognitionAvailable: args.recognitionAvailable ?? true,
  });
  attempt = markPracticeAttemptRecordingCompleted(attempt);
  if (args.recognitionAvailable !== false) {
    attempt = markPracticeAttemptEvaluationFinal(
      attempt,
      args.evaluation ?? evaluateTranscript("thoroughly", "thoroughly"),
    );
  }
  return buildCompletedPracticeSessionInput(attempt);
}

function sessionRecord(
  overrides: Partial<PronunciationPracticeSessionRecord> = {},
): PronunciationPracticeSessionRecord {
  return {
    id: overrides.id ?? "session-1",
    word: overrides.word ?? "thoroughly",
    activity: "spoken_attempt",
    lexicalOutcome: overrides.lexicalOutcome ?? "recognized_correctly",
    practicedAt: overrides.practicedAt ?? "2026-12-01T10:00:00.000Z",
    selectedAccent: overrides.selectedAccent ?? null,
    grammaticalVariant: overrides.grammaticalVariant ?? null,
    sense: overrides.sense ?? null,
    referenceStatus: overrides.referenceStatus ?? null,
    referenceSource: overrides.referenceSource ?? null,
    aiSuggestionAvailable: overrides.aiSuggestionAvailable ?? false,
    aiSuggestionIpa: overrides.aiSuggestionIpa ?? null,
  };
}

describe("Pronunciation practice session model", () => {
  test("1. records a valid completed take as a practice session", () => {
    const input = completedInput({
      snapshot: snapshot({
        selectedAccent: "general_american",
        aiSuggestionAvailable: true,
        aiSuggestionIpa: "/ˈθʌr.ə.li/",
      }),
    });
    assert.ok(input);
    const row = buildPracticeSessionInsertRow("user-a", input);

    assert.equal(row.user_id, "user-a");
    assert.equal(row.client_event_id, "event-valid-1");
    assert.equal(row.word, "thoroughly");
    assert.equal(row.activity, "spoken_attempt");
    assert.equal(row.lexical_outcome, "recognized_correctly");
    assert.equal(row.selected_accent, "general_american");
    assert.equal(row.ai_suggestion_available, true);
    assert.equal(row.ai_suggestion_ipa, "/ˈθʌr.ə.li/");
    assert.equal("audio" in row, false);
    assert.equal("recording" in row, false);
  });

  test("2. does not record a consultation, analysis or unfinished/cancelled take", () => {
    const pending = createPendingPracticeAttempt({
      attemptId: 1,
      clientEventId: "event-consult",
      word: "thoroughly",
      snapshot: snapshot(),
      recognitionAvailable: true,
    });

    // Merely viewing/analysing creates no session; even an evaluation before a
    // completed recording is not enough.
    assert.equal(buildCompletedPracticeSessionInput(pending), null);
    const evaluatedOnly = markPracticeAttemptEvaluationFinal(
      pending,
      evaluateTranscript("thoroughly", "thoroughly"),
    );
    assert.equal(buildCompletedPracticeSessionInput(evaluatedOnly), null);

    const metadataOnly = buildPracticeContextSnapshot({
      context: { accent: "ssbe" },
      analysis: sampleAnalysis(),
      reference: referenceResult("verified_reference"),
    });
    assert.ok(metadataOnly);
    assert.equal(buildCompletedPracticeSessionInput(pending), null);
  });

  test("3. records a completed take without SpeechRecognition as explicitly not evaluated", () => {
    const input = completedInput({
      recognitionAvailable: false,
      snapshot: snapshot({
        aiSuggestionAvailable: true,
        aiSuggestionIpa: "/ˈθʌr.ə.li/",
      }),
    });
    assert.ok(input);
    assert.equal(input.lexicalOutcome, "unavailable");
    const row = buildPracticeSessionInsertRow("user-a", input);
    assert.equal(row.lexical_outcome, "unavailable");
    assert.equal(mapEvaluationToLexicalOutcome(null, false), "unavailable");
  });

  test("4. records an inconclusive evaluation explicitly", () => {
    const inconclusive = evaluateSpeechRecognitionEvent(null, "thoroughly");
    assert.equal(inconclusive.outcome, "inconclusive");
    const input = completedInput({ evaluation: inconclusive });
    assert.ok(input);
    assert.equal(input.lexicalOutcome, "inconclusive");

    const recognitionError = evaluateRecognitionError("network", "thoroughly");
    assert.equal(mapEvaluationToLexicalOutcome(recognitionError, true), "unavailable");
    const different = evaluateTranscript("thorough", "thoroughly");
    assert.equal(mapEvaluationToLexicalOutcome(different, true), "recognized_differently");
  });

  test("5. records a session without a documentary reference or ambiguous candidate", () => {
    const noReference = buildPracticeContextSnapshot({
      context: {},
      analysis: sampleAnalysis(),
      reference: referenceResult("verified_reference", {
        status: "not_found",
        resolvedEntryId: null,
      }),
    });
    assert.equal(noReference.referenceStatus, null);
    assert.equal(noReference.referenceSource, null);

    const ambiguous = buildPracticeContextSnapshot({
      context: {},
      analysis: null,
      reference: referenceResult("candidate_reference", {
        status: "ambiguous",
        resolvedEntryId: null,
      }),
    });
    assert.equal(ambiguous.referenceStatus, null);
    assert.equal(ambiguous.referenceSource, null);
    assert.equal(ambiguous.aiSuggestionAvailable, false);
    assert.equal(ambiguous.aiSuggestionIpa, null);

    const input = completedInput({ snapshot: noReference });
    assert.ok(input);
    const row = buildPracticeSessionInsertRow("user-a", input);
    assert.equal(row.reference_status, null);
    assert.equal(row.reference_source, null);
    assert.equal(row.lexical_outcome, "recognized_correctly");
  });

  test("6. preserves selected accent, grammatical variant, sense and reference metadata", () => {
    const ssbe = buildPracticeContextSnapshot({
      context: { accent: "ssbe", grammaticalVariant: "verb", sense: "to examine" },
      analysis: sampleAnalysis({ accent: "General American" }),
      reference: referenceResult("verified_reference", { providerLabel: "Wiktionary" }),
    });
    assert.deepEqual(ssbe, {
      selectedAccent: "ssbe",
      grammaticalVariant: "verb",
      sense: "to examine",
      referenceStatus: "verified_reference",
      referenceSource: "Wiktionary",
      aiSuggestionAvailable: true,
      aiSuggestionIpa: "/ˈθʌr.ə.li/",
    });

    const input = completedInput({ snapshot: ssbe });
    assert.ok(input);
    const row = buildPracticeSessionInsertRow("user-a", input);
    assert.equal(row.selected_accent, "ssbe");
    assert.equal(row.grammatical_variant, "verb");
    assert.equal(row.sense, "to examine");
    assert.equal(row.reference_status, "verified_reference");
    assert.equal(row.reference_source, "Wiktionary");
  });

  test("7. aggregates canonical words and session counts from history", () => {
    const history = aggregatePronunciationHistory([
      sessionRecord({ id: "1", word: "Thoroughly" }),
      sessionRecord({ id: "2", word: "  thoroughly  ", lexicalOutcome: "inconclusive" }),
      sessionRecord({ id: "3", word: "THOROUGHLY", lexicalOutcome: "unavailable" }),
      sessionRecord({ id: "4", word: "don’t stop", lexicalOutcome: "recognized_differently" }),
      sessionRecord({ id: "5", word: "don't   stop", lexicalOutcome: "recognized_correctly" }),
    ]);

    assert.equal(history.summary.totalSessions, 5);
    assert.equal(history.summary.wordsPracticed, 2);
    const thoroughly = history.words.find((word) => word.wordKey === "thoroughly");
    assert.ok(thoroughly);
    assert.equal(thoroughly.sessionCount, 3);
    assert.equal(thoroughly.outcomeCounts.recognizedCorrectly, 1);
    assert.equal(thoroughly.outcomeCounts.inconclusive, 1);
    assert.equal(thoroughly.outcomeCounts.unavailable, 1);
    const dontStop = history.words.find((word) => word.wordKey === "don't stop");
    assert.ok(dontStop);
    assert.equal(dontStop.sessionCount, 2);
    assert.equal(history.summary.outcomeCounts.recognizedDifferently, 1);
  });

  test("8. computes first and last practice dates and latest context/result", () => {
    const history = aggregatePronunciationHistory(
      [
        sessionRecord({
          id: "middle",
          practicedAt: "2026-12-10T10:00:00.000Z",
          lexicalOutcome: "inconclusive",
        }),
        sessionRecord({
          id: "last",
          practicedAt: "2026-12-20T10:00:00.000Z",
          lexicalOutcome: "recognized_differently",
          selectedAccent: "ssbe",
          sense: "to examine",
        }),
        sessionRecord({
          id: "first",
          practicedAt: "2026-12-01T10:00:00.000Z",
          lexicalOutcome: "recognized_correctly",
        }),
      ],
      new Date("2026-12-27T10:00:00.000Z"),
    );

    const word = history.words[0];
    assert.equal(word.firstPracticedAt, "2026-12-01T10:00:00.000Z");
    assert.equal(word.lastPracticedAt, "2026-12-20T10:00:00.000Z");
    assert.equal(word.lastLexicalOutcome, "recognized_differently");
    assert.equal(word.selectedAccent, "ssbe");
    assert.equal(word.sense, "to examine");
    assert.equal(history.summary.firstPracticedAt, "2026-12-01T10:00:00.000Z");
    assert.equal(history.summary.lastPracticedAt, "2026-12-20T10:00:00.000Z");
    assert.equal(history.summary.sessionsLast7Days, 1);
    assert.equal(history.summary.sessionsLast30Days, 3);
  });

  test("13. handles an empty history without inventing indicators", () => {
    const history = aggregatePronunciationHistory([], new Date("2026-12-27T10:00:00.000Z"));
    assert.deepEqual(history.words, []);
    assert.deepEqual(history.sessions, []);
    assert.deepEqual(history.summary, {
      wordsPracticed: 0,
      totalSessions: 0,
      sessionsLast7Days: 0,
      sessionsLast30Days: 0,
      outcomeCounts: {
        recognizedCorrectly: 0,
        recognizedDifferently: 0,
        inconclusive: 0,
        unavailable: 0,
      },
      firstPracticedAt: null,
      lastPracticedAt: null,
    });
  });

  test("14. reopens a practiced word from history using cache or a fresh analysis plan", () => {
    const history = aggregatePronunciationHistory([sessionRecord({ id: "1", word: "Thoroughly" })]);
    const word = history.words[0].word;

    const cachedPlan = resolvePronunciationPracticeResume(word, [
      { id: "cache-1", word_or_phrase: "  THOROUGHLY  " },
    ]);
    assert.equal(cachedPlan.kind, "cached");
    if (cachedPlan.kind === "cached") assert.equal(cachedPlan.item.id, "cache-1");

    const freshPlan = resolvePronunciationPracticeResume(word, [
      { id: "cache-2", word_or_phrase: "another word" },
    ]);
    assert.deepEqual(freshPlan, { kind: "analyse", word: "Thoroughly" });
  });

  test("parses rows defensively and rejects rows belonging to another user", () => {
    const raw = {
      id: "session-1",
      user_id: "user-a",
      word: "  Thoroughly ",
      activity: "spoken_attempt",
      practiced_at: "2026-12-20T10:00:00.000Z",
      lexical_outcome: "recognized_correctly",
      selected_accent: "general_american",
      grammatical_variant: "adverb",
      sense: null,
      reference_status: "verified_reference",
      reference_source: "Wiktionary",
      ai_suggestion_available: true,
      ai_suggestion_ipa: "/ˈθʌr.ə.li/",
    };
    const parsed = parsePracticeSessionRow(raw, "user-a");
    assert.ok(parsed);
    assert.equal(parsed.word, "Thoroughly");
    assert.equal(parsed.selectedAccent, "general_american");
    assert.equal(parsePracticeSessionRow(raw, "user-b"), null);
    assert.equal(parsePracticeSessionRow({ ...raw, lexical_outcome: "mastered" }), null);
    assert.equal(parsePracticeSessionRow({ ...raw, id: "" }), null);
  });
});
