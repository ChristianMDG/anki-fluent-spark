import { describe, it as test } from "node:test";
import { strict as assert } from "node:assert";
import { gradeCard } from "./fsrs-scheduler";
import { startLearningPatch } from "./library";
import {
  MASTERY_CRITERIA_SUMMARY,
  assessVocabularyMastery,
  buildComprehensionExercise,
  buildRecognitionExercise,
  buildVocabularyAssessments,
  checkRecallAnswer,
  evaluateProductionWithRules,
  parseProductionFeedback,
  productionAcceptableFromDimensions,
  summarizeMasteryStages,
  summarizeRecentRecallAccuracy,
  type MasteryCardLike,
  type PracticeEventInput,
  type ProductionFeedback,
  type RecallLogInput,
  type UsageEventInput,
} from "./mastery";

const NOW = new Date("2026-02-10T12:00:00.000Z");

function card(overrides: Partial<MasteryCardLike> = {}): MasteryCardLike {
  return {
    id: "card-1",
    word: "take off",
    ipa: "/teɪk ɒf/",
    pos: "phrasal verb",
    level: "B1",
    definition: "To remove clothes or to leave the ground (for a plane).",
    french: "Décoller / enlever",
    examples: "<ul><li>The plane took off on time.</li><li>He took off his coat.</li></ul>",
    cloze: "<li>The plane _____ at noon → took off</li>",
    source_context: "The plane took off on time.",
    fsrs_state: "new",
    fsrs_stability: 0,
    repetitions: 0,
    ...overrides,
  };
}

function masteredCard(overrides: Partial<MasteryCardLike> = {}): MasteryCardLike {
  return card({
    fsrs_state: "review",
    card_state: "review",
    fsrs_stability: 32,
    fsrs_difficulty: 5,
    repetitions: 4,
    fsrs_last_review: "2026-02-09T12:00:00.000Z",
    ...overrides,
  });
}

function practiceEvent(overrides: Partial<PracticeEventInput> = {}): PracticeEventInput {
  return {
    card_id: "card-1",
    activity: "recognition",
    outcome: "correct",
    difficulty: 1,
    created_at: "2026-02-01T10:00:00.000Z",
    ...overrides,
  };
}

const acceptedFeedback: ProductionFeedback = {
  evaluator: "rules",
  acceptable: true,
  meaning: { status: "ok", feedback: "Target word present." },
  grammar: { status: "ok", feedback: "Basic checks passed." },
  naturalness: { status: "unverified", feedback: "Not verified offline." },
  appropriateness: { status: "unverified", feedback: "Not verified offline." },
  improvedVersion: null,
  summary: "Basic checks passed.",
};

function masteredEvidence(): {
  practiceEvents: PracticeEventInput[];
  reviewLogs: RecallLogInput[];
  usageEvents: UsageEventInput[];
} {
  return {
    practiceEvents: [
      practiceEvent({
        activity: "recognition",
        outcome: "correct",
        difficulty: 1,
        created_at: "2026-02-01T09:00:00.000Z",
      }),
      practiceEvent({
        activity: "comprehension",
        outcome: "correct",
        difficulty: 2,
        created_at: "2026-02-01T09:05:00.000Z",
      }),
      practiceEvent({
        activity: "active_recall",
        direction: "word_to_meaning",
        outcome: "correct",
        difficulty: 2,
        created_at: "2026-02-01T09:10:00.000Z",
      }),
      practiceEvent({
        activity: "active_recall",
        direction: "meaning_to_word",
        outcome: "correct",
        difficulty: 3,
        created_at: "2026-02-02T09:10:00.000Z",
      }),
      practiceEvent({
        activity: "active_recall",
        direction: "word_to_meaning",
        outcome: "correct",
        difficulty: 2,
        created_at: "2026-02-03T09:10:00.000Z",
      }),
      practiceEvent({
        activity: "sentence_production",
        outcome: "correct",
        difficulty: 3,
        prompt: "Write a sentence using take off.",
        response: "The plane took off at noon.",
        feedback: acceptedFeedback,
        evaluator: "rules",
        created_at: "2026-02-02T11:00:00.000Z",
      }),
      practiceEvent({
        activity: "sentence_production",
        outcome: "correct",
        difficulty: 3,
        prompt: "Write another sentence using take off.",
        response: "She took off her jacket.",
        feedback: acceptedFeedback,
        evaluator: "rules",
        created_at: "2026-02-04T11:00:00.000Z",
      }),
    ],
    reviewLogs: [
      {
        card_id: "card-1",
        grade: "good",
        evidence_type: "recall",
        reviewed_at: "2026-02-05T10:00:00.000Z",
      },
    ],
    usageEvents: [],
  };
}

