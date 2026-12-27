import { describe, it as test } from "node:test";
import { strict as assert } from "node:assert";
import {
  CardSaveCoordinator,
  beginPronunciationSave,
  buildPronunciationCardSaveRequest,
  buildPronunciationCardSourceContext,
  createPronunciationLibrarySaveState,
  isPronunciationLibrarySource,
  resolvePronunciationExistingCheck,
  resolvePronunciationExistingCheckFailure,
  resolvePronunciationSaveError,
  resolvePronunciationSaveSuccess,
  savePronunciationCard,
  type CardIdWordRow,
} from "./pronunciation-library-save";
import {
  buildCardWordLookupPattern,
  escapeLikePattern,
  findMatchingCard,
  normalizeCardWordKey,
} from "./card-dedup";
import { parsePronunciationAnalysis, type PronunciationAnalysis } from "./pronunciation-analysis";
import {
  findPronunciationAnalysisForCard,
  isAiSuggestedCardIpa,
  resolveCardIpa,
} from "./pronunciation-library";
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
  accentTarget: "general_american" | "ssbe" = "general_american",
): PronunciationReferenceClientResult {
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
        grammaticalVariant: null,
        sense: null,
        accent: {
          originalLabel: accentTarget === "general_american" ? "US" : "UK",
          targetAccent: accentTarget,
          classification: "classified",
          unclassifiedReason: null,
        },
        transcription: { ipa: "/ˈθʌr.ə.li/", type: "phonemic" },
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
          state,
          method: state === "verified_reference" ? "source_reviewed" : "derived_conversion",
          checkedAt: null,
          issues: [],
        },
      },
    ],
  };
}

interface FakeCard extends CardIdWordRow {
  [key: string]: unknown;
}

function createFakeStore(initial: FakeCard[] = []) {
  const cards: FakeCard[] = [...initial];
  const counters = { find: 0, insert: 0 };
  let insertError: Error | null = null;
  return {
    cards,
    counters,
    setInsertError(error: Error | null) {
      insertError = error;
    },
    async findExistingCard(_userId: string, word: string): Promise<FakeCard | null> {
      counters.find += 1;
      return findMatchingCard(cards, word);
    },
    async insertCard(_userId: string, payload: Record<string, unknown>): Promise<FakeCard> {
      counters.insert += 1;
      if (insertError) throw insertError;
      const card: FakeCard = {
        ...payload,
        id: `card-${cards.length + 1}`,
        word: String(payload.word ?? ""),
      };
      cards.push(card);
      return card;
    },
  };
}

function payloadFromAnalysis(word: string, analysis: PronunciationAnalysis | null) {
  const ipa = resolveCardIpa({
    cardAiIpa: "/card model fallback/",
    pronunciationAnalysis: analysis,
  });
  return {
    user_id: "user-1",
    word,
    ipa: ipa.ipa,
    source_type: "pronunciation",
    source_ref: word,
    source_context: buildPronunciationCardSourceContext({ analysis }),
  };
}

