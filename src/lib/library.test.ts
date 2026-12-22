import { describe, it as test } from "node:test";
import { strict as assert } from "node:assert";
import { QueryClient } from "@tanstack/react-query";
import type { CardRow } from "@/components/VocabCard";
import { patchLibraryCardCache } from "./card-cache";
import { gradeCard } from "./fsrs-scheduler";
import { LIBRARY_LIST_COLUMNS, toLibraryListRow } from "./queries";
import {
  MASTERED_MIN_REPETITIONS,
  MASTERED_MIN_STABILITY_DAYS,
  cardEditSchema,
  clearLibraryFiltersSearch,
  describeLibraryEmptyState,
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
  cardFlagPatch,
  selectLibraryViewSearch,
  sortLibraryCards,
  startLearningPatch,
  summarizeLibrary,
  toCardContentPatch,
  toCardEditValues,
  toggleDueFilterSearch,
  toggleFlaggedFilterSearch,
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

  test("due and flagged filters combine with search", () => {
    assert.deepEqual(
      filterLibraryCards(searchCards, { flaggedOnly: true, now: NOW }).map((c) => c.id),
      ["2"],
    );
    assert.deepEqual(
      filterLibraryCards(searchCards, { dueOnly: true, now: NOW }).map((c) => c.id),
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

  test("view combines with due and flagged filters", () => {
    assert.deepEqual(ids({ view: "all", dueOnly: true }), [
      "started1",
      "learn1",
      "review1",
      "mastered1",
    ]);
    assert.deepEqual(ids({ view: "learning", flaggedOnly: true }), []);
    assert.deepEqual(ids({ view: "mastered", flaggedOnly: true }), ["mastered1"]);
  });

  test("summarizeLibrary aggregates statuses, due and flagged counters", () => {
    assert.deepEqual(summarizeLibrary(lifecycleCards, NOW), {
      total: 5,
      new: 1,
      learning: 2,
      review: 1,
      mastered: 1,
      due: 4,
      flagged: 1,
    });
  });
});

describe("URL search schema", () => {
  test("accepts valid views and drops malformed or removed values", () => {
    assert.deepEqual(
      librarySearchSchema.parse({
        view: "learning",
        q: "  hello  ",
        filter: "exported",
        sort: "alpha",
        due: "1",
        review: "1",
      }),
      {
        view: "learning",
        q: "hello",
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
    assert.equal((malformed as Record<string, unknown>).filter, undefined);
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

describe("Library counter and filter consistency", () => {
  const AUDIT_NOW = new Date("2026-12-22T12:00:00.000Z");

  // Mirrors the reported production state: 75 vocabulary rows, 28 unstarted
  // New Words, 47 started Learning entries, 0 multi-signal Mastered, 46 due
  // review cards. New words deliberately carry a past due_at to prove they are
  // never counted as due before learning starts.
  const reportedFixture: CardRow[] = [
    ...Array.from({ length: 28 }, (_, i) =>
      card({
        id: `new-${i}`,
        word: `new ${i}`,
        due_at: "2026-12-01T00:00:00.000Z",
      }),
    ),
    ...Array.from({ length: 40 }, (_, i) =>
      card({
        id: `learn-${i}`,
        word: `learn ${i}`,
        fsrs_state: "learning",
        card_state: "learning",
        fsrs_stability: 1.2,
        repetitions: 1,
        due_at: "2026-12-22T10:00:00.000Z",
      }),
    ),
    ...Array.from({ length: 7 }, (_, i) =>
      card({
        id: `review-${i}`,
        word: `review ${i}`,
        fsrs_state: "review",
        fsrs_stability: 10,
        repetitions: 2,
        due_at: i < 6 ? "2026-12-01T00:00:00.000Z" : "2026-12-30T00:00:00.000Z",
      }),
    ),
  ];

  test("reported counters come from one consistent row classification", () => {
    const summary = summarizeLibrary(reportedFixture, AUDIT_NOW);
    assert.deepEqual(summary, {
      total: 75,
      new: 28,
      learning: 40,
      review: 7,
      mastered: 0,
      due: 46,
      flagged: 0,
    });
    // Every vocabulary row contributes to exactly one lifecycle bucket; due is
    // an orthogonal review-card subset, never added into the lifecycle total.
    assert.equal(summary.new + summary.learning + summary.review + summary.mastered, summary.total);
    assert.ok(summary.due <= summary.total - summary.new);

    const at = { now: AUDIT_NOW };
    assert.equal(filterLibraryCards(reportedFixture, { ...at, view: "all" }).length, 75);
    assert.equal(filterLibraryCards(reportedFixture, { ...at, view: "new" }).length, 28);
    assert.equal(filterLibraryCards(reportedFixture, { ...at, view: "learning" }).length, 47);
    assert.equal(filterLibraryCards(reportedFixture, { ...at, view: "mastered" }).length, 0);
    assert.equal(filterLibraryCards(reportedFixture, { ...at, dueOnly: true }).length, 46);
  });

  test("legacy due=1&view=new URL is diagnosed and repaired by filter actions", () => {
    const legacy = librarySearchSchema.parse({ due: "1", view: "new", sort: "alpha" });
    assert.deepEqual(legacy, { due: "1", view: "new", sort: "alpha" });

    // The impossible intersection still yields 0 (no silent data changes) ...
    assert.equal(
      filterLibraryCards(reportedFixture, {
        view: "new",
        dueOnly: true,
        now: AUDIT_NOW,
      }).length,
      0,
    );

    // ... but it is no longer described as "Nothing due right now".
    const summary = summarizeLibrary(reportedFixture, AUDIT_NOW);
    const state = describeLibraryEmptyState({
      summary,
      view: "new",
      dueOnly: true,
    });
    assert.equal(state.reason, "due-hidden");
    assert.match(state.title, /46 cards due now/);
    assert.match(state.description, /New Words have not started review yet/);
    assert.ok(state.actions.some((a) => a.kind === "show-due"));
    assert.ok(state.actions.some((a) => a.kind === "show-all"));

    // Clicking a view tab clears incompatible quick filters and shows its count.
    const newView = selectLibraryViewSearch(legacy, "new");
    assert.deepEqual(newView, { view: "new", sort: "alpha" });
    assert.equal(
      filterLibraryCards(reportedFixture, {
        view: newView.view,
        now: AUDIT_NOW,
      }).length,
      28,
    );

    const learningView = selectLibraryViewSearch(legacy, "learning");
    assert.equal(learningView.due, undefined);
    assert.equal(learningView.view, "learning");
    assert.equal(
      filterLibraryCards(reportedFixture, {
        view: learningView.view,
        now: AUDIT_NOW,
      }).length,
      47,
    );

    const masteredView = selectLibraryViewSearch(legacy, "mastered");
    assert.equal(masteredView.due, undefined);
    assert.equal(masteredView.view, "mastered");
    assert.equal(
      filterLibraryCards(reportedFixture, {
        view: masteredView.view,
        now: AUDIT_NOW,
      }).length,
      0,
    );

    // Clicking Due now drops the incompatible New Words view and shows all 46.
    const dueOnly = toggleDueFilterSearch(legacy, true);
    assert.deepEqual(dueOnly, { due: "1", sort: "alpha" });
    assert.equal(
      filterLibraryCards(reportedFixture, {
        dueOnly: dueOnly.due === "1",
        now: AUDIT_NOW,
      }).length,
      46,
    );

    // Turning Due now off leaves the restored unfiltered list available.
    const dueOff = toggleDueFilterSearch(dueOnly, false);
    assert.equal(dueOff.due, undefined);
    assert.equal(filterLibraryCards(reportedFixture, { now: AUDIT_NOW }).length, 75);
  });

  test("flagged quick filter is a global scope and clear preserves only view/sort", () => {
    const search = librarySearchSchema.parse({
      view: "learning",
      sort: "alpha",
      stage: "recall",
      due: "1",
      q: "hello",
    });
    const flagged = toggleFlaggedFilterSearch(search, true);
    assert.deepEqual(flagged, {
      review: "1",
      sort: "alpha",
      q: "hello",
    });

    const cleared = clearLibraryFiltersSearch({
      ...flagged,
      view: "new",
      q: "hello",
      stage: "recall",
    });
    assert.deepEqual(cleared, { view: "new", sort: "alpha" });
  });

  test("flagging and unflagging updates the cached list, filter and counter", () => {
    const qc = new QueryClient();
    qc.setQueryData<CardRow[]>(["cards", "list"], reportedFixture);

    // Flag one new card: only needs_review changes; lifecycle stays New.
    patchLibraryCardCache(qc, "new-0", cardFlagPatch(true));
    let cached = qc.getQueryData<CardRow[]>(["cards", "list"]);
    assert.equal(cached?.find((c) => c.id === "new-0")?.needs_review, true);
    assert.equal(getCardLifecycleStatus(cached![0]), "new");

    let summary = summarizeLibrary(cached!, AUDIT_NOW);
    assert.equal(summary.flagged, 1);
    assert.equal(summary.total, 75);
    assert.equal(summary.new, 28);
    assert.equal(summary.learning, 40);
    assert.equal(summary.review, 7);
    assert.equal(summary.due, 46);
    assert.deepEqual(
      filterLibraryCards(cached!, { flaggedOnly: true, now: AUDIT_NOW }).map((c) => c.id),
      ["new-0"],
    );

    // Flag a second card and unflag the first.
    patchLibraryCardCache(qc, "new-1", cardFlagPatch(true));
    patchLibraryCardCache(qc, "new-0", cardFlagPatch(false));
    cached = qc.getQueryData<CardRow[]>(["cards", "list"]);
    summary = summarizeLibrary(cached!, AUDIT_NOW);
    assert.equal(summary.flagged, 1);
    assert.deepEqual(
      filterLibraryCards(cached!, { flaggedOnly: true, now: AUDIT_NOW }).map((c) => c.id),
      ["new-1"],
    );

    // Unflagging the last card clears both the filtered list and counter.
    patchLibraryCardCache(qc, "new-1", cardFlagPatch(false));
    cached = qc.getQueryData<CardRow[]>(["cards", "list"]);
    assert.equal(summarizeLibrary(cached!, AUDIT_NOW).flagged, 0);
    assert.deepEqual(
      filterLibraryCards(cached!, { flaggedOnly: true, now: AUDIT_NOW }).map((c) => c.id),
      [],
    );
  });

  test("flag persistence uses needs_review and survives a reload", () => {
    assert.deepEqual(cardFlagPatch(true), { needs_review: true });
    assert.deepEqual(cardFlagPatch(false), { needs_review: false });
    assert.match(LIBRARY_LIST_COLUMNS, /\bneeds_review\b/);

    const persistedRow = card({
      id: "persisted",
      word: "persisted",
      needs_review: true,
      fsrs_state: "review",
      fsrs_stability: 10,
      repetitions: 2,
    });
    const reloaded = toLibraryListRow(persistedRow);
    assert.equal(reloaded.needs_review, true);
    assert.equal(reloaded.fsrs_state, "review");
    assert.deepEqual(
      filterLibraryCards([reloaded], {
        flaggedOnly: true,
        now: AUDIT_NOW,
      }).map((c) => c.id),
      ["persisted"],
    );

    // A reloaded `?review=1` URL keeps the Flagged filter active.
    assert.deepEqual(librarySearchSchema.parse({ review: "1" }), { review: "1" });
  });

  test("empty category and hidden-filter diagnostics stay accurate", () => {
    const summary = summarizeLibrary(reportedFixture, AUDIT_NOW);

    const masteredEmpty = describeLibraryEmptyState({ summary, view: "mastered" });
    assert.equal(masteredEmpty.reason, "no-mastered");
    assert.match(masteredEmpty.title, /No Mastered words yet/);
    assert.match(masteredEmpty.description, /47 words/);

    const newOnly = reportedFixture.filter((c) => !isCardStarted(c));
    const newOnlySummary = summarizeLibrary(newOnly, AUDIT_NOW);
    assert.equal(newOnlySummary.new, 28);
    assert.equal(newOnlySummary.learning, 0);
    assert.equal(newOnlySummary.due, 0);
    const trulyNothingDue = describeLibraryEmptyState({
      summary: newOnlySummary,
      dueOnly: true,
    });
    assert.equal(trulyNothingDue.reason, "nothing-due");
    assert.equal(trulyNothingDue.title, "Nothing due right now");

    const searchEmpty = describeLibraryEmptyState({
      summary,
      query: "zzz",
    });
    assert.equal(searchEmpty.reason, "no-match");
    assert.match(searchEmpty.description, /search “zzz”/);
    assert.ok(searchEmpty.actions.some((a) => a.kind === "clear-filters"));
    assert.ok(searchEmpty.actions.some((a) => a.kind === "show-all"));

    const emptyLibrary = describeLibraryEmptyState({
      summary: summarizeLibrary([], AUDIT_NOW),
    });
    assert.equal(emptyLibrary.reason, "no-cards");
  });

  test("search combines with views, due, and mastery filters with explanations", () => {
    const fixture: CardRow[] = [
      card({ id: "n-alpha", word: "alpha new" }),
      card({
        id: "l-alpha",
        word: "alpha learn",
        fsrs_state: "learning",
        fsrs_stability: 1.5,
        repetitions: 1,
        due_at: "2026-12-20T00:00:00.000Z",
      }),
      card({
        id: "r-beta",
        word: "beta review",
        fsrs_state: "review",
        fsrs_stability: 10,
        repetitions: 2,
        due_at: "2026-12-30T00:00:00.000Z",
      }),
      card({
        id: "m-alpha",
        word: "alpha mastered",
        fsrs_state: "review",
        fsrs_stability: 30,
        repetitions: 5,
        due_at: "2026-12-20T00:00:00.000Z",
      }),
    ];
    const at = { now: AUDIT_NOW, query: "alpha" };
    assert.deepEqual(
      filterLibraryCards(fixture, { ...at, view: "new" }).map((c) => c.id),
      ["n-alpha"],
    );
    assert.deepEqual(
      filterLibraryCards(fixture, { ...at, view: "learning" }).map((c) => c.id),
      ["l-alpha"],
    );
    assert.deepEqual(
      filterLibraryCards(fixture, { ...at, view: "mastered" }).map((c) => c.id),
      ["m-alpha"],
    );
    assert.deepEqual(
      filterLibraryCards(fixture, { ...at, dueOnly: true }).map((c) => c.id),
      ["l-alpha", "m-alpha"],
    );

    const hiddenBySearch = describeLibraryEmptyState({
      summary: summarizeLibrary(fixture, AUDIT_NOW),
      query: "beta",
      dueOnly: true,
      view: "new",
    });
    assert.equal(hiddenBySearch.reason, "due-hidden");
    assert.match(hiddenBySearch.description, /New Words have not started review yet/);
    assert.match(hiddenBySearch.description, /search “beta”/);
  });

  test("new words without review cards, unscheduled learning, due and overdue", () => {
    const fixture: CardRow[] = [
      card({
        id: "new-past-due",
        word: "new past due",
        due_at: "2026-12-01T00:00:00.000Z",
      }),
      card({
        id: "learning-unscheduled",
        word: "unscheduled",
        fsrs_state: "learning",
        fsrs_stability: 1,
        repetitions: 1,
      }),
      card({
        id: "learning-future",
        word: "future",
        fsrs_state: "learning",
        fsrs_stability: 1,
        repetitions: 1,
        due_at: "2026-12-25T00:00:00.000Z",
      }),
      card({
        id: "learning-overdue",
        word: "overdue",
        fsrs_state: "learning",
        fsrs_stability: 1,
        repetitions: 1,
        due_at: "2026-12-20T00:00:00.000Z",
      }),
      card({
        id: "review-today",
        word: "today",
        fsrs_state: "review",
        fsrs_stability: 10,
        repetitions: 2,
        due_at: AUDIT_NOW.toISOString(),
      }),
      card({
        id: "mastered-overdue",
        word: "mastered overdue",
        fsrs_state: "review",
        fsrs_stability: 30,
        repetitions: 5,
        due_at: "2026-12-19T00:00:00.000Z",
      }),
    ];
    const summary = summarizeLibrary(fixture, AUDIT_NOW);
    assert.equal(summary.total, 6);
    assert.equal(summary.new, 1);
    assert.equal(summary.learning, 3);
    assert.equal(summary.review, 1);
    assert.equal(summary.mastered, 1);
    assert.equal(summary.due, 3);
    assert.equal(isCardDue(fixture[0], AUDIT_NOW), false);
    assert.equal(isCardDue(fixture[1], AUDIT_NOW), false);
    assert.equal(isCardDue(fixture[2], AUDIT_NOW), false);
    assert.equal(isCardDue(fixture[3], AUDIT_NOW), true);
    assert.equal(isCardDue(fixture[4], AUDIT_NOW), true);
    assert.equal(isCardDue(fixture[5], AUDIT_NOW), true);
  });

  test("counts update through add, start learning, FSRS review and delete", () => {
    let cards: CardRow[] = [];
    assert.deepEqual(summarizeLibrary(cards, AUDIT_NOW), {
      total: 0,
      new: 0,
      learning: 0,
      review: 0,
      mastered: 0,
      due: 0,
      flagged: 0,
    });

    const added = card({ id: "flow", word: "flow" });
    cards = [added];
    let summary = summarizeLibrary(cards, AUDIT_NOW);
    assert.equal(summary.total, 1);
    assert.equal(summary.new, 1);
    assert.equal(summary.due, 0);

    const started: CardRow = { ...added, ...startLearningPatch(AUDIT_NOW) };
    cards = [started];
    summary = summarizeLibrary(cards, AUDIT_NOW);
    assert.equal(summary.new, 0);
    assert.equal(summary.learning, 1);
    assert.equal(summary.due, 1);

    const reviewed: CardRow = { ...started, ...gradeCard(started, "good", AUDIT_NOW) };
    cards = [reviewed];
    summary = summarizeLibrary(cards, AUDIT_NOW);
    assert.equal(summary.total, 1);
    assert.equal(summary.new, 0);
    assert.equal(summary.learning + summary.review + summary.mastered, 1);
    assert.ok(reviewed.due_at && new Date(reviewed.due_at).getTime() > AUDIT_NOW.getTime());
    assert.equal(summary.due, 0);
    assert.equal(
      summarizeLibrary(cards, new Date(new Date(reviewed.due_at!).getTime() + 1000)).due,
      1,
    );

    cards = [];
    summary = summarizeLibrary(cards, AUDIT_NOW);
    assert.equal(summary.total, 0);
    assert.equal(summary.learning, 0);
    assert.equal(summary.due, 0);
  });

  test("duplicate word rows are counted as separate vocabulary entries, not shared cards", () => {
    // The current schema stores vocabulary content and its FSRS review state on
    // one `cards` row (1:1); there is no separate vocabulary-entry table and no
    // 1:N vocabulary -> cards relation. Two rows with the same word remain two
    // vocabulary entries, each counted once.
    const duplicateWords = [
      card({ id: "dup-1", word: "same word" }),
      card({ id: "dup-2", word: "same word" }),
    ];
    const summary = summarizeLibrary(duplicateWords, AUDIT_NOW);
    assert.equal(summary.total, 2);
    assert.equal(summary.new, 2);
    assert.equal(summary.due, 0);
  });
});
