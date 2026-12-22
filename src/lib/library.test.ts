import { describe, it as test } from "node:test";
import { strict as assert } from "node:assert";
import type { CardRow } from "@/components/VocabCard";
import { gradeCard } from "./fsrs-scheduler";
import {
  MASTERED_MIN_REPETITIONS,
  MASTERED_MIN_STABILITY_DAYS,
  cardEditSchema,
  fieldErrorsFrom,
  filterLibraryCards,
  getCardLibraryStatus,
  getCardLifecycleStatus,
  getNextReviewLabel,
  groupCardsByLevel,
  isCardDue,
  isCardStarted,
  librarySearchSchema,
  normalizeLevel,
  normalizeSearch,
  sortLibraryCards,
  startLearningPatch,
  summarizeLibrary,
  toCardContentPatch,
  toCardEditValues,
} from "./library";
import { frenchHtmlToText, parseCard } from "./parse-card";
import { assessVocabularyMastery, buildVocabularyAssessments } from "./mastery";

function card(overrides: Partial<CardRow> & { id: string; word: string }): CardRow {
  return {
    ipa: null,
    pos: null,
    level: "B1",
    definition: null,
    french: null,
    exported: false,
    needs_review: false,
    ...overrides,
  };
}

const NOW = new Date("2026-01-10T00:00:00.000Z");

const searchCards: CardRow[] = [
  card({
    id: "1",
    word: "Café",
    ipa: "/ˈkæfeɪ/",
    pos: "noun",
    level: "b2",
    definition: "A <b>coffee</b> house",
    french: "Café<br>Restaurant",
    exported: true,
    fsrs_state: "review",
    fsrs_stability: 30,
    fsrs_difficulty: 5,
    repetitions: 4,
    due_at: "2026-01-01T00:00:00.000Z",
  }),
  card({
    id: "2",
    word: "apple",
    level: "A1",
    definition: "A fruit",
    needs_review: true,
  }),
  card({
    id: "3",
    word: "serendipity",
    level: null,
    definition: "Happy accident",
  }),
];

describe("Library search and normalisation", () => {
  test("normalizeSearch is case- and accent-insensitive", () => {
    assert.equal(normalizeSearch("  Café  "), "cafe");
    assert.equal(normalizeSearch("BÊTE"), "bete");
  });

  test("search covers word, IPA, POS, definition HTML and French", () => {
    assert.deepEqual(
      filterLibraryCards(searchCards, { query: "kæf" }).map((c) => c.id),
      ["1"],
    );
    assert.deepEqual(
      filterLibraryCards(searchCards, { query: "NOUN" }).map((c) => c.id),
      ["1"],
    );
    assert.deepEqual(
      filterLibraryCards(searchCards, { query: "coffee" }).map((c) => c.id),
      ["1"],
    );
    assert.deepEqual(
      filterLibraryCards(searchCards, { query: "restaurant" }).map((c) => c.id),
      ["1"],
    );
    assert.deepEqual(
      filterLibraryCards(searchCards, { query: "SERENDIP" }).map((c) => c.id),
      ["3"],
    );
  });

  test("export, due and flagged filters combine with search", () => {
    assert.deepEqual(
      filterLibraryCards(searchCards, { filter: "queued", now: NOW }).map((c) => c.id),
      ["2", "3"],
    );
    assert.deepEqual(
      filterLibraryCards(searchCards, { filter: "exported", now: NOW }).map((c) => c.id),
      ["1"],
    );
    assert.deepEqual(
      filterLibraryCards(searchCards, { flaggedOnly: true, now: NOW }).map((c) => c.id),
      ["2"],
    );
    assert.deepEqual(
      filterLibraryCards(searchCards, { dueOnly: true, now: NOW }).map((c) => c.id),
      ["1"],
    );
    assert.deepEqual(
      filterLibraryCards(searchCards, { filter: "exported", dueOnly: true, now: NOW }).map(
        (c) => c.id,
      ),
      ["1"],
    );
    assert.deepEqual(
      filterLibraryCards(searchCards, { query: "apple", flaggedOnly: true, now: NOW }).map(
        (c) => c.id,
      ),
      ["2"],
    );
  });

  test("sort alpha ignores case/diacritics and keeps recent order otherwise", () => {
    assert.deepEqual(
      sortLibraryCards(searchCards, "recent").map((c) => c.id),
      ["1", "2", "3"],
    );
    assert.deepEqual(
      sortLibraryCards(searchCards, "alpha").map((c) => c.id),
      ["2", "1", "3"],
    );
  });
});

