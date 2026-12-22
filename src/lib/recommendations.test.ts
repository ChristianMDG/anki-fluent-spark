import { describe, it as test } from "node:test";
import { strict as assert } from "node:assert";
import {
  DEFAULT_RECOMMENDATION_WEIGHTS,
  buildRecommendationReason,
  computeCandidateScore,
  computeNewWordBudget,
  deriveVocabularySignals,
  evidenceSupportsMastery,
  findUsedVocabularyWords,
  isCandidateEligible,
  normalizeLexeme,
  rankRecommendations,
  resolveWeights,
  type RecommendationCandidate,
  type RecommendationContext,
} from "./recommendations";

function candidate(
  overrides: Partial<RecommendationCandidate> & { word: string },
): RecommendationCandidate {
  return {
    kind: "word",
    level: "B1",
    definition: "A test definition.",
    utility: 60,
    speakingUsefulness: 60,
    topics: ["daily life"],
    tags: [],
    relatedWords: [],
    ...overrides,
  };
}

function context(overrides: Partial<RecommendationContext> = {}): RecommendationContext {
  return {
    currentLevel: "B1",
    libraryWords: new Set(),
    scheduledWords: new Set(),
    skippedWords: new Set(),
    knownRecommendationWords: new Set(),
    backlogDue: 0,
    weakPointTags: [],
    forgottenWords: [],
    difficultExpressions: [],
    consistentlyRecalledWords: [],
    activeUseWords: [],
    skippedTopics: {},
    skippedKinds: {},
    savedTopics: {},
    savedKinds: {},
    interestKeywords: [],
    goalKeywords: [],
    contextKeywords: [],
    ...overrides,
  };
}

describe("Recommendation weights and filtering", () => {
  test("default weights match the requested six criteria and sum to 100%", () => {
    assert.deepEqual(DEFAULT_RECOMMENDATION_WEIGHTS, {
      utility: 0.25,
      cefr: 0.2,
      personalNeeds: 0.2,
      speakingUsefulness: 0.2,
      contextualRelevance: 0.1,
      diversity: 0.05,
    });
    const resolved = resolveWeights({});
    const sum = Object.values(resolved).reduce((acc, value) => acc + value, 0);
    assert.ok(Math.abs(sum - 1) < 1e-9);
  });

  test("custom weights are normalised and change the ranking", () => {
    const candidates = [
      candidate({ word: "frequent word", utility: 95, speakingUsefulness: 20 }),
      candidate({
        word: "context fit",
        utility: 20,
        speakingUsefulness: 20,
        topics: ["travel"],
        tags: ["travel"],
      }),
    ];
    const ctx = context({ interestKeywords: ["travel"] });

    const utilityHeavy = rankRecommendations(candidates, ctx, {
      weights: {
        utility: 1,
        cefr: 0,
        personalNeeds: 0,
        speakingUsefulness: 0,
        contextualRelevance: 0,
        diversity: 0,
      },
    });
    const contextHeavy = rankRecommendations(candidates, ctx, {
      weights: {
        utility: 0,
        cefr: 0,
        personalNeeds: 0,
        speakingUsefulness: 0,
        contextualRelevance: 1,
        diversity: 0,
      },
    });
    assert.equal(utilityHeavy[0].candidate.word, "frequent word");
    assert.equal(contextHeavy[0].candidate.word, "context fit");
    assert.ok(contextHeavy[0].score > contextHeavy[1].score);
  });

  test("filters out library, scheduled, skipped, duplicate and level-irrelevant words", () => {
    const ctx = context({
      currentLevel: "B1",
      libraryWords: new Set(["already known"]),
      scheduledWords: new Set(["scheduled word"]),
      skippedWords: new Set(["skipped word"]),
      knownRecommendationWords: new Set(["existing suggestion"]),
    });
    const eligible = (word: string, level = "B1") =>
      isCandidateEligible(candidate({ word, level }), ctx);

    assert.equal(eligible("fresh expression"), true);
    assert.equal(eligible("Already Known"), false);
    assert.equal(eligible("scheduled word"), false);
    assert.equal(eligible("skipped word"), false);
    assert.equal(eligible("existing suggestion"), false);
    assert.equal(eligible("level irrelevant", "C2"), false);
    assert.equal(eligible("one step up", "B2"), true);
    assert.equal(eligible("one step down", "A2"), true);
    assert.equal(eligible("two steps down", "A1"), false);
    assert.equal(eligible("missing definition", "B1"), true); // definition still present
  });

  test("rejects candidates without a definition or word", () => {
    const ctx = context();
    assert.equal(isCandidateEligible(candidate({ word: "   " }), ctx), false);
    assert.equal(isCandidateEligible(candidate({ word: "valid", definition: "  " }), ctx), false);
  });

  test("prefers multi-word expressions over isolated words at equal metadata", () => {
    const ctx = context();
    const word = candidate({ word: "decide", kind: "word" });
    const expression = candidate({ word: "make up your mind", kind: "expression" });
    const wordScore = computeCandidateScore(word, ctx).score;
    const expressionScore = computeCandidateScore(expression, ctx).score;
    assert.ok(expressionScore > wordScore);
  });

  test("duplicate candidates in a batch only surface once", () => {
    const ctx = context();
    const ranked = rankRecommendations(
      [
        candidate({ word: "Take Off", utility: 60 }),
        candidate({ word: "take off", utility: 90 }),
        candidate({ word: "look up", utility: 70 }),
      ],
      ctx,
      { limit: 5 },
    );
    assert.equal(ranked.length, 2);
    assert.equal(ranked.filter((item) => item.normalizedWord === "take off").length, 1);
    // The richer duplicate is kept.
    assert.equal(ranked.find((item) => item.normalizedWord === "take off")?.candidate.utility, 90);
  });

  test("level compatibility prefers the current level and a small stretch", () => {
    const ctx = context({ currentLevel: "B1" });
    const same = computeCandidateScore(candidate({ word: "a", level: "B1" }), ctx).breakdown.cefr;
    const stretch = computeCandidateScore(candidate({ word: "b", level: "B2" }), ctx).breakdown
      .cefr;
    const below = computeCandidateScore(candidate({ word: "c", level: "A2" }), ctx).breakdown.cefr;
    assert.equal(same, 100);
    assert.ok(stretch > below);
  });
});

