import { describe, it as test } from "node:test";
import { strict as assert } from "node:assert";
import type { PronunciationAnalysis } from "./pronunciation-analysis";
import {
  applyPronunciationContextAnalysisFailure,
  applyPronunciationContextAnalysisSuccess,
  beginPronunciationContextChange,
  createPronunciationContextSession,
  getDisplayedPronunciationAnalysis,
  isCurrentPronunciationContextRequest,
  isPronunciationContextError,
  isPronunciationContextLoading,
} from "./pronunciation-context-session";
import {
  buildPronunciationReferenceLookupRequest,
  buildPronunciationReferenceQueryKey,
  hasPronunciationReferenceContext,
  normalizePronunciationReferenceContext,
} from "./pronunciation-reference-view";

const baseAnalysis = {
  analyzedWord: "water",
  ipaSuggestion: "/base/",
} as unknown as PronunciationAnalysis;
const refreshedAnalysis = {
  analyzedWord: "record",
  ipaSuggestion: "/refreshed/",
} as unknown as PronunciationAnalysis;
const staleAnalysis = {
  analyzedWord: "record",
  ipaSuggestion: "/stale/",
} as unknown as PronunciationAnalysis;

describe("pronunciation reference context and canonical keys", () => {
  test("normalizes the canonical key for word, accent, grammatical variant and sense", () => {
    const key = buildPronunciationReferenceQueryKey("  RECORD ", {
      accent: "general_american",
      grammaticalVariant: " Verb ",
      sense: "   To write down  ",
    });
    assert.deepEqual(key, [
      "pronunciation-reference",
      "record",
      "general_american",
      "verb",
      "to write down",
    ]);

    assert.deepEqual(
      buildPronunciationReferenceQueryKey("record", {
        grammaticalVariant: "verb",
        sense: "to write down",
      }),
      ["pronunciation-reference", "record", null, "verb", "to write down"],
    );
  });

  test("separates keys when word, accent, variant or sense differs", () => {
    const base = buildPronunciationReferenceQueryKey("record", {
      accent: "general_american",
      grammaticalVariant: "verb",
      sense: "to write down",
    });
    const variants = [
      buildPronunciationReferenceQueryKey("records", {
        accent: "general_american",
        grammaticalVariant: "verb",
        sense: "to write down",
      }),
      buildPronunciationReferenceQueryKey("record", {
        accent: "ssbe",
        grammaticalVariant: "verb",
        sense: "to write down",
      }),
      buildPronunciationReferenceQueryKey("record", {
        accent: "general_american",
        grammaticalVariant: "noun",
        sense: "to write down",
      }),
      buildPronunciationReferenceQueryKey("record", {
        accent: "general_american",
        grammaticalVariant: "verb",
        sense: "a written account",
      }),
      buildPronunciationReferenceQueryKey("record", {
        accent: "general_american",
        grammaticalVariant: "verb",
      }),
    ];

    for (const variant of variants) {
      assert.notDeepEqual(variant, base);
    }
  });

  test("drops empty or whitespace-only context parts instead of treating them as active", () => {
    assert.deepEqual(
      normalizePronunciationReferenceContext({
        grammaticalVariant: "   ",
        sense: " ",
      }),
      {},
    );
    assert.equal(hasPronunciationReferenceContext({ accent: undefined, sense: "  " }), false);
    assert.equal(hasPronunciationReferenceContext({ sense: "to write down" }), true);
    assert.deepEqual(
      buildPronunciationReferenceLookupRequest("  record  ", {
        accent: "ssbe",
        grammaticalVariant: "  noun ",
        sense: " ",
      }),
      {
        word: "record",
        accent: "ssbe",
        grammaticalVariant: "noun",
      },
    );
  });
});