describe("Pronunciation Library save", () => {
  test("1. adds a card without SpeechRecognition", async () => {
    const store = createFakeStore();
    const request = buildPronunciationCardSaveRequest({
      word: "thoroughly",
      analysis: sampleAnalysis(),
    });
    const outcome = await savePronunciationCard({
      userId: "user-1",
      word: request.word,
      coordinator: new CardSaveCoordinator(),
      findExistingCard: store.findExistingCard,
      insertCard: store.insertCard,
      buildCardPayload: async () => ({
        ...payloadFromAnalysis(request.word, request.pronunciationAnalysis ?? null),
        source_context: request.sourceContext,
      }),
    });

    assert.equal(outcome.alreadyExists, false);
    assert.equal(outcome.card.word, "thoroughly");
    assert.equal(store.counters.insert, 1);
    assert.equal(store.cards.length, 1);
    assert.equal(store.cards[0].source_type, "pronunciation");
  });

  test("2. adds a card without any audio recording", async () => {
    const store = createFakeStore();
    const request = buildPronunciationCardSaveRequest({ word: "would you" });

    assert.equal("audio" in request, false);
    assert.equal("recording" in request, false);

    const outcome = await savePronunciationCard({
      userId: "user-1",
      word: request.word,
      coordinator: new CardSaveCoordinator(),
      findExistingCard: store.findExistingCard,
      insertCard: store.insertCard,
      buildCardPayload: async () => ({
        ...payloadFromAnalysis(request.word, null),
        source_context: request.sourceContext,
      }),
    });

    assert.equal(outcome.alreadyExists, false);
    assert.equal(outcome.card.word, "would you");
    assert.equal(store.cards.length, 1);
  });

  test("3. adds a card after an inconclusive evaluation without evaluation input", () => {
    let state = createPronunciationLibrarySaveState("thoroughly");
    state = resolvePronunciationExistingCheck(state, "thoroughly", null);
    assert.equal(state.status, "ready");

    const started = beginPronunciationSave(state, "thoroughly");
    assert.equal(started.allowed, true);
    assert.equal(started.state.status, "saving");

    const saved = resolvePronunciationSaveSuccess(started.state, "thoroughly", {
      card: { id: "card-1", word: "thoroughly" },
      alreadyExists: false,
    });
    assert.equal(saved.status, "saved");
    assert.equal(saved.cardId, "card-1");
    assert.equal(saved.error, null);
  });

  test("4. preserves a verified documentary reference without promoting the AI suggestion", () => {
    const analysis = sampleAnalysis({ ipaSuggestion: "/ˈθʌr.ə.li/" });
    const reference = referenceResult("verified_reference", "general_american");
    const context = buildPronunciationCardSourceContext({ analysis, reference });

    assert.match(context, /Documentary reference \(verified_reference\)/);
    assert.match(context, /provider: Wiktionary/);
    assert.match(context, /accent: General American \(US\)/);
    assert.match(context, /IPA: \/ˈθʌr\.ə\.li\//);
    assert.match(context, /IPA origin: AI suggestion \(unverified; not a verified reference\)/);
    assert.match(context, /AI IPA suggestion: \/ˈθʌr\.ə\.li\/ \(unverified\)/);

    const resolved = resolveCardIpa({ cardAiIpa: "/ignored/", pronunciationAnalysis: analysis });
    assert.equal(resolved.provenance, "ai_suggestion");
    assert.equal(resolved.reusedPronunciationAnalysis, true);
  });

  test("4b. derived references keep their non-verified state in the saved context", () => {
    const context = buildPronunciationCardSourceContext({
      analysis: sampleAnalysis(),
      reference: referenceResult("derived_reference", "ssbe"),
    });
    assert.match(context, /Documentary reference \(derived_reference\)/);
    assert.match(context, /accent: SSBE \(UK\)/);
    assert.doesNotMatch(context, /Documentary reference \(verified_reference\)/);
  });

  test("5. uses the Gemini suggestion alone and labels it as an unverified AI suggestion", () => {
    const analysis = sampleAnalysis();
    const request = buildPronunciationCardSaveRequest({ word: "thoroughly", analysis });

    assert.equal(request.pronunciationAnalysis, analysis);
    assert.match(request.sourceContext, /AI IPA suggestion: \/ˈθʌr\.ə\.li\/ \(unverified\)/);
    assert.match(request.sourceContext, /AI-suggested accent: General American \(unverified\)/);
    assert.doesNotMatch(request.sourceContext, /Documentary reference/);

    const parsed = parsePronunciationAnalysis(JSON.stringify(analysis), "thoroughly");
    assert.equal(parsed?.source, "ai_suggestion");
  });

  test("6. stores the pronunciation provenance on the created card", async () => {
    const store = createFakeStore();
    const request = buildPronunciationCardSaveRequest({
      word: "thoroughly",
      analysis: sampleAnalysis(),
    });

    const outcome = await savePronunciationCard({
      userId: "user-1",
      word: request.word,
      coordinator: new CardSaveCoordinator(),
      findExistingCard: store.findExistingCard,
      insertCard: store.insertCard,
      buildCardPayload: async () => ({
        ...payloadFromAnalysis(request.word, request.pronunciationAnalysis ?? null),
        source_context: request.sourceContext,
      }),
    });

    assert.equal(outcome.card.source_type, "pronunciation");
    assert.equal(outcome.card.source_ref, "thoroughly");
    assert.match(String(outcome.card.source_context), /Pronunciation practice/);
  });

  test("7. preserves selected accent, grammatical variant and sense without mixing US and SSBE", () => {
    const usContext = buildPronunciationCardSourceContext({
      context: { accent: "general_american", grammaticalVariant: "noun", sense: "complete check" },
      analysis: sampleAnalysis({ accent: null }),
    });
    assert.match(usContext, /Selected accent: General American \(US\)/);
    assert.match(usContext, /Selected grammatical variant: noun/);
    assert.match(usContext, /Selected sense: complete check/);
    assert.doesNotMatch(usContext, /Selected accent: SSBE \(UK\)/);

    const ssbeContext = buildPronunciationCardSourceContext({
      context: { accent: "ssbe", grammaticalVariant: "verb", sense: "to examine" },
      analysis: sampleAnalysis({ accent: "General American" }),
    });
    assert.match(ssbeContext, /Selected accent: SSBE \(UK\)/);
    assert.match(ssbeContext, /Selected grammatical variant: verb/);
    assert.match(ssbeContext, /Selected sense: to examine/);
    assert.match(ssbeContext, /AI-suggested accent: General American \(unverified\)/);
    assert.doesNotMatch(ssbeContext, /Selected accent: General American \(US\)/);
  });

  test("8. does not fabricate IPA when the AI analysis has none", async () => {
    const analysis = sampleAnalysis({ ipaSuggestion: null, analyzedWord: "mischievous" });
    const resolved = resolveCardIpa({
      cardAiIpa: "/card model invented IPA/",
      pronunciationAnalysis: analysis,
    });
    assert.equal(resolved.ipa, null);

    const request = buildPronunciationCardSaveRequest({ word: "mischievous", analysis });
    assert.match(request.sourceContext, /AI IPA suggestion: none provided \(no IPA fabricated\)/);
    assert.doesNotMatch(request.sourceContext, /\/[^/]+\//);

    const store = createFakeStore();
    await savePronunciationCard({
      userId: "user-1",
      word: request.word,
      coordinator: new CardSaveCoordinator(),
      findExistingCard: store.findExistingCard,
      insertCard: store.insertCard,
      buildCardPayload: async () => {
        const payload = payloadFromAnalysis("mischievous", analysis);
        return { ...payload, source_context: request.sourceContext };
      },
    });
    assert.equal(store.cards[0].ipa, null);
  });

  test("9. reports an existing card without generating or inserting a duplicate", async () => {
    const store = createFakeStore([
      { id: "existing-1", word: "Thoroughly", source_type: "pronunciation" },
    ]);
    let generationCalls = 0;

    const outcome = await savePronunciationCard({
      userId: "user-1",
      word: "  THOROUGHLY  ",
      coordinator: new CardSaveCoordinator(),
      findExistingCard: store.findExistingCard,
      insertCard: store.insertCard,
      buildCardPayload: async () => {
        generationCalls += 1;
        return payloadFromAnalysis("thoroughly", sampleAnalysis());
      },
    });

    assert.equal(outcome.alreadyExists, true);
    assert.equal(outcome.card.id, "existing-1");
    assert.equal(generationCalls, 0);
    assert.equal(store.counters.insert, 0);
    assert.equal(store.cards.length, 1);

    const state = resolvePronunciationExistingCheck(
      createPronunciationLibrarySaveState("thoroughly"),
      "thoroughly",
      outcome.card,
    );
    assert.equal(state.status, "already_present");
    assert.equal(state.cardId, "existing-1");
  });

  test("10. blocks a double click from starting two saves", () => {
    const ready = resolvePronunciationExistingCheck(
      createPronunciationLibrarySaveState("thoroughly"),
      "thoroughly",
      null,
    );
    const first = beginPronunciationSave(ready, "thoroughly");
    assert.equal(first.allowed, true);
    assert.equal(first.state.status, "saving");

    const second = beginPronunciationSave(first.state, "thoroughly");
    assert.equal(second.allowed, false);
    assert.equal(second.state, first.state);
  });

  test("11. serializes two concurrent requests into a single card creation", async () => {
    const store = createFakeStore();
    const coordinator = new CardSaveCoordinator();
    let generationCalls = 0;

    const options = {
      userId: "user-1",
      word: "thoroughly",
      coordinator,
      findExistingCard: store.findExistingCard,
      insertCard: store.insertCard,
      buildCardPayload: async () => {
        generationCalls += 1;
        return payloadFromAnalysis("thoroughly", sampleAnalysis());
      },
    };

    const [first, second] = await Promise.all([
      savePronunciationCard(options),
      savePronunciationCard(options),
    ]);

    assert.equal(generationCalls, 1);
    assert.equal(store.counters.insert, 1);
    assert.equal(store.cards.length, 1);
    assert.equal(first.card.id, second.card.id);
    assert.deepEqual([first.alreadyExists, second.alreadyExists].sort(), [false, true]);
  });

  test("12. surfaces a server-side save error without marking the card saved", async () => {
    const store = createFakeStore();
    store.setInsertError(new Error("database unavailable"));
    const state = resolvePronunciationExistingCheck(
      createPronunciationLibrarySaveState("thoroughly"),
      "thoroughly",
      null,
    );
    const started = beginPronunciationSave(state, "thoroughly");

    await assert.rejects(
      savePronunciationCard({
        userId: "user-1",
        word: "thoroughly",
        coordinator: new CardSaveCoordinator(),
        findExistingCard: store.findExistingCard,
        insertCard: store.insertCard,
        buildCardPayload: async () => payloadFromAnalysis("thoroughly", sampleAnalysis()),
      }),
      /database unavailable/,
    );

    const failed = resolvePronunciationSaveError(
      started.state,
      "thoroughly",
      "database unavailable",
    );
    assert.equal(failed.status, "error");
    assert.equal(failed.error, "database unavailable");
    assert.equal(failed.cardId, null);
  });

  test("13. leaves no incorrect card behind after a failed save and allows a retry", async () => {
    const store = createFakeStore();
    const coordinator = new CardSaveCoordinator();
    store.setInsertError(new Error("insert failed"));
    const options = {
      userId: "user-1",
      word: "thoroughly",
      coordinator,
      findExistingCard: store.findExistingCard,
      insertCard: store.insertCard,
      buildCardPayload: async () => payloadFromAnalysis("thoroughly", sampleAnalysis()),
    };

    await assert.rejects(savePronunciationCard(options), /insert failed/);
    assert.equal(store.cards.length, 0);

    store.setInsertError(null);
    const retried = await savePronunciationCard(options);
    assert.equal(retried.card.word, "thoroughly");
    assert.equal(retried.alreadyExists, false);
    assert.equal(store.cards.length, 1);
  });

  test("14. keeps other card sources compatible and only scopes duplicate save handling", async () => {
    for (const sourceType of [
      "manual",
      "shadowing",
      "reading",
      "grammar",
      "recommendation",
      undefined,
      null,
    ]) {
      assert.equal(isPronunciationLibrarySource(sourceType), false);
      assert.equal(isAiSuggestedCardIpa({ source_type: sourceType }), false);
    }
    assert.equal(isPronunciationLibrarySource("pronunciation"), true);
    assert.equal(isAiSuggestedCardIpa({ source_type: "pronunciation" }), true);

    let lookups = 0;
    const lookup = await findPronunciationAnalysisForCard(
      {
        async lookup() {
          lookups += 1;
          return { analysis: sampleAnalysis(), error: null };
        },
      },
      "manual",
      "thoroughly",
    );
    assert.equal(lookup.analysis, null);
    assert.equal(lookups, 0);
  });
});

describe("Card duplicate canonicalization", () => {
  test("normalizes case, Unicode forms, whitespace and apostrophes", () => {
    assert.equal(normalizeCardWordKey("  ＴＨＯＲＯＵＧＨＬＹ  "), "thoroughly");
    assert.equal(normalizeCardWordKey("don’t   stop"), "don't stop");
    assert.equal(normalizeCardWordKey("would   you"), "would you");
    assert.equal(normalizeCardWordKey("cafe\u0301"), "café");
    assert.equal(normalizeCardWordKey("   "), "");
  });

  test("escapes LIKE metacharacters and builds tolerant candidate patterns", () => {
    assert.equal(escapeLikePattern("50%_off\\deal*"), "50\\%\\_off\\\\deal\\*");
    assert.equal(buildCardWordLookupPattern("don’t   stop"), "don_t%stop");
    assert.equal(buildCardWordLookupPattern("100%"), "100\\%");
    assert.equal(findMatchingCard([{ word: "Don’t STOP" }], "don't stop")?.word, "Don’t STOP");
    assert.equal(findMatchingCard([{ word: "100x" }], "100%"), null);
    assert.equal(findMatchingCard([{ word: "ice cream" }], "ice  cream")?.word, "ice cream");
  });

  test("failed client duplicate check still lets the server verify the save", () => {
    const state = resolvePronunciationExistingCheckFailure(
      createPronunciationLibrarySaveState("thoroughly"),
      "thoroughly",
    );
    assert.equal(state.status, "ready");
    assert.equal(state.error, null);
  });
});