describe("Explainability and diversity", () => {
  test("every recommendation carries a short non-empty why", () => {
    const ctx = context({ currentLevel: "B1" });
    const scored = computeCandidateScore(candidate({ word: "follow up" }), ctx);
    assert.ok(scored.reason.length > 5);
    assert.ok(scored.reason.length <= 180);
    assert.ok(scored.score > 0 && scored.score <= 100);
    assert.ok(scored.breakdown.weightedTotal >= 0);
  });

  test("why mentions actual signals (weak point, interest, review feedback)", () => {
    const weakCtx = context({
      weakPointTags: [{ tag: "prepositions", occurrences: 3 }],
    });
    const scored = computeCandidateScore(
      candidate({ word: "depend on", tags: ["prepositions"] }),
      weakCtx,
    );
    assert.match(scored.reason, /weak point: prepositions/i);
    assert.ok(scored.breakdown.matchedSignals.some((s) => /prepositions/i.test(s)));

    const interestCtx = context({ interestKeywords: ["travel"] });
    const reason = buildRecommendationReason(
      candidate({ word: "set off", topics: ["travel"] }),
      computeCandidateScore(candidate({ word: "set off", topics: ["travel"] }), interestCtx)
        .breakdown,
      interestCtx,
    );
    assert.match(reason, /interest: travel/i);
  });

  test("diversity penalises repeated topics and picks a varied second item", () => {
    const ctx = context();
    const first = computeCandidateScore(
      candidate({ word: "one", topics: ["work"], kind: "word" }),
      ctx,
    );
    const sameTopic = computeCandidateScore(
      candidate({ word: "two", topics: ["work"], kind: "word" }),
      ctx,
      DEFAULT_RECOMMENDATION_WEIGHTS,
      [first],
    );
    const otherTopic = computeCandidateScore(
      candidate({ word: "three", topics: ["travel"], kind: "word" }),
      ctx,
      DEFAULT_RECOMMENDATION_WEIGHTS,
      [first],
    );
    assert.ok(otherTopic.breakdown.diversity > sameTopic.breakdown.diversity);
    assert.ok(otherTopic.score > sameTopic.score);

    const ranked = rankRecommendations(
      [
        candidate({ word: "alpha", topics: ["work"], kind: "word", utility: 80 }),
        candidate({ word: "beta", topics: ["work"], kind: "word", utility: 80 }),
        candidate({ word: "gamma", topics: ["travel"], kind: "word", utility: 80 }),
      ],
      ctx,
      { limit: 2 },
    );
    const topics = new Set(ranked.map((item) => item.candidate.topics[0]));
    assert.equal(topics.size, 2);
  });
});