describe("Level grouping", () => {
  test("normalizes lowercase levels and collects unknown or missing levels as Other", () => {
    assert.equal(normalizeLevel("b2"), "B2");
    assert.equal(normalizeLevel(" z9 "), "Other");
    assert.equal(normalizeLevel(null), "Other");
    assert.deepEqual(
      groupCardsByLevel(searchCards).map((g) => [g.key, g.cards.map((c) => c.id)]),
      [
        ["A1", ["2"]],
        ["B2", ["1"]],
        ["Other", ["3"]],
      ],
    );
  });
});

describe("Learning lifecycle classification", () => {
  const base = card({ id: "base", word: "base" });

  test("unstarted cards are New even if they have a past due date", () => {
    const neverStarted = card({
      id: "n1",
      word: "never",
      due_at: "2025-01-01T00:00:00.000Z",
    });
    assert.equal(isCardStarted(neverStarted), false);
    assert.equal(getCardLifecycleStatus(neverStarted), "new");
    assert.equal(isCardDue(neverStarted, NOW), false);
    assert.equal(getNextReviewLabel(neverStarted, NOW), "Not started");
  });

  test("starting learning enters Learning and queues the card as due now", () => {
    const patch = startLearningPatch(NOW);
    assert.deepEqual(patch, {
      card_state: "learning",
      learning_step: 0,
      due_at: NOW.toISOString(),
    });
    const started: CardRow = { ...base, ...patch };
    assert.equal(isCardStarted(started), true);
    assert.equal(getCardLifecycleStatus(started), "learning");
    assert.equal(isCardDue(started, NOW), true);
    assert.equal(getNextReviewLabel(started, NOW), "Due now");
  });

  test("FSRS learning/relearning states map to Learning", () => {
    assert.equal(
      getCardLifecycleStatus(
        card({
          id: "l1",
          word: "learning",
          fsrs_state: "learning",
          fsrs_stability: 2.3,
          repetitions: 1,
          due_at: "2026-01-10T00:10:00.000Z",
        }),
      ),
      "learning",
    );
    assert.equal(
      getCardLifecycleStatus(
        card({
          id: "r1",
          word: "relearning",
          fsrs_state: "relearning",
          fsrs_stability: 30,
          repetitions: 5,
          due_at: "2026-01-10T00:10:00.000Z",
        }),
      ),
      "learning",
    );
  });

  test("Review requires FSRS review state and Mastered requires stability + reps", () => {
    const review = (overrides: Partial<CardRow>) =>
      getCardLifecycleStatus(
        card({
          id: "rv",
          word: "review",
          fsrs_state: "review",
          fsrs_difficulty: 5,
          due_at: "2026-01-12T00:00:00.000Z",
          ...overrides,
        }),
      );

    assert.equal(review({ fsrs_stability: 8.296, repetitions: 1 }), "review");
    assert.equal(review({ fsrs_stability: 30, repetitions: 2 }), "review");
    assert.equal(review({ fsrs_stability: 15, repetitions: 5 }), "review");
    assert.equal(
      review({
        fsrs_stability: MASTERED_MIN_STABILITY_DAYS,
        repetitions: MASTERED_MIN_REPETITIONS,
      }),
      "mastered",
    );
    assert.equal(review({ fsrs_stability: 48, repetitions: 6 }), "mastered");
  });

  test("next review label formats future delays and handles missing schedule", () => {
    const started = card({
      id: "s1",
      word: "scheduled",
      card_state: "learning",
      due_at: "2026-01-12T00:00:00.000Z",
    });
    assert.equal(getNextReviewLabel(started, NOW), "in 2d");
    assert.equal(isCardDue(started, NOW), false);
    assert.equal(
      getNextReviewLabel(card({ id: "s2", word: "unscheduled", card_state: "learning" }), NOW),
      "Not scheduled",
    );
  });
});

