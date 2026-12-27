import { describe, it as test } from "node:test";
import { strict as assert } from "node:assert";
import {
  PRONUNCIATION_ANALYSIS_SYSTEM,
  normalizePronunciationKey,
  parseCachedPronunciationAnalysis,
  parsePronunciationAnalysis,
  PronunciationAnalysisError,
  pronunciationAnalysisFromCacheRow,
  type PronunciationAnalysis,
} from "./pronunciation-analysis";
import {
  PRONUNCIATION_CHALLENGES,
  createAiSuggestedIpa,
  isAiSuggestedPronunciationIpa,
  isVerifiedPronunciationIpa,
} from "./pronunciation-challenges";

function rawResponse(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    analyzedWord: "read",
    challengeCategory: "vowels",
    ipaSuggestion: "/riːd/",
    accent: "General American",
    syllables: ["read"],
    stressSuggestion: "One syllable; keep the vowel long /iː/.",
    articulationExplanation: "Pull the tongue back slightly and keep the vowel tense and long.",
    placement: {
      tongue: "Tongue slightly back and high for /iː/.",
      lips: "Lips relaxed, not tightly rounded.",
      jaw: null,
      airflow: "Continuous airflow through the mouth, with voicing.",
    },
    frenchSpeakerDifficulties: ["Confusing present /riːd/ with past /rɛd/."],
    confusableAlternative: "lead",
    contrastNote: "Both words change pronunciation depending on tense and meaning.",
    practiceSentence: "I read every day before work.",
    ambiguityNote: "Assumed present tense /riːd/; past tense is /rɛd/.",
    uncertaintyNote: "Isolated 'read' is a homograph; phrase context is required.",
    ...overrides,
  });
}