describe("Feedback loop signals", () => {
  const now = new Date("2026-01-10T00:00:00.000Z");
  const cards = [
    { id: "c1", word: "take off", tags: ["phrasal verb"], fsrs_state: "relearning" },
    { id: "c2", word: "book", fsrs_state: "review", fsrs_stability: 30, repetitions: 4 },
    { id: "c3", word: "recognition only", fsrs_state: "learning" },
    { id: "c4", word: "meeting", fsrs_state: "review", fsrs_stability: 40, repetitions: 5 },
  ];

  test("identifies forgotten words, difficult expressions and consistently recalled words", () => {
    const signals = deriveVocabularySignals({
      cards,
      now,
      reviewLogs: [
        {
          card_id: "c1",
          grade: "again",
          evidence_type: "recall",
          reviewed_at: "2026-01-08T10:00:00Z",
        },
        {
          card_id: "c1",
          grade: "hard",
          evidence_type: "recall",
          reviewed_at: "2026-01-09T10:00:00Z",
        },
        {
          card_id: "c2",
          grade: "good",
          evidence_type: "recall",
          reviewed_at: "2026-01-05T10:00:00Z",
        },
        {
          card_id: "c2",
          grade: "good",
          evidence_type: "recall",
          reviewed_at: "2026-01-07T10:00:00Z",
        },
        {
          card_id: "c2",
          grade: "easy",
          evidence_type: "recall",
          reviewed_at: "2026-01-09T10:00:00Z",
        },
      ],
    });
    assert.deepEqual(signals.forgottenWords, ["take off"]);
    assert.deepEqual(signals.difficultExpressions, ["take off"]);
    assert.ok(signals.consistentlyRecalledWords.includes("book"));
    assert.ok(!signals.consistentlyRecalledWords.includes("take off"));
  });

  test("recognition evidence alone never claims recall consistency or mastery", () => {
    const signals = deriveVocabularySignals({
      cards: [cards[2]],
      now,
      reviewLogs: [
        {
          card_id: "c3",
          grade: "easy",
          evidence_type: "recognition",
          reviewed_at: "2026-01-08T10:00:00Z",
        },
        {
          card_id: "c3",
          grade: "easy",
          evidence_type: "recognition",
          reviewed_at: "2026-01-09T10:00:00Z",
        },
        {
          card_id: "c3",
          grade: "easy",
          evidence_type: "recognition",
          reviewed_at: "2026-01-09T12:00:00Z",
        },
      ],
    });
    assert.ok(!signals.consistentlyRecalledWords.includes("recognition only"));
    assert.ok(!signals.forgottenWords.includes("recognition only"));
    assert.equal(evidenceSupportsMastery("recognition"), false);
    assert.equal(evidenceSupportsMastery("recall"), true);
    assert.equal(evidenceSupportsMastery("active_use"), true);
  });

  test("active speaking use, skipped topics and saved topics feed scoring", () => {
    const signals = deriveVocabularySignals({
      cards,
      now,
      usageEvents: [{ card_id: "c4", used_at: "2026-01-09T10:00:00Z" }],
      recommendationEvents: [
        { event_type: "skip", topic: "work", kind: "word" },
        { event_type: "skip", topic: "work", kind: "word" },
        { event_type: "save", topic: "travel", kind: "expression" },
      ],
    });
    assert.deepEqual(signals.activeUseWords, ["meeting"]);
    assert.equal(signals.skippedTopics.work, 2);
    assert.equal(signals.skippedKinds.word, 2);
    assert.equal(signals.savedTopics.travel, 1);

    const base = context();
    const activeCtx = context({ activeUseWords: ["meeting"] });
    const relatedCandidate = candidate({ word: "team meeting", relatedWords: ["meeting"] });
    const unrelated = candidate({ word: "random item" });
    const relatedScore = computeCandidateScore(relatedCandidate, activeCtx).breakdown.personalNeeds;
    const unrelatedScore = computeCandidateScore(unrelated, activeCtx).breakdown.personalNeeds;
    assert.ok(relatedScore > unrelatedScore);

    const activeScored = computeCandidateScore(relatedCandidate, activeCtx);
    assert.match(activeScored.reason, /use in speaking/i);

    const workCtx = context({ skippedTopics: { work: 2 }, skippedKinds: { word: 2 } });
    const workCandidate = candidate({ word: "work thing", topics: ["work"], kind: "word" });
    assert.ok(
      computeCandidateScore(workCandidate, workCtx).breakdown.personalNeeds <
        computeCandidateScore(workCandidate, base).breakdown.personalNeeds,
    );

    const savedCtx = context({ savedTopics: { travel: 1 }, savedKinds: { expression: 1 } });
    const savedCandidate = candidate({ word: "get away", topics: ["travel"], kind: "expression" });
    assert.ok(
      computeCandidateScore(savedCandidate, savedCtx).breakdown.personalNeeds >
        computeCandidateScore(savedCandidate, base).breakdown.personalNeeds,
    );
  });

  test("forgotten word feedback boosts related candidates and is explained", () => {
    const ctx = context({ forgottenWords: ["take off"] });
    const related = computeCandidateScore(
      candidate({ word: "set off", kind: "phrasal_verb", relatedWords: ["take off"] }),
      ctx,
    );
    const unrelated = computeCandidateScore(
      candidate({ word: "set off", kind: "phrasal_verb" }),
      ctx,
    );
    assert.ok(related.breakdown.personalNeeds > unrelated.breakdown.personalNeeds);
    assert.match(related.reason, /keep forgetting: take off/i);
  });

  test("consistently recalled area is deprioritised", () => {
    const ctx = context({ consistentlyRecalledWords: ["book"] });
    const related = computeCandidateScore(
      candidate({ word: "book up", relatedWords: ["book"] }),
      ctx,
    );
    const unrelated = computeCandidateScore(candidate({ word: "book up" }), ctx);
    assert.ok(related.breakdown.personalNeeds < unrelated.breakdown.personalNeeds);
  });
});