describe("Learning views and summary", () => {
  const lifecycleCards: CardRow[] = [
    card({ id: "new1", word: "new one" }),
    card({
      id: "started1",
      word: "started",
      card_state: "learning",
      due_at: "2026-01-01T00:00:00.000Z",
    }),
    card({
      id: "learn1",
      word: "learning",
      fsrs_state: "learning",
      fsrs_stability: 1.2,
      fsrs_difficulty: 5,
      repetitions: 1,
      due_at: "2026-01-02T00:00:00.000Z",
    }),
    card({
      id: "review1",
      word: "review",
      fsrs_state: "review",
      fsrs_stability: 10,
      fsrs_difficulty: 5,
      repetitions: 2,
      due_at: "2026-01-03T00:00:00.000Z",
    }),
    card({
      id: "mastered1",
      word: "mastered",
      fsrs_state: "review",
      fsrs_stability: 25,
      fsrs_difficulty: 5,
      repetitions: 4,
      due_at: "2026-01-04T00:00:00.000Z",
      exported: true,
      needs_review: true,
    }),
  ];

  const ids = (view: Parameters<typeof filterLibraryCards>[1]) =>
    filterLibraryCards(lifecycleCards, { ...view, now: NOW }).map((c) => c.id);

  test("views select All, New, Learning (learning + review) and Mastered", () => {
    assert.deepEqual(ids({ view: "all" }), ["new1", "started1", "learn1", "review1", "mastered1"]);
    assert.deepEqual(ids({ view: "new" }), ["new1"]);
    assert.deepEqual(ids({ view: "learning" }), ["started1", "learn1", "review1"]);
    assert.deepEqual(ids({ view: "mastered" }), ["mastered1"]);
  });

  test("view combines with export, due and flagged filters", () => {
    assert.deepEqual(ids({ view: "learning", filter: "queued" }), [
      "started1",
      "learn1",
      "review1",
    ]);
    assert.deepEqual(ids({ view: "all", dueOnly: true }), [
      "started1",
      "learn1",
      "review1",
      "mastered1",
    ]);
    assert.deepEqual(ids({ view: "learning", flaggedOnly: true }), []);
    assert.deepEqual(ids({ view: "mastered", filter: "exported", flaggedOnly: true }), [
      "mastered1",
    ]);
  });

  test("summarizeLibrary aggregates statuses, due and export counters", () => {
    assert.deepEqual(summarizeLibrary(lifecycleCards, NOW), {
      total: 5,
      new: 1,
      learning: 2,
      review: 1,
      mastered: 1,
      due: 4,
      flagged: 1,
      queued: 4,
      exported: 1,
    });
  });
});

describe("URL search schema", () => {
  test("accepts valid views/filters and drops malformed or removed values", () => {
    assert.deepEqual(
      librarySearchSchema.parse({
        view: "learning",
        q: "  hello  ",
        filter: "queued",
        sort: "alpha",
        due: "1",
        review: "1",
      }),
      {
        view: "learning",
        q: "hello",
        filter: "queued",
        sort: "alpha",
        due: "1",
        review: "1",
      },
    );
    const malformed = librarySearchSchema.parse({
      view: "bogus",
      filter: "bogus",
      sort: "bogus",
      due: "0",
      review: "x",
      tag: "Tech",
    });
    assert.equal(malformed.view, undefined);
    assert.equal(malformed.filter, undefined);
    assert.equal(malformed.sort, undefined);
    assert.equal(malformed.due, undefined);
    assert.equal(malformed.review, undefined);
    assert.equal((malformed as Record<string, unknown>).tag, undefined);
  });
});

describe("FSRS lifecycle integration", () => {
  test("start learning + first review transitions through real FSRS states", () => {
    const t0 = new Date("2026-01-10T09:00:00.000Z");
    let row = card({ id: "flow", word: "flow" });
    assert.equal(getCardLifecycleStatus(row), "new");

    row = { ...row, ...startLearningPatch(t0) };
    assert.equal(getCardLifecycleStatus(row), "learning");

    const firstGood = gradeCard(row, "good", t0);
    row = { ...row, ...firstGood };
    assert.equal(row.fsrs_state, "learning");
    assert.equal(row.repetitions, 1);
    assert.equal(getCardLifecycleStatus(row), "learning");

    // First successful review as Easy enters Review, never Mastered after one review.
    let easyRow = { ...card({ id: "flow-easy", word: "flow easy" }), ...startLearningPatch(t0) };
    easyRow = { ...easyRow, ...gradeCard(easyRow, "easy", t0) };
    assert.equal(easyRow.fsrs_state, "review");
    assert.equal(easyRow.repetitions, 1);
    assert.equal(getCardLifecycleStatus(easyRow), "review");

    // Subsequent reviews on the due dates grow stability/repetitions until Mastered.
    let steps = 0;
    while (getCardLifecycleStatus(easyRow) !== "mastered" && steps < 10) {
      const reviewAt = new Date(easyRow.due_at!);
      easyRow = { ...easyRow, ...gradeCard(easyRow, "good", reviewAt) };
      steps += 1;
      if (getCardLifecycleStatus(easyRow) !== "mastered") {
        assert.ok(
          (easyRow.repetitions ?? 0) < MASTERED_MIN_REPETITIONS ||
            (easyRow.fsrs_stability ?? 0) < MASTERED_MIN_STABILITY_DAYS,
        );
      }
    }
    assert.equal(getCardLifecycleStatus(easyRow), "mastered");
    assert.ok((easyRow.repetitions ?? 0) >= MASTERED_MIN_REPETITIONS);
    assert.ok((easyRow.fsrs_stability ?? 0) >= MASTERED_MIN_STABILITY_DAYS);
    assert.ok(steps >= 1);
  });
});