describe("AI pronunciation analysis validation", () => {
  test("parses a complete structured analysis and marks it as an AI suggestion", () => {
    const analysis = parsePronunciationAnalysis(rawResponse(), "read");

    assert.equal(analysis.source, "ai_suggestion");
    assert.equal(analysis.analyzedWord, "read");
    assert.equal(analysis.challengeCategory, "vowels");
    assert.equal(analysis.ipaSuggestion, "/riːd/");
    assert.equal(analysis.accent, "General American");
    assert.deepEqual(analysis.syllables, ["read"]);
    assert.equal(analysis.placement.tongue, "Tongue slightly back and high for /iː/.");
    assert.equal(analysis.placement.jaw, null);
    assert.equal(analysis.placement.airflow, "Continuous airflow through the mouth, with voicing.");
    assert.equal(analysis.confusableAlternative, "lead");
    assert.match(analysis.ambiguityNote ?? "", /present tense/);
    assert.match(analysis.uncertaintyNote ?? "", /homograph/);
  });

  test("handles missing optional fields and removes empty or placeholder values", () => {
    const analysis = parsePronunciationAnalysis(
      JSON.stringify({
        analyzedWord: "  thoroughly ",
        challengeCategory: "th_sounds",
        ipaSuggestion: "",
        accent: "unknown",
        stressSuggestion: "   ",
        articulationExplanation: "  Put the tongue tip gently between the teeth.  ",
        frenchSpeakerDifficulties: ["May substitute /s/ for /θ/."],
        confusableAlternative: "N/A",
        practiceSentence: "",
      }),
      "thoroughly",
    );

    assert.equal(analysis.analyzedWord, "thoroughly");
    assert.equal(analysis.ipaSuggestion, null);
    assert.equal(analysis.accent, null);
    assert.deepEqual(analysis.syllables, []);
    assert.equal(analysis.stressSuggestion, null);
    assert.equal(analysis.articulationExplanation, "Put the tongue tip gently between the teeth.");
    assert.deepEqual(analysis.placement, {
      tongue: null,
      lips: null,
      jaw: null,
      airflow: null,
    });
    assert.equal(analysis.confusableAlternative, null);
    assert.equal(analysis.contrastNote, null);
    assert.equal(analysis.practiceSentence, null);
    assert.equal(analysis.ambiguityNote, null);
    assert.equal(analysis.uncertaintyNote, null);
  });

  test("does not retain the target itself as a confusable alternative", () => {
    const analysis = parsePronunciationAnalysis(
      rawResponse({ analyzedWord: "think", confusableAlternative: "  THINK " }),
      "think",
    );
    assert.equal(analysis.confusableAlternative, null);
  });

  test("rejects malformed JSON and schema failures with user-friendly errors", () => {
    for (const raw of ["", "not json", '{"analyzedWord":"think"}']) {
      assert.throws(
        () => parsePronunciationAnalysis(raw, "think"),
        (error: unknown) => {
          assert.ok(error instanceof PronunciationAnalysisError);
          assert.doesNotMatch(error.message, /gateway|LOVABLE|stack|zod/i);
          return true;
        },
      );
    }

    const invalidPayloads: Record<string, unknown>[] = [
      { challengeCategory: "vowels" },
      { analyzedWord: "think", challengeCategory: "not_a_category" },
      { analyzedWord: "think", challengeCategory: "vowels", articulationExplanation: "   " },
      {
        analyzedWord: "think",
        challengeCategory: "vowels",
        articulationExplanation: "Tip",
        frenchSpeakerDifficulties: [],
      },
      {
        analyzedWord: "think",
        challengeCategory: "vowels",
        articulationExplanation: "Tip",
        frenchSpeakerDifficulties: ["Difficulty"],
        syllables: "think",
      },
      {
        analyzedWord: "think",
        challengeCategory: "vowels",
        articulationExplanation: "Tip",
        frenchSpeakerDifficulties: ["Difficulty"],
        placement: "tongue",
      },
    ];

    for (const payload of invalidPayloads) {
      assert.throws(() => parsePronunciationAnalysis(JSON.stringify(payload), "think"), {
        name: "PronunciationAnalysisError",
      });
    }
  });

  test("rejects an analysis for a different word than requested", () => {
    assert.throws(
      () => parsePronunciationAnalysis(rawResponse({ analyzedWord: "reed" }), "read"),
      (error: unknown) => {
        assert.ok(error instanceof PronunciationAnalysisError);
        assert.equal(error.code, "word_mismatch");
        assert.match(error.message, /different word/i);
        return true;
      },
    );
  });

  test("prompt enforces single AI suggestion, uncertainty and homograph rules", () => {
    assert.match(PRONUNCIATION_ANALYSIS_SYSTEM, /AI-generated pedagogical SUGGESTION/i);
    assert.match(PRONUNCIATION_ANALYSIS_SYSTEM, /Never present the same transcription as two/i);
    assert.match(PRONUNCIATION_ANALYSIS_SYSTEM, /invent a missing accent variant/i);
    assert.match(PRONUNCIATION_ANALYSIS_SYSTEM, /homograph/i);
    assert.match(PRONUNCIATION_ANALYSIS_SYSTEM, /not an evaluation of the learner's voice/i);
    assert.match(PRONUNCIATION_ANALYSIS_SYSTEM, /Use null instead of empty strings/i);
  });
});

describe("AI suggestion versus verified reference", () => {
  test("custom AI output never populates US or UK reference fields", () => {
    const analysis = parsePronunciationAnalysis(rawResponse(), "read");
    const ipa = createAiSuggestedIpa(analysis);

    assert.equal(ipa.source, "ai_suggestion");
    assert.equal(ipa.suggestion, analysis.ipaSuggestion);
    assert.equal(ipa.accent, analysis.accent);
    assert.match(ipa.note ?? "", /not a verified phonetic reference/i);
    assert.equal("us" in ipa, false);
    assert.equal("uk" in ipa, false);
    assert.equal(isAiSuggestedPronunciationIpa(ipa), true);
    assert.equal(isVerifiedPronunciationIpa(ipa), false);
  });

  test("built-in catalogue entries remain verified reference transcriptions", () => {
    for (const challenge of PRONUNCIATION_CHALLENGES) {
      assert.equal(isVerifiedPronunciationIpa(challenge.ipa), true, challenge.id);
      assert.equal(isAiSuggestedPronunciationIpa(challenge.ipa), false, challenge.id);
      if (isVerifiedPronunciationIpa(challenge.ipa)) {
        assert.ok(challenge.ipa.us.length > 0, challenge.id);
        assert.ok(challenge.ipa.uk.length > 0, challenge.id);
      }
    }
  });
});

describe("Pronunciation cache normalization and legacy mapping", () => {
  test("normalizes case and whitespace without turning % or _ into wildcards", () => {
    assert.equal(normalizePronunciationKey("  Thoroughly  "), "thoroughly");
    assert.equal(normalizePronunciationKey("Would   you\u00A0like"), "would you like");
    assert.equal(normalizePronunciationKey("50%_off"), "50%_off");
    assert.equal(normalizePronunciationKey("th%orough_ly"), "th%orough_ly");
  });

  test("validates stored analysis JSON and rejects mismatched, corrupt or tampered cache", () => {
    const parsed = parsePronunciationAnalysis(rawResponse(), "read");
    assert.equal(parsed.generatedAt, null);
    const stored = JSON.parse(JSON.stringify(parsed)) as Record<string, unknown>;

    assert.equal(parseCachedPronunciationAnalysis(stored, "READ")?.source, "ai_suggestion");
    assert.equal(parseCachedPronunciationAnalysis(stored, "lead"), null);
    assert.equal(parseCachedPronunciationAnalysis({ analyzedWord: "read" }, "read"), null);
    assert.equal(parseCachedPronunciationAnalysis("not json", "read"), null);

    const appStored = {
      ...stored,
      source: "ai_suggestion",
      generatedAt: "2026-12-23T12:00:00.000Z",
    };
    const cached = parseCachedPronunciationAnalysis(appStored, "read");
    assert.equal(cached?.source, "ai_suggestion");
    assert.equal(cached?.generatedAt, "2026-12-23T12:00:00.000Z");

    const tampered = { ...appStored, source: "verified_reference" };
    assert.equal(parseCachedPronunciationAnalysis(tampered, "read"), null);
  });

  test("maps legacy cached rows as unverified AI suggestions, never as accents", () => {
    const analysis = pronunciationAnalysisFromCacheRow(
      {
        word_or_phrase: "through",
        ipa: "/θruː/",
        challenge_category: "th_sounds",
        articulation_tip: "Put the tongue between the teeth.",
        confusable_alternative: "true",
        stress_note: "One syllable.",
        analysis: null,
      },
      "through",
    );

    assert.ok(analysis);
    assert.equal(analysis.source, "ai_suggestion");
    assert.equal(analysis.generatedAt, null);
    assert.equal(analysis.ipaSuggestion, "/θruː/");
    assert.equal(analysis.accent, null);
    assert.equal(analysis.analyzedWord, "through");
    assert.equal(analysis.confusableAlternative, "true");
    assert.match(analysis.uncertaintyNote ?? "", /legacy cached AI note/i);
    assert.match(analysis.uncertaintyNote ?? "", /not a verified accent reference/i);
    assert.deepEqual(analysis.syllables, []);
  });

  test("falls back to legacy mapping when stored analysis JSON is corrupt", () => {
    const row = {
      word_or_phrase: "think",
      ipa: "/θɪŋk/",
      challenge_category: "th_sounds",
      articulation_tip: "Tip.",
      confusable_alternative: null,
      stress_note: null,
      analysis: { analyzedWord: "think" } as unknown,
    };
    const analysis = pronunciationAnalysisFromCacheRow(row, "think") as PronunciationAnalysis;
    assert.equal(analysis.ipaSuggestion, "/θɪŋk/");
    assert.equal(analysis.source, "ai_suggestion");
  });
});