describe("Pacing and active-use detection", () => {
  test("new-word budget shrinks as the review backlog grows", () => {
    assert.equal(computeNewWordBudget({ dueReviewCount: 0 }).maxNew, 10);
    assert.equal(computeNewWordBudget({ dueReviewCount: 5 }).maxNew, 4);
    const ten = computeNewWordBudget({ dueReviewCount: 10 });
    assert.equal(ten.maxNew, 2);
    assert.equal(ten.backlogHigh, true);
    const twenty = computeNewWordBudget({ dueReviewCount: 22, overdueCount: 4 });
    assert.equal(twenty.maxNew, 0);
    assert.equal(twenty.backlogHigh, true);
    assert.match(twenty.message, /22/);
    assert.match(twenty.message, /4 overdue/);
  });

  test("new-word budget respects recent accuracy, available time and words already in learning", () => {
    const lowAccuracy = computeNewWordBudget({
      dueReviewCount: 0,
      recentReviewAccuracy: 0.25,
      recentReviewCount: 4,
    });
    assert.equal(lowAccuracy.maxNew, 2);
    assert.equal(lowAccuracy.backlogHigh, true);
    assert.match(lowAccuracy.message, /Recent recall accuracy is low/i);

    // Too few logs to judge accuracy: keep the normal allowance.
    const sparseLogs = computeNewWordBudget({
      dueReviewCount: 0,
      recentReviewAccuracy: 0.1,
      recentReviewCount: 2,
    });
    assert.equal(sparseLogs.maxNew, 10);

    const shortSession = computeNewWordBudget({
      dueReviewCount: 0,
      availableMinutes: 10,
    });
    assert.equal(shortSession.maxNew, 5);
    assert.match(shortSession.message, /10 min/i);

    const withDueAndTime = computeNewWordBudget({
      dueReviewCount: 2,
      availableMinutes: 4,
    });
    // 2 due reviews ≈ 0.67 min, leaving 3.33 min → 1 new word at ~2 min each.
    assert.equal(withDueAndTime.maxNew, 1);

    const alreadyLearning = computeNewWordBudget({
      dueReviewCount: 0,
      availableMinutes: 20,
      alreadyLearningNewCount: 3,
    });
    assert.equal(alreadyLearning.maxNew, 7);
    assert.match(alreadyLearning.message, /already in learning/i);

    const combined = computeNewWordBudget({
      dueReviewCount: 0,
      recentReviewAccuracy: 0.5,
      recentReviewCount: 6,
      availableMinutes: 30,
      alreadyLearningNewCount: 2,
    });
    assert.equal(combined.maxNew, 0);
    assert.match(combined.message, /finish those before adding new ones/i);
  });

  test("detects vocabulary actually produced in a speaking transcript", () => {
    const transcript =
      "At the end of the day we had a meeting and I brought up the budget, then we took off.";
    const used = findUsedVocabularyWords(
      ["meeting", "take off", "at the end of the day", "cat", "budget"],
      transcript,
    );
    assert.deepEqual(used, ["meeting", "at the end of the day", "budget"]);
    // Substring inside another word is not a match.
    assert.deepEqual(findUsedVocabularyWords(["cat"], "category"), []);
    assert.equal(normalizeLexeme("  Take   Off "), "take off");
  });
});