describe("Card editing", () => {
  test("raw parsed French is escaped even for a single sense", () => {
    const parsed = parseCard("WORD\nRock & Roll\nFRENCH\nRock < Roll; Rouler\n");
    assert.equal(parsed.french, "Rock &lt; Roll<br>Rouler");
  });

  test("maps stored HTML French to plain text and back to sanitized HTML", () => {
    const values = toCardEditValues(
      card({
        id: "e1",
        word: " café ",
        level: "b1",
        definition: "A drink",
        french: "Café<br>Boisson &amp; lieu",
      }),
    );
    assert.equal(values.level, "B1");
    assert.equal(values.french, "Café\nBoisson & lieu");

    const patch = toCardContentPatch({
      ...values,
      french: "Café\nBoisson <chaude>",
      ipa: " /ka.fe/ ",
    });
    assert.equal(patch.ipa, "/ka.fe/");
    assert.equal(patch.french, "Café<br>Boisson &lt;chaude&gt;");
    assert.equal(frenchHtmlToText(patch.french ?? ""), "Café\nBoisson <chaude>");
  });

  test("blank optional fields become null and empty word / long field are rejected", () => {
    const patch = toCardContentPatch({
      word: " word ",
      ipa: " ",
      pos: "",
      level: "",
      definition: " ",
      french: " ",
    });
    assert.deepEqual(patch, {
      word: "word",
      ipa: null,
      pos: null,
      level: null,
      definition: null,
      french: null,
    });

    const invalid = cardEditSchema.safeParse({
      word: " ",
      ipa: "",
      pos: "",
      level: "B1",
      definition: "",
      french: "",
    });
    assert.equal(invalid.success, false);
    if (!invalid.success) {
      const errors = fieldErrorsFrom(invalid.error);
      assert.ok(errors.word);
    }

    const badLevel = cardEditSchema.safeParse({
      word: "ok",
      ipa: "",
      pos: "",
      level: "Z9",
      definition: "",
      french: "",
    });
    assert.equal(badLevel.success, false);
  });
});

describe("Mastery-aware Library status", () => {
  const fsrsMastered = card({
    id: "fm",
    word: "mastered-by-fsrs",
    fsrs_state: "review",
    fsrs_stability: 40,
    repetitions: 5,
    due_at: "2026-02-01T00:00:00.000Z",
  });
  const fresh = card({ id: "fresh", word: "fresh" });

  test("legacy callers keep FSRS-only lifecycle when no mastery map is supplied", () => {
    assert.equal(getCardLibraryStatus(fsrsMastered), "mastered");
    assert.equal(getCardLibraryStatus(fsrsMastered, undefined), "mastered");
  });

  test("multi-signal mastery prevents FSRS-only cards from showing as Mastered", () => {
    const cards = [fsrsMastered, fresh];
    const assessments = buildVocabularyAssessments(cards, {}, NOW);
    const assessment = assessments.get(fsrsMastered.id) ?? null;
    assert.ok(assessment);
    assert.equal(assessment?.isMastered, false);
    // It still has FSRS review state, so Library shows Review rather than Mastered.
    assert.equal(getCardLibraryStatus(fsrsMastered, assessment), "review");

    const summary = summarizeLibrary(cards, NOW, assessments);
    assert.equal(summary.mastered, 0);
    assert.equal(summary.review, 1);
    assert.equal(summary.new, 1);

    // An unstarted card that only has mastery evidence stays New in Library
    // until the learner starts FSRS learning, so Start learning is still offered.
    const unstartedRecognition = assessVocabularyMastery(card({ id: "u", word: "unstarted" }), {
      practiceEvents: [
        {
          card_id: "u",
          activity: "recognition",
          outcome: "correct",
          difficulty: 1,
          created_at: NOW.toISOString(),
        },
      ],
    });
    assert.equal(unstartedRecognition.stage, "comprehension");
    assert.equal(
      getCardLibraryStatus(card({ id: "u", word: "unstarted" }), unstartedRecognition),
      "new",
    );

    // The mastery-stage filter works from the assessment map.
    assert.deepEqual(
      filterLibraryCards(cards, {
        masteryByCardId: assessments,
        stage: "recognition",
        now: NOW,
      }).map((c) => c.id),
      ["fm"],
    );
    assert.deepEqual(
      filterLibraryCards(cards, {
        masteryByCardId: assessments,
        view: "mastered",
        now: NOW,
      }).map((c) => c.id),
      [],
    );
  });
});
