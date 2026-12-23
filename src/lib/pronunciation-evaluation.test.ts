import { describe, it as test } from "node:test";
import { strict as assert } from "node:assert";
import {
  evaluateRecognitionError,
  evaluateSpeechRecognitionEvent,
  evaluateTranscript,
  normalizeRecognitionConfidence,
  normalizeTranscript,
} from "./pronunciation-evaluation";

interface RawAlternative {
  transcript?: unknown;
  confidence?: unknown;
}

function makeEvent(
  alternatives: RawAlternative[],
  options: { isFinal?: unknown; resultIndex?: number } = {},
): { resultIndex: number; results: Record<string, unknown> } {
  const result: Record<string, unknown> = {
    length: alternatives.length,
    isFinal: options.isFinal ?? true,
  };
  alternatives.forEach((alternative, index) => {
    result[String(index)] = alternative;
  });
  return {
    resultIndex: options.resultIndex ?? 0,
    results: { length: 1, 0: result },
  };
}

describe("Pronunciation lexical evaluation", () => {
  test("accepts exact equality only after normalization", () => {
    const evaluation = evaluateTranscript("think", "think", { confidence: 0.98 });
    assert.equal(evaluation.outcome, "recognized_correctly");
    assert.equal(evaluation.reason, "exact_match");
    assert.equal(evaluation.transcript, "think");
    assert.equal(evaluation.confidence, 0.98);
    assert.equal(evaluation.matchedConfusable, false);
  });

  test("normalizes case, punctuation, symbols and extra whitespace", () => {
    assert.equal(normalizeTranscript("  THINK!!!  "), "think");
    assert.equal(normalizeTranscript("Think..."), "think");
    assert.equal(normalizeTranscript("  think\tabout\n  it  "), "think about it");
    assert.equal(normalizeTranscript("think\u00A0about\u200B it"), "think about it");
    assert.equal(normalizeTranscript("😀"), "");
    assert.equal(normalizeTranscript(42), "");
    assert.equal(normalizeTranscript(null), "");
    assert.equal(normalizeTranscript(undefined), "");

    const evaluation = evaluateSpeechRecognitionEvent(
      makeEvent([{ transcript: "  THINK!!!  ", confidence: 0.9 }]),
      "think",
    );
    assert.equal(evaluation.outcome, "recognized_correctly");
  });

  test("preserves word boundaries for apostrophes and hyphens", () => {
    assert.equal(normalizeTranscript("we're"), normalizeTranscript("we’re"));
    assert.notEqual(normalizeTranscript("we're"), normalizeTranscript("were"));
    assert.equal(normalizeTranscript("up-to-date"), normalizeTranscript("up to date"));
    assert.notEqual(normalizeTranscript("re-cord"), normalizeTranscript("record"));
  });

  test("does not treat partial or containing transcripts as correct", () => {
    for (const transcript of ["I think", "think so", "thinking", "thinker", "thing", "I think."]) {
      const evaluation = evaluateTranscript(transcript, "think");
      assert.equal(evaluation.outcome, "recognized_differently", transcript);
      assert.equal(evaluation.reason, "different_transcript");
    }
  });

  test("flags an exact confusable match without calling it correct", () => {
    const evaluation = evaluateTranscript("sink", "think", { confusable: "sink" });
    assert.equal(evaluation.outcome, "recognized_differently");
    assert.equal(evaluation.matchedConfusable, true);
    assert.equal(evaluation.transcript, "sink");

    const unrelated = evaluateTranscript("banana", "think", { confusable: "sink" });
    assert.equal(unrelated.outcome, "recognized_differently");
    assert.equal(unrelated.matchedConfusable, false);
  });

  test("uses ranked recognition alternatives", () => {
    const evaluation = evaluateSpeechRecognitionEvent(
      makeEvent([
        { transcript: "sink", confidence: 0.88 },
        { transcript: "think", confidence: 0.61 },
      ]),
      "think",
      { confusable: "sink" },
    );
    assert.equal(evaluation.outcome, "recognized_correctly");
    assert.equal(evaluation.reason, "alternative_match");
    assert.equal(evaluation.transcript, "think");
    assert.equal(evaluation.matchedConfusable, false);
    assert.equal(evaluation.alternatives.length, 2);
    assert.equal(evaluation.alternatives[0].matchesExpected, false);
    assert.equal(evaluation.alternatives[0].matchesConfusable, true);
    assert.equal(evaluation.alternatives[1].matchesExpected, true);
  });

  test("reports a differing transcript when no alternative matches", () => {
    const evaluation = evaluateSpeechRecognitionEvent(
      makeEvent([
        { transcript: "banana", confidence: 0.8 },
        { transcript: "sink", confidence: 0.4 },
      ]),
      "think",
      { confusable: "sink" },
    );
    assert.equal(evaluation.outcome, "recognized_differently");
    assert.equal(evaluation.matchedConfusable, true);
    assert.equal(evaluation.transcript, "sink");
    assert.equal(evaluation.alternatives.length, 2);
  });

  test("combines multiple final recognition results without substring matching", () => {
    const combinedCorrect = evaluateSpeechRecognitionEvent(
      {
        resultIndex: 1,
        results: {
          length: 2,
          0: { length: 1, isFinal: true, 0: { transcript: "rock", confidence: 0.9 } },
          1: { length: 1, isFinal: true, 0: { transcript: "and roll", confidence: 0.8 } },
        },
      },
      "rock and roll",
    );
    assert.equal(combinedCorrect.outcome, "recognized_correctly");
    assert.equal(combinedCorrect.reason, "exact_match");
    assert.equal(combinedCorrect.transcript, "rock and roll");

    const extraWord = evaluateSpeechRecognitionEvent(
      {
        resultIndex: 1,
        results: {
          length: 2,
          0: { length: 1, isFinal: true, 0: { transcript: "I", confidence: 0.9 } },
          1: { length: 1, isFinal: true, 0: { transcript: "think", confidence: 0.9 } },
        },
      },
      "think",
    );
    assert.equal(extraWord.outcome, "recognized_differently");
  });

  test("returns inconclusive for empty or missing transcripts", () => {
    assert.equal(evaluateTranscript("", "think").outcome, "inconclusive");
    assert.equal(evaluateTranscript("   ", "think").reason, "empty_transcript");
    assert.equal(evaluateTranscript("...", "think").reason, "empty_transcript");
    assert.equal(evaluateTranscript(123, "think").reason, "empty_transcript");

    assert.equal(
      evaluateSpeechRecognitionEvent(makeEvent([{ transcript: "   " }]), "think").reason,
      "empty_transcript",
    );
    assert.equal(
      evaluateSpeechRecognitionEvent({ results: { length: 0 } }, "think").outcome,
      "inconclusive",
    );
    assert.equal(evaluateSpeechRecognitionEvent(null, "think").outcome, "inconclusive");
  });

  test("does not evaluate interim-only recognition results", () => {
    const evaluation = evaluateSpeechRecognitionEvent(
      makeEvent([{ transcript: "think", confidence: 0.99 }], { isFinal: false }),
      "think",
    );
    assert.equal(evaluation.outcome, "inconclusive");
    assert.equal(evaluation.reason, "no_final_result");
  });

  test("accepts a final transcript without exploitable confidence", () => {
    const noConfidence = evaluateSpeechRecognitionEvent(
      makeEvent([{ transcript: "think" }]),
      "think",
    );
    assert.equal(noConfidence.outcome, "recognized_correctly");
    assert.equal(noConfidence.confidence, null);

    for (const confidence of [Number.NaN, Number.POSITIVE_INFINITY, -0.1, 1.1, "0.9", null]) {
      const evaluation = evaluateSpeechRecognitionEvent(
        makeEvent([{ transcript: "think", confidence }]),
        "think",
      );
      assert.equal(evaluation.outcome, "recognized_correctly");
      assert.equal(evaluation.confidence, null);
    }
    assert.equal(normalizeRecognitionConfidence(0), 0);
    assert.equal(normalizeRecognitionConfidence(1), 1);
    assert.equal(normalizeRecognitionConfidence(undefined), null);
  });

  test("keeps high browser confidence as recognition metadata only", () => {
    const evaluation = evaluateSpeechRecognitionEvent(
      makeEvent([{ transcript: "think", confidence: 0.99 }]),
      "think",
    );
    assert.equal(evaluation.outcome, "recognized_correctly");
    assert.equal(evaluation.confidence, 0.99);
    assert.equal(evaluation.reason, "exact_match");
  });

  test("handles malformed events and alternatives without throwing", () => {
    const malformedInputs: unknown[] = [
      "not an event",
      {},
      { results: null },
      { results: { length: -1 } },
      { results: { length: "1", 0: { length: 1, isFinal: true, 0: { transcript: "think" } } } },
      { results: { length: 1, 0: null } },
      { results: { length: 1, 0: { length: 0, isFinal: true } } },
      {
        results: {
          length: 1,
          0: { length: 1, isFinal: true, 0: { transcript: 42 } },
        },
      },
      {
        results: {
          length: 1,
          0: { length: 1, isFinal: "yes", 0: { transcript: "think" } },
        },
      },
    ];

    for (const input of malformedInputs) {
      const evaluation = evaluateSpeechRecognitionEvent(input, "think");
      assert.equal(evaluation.outcome, "inconclusive");
      assert.equal(evaluation.reason, "malformed_result");
    }
  });

  test("turns recognition errors and invalid expected answers into inconclusive", () => {
    const error = evaluateRecognitionError("not-allowed", "think");
    assert.equal(error.outcome, "inconclusive");
    assert.equal(error.reason, "recognition_error");
    assert.equal(error.recognitionError, "not-allowed");

    const invalidExpected = evaluateTranscript("think", "!!!");
    assert.equal(invalidExpected.outcome, "inconclusive");
    assert.equal(invalidExpected.reason, "invalid_expected");
  });
});