describe("Vocabulary mastery lifecycle", () => {
  test("a fresh card is new and reports insufficient evidence without claiming mastery", () => {
    const assessment = assessVocabularyMastery(card(), {}, NOW);
    assert.equal(assessment.stage, "new");
    assert.equal(assessment.isMastered, false);
    assert.equal(assessment.sufficientForMastery, false);
    assert.equal(assessment.insufficientData, true);
    assert.match(assessment.insufficientMessage, /No mastery evidence yet/i);
    assert.equal(assessment.nextAction.activity, "recognition");
    assert.deepEqual(assessment.completedSteps, []);
    assert.ok(assessment.signals.every((signal) => signal.status === "missing"));
    assert.equal(assessment.criteriaSummary, MASTERY_CRITERIA_SUMMARY);
  });

  test("progression advances through recognition, comprehension, recall and production before mastery", () => {
    const started = card({ card_state: "learning", learning_step: 0 });
    const recognitionOnly = assessVocabularyMastery(
      started,
      {
        practiceEvents: [
          practiceEvent({ activity: "recognition", outcome: "correct", difficulty: 1 }),
        ],
      },
      NOW,
    );
    assert.equal(recognitionOnly.stage, "comprehension");
    assert.deepEqual(recognitionOnly.completedSteps, ["recognition"]);
    assert.equal(recognitionOnly.nextAction.activity, "comprehension");
    assert.equal(recognitionOnly.isMastered, false);

    const comprehensionOnly = assessVocabularyMastery(
      started,
      {
        practiceEvents: [
          practiceEvent({ activity: "recognition", outcome: "correct", difficulty: 1 }),
          practiceEvent({ activity: "comprehension", outcome: "correct", difficulty: 2 }),
        ],
      },
      NOW,
    );
    assert.equal(comprehensionOnly.stage, "recall");
    assert.deepEqual(comprehensionOnly.completedSteps, ["recognition", "comprehension"]);
    assert.equal(comprehensionOnly.nextAction.activity, "active_recall");

    const recallStarted = assessVocabularyMastery(
      started,
      {
        practiceEvents: [
          practiceEvent({ activity: "recognition", outcome: "correct", difficulty: 1 }),
          practiceEvent({ activity: "comprehension", outcome: "correct", difficulty: 2 }),
          practiceEvent({
            activity: "active_recall",
            direction: "word_to_meaning",
            outcome: "correct",
            difficulty: 2,
          }),
        ],
      },
      NOW,
    );
    assert.equal(recallStarted.stage, "production");
    assert.deepEqual(recallStarted.completedSteps, ["recognition", "comprehension", "recall"]);
    assert.equal(recallStarted.nextAction.activity, "sentence_production");

    const oneProduction = assessVocabularyMastery(
      masteredCard(),
      {
        practiceEvents: [
          practiceEvent({ activity: "recognition", outcome: "correct", difficulty: 1 }),
          practiceEvent({ activity: "comprehension", outcome: "correct", difficulty: 2 }),
          practiceEvent({
            activity: "active_recall",
            direction: "word_to_meaning",
            outcome: "correct",
            difficulty: 2,
            created_at: "2026-02-01T10:00:00.000Z",
          }),
          practiceEvent({
            activity: "active_recall",
            direction: "meaning_to_word",
            outcome: "correct",
            difficulty: 3,
            created_at: "2026-02-02T10:00:00.000Z",
          }),
          practiceEvent({
            activity: "active_recall",
            direction: "word_to_meaning",
            outcome: "correct",
            difficulty: 2,
            created_at: "2026-02-03T10:00:00.000Z",
          }),
          practiceEvent({
            activity: "sentence_production",
            outcome: "correct",
            difficulty: 3,
            response: "We took off before sunrise.",
            feedback: acceptedFeedback,
            created_at: "2026-02-03T11:00:00.000Z",
          }),
        ],
      },
      NOW,
    );
    // One accepted sentence is not enough production breadth for mastery.
    assert.equal(oneProduction.stage, "production");
    assert.equal(oneProduction.isMastered, false);
    assert.equal(oneProduction.nextAction.activity, "sentence_production");
    assert.match(oneProduction.nextAction.label, /one more production/i);
  });

  test("all explainable multi-signal criteria leads to mastery", () => {
    const assessment = assessVocabularyMastery(masteredCard(), masteredEvidence(), NOW);
    assert.equal(assessment.stage, "mastered");
    assert.equal(assessment.isMastered, true);
    assert.equal(assessment.sufficientForMastery, true);
    assert.equal(assessment.insufficientData, false);
    assert.deepEqual(assessment.completedSteps, [
      "recognition",
      "comprehension",
      "recall",
      "production",
      "mastered",
    ]);
    assert.ok(assessment.signals.every((signal) => signal.status === "met"));
    assert.equal(assessment.nextAction.activity, null);
    assert.match(assessment.nextAction.label, /Keep reviewing/i);
    assert.equal(assessment.breakdown.recall.successes, 4);
    assert.equal(assessment.breakdown.recall.wordToMeaningSuccesses, 3);
    assert.equal(assessment.breakdown.recall.meaningToWordSuccesses, 1);
    assert.equal(assessment.breakdown.recall.distinctSuccessDays, 4);
    assert.equal(assessment.breakdown.production.acceptable, 2);
    assert.equal(assessment.breakdown.fsrs.stabilityDays, 32);
  });

  test("recognition and flashcard reviews never count as production or mastery", () => {
    const flashcardOnly = assessVocabularyMastery(
      masteredCard(),
      {
        practiceEvents: [
          practiceEvent({ activity: "recognition", outcome: "correct", difficulty: 1 }),
          practiceEvent({ activity: "comprehension", outcome: "correct", difficulty: 2 }),
        ],
        reviewLogs: [
          { card_id: "card-1", grade: "good", reviewed_at: "2026-02-01T10:00:00.000Z" },
          { card_id: "card-1", grade: "easy", reviewed_at: "2026-02-02T10:00:00.000Z" },
          { card_id: "card-1", grade: "good", reviewed_at: "2026-02-03T10:00:00.000Z" },
        ],
      },
      NOW,
    );
    assert.equal(flashcardOnly.isMastered, false);
    assert.equal(flashcardOnly.stage, "production");
    const productionSignal = flashcardOnly.signals.find((signal) => signal.id === "production");
    assert.equal(productionSignal?.status, "missing");
    const bidirectional = flashcardOnly.signals.find(
      (signal) => signal.id === "bidirectional_recall",
    );
    assert.equal(bidirectional?.status, "partial");
    assert.match(bidirectional?.detail ?? "", /meaning → word: 0 success/);
  });

  test("production evidence without recognition cannot skip earlier stages", () => {
    const assessment = assessVocabularyMastery(
      card(),
      {
        practiceEvents: [
          practiceEvent({
            activity: "sentence_production",
            outcome: "correct",
            difficulty: 3,
            response: "The plane took off late.",
            feedback: acceptedFeedback,
          }),
          practiceEvent({
            activity: "sentence_production",
            outcome: "correct",
            difficulty: 3,
            response: "She took off her coat.",
            feedback: acceptedFeedback,
            created_at: "2026-02-02T10:00:00.000Z",
          }),
        ],
      },
      NOW,
    );
    assert.equal(assessment.stage, "recognition");
    assert.equal(assessment.isMastered, false);
    assert.equal(assessment.completedSteps.includes("production"), false);
    assert.equal(assessment.nextAction.activity, "recognition");
  });

  test("automatic use evidence counts toward production breadth but not as a written sentence", () => {
    const activeUseOnly = assessVocabularyMastery(
      masteredCard(),
      {
        practiceEvents: [
          practiceEvent({ activity: "recognition", outcome: "correct", difficulty: 1 }),
          practiceEvent({ activity: "comprehension", outcome: "correct", difficulty: 2 }),
          practiceEvent({
            activity: "active_recall",
            direction: "word_to_meaning",
            outcome: "correct",
            difficulty: 2,
            created_at: "2026-02-01T10:00:00.000Z",
          }),
          practiceEvent({
            activity: "active_recall",
            direction: "meaning_to_word",
            outcome: "correct",
            difficulty: 3,
            created_at: "2026-02-02T10:00:00.000Z",
          }),
          practiceEvent({
            activity: "active_recall",
            direction: "word_to_meaning",
            outcome: "correct",
            difficulty: 2,
            created_at: "2026-02-03T10:00:00.000Z",
          }),
        ],
        usageEvents: [
          { card_id: "card-1", source: "fluency", used_at: "2026-02-03T12:00:00.000Z" },
          { card_id: "card-1", source: "fluency", used_at: "2026-02-04T12:00:00.000Z" },
        ],
      },
      NOW,
    );
    assert.equal(activeUseOnly.isMastered, false);
    const productionSignal = activeUseOnly.signals.find((signal) => signal.id === "production");
    assert.equal(productionSignal?.status, "missing");
    assert.match(productionSignal?.detail ?? "", /0 accepted sentences/);
    assert.equal(activeUseOnly.nextAction.activity, "sentence_production");

    const oneSentencePlusActiveUse = assessVocabularyMastery(
      masteredCard(),
      {
        ...masteredEvidence(),
        practiceEvents: masteredEvidence().practiceEvents.filter(
          (event) =>
            !(event.activity === "sentence_production" && event.response?.includes("jacket")),
        ),
        usageEvents: [
          { card_id: "card-1", source: "fluency", used_at: "2026-02-04T12:00:00.000Z" },
        ],
      },
      NOW,
    );
    assert.equal(oneSentencePlusActiveUse.isMastered, true);
    assert.equal(oneSentencePlusActiveUse.breakdown.production.acceptable, 1);
    assert.equal(oneSentencePlusActiveUse.breakdown.production.activeUseEvents, 1);
  });

  test("production requires a non-empty written sentence to count", () => {
    const noResponse = assessVocabularyMastery(
      masteredCard(),
      {
        ...masteredEvidence(),
        practiceEvents: [
          ...masteredEvidence().practiceEvents.map((event) =>
            event.activity === "sentence_production" ? { ...event, response: "   " } : event,
          ),
        ],
      },
      NOW,
    );
    assert.equal(noResponse.isMastered, false);
    assert.equal(noResponse.breakdown.production.acceptable, 0);
    assert.equal(noResponse.nextAction.activity, "sentence_production");
    assert.match(noResponse.nextAction.label, /Write a sentence/i);
  });

  test("spacing requires FSRS review state with stability and repetition thresholds", () => {
    const learning = assessVocabularyMastery(
      masteredCard({ fsrs_state: "learning", fsrs_stability: 30, repetitions: 4 }),
      masteredEvidence(),
      NOW,
    );
    assert.equal(learning.isMastered, false);
    assert.equal(learning.signals.find((s) => s.id === "spacing")?.status, "partial");
    assert.equal(learning.nextAction.activity, "review");

    const lowStability = assessVocabularyMastery(
      masteredCard({ fsrs_stability: 12, repetitions: 4 }),
      masteredEvidence(),
      NOW,
    );
    assert.equal(lowStability.isMastered, false);
    assert.equal(lowStability.signals.find((s) => s.id === "spacing")?.status, "partial");

    const lowReps = assessVocabularyMastery(
      masteredCard({ fsrs_stability: 30, repetitions: 2 }),
      masteredEvidence(),
      NOW,
    );
    assert.equal(lowReps.isMastered, false);
    assert.equal(lowReps.signals.find((s) => s.id === "spacing")?.status, "partial");
  });

  test("repeated recent recall misses block and recover mastery", () => {
    const evidence = masteredEvidence();
    const withFailures: typeof evidence = {
      ...evidence,
      practiceEvents: [
        ...evidence.practiceEvents,
        practiceEvent({
          activity: "active_recall",
          direction: "word_to_meaning",
          outcome: "incorrect",
          difficulty: 2,
          created_at: "2026-02-06T10:00:00.000Z",
        }),
        practiceEvent({
          activity: "active_recall",
          direction: "meaning_to_word",
          outcome: "incorrect",
          difficulty: 3,
          created_at: "2026-02-07T10:00:00.000Z",
        }),
      ],
    };
    const blocked = assessVocabularyMastery(masteredCard(), withFailures, NOW);
    assert.equal(blocked.isMastered, false);
    assert.equal(blocked.signals.find((s) => s.id === "repeated_mistakes")?.status, "missing");
    assert.equal(blocked.breakdown.repeatedMistakes.lastTwoRecallMissed, true);
    assert.equal(blocked.stage, "production");
    assert.equal(blocked.nextAction.activity, "active_recall");

    // Two fresh successful recalls push the two misses out of the last-three
    // window and clear the repeated-mistakes block.
    const recovered = assessVocabularyMastery(
      masteredCard(),
      {
        ...withFailures,
        practiceEvents: [
          ...withFailures.practiceEvents,
          practiceEvent({
            activity: "active_recall",
            direction: "word_to_meaning",
            outcome: "correct",
            difficulty: 2,
            created_at: "2026-02-08T10:00:00.000Z",
          }),
          practiceEvent({
            activity: "active_recall",
            direction: "meaning_to_word",
            outcome: "correct",
            difficulty: 3,
            created_at: "2026-02-09T10:00:00.000Z",
          }),
        ],
      },
      NOW,
    );
    assert.equal(recovered.signals.find((s) => s.id === "repeated_mistakes")?.status, "met");
    assert.equal(recovered.isMastered, true);
  });

  test("repeated production issues are tracked as mistakes", () => {
    const rejected: ProductionFeedback = {
      ...acceptedFeedback,
      acceptable: false,
      meaning: { status: "issue", feedback: "Target word missing." },
    };
    const assessment = assessVocabularyMastery(
      masteredCard(),
      {
        ...masteredEvidence(),
        practiceEvents: [
          ...masteredEvidence().practiceEvents,
          practiceEvent({
            activity: "sentence_production",
            outcome: "incorrect",
            difficulty: 3,
            feedback: rejected,
            created_at: "2026-02-08T11:00:00.000Z",
          }),
          practiceEvent({
            activity: "sentence_production",
            outcome: "incorrect",
            difficulty: 3,
            feedback: rejected,
            created_at: "2026-02-09T11:00:00.000Z",
          }),
        ],
      },
      NOW,
    );
    assert.equal(assessment.isMastered, false);
    assert.equal(assessment.breakdown.production.repeatedIssues, true);
    assert.equal(assessment.signals.find((s) => s.id === "repeated_mistakes")?.status, "missing");
    assert.match(assessment.nextAction.label, /Recover from recent mistakes/i);
  });

  test("builds assessments per card in one pass and summarizes stages", () => {
    const cards = [
      card({ id: "a", word: "alpha" }),
      card({ id: "b", word: "beta", fsrs_state: "review", fsrs_stability: 30, repetitions: 4 }),
      card({ id: "c", word: "gamma" }),
    ];
    const evidence = {
      practiceEvents: [
        practiceEvent({
          card_id: "b",
          activity: "recognition",
          outcome: "correct",
          difficulty: 1,
        }),
      ],
    };
    const assessments = buildVocabularyAssessments(cards, evidence, NOW);
    assert.equal(assessments.size, 3);
    assert.equal(assessments.get("a")?.stage, "new");
    assert.equal(assessments.get("b")?.stage, "comprehension");
    assert.equal(assessments.get("c")?.stage, "new");
    const counts = summarizeMasteryStages(cards, assessments);
    assert.equal(counts.new, 2);
    assert.equal(counts.comprehension, 1);
    assert.equal(counts.mastered, 0);
  });

  test("full lifecycle: add word, practice evidence, FSRS review fail and recovery", () => {
    const t0 = new Date("2026-01-01T09:00:00.000Z");
    let row: MasteryCardLike = card({
      id: "lifecycle",
      word: "resilient",
      definition: "Able to recover quickly after difficulties.",
      french: "Résilient",
      examples: "<ul><li>She is resilient after setbacks.</li></ul>",
      cloze: "<li>He stayed _____ under pressure → resilient</li>",
    });
    row = { ...row, ...startLearningPatch(t0) };

    const practiceEvents: PracticeEventInput[] = [
      practiceEvent({
        card_id: "lifecycle",
        activity: "recognition",
        outcome: "correct",
        difficulty: 1,
        created_at: "2026-01-01T09:05:00.000Z",
      }),
      practiceEvent({
        card_id: "lifecycle",
        activity: "comprehension",
        outcome: "correct",
        difficulty: 2,
        created_at: "2026-01-01T09:10:00.000Z",
      }),
      practiceEvent({
        card_id: "lifecycle",
        activity: "active_recall",
        direction: "word_to_meaning",
        outcome: "correct",
        difficulty: 2,
        created_at: "2026-01-01T09:15:00.000Z",
      }),
      practiceEvent({
        card_id: "lifecycle",
        activity: "active_recall",
        direction: "meaning_to_word",
        outcome: "correct",
        difficulty: 3,
        created_at: "2026-01-02T09:15:00.000Z",
      }),
      practiceEvent({
        card_id: "lifecycle",
        activity: "active_recall",
        direction: "word_to_meaning",
        outcome: "correct",
        difficulty: 2,
        created_at: "2026-01-03T09:15:00.000Z",
      }),
      practiceEvent({
        card_id: "lifecycle",
        activity: "sentence_production",
        outcome: "correct",
        difficulty: 3,
        response: "She is resilient after setbacks.",
        feedback: acceptedFeedback,
        created_at: "2026-01-02T11:00:00.000Z",
      }),
      practiceEvent({
        card_id: "lifecycle",
        activity: "sentence_production",
        outcome: "correct",
        difficulty: 3,
        response: "Children can be remarkably resilient.",
        feedback: acceptedFeedback,
        created_at: "2026-01-03T11:00:00.000Z",
      }),
    ];
    const reviewLogs: RecallLogInput[] = [];
    let lastAt = new Date("2026-01-01T10:00:00.000Z");

    function gradeAndLog(grade: "again" | "hard" | "good" | "easy", at: Date) {
      row = { ...row, ...gradeCard(row as Parameters<typeof gradeCard>[0], grade, at) };
      reviewLogs.push({
        card_id: "lifecycle",
        grade,
        evidence_type: "recall",
        reviewed_at: at.toISOString(),
      });
      lastAt = at;
    }

    // First successful review starts the FSRS history.
    gradeAndLog("easy", lastAt);
    // Grow FSRS stability/repetitions through scheduled reviews.
    let guard = 0;
    while (guard < 20) {
      const assessment = assessVocabularyMastery(
        row,
        { practiceEvents, reviewLogs },
        new Date(lastAt.getTime() + 60 * 60 * 1000),
      );
      if (assessment.isMastered) break;
      gradeAndLog("good", new Date(row.due_at as string));
      guard += 1;
    }
    const mastered = assessVocabularyMastery(
      row,
      { practiceEvents, reviewLogs },
      new Date(lastAt.getTime() + 60 * 60 * 1000),
    );
    assert.equal(mastered.isMastered, true);

    // Mastery assessment is read-only: FSRS fields are not modified by it.
    const rowBeforeAssessment = { ...row };
    assessVocabularyMastery(
      row,
      { practiceEvents, reviewLogs },
      new Date(lastAt.getTime() + 2 * 60 * 60 * 1000),
    );
    assert.deepEqual(row, rowBeforeAssessment);

    // Fail the next FSRS review: scheduling state and mastery both react, and
    // the failed log is preserved in review history.
    const failAt = new Date(row.due_at as string);
    gradeAndLog("again", failAt);
    const afterFail = assessVocabularyMastery(
      row,
      { practiceEvents, reviewLogs },
      new Date(failAt.getTime() + 60 * 60 * 1000),
    );
    assert.equal(afterFail.isMastered, false);
    assert.equal(afterFail.signals.find((s) => s.id === "spacing")?.status !== "met", true);
    assert.match(afterFail.insufficientMessage, /Not enough mastery evidence yet/i);
    assert.ok(reviewLogs.some((log) => log.grade === "again"));

    // Later successful recall after the relearning step, then continue FSRS
    // reviews until mastery is recovered. History (including the fail) stays.
    gradeAndLog("good", new Date(row.due_at as string));
    const afterRecall = assessVocabularyMastery(
      row,
      { practiceEvents, reviewLogs },
      new Date(lastAt.getTime() + 60 * 60 * 1000),
    );
    assert.equal(afterRecall.breakdown.repeatedMistakes.lastTwoRecallMissed, false);

    guard = 0;
    while (guard < 20) {
      const assessment = assessVocabularyMastery(
        row,
        { practiceEvents, reviewLogs },
        new Date(lastAt.getTime() + 60 * 60 * 1000),
      );
      if (assessment.isMastered) break;
      gradeAndLog("good", new Date(row.due_at as string));
      guard += 1;
    }
    const recovered = assessVocabularyMastery(
      row,
      { practiceEvents, reviewLogs },
      new Date(lastAt.getTime() + 60 * 60 * 1000),
    );
    assert.equal(recovered.isMastered, true);
    assert.ok(reviewLogs.some((log) => log.grade === "again"));
    assert.ok(reviewLogs.length > 2);
  });

  test("does not mutate the card input and ignores other cards' events", () => {
    const c = masteredCard();
    const snapshot = { ...c };
    const assessment = assessVocabularyMastery(
      c,
      {
        ...masteredEvidence(),
        practiceEvents: [
          ...masteredEvidence().practiceEvents.map((event) => ({
            ...event,
            card_id: "other-card",
          })),
        ],
      },
      NOW,
    );
    assert.deepEqual(c, snapshot);
    assert.equal(assessment.isMastered, false);
    assert.equal(assessment.stage, "recognition");
  });
});

