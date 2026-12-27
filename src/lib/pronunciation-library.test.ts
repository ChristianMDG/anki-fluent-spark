import { describe, it as test } from "node:test";
import { strict as assert } from "node:assert";
import {
  AI_IPA_SUGGESTION_LABEL,
  buildCardUserMessage,
  findPronunciationAnalysisForCard,
  isAiSuggestedCardIpa,
  resolveCardIpa,
  type PronunciationAnalysisProvider,
} from "./pronunciation-library";
import { parsePronunciationAnalysis, type PronunciationAnalysis } from "./pronunciation-analysis";

function sampleAnalysis(overrides: Partial<PronunciationAnalysis> = {}): PronunciationAnalysis {
  return {
    source: "ai_suggestion",
    generatedAt: "2026-12-23T12:00:00.000Z",
    analyzedWord: "thoroughly",
    challengeCategory: "th_sounds",
    ipaSuggestion: "/ˈθʌr.ə.li/",
    accent: "General American",
    syllables: ["thor", "ough", "ly"],
    stressSuggestion: "Stress the first syllable.",
    articulationExplanation: "Put the tongue tip between the teeth for /θ/.",
    placement: { tongue: "Between the teeth.", lips: null, jaw: null, airflow: null },
    frenchSpeakerDifficulties: ["Replacing /θ/ with /s/."],
    confusableAlternative: "sorely",
    contrastNote: "Different initial consonant.",
    practiceSentence: "Check this thoroughly.",
    ambiguityNote: null,
    uncertaintyNote: null,
    ...overrides,
  };
}

function providerReturning(analysis: PronunciationAnalysis | null): {
  provider: PronunciationAnalysisProvider;
  calls: string[];
} {
  const calls: string[] = [];
  return {
    calls,
    provider: {
      async lookup(word) {
        calls.push(word);
        return { analysis, error: null };
      },
    },
  };
}

describe("Pronunciation analysis reuse in Library", () => {
  test("reuses the existing AI IPA and discards the card model's independent IPA", async () => {
    const existing = sampleAnalysis();
    const { provider, calls } = providerReturning(existing);

    const lookup = await findPronunciationAnalysisForCard(provider, "pronunciation", "Thoroughly ");
    assert.equal(lookup.analysis, existing);
    assert.deepEqual(calls, ["Thoroughly"]);

    const resolved = resolveCardIpa({
      cardAiIpa: "/wrong independent transcription/",
      pronunciationAnalysis: lookup.analysis,
    });
    assert.deepEqual(resolved, {
      ipa: "/ˈθʌr.ə.li/",
      provenance: "ai_suggestion",
      reusedPronunciationAnalysis: true,
    });
    assert.notEqual(resolved.ipa, "/wrong independent transcription/");
  });

  test("keeps null when the reused analysis has no transcription suggestion", () => {
    const resolved = resolveCardIpa({
      cardAiIpa: "/card model invented IPA/",
      pronunciationAnalysis: sampleAnalysis({ ipaSuggestion: null }),
    });
    assert.equal(resolved.ipa, null);
    assert.equal(resolved.provenance, "ai_suggestion");
    assert.equal(resolved.reusedPronunciationAnalysis, true);
  });

  test("preserves ai_suggestion provenance and never turns it into verified_reference", () => {
    const resolved = resolveCardIpa({
      cardAiIpa: "/riːd/",
      pronunciationAnalysis: sampleAnalysis(),
    });
    assert.equal(resolved.provenance, "ai_suggestion");
    assert.equal("verified_reference" in resolved, false);
    assert.equal(resolved.provenance === "ai_suggestion", true);
  });

  test("does not look up the cache for non-Pronunciation card sources", async () => {
    const { provider, calls } = providerReturning(sampleAnalysis());
    for (const sourceType of ["manual", "shadowing", "reading", "grammar", undefined, null]) {
      const lookup = await findPronunciationAnalysisForCard(provider, sourceType, "thoroughly");
      assert.equal(lookup.analysis, null);
      assert.equal(lookup.error, null);
    }
    assert.deepEqual(calls, []);
  });

  test("falls back to the card AI IPA when no Pronunciation analysis exists", async () => {
    const { provider } = providerReturning(null);
    const lookup = await findPronunciationAnalysisForCard(provider, "pronunciation", "new word");
    assert.equal(lookup.analysis, null);

    const resolved = resolveCardIpa({
      cardAiIpa: " /njuː wɜːd/ ",
      pronunciationAnalysis: lookup.analysis,
    });
    assert.deepEqual(resolved, {
      ipa: "/njuː wɜːd/",
      provenance: "ai_suggestion",
      reusedPronunciationAnalysis: false,
    });
  });

  test("handles cache lookup errors without throwing and falls back cleanly", async () => {
    const failedProvider: PronunciationAnalysisProvider = {
      async lookup() {
        return { analysis: null, error: { code: "PGRST000" } };
      },
    };
    const failedLookup = await findPronunciationAnalysisForCard(
      failedProvider,
      "pronunciation",
      "think",
    );
    assert.equal(failedLookup.analysis, null);
    assert.deepEqual(failedLookup.error, { code: "PGRST000" });

    const throwingProvider: PronunciationAnalysisProvider = {
      async lookup() {
        throw new Error("network down");
      },
    };
    const thrownLookup = await findPronunciationAnalysisForCard(
      throwingProvider,
      "pronunciation",
      "think",
    );
    assert.equal(thrownLookup.analysis, null);
    assert.deepEqual(thrownLookup.error, { code: "lookup_failed" });
  });

  test("works with a legacy-mapped analysis and preserves its uncertainty", () => {
    const legacyAnalysis = sampleAnalysis({
      ipaSuggestion: "/θruː/",
      syllables: [],
      accent: null,
      uncertaintyNote:
        "Legacy cached AI note: structured phonetic details were not stored and this transcription is not a verified accent reference.",
    });
    const resolved = resolveCardIpa({
      cardAiIpa: "/independent/",
      pronunciationAnalysis: legacyAnalysis,
    });
    assert.equal(resolved.ipa, "/θruː/");
    assert.equal(resolved.provenance, "ai_suggestion");
    assert.equal(resolved.reusedPronunciationAnalysis, true);
  });
});