describe("contextual pronunciation session", () => {
  test("starts idle so the base analysis remains visible without context", () => {
    const state = createPronunciationContextSession("record");
    assert.equal(state.status, "idle");
    assert.equal(state.analysis, null);
    assert.equal(isPronunciationContextLoading(state), false);
    assert.equal(isPronunciationContextError(state), false);
    assert.equal(getDisplayedPronunciationAnalysis(state, baseAnalysis), baseAnalysis);
  });

  test("clears the previous contextual analysis immediately on a context change", () => {
    let state = createPronunciationContextSession("record");
    const first = beginPronunciationContextChange(state, "record", {
      grammaticalVariant: "verb",
    });
    assert.ok(first.request);
    state = first.state;
    assert.equal(state.status, "loading");
    assert.equal(state.analysis, null);
    assert.equal(isPronunciationContextLoading(state), true);
    assert.equal(getDisplayedPronunciationAnalysis(state, baseAnalysis), null);

    const resolved = applyPronunciationContextAnalysisSuccess(state, first.request, {
      analysis: refreshedAnalysis,
      reference: null,
    });
    assert.equal(resolved.accepted, true);
    state = resolved.state;
    assert.equal(state.status, "resolved");
    assert.equal(getDisplayedPronunciationAnalysis(state, baseAnalysis), refreshedAnalysis);

    // Changing the sense while the same variant is active must immediately hide
    // the previous analysis, even before the new request settles.
    const second = beginPronunciationContextChange(state, "record", {
      grammaticalVariant: "verb",
      sense: "to write down",
    });
    assert.ok(second.request);
    state = second.state;
    assert.equal(state.analysis, null);
    assert.equal(state.status, "loading");
    assert.equal(getDisplayedPronunciationAnalysis(state, baseAnalysis), null);
    assert.notDeepEqual(second.request.contextKey, first.request.contextKey);
  });

  test("ignores a late response from an older context", () => {
    let state = createPronunciationContextSession("record");
    const first = beginPronunciationContextChange(state, "record", {
      grammaticalVariant: "verb",
    });
    state = first.state;
    const second = beginPronunciationContextChange(state, "record", {
      grammaticalVariant: "noun",
    });
    state = second.state;
    assert.ok(first.request && second.request);

    assert.equal(isCurrentPronunciationContextRequest(state, first.request), false);
    const late = applyPronunciationContextAnalysisSuccess(state, first.request, {
      analysis: staleAnalysis,
      reference: null,
    });
    assert.equal(late.accepted, false);
    assert.equal(late.state.analysis, null);

    const lateError = applyPronunciationContextAnalysisFailure(state, first.request, "old failure");
    assert.equal(lateError.accepted, false);
    assert.equal(lateError.state.status, "loading");

    const current = applyPronunciationContextAnalysisSuccess(state, second.request, {
      analysis: refreshedAnalysis,
      reference: null,
    });
    assert.equal(current.accepted, true);
    assert.equal(current.state.status, "resolved");
    assert.equal(current.state.analysis, refreshedAnalysis);
  });

  test("an error clears the old analysis and can still be superseded by a newer context", () => {
    let state = createPronunciationContextSession("record");
    const first = beginPronunciationContextChange(state, "record", {
      accent: "ssbe",
    });
    state = first.state;
    assert.ok(first.request);
    const failed = applyPronunciationContextAnalysisFailure(
      state,
      first.request,
      "Could not refresh",
    );
    assert.equal(failed.accepted, true);
    state = failed.state;
    assert.equal(state.status, "error");
    assert.equal(state.analysis, null);
    assert.equal(state.error, "Could not refresh");
    assert.equal(isPronunciationContextError(state), true);
    assert.equal(getDisplayedPronunciationAnalysis(state, baseAnalysis), null);

    const second = beginPronunciationContextChange(state, "record", {
      accent: "general_american",
    });
    assert.ok(second.request);
    state = second.state;
    assert.equal(state.status, "loading");
    assert.equal(state.error, null);
    assert.equal(isPronunciationContextError(state), false);
  });

  test("re-selecting the same normalized context is a no-op", () => {
    let state = createPronunciationContextSession("record");
    const first = beginPronunciationContextChange(state, "record", {
      grammaticalVariant: "verb",
      accent: "general_american",
    });
    state = first.state;
    const requestId = state.requestId;
    const repeated = beginPronunciationContextChange(state, " record ", {
      grammaticalVariant: " VERB ",
      accent: "general_american",
    });
    assert.equal(repeated.request, null);
    assert.equal(repeated.state, state);
    assert.equal(repeated.state.requestId, requestId);
    assert.equal(repeated.state.status, "loading");
  });

  test("clearing the active context returns to the base analysis without a request", () => {
    let state = createPronunciationContextSession("record");
    const first = beginPronunciationContextChange(state, "record", {
      grammaticalVariant: "verb",
    });
    state = first.state;
    const cleared = beginPronunciationContextChange(state, "record", {});
    assert.equal(cleared.request, null);
    state = cleared.state;
    assert.equal(state.status, "idle");
    assert.equal(state.analysis, null);
    assert.equal(isPronunciationContextLoading(state), false);
    assert.equal(getDisplayedPronunciationAnalysis(state, baseAnalysis), baseAnalysis);
  });

  test("changing the word creates a new key and rejects responses for the previous word", () => {
    let state = createPronunciationContextSession("record");
    const first = beginPronunciationContextChange(state, "record", {
      grammaticalVariant: "verb",
    });
    state = first.state;
    const nextWord = beginPronunciationContextChange(state, "present", {
      grammaticalVariant: "verb",
    });
    assert.ok(first.request && nextWord.request);
    assert.equal(nextWord.request.word, "present");
    assert.notDeepEqual(nextWord.request.contextKey, first.request.contextKey);
    const late = applyPronunciationContextAnalysisSuccess(nextWord.state, first.request, {
      analysis: staleAnalysis,
      reference: null,
    });
    assert.equal(late.accepted, false);
  });
});