describe("Mastery exercise builders and feedback helpers", () => {
  const pool = [
    { id: "card-1", word: "take off", definition: "To remove clothes or to leave the ground." },
    { id: "x", word: "take on", definition: "To accept a responsibility." },
    { id: "y", word: "take after", definition: "To resemble a relative." },
  ];

  test("recognition uses context and answer choices drawn from other words", () => {
    const exercise = buildRecognitionExercise(card(), pool);
    assert.equal(exercise.kind, "choice");
    if (exercise.kind === "choice") {
      assert.match(exercise.prompt, /take off/);
      assert.equal(exercise.context, "The plane took off on time.");
      assert.equal(exercise.options.length, 3);
      assert.equal(exercise.options.filter((option) => option.isCorrect).length, 1);
      assert.match(exercise.explanation, /To remove clothes/);
    }
  });

  test("comprehension blanks the target in a cloze sentence when possible", () => {
    const exercise = buildComprehensionExercise(card(), pool);
    assert.equal(exercise.kind, "choice");
    if (exercise.kind === "choice") {
      assert.match(exercise.context ?? "", /_____/);
      assert.equal(exercise.options.find((option) => option.isCorrect)?.label, "take off");
      assert.equal(exercise.options.length, 3);
    }
  });

  test("comprehension blanks an inflected form in an example sentence", () => {
    const noCloze = card({ cloze: null });
    const exercise = buildComprehensionExercise(noCloze, pool);
    assert.equal(exercise.kind, "choice");
    if (exercise.kind === "choice") {
      assert.match(exercise.context ?? "", /_____/);
      assert.doesNotMatch(exercise.context ?? "", /took off/i);
    }
  });

  test("exercises fall back to reveal when there are not enough distractors", () => {
    const onlyOne = [pool[0]];
    assert.equal(buildRecognitionExercise(card(), onlyOne).kind, "reveal");
    assert.equal(buildComprehensionExercise(card(), onlyOne).kind, "reveal");
  });

  test("meaning -> word checking accepts inflections, tolerates one typo as partial and rejects others", () => {
    assert.equal(checkRecallAnswer("take off", "Take Off").outcome, "correct");
    assert.equal(checkRecallAnswer("decide", "decided").outcome, "correct");
    assert.equal(checkRecallAnswer("environment", "enviroment").outcome, "partial");
    assert.equal(checkRecallAnswer("environment", "nature").outcome, "incorrect");
    assert.equal(checkRecallAnswer("environment", "").outcome, "incorrect");
  });

  test("rules-based production feedback checks basics and marks naturalness unverified", () => {
    const accepted = evaluateProductionWithRules({
      word: "take off",
      sentence: "The plane takes off at noon.",
    });
    assert.equal(accepted.evaluator, "rules");
    assert.equal(accepted.acceptable, true);
    assert.equal(accepted.meaning.status, "ok");
    assert.equal(accepted.grammar.status, "ok");
    assert.equal(accepted.naturalness.status, "unverified");
    assert.equal(accepted.appropriateness.status, "unverified");

    const missingWord = evaluateProductionWithRules({
      word: "take off",
      sentence: "The plane leaves the airport at noon.",
    });
    assert.equal(missingWord.acceptable, false);
    assert.equal(missingWord.meaning.status, "issue");

    const punctuation = evaluateProductionWithRules({
      word: "take off",
      sentence: "the plane takes off at noon",
    });
    assert.equal(punctuation.grammar.status, "partial");
    assert.equal(punctuation.acceptable, true);
    assert.match(punctuation.grammar.feedback, /capital/i);
    assert.equal(punctuation.improvedVersion, "The plane takes off at noon.");
  });

  test("production feedback parsing and acceptance stay consistent", () => {
    assert.equal(parseProductionFeedback(null), null);
    assert.equal(parseProductionFeedback({}), null);
    const parsed = parseProductionFeedback({
      evaluator: "ai",
      meaning: { status: "ok", feedback: "Good meaning." },
      grammar: { status: "partial", feedback: "Minor article issue." },
      naturalness: { status: "ok", feedback: "Sounds natural." },
      appropriateness: { status: "ok", feedback: "Fits casual context." },
      improvedVersion: "  A better sentence.  ",
      summary: "Solid attempt.",
    });
    assert.ok(parsed);
    assert.equal(parsed?.acceptable, true);
    assert.equal(parsed?.improvedVersion, "A better sentence.");

    assert.equal(
      productionAcceptableFromDimensions({
        meaning: "ok",
        grammar: "ok",
        naturalness: "issue",
        appropriateness: "ok",
        evaluator: "ai",
      }),
      false,
    );
    assert.equal(
      productionAcceptableFromDimensions({
        meaning: "ok",
        grammar: "ok",
        naturalness: "unverified",
        appropriateness: "unverified",
        evaluator: "rules",
      }),
      true,
    );
  });

  test("recent recall accuracy only uses recall logs in the requested window", () => {
    const logs: RecallLogInput[] = [
      {
        card_id: "a",
        grade: "good",
        evidence_type: "recall",
        reviewed_at: "2026-02-09T10:00:00.000Z",
      },
      {
        card_id: "a",
        grade: "hard",
        evidence_type: "recall",
        reviewed_at: "2026-02-08T10:00:00.000Z",
      },
      {
        card_id: "a",
        grade: "again",
        evidence_type: "recall",
        reviewed_at: "2026-02-07T10:00:00.000Z",
      },
      {
        card_id: "a",
        grade: "easy",
        evidence_type: "active_use",
        reviewed_at: "2026-02-09T11:00:00.000Z",
      },
      {
        card_id: "a",
        grade: "good",
        evidence_type: "recall",
        reviewed_at: "2026-01-01T10:00:00.000Z",
      },
    ];
    const summary = summarizeRecentRecallAccuracy(logs, NOW, 14);
    assert.equal(summary.attempts, 3);
    assert.equal(summary.successes, 1);
    assert.ok(summary.accuracy !== null && Math.abs(summary.accuracy - 1 / 3) < 0.0001);
    assert.deepEqual(summarizeRecentRecallAccuracy([], NOW, 14), {
      attempts: 0,
      successes: 0,
      accuracy: null,
    });
  });
});