describe("Library card prompt and IPA labels", () => {
  test("injects reused analysis as labelled AI context and forbids a second IPA", () => {
    const message = buildCardUserMessage("thoroughly", "B1", sampleAnalysis());
    assert.match(message, /Mot : thoroughly/);
    assert.match(message, /Niveau visé : B1/);
    assert.match(message, /suggestion pédagogique générée par IA, non vérifiée/);
    assert.match(message, /\/ˈθʌr\.ə\.li\//);
    assert.match(message, /Stress the first syllable/);
    assert.match(message, /Ne produis pas d'autre transcription/);
  });

  test("keeps the original prompt without analysis and handles missing IPA explicitly", () => {
    assert.equal(buildCardUserMessage("think"), "Mot : think");
    const withoutIpa = buildCardUserMessage(
      "think",
      undefined,
      sampleAnalysis({ ipaSuggestion: null, analyzedWord: "think" }),
    );
    assert.match(withoutIpa, /laisse la section IPA vide/);
  });

  test("labels Pronunciation-sourced card IPA as AI suggestion and leaves legacy cards alone", () => {
    assert.equal(isAiSuggestedCardIpa({ source_type: "pronunciation" }), true);
    assert.equal(isAiSuggestedCardIpa({ source_type: "manual" }), false);
    assert.equal(isAiSuggestedCardIpa({ source_type: null }), false);
    assert.equal(isAiSuggestedCardIpa({}), false);
    assert.match(AI_IPA_SUGGESTION_LABEL, /not a verified reference/i);
  });

  test("reuse path accepts a parsed AI analysis exactly like the Pronunciation response", () => {
    const raw = JSON.stringify({
      analyzedWord: "read",
      challengeCategory: "vowels",
      ipaSuggestion: "/riːd/",
      accent: "General American",
      syllables: ["read"],
      stressSuggestion: null,
      articulationExplanation: "Keep the vowel long and tense.",
      placement: { tongue: null, lips: null, jaw: null },
      frenchSpeakerDifficulties: ["May confuse present and past."],
      confusableAlternative: "lead",
      contrastNote: "Different vowel and context.",
      practiceSentence: "I read every day.",
      ambiguityNote: "Assumed present tense.",
      uncertaintyNote: "Homograph; context matters.",
    });
    const analysis = parsePronunciationAnalysis(raw, "read");
    const resolved = resolveCardIpa({ cardAiIpa: "/rɛd/", pronunciationAnalysis: analysis });
    assert.equal(resolved.ipa, "/riːd/");
    assert.equal(resolved.provenance, "ai_suggestion");
  });
});
