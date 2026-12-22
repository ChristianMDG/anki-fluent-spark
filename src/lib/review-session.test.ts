import { describe, it as test } from "node:test";
import { strict as assert } from "node:assert";
import {
  buildReviewSession,
  classifyReviewBucket,
  dailyNewAllowanceForBacklog,
  isReviewCardDue,
  summarizeReviewWorkload,
  type ReviewCardLike,
} from "./review-session";

const NOW = new Date("2026-01-10T12:00:00.000Z");

function reviewCard(id: string, overrides: Partial<ReviewCardLike> = {}): ReviewCardLike {
  return {
    id,
    word: `word-${id}`,
    due_at: "2026-01-10T08:00:00.000Z",
    fsrs_state: "review",
    fsrs_stability: 10,
    repetitions: 3,
    ...overrides,
  };
}

function newCard(id: string, overrides: Partial<ReviewCardLike> = {}): ReviewCardLike {
  return {
    id,
    word: `new-${id}`,
    due_at: "2026-01-10T09:00:00.000Z",
    card_state: "learning",
    learning_step: 0,
    repetitions: 0,
    fsrs_state: "new",
    ...overrides,
  };
}

function learningCard(id: string, overrides: Partial<ReviewCardLike> = {}): ReviewCardLike {
  return {
    id,
    word: `learning-${id}`,
    due_at: "2026-01-10T09:30:00.000Z",
    fsrs_state: "learning",
    fsrs_stability: 1.2,
    repetitions: 1,
    fsrs_last_review: "2026-01-10T09:20:00.000Z",
    ...overrides,
  };
}

describe("Review session organisation", () => {
  test("classifies new, learning and review cards from FSRS history", () => {
    assert.equal(classifyReviewBucket(newCard("n1")), "new");
    assert.equal(classifyReviewBucket(learningCard("l1")), "learning");
    assert.equal(classifyReviewBucket(reviewCard("r1")), "review");
    assert.equal(classifyReviewBucket(reviewCard("r2", { fsrs_state: "relearning" })), "learning");
    // Started but never graded still counts as new for balance purposes.
    assert.equal(
      classifyReviewBucket(
        newCard("n2", { fsrs_state: null, card_state: "learning", repetitions: 0 }),
      ),
      "new",
    );
  });

  test("due determination uses the stored FSRS due timestamp", () => {
    assert.equal(isReviewCardDue(reviewCard("r1"), NOW), true);
    assert.equal(
      isReviewCardDue(reviewCard("r2", { due_at: "2026-01-11T12:00:00.000Z" }), NOW),
      false,
    );
    assert.equal(
      isReviewCardDue(newCard("n1", { due_at: "2026-01-11T12:00:00.000Z" }), NOW),
      false,
    );
  });

  test("empty queue produces an empty plan", () => {
    const plan = buildReviewSession([], { now: NOW });
    assert.equal(plan.cards.length, 0);
    assert.equal(plan.deferredNewCount, 0);
    assert.equal(plan.workload.due, 0);
    assert.equal(plan.estimateSeconds, 0);
  });

  test("one session shows overdue vs due today, FSRS order and reviews before new", () => {
    const cards = [
      newCard("n2", { due_at: "2026-01-10T10:00:00.000Z" }),
      reviewCard("r-overdue", { due_at: "2026-01-08T08:00:00.000Z" }),
      learningCard("l1"),
      newCard("n1", { due_at: "2026-01-10T08:00:00.000Z" }),
      reviewCard("r-today", { due_at: "2026-01-10T11:00:00.000Z" }),
      reviewCard("future", { due_at: "2026-01-12T10:00:00.000Z" }),
    ];
    const plan = buildReviewSession(cards, { now: NOW });

    assert.equal(plan.workload.due, 5);
    assert.equal(plan.workload.overdue, 1);
    assert.equal(plan.workload.dueToday, 4);
    assert.deepEqual(plan.workload.buckets, { new: 2, learning: 1, review: 2 });
    assert.deepEqual(
      plan.cards.map((card) => card.id),
      ["r-overdue", "l1", "r-today", "n1", "n2"],
    );
    assert.equal(plan.deferredNewCount, 0);
    assert.equal(plan.estimateSeconds, 20 + 15 + 20 + 25 + 25);
  });

  test("large review backlog holds new cards back instead of overwhelming", () => {
    assert.equal(dailyNewAllowanceForBacklog(0), 10);
    assert.equal(dailyNewAllowanceForBacklog(10), 5);
    assert.equal(dailyNewAllowanceForBacklog(20), 2);
    assert.equal(dailyNewAllowanceForBacklog(40), 0);

    const cards = [
      ...Array.from({ length: 25 }, (_, i) =>
        reviewCard(`r${i}`, { due_at: new Date(NOW.getTime() - (i + 1) * 60000).toISOString() }),
      ),
      ...Array.from({ length: 5 }, (_, i) => newCard(`n${i}`)),
    ];
    const plan = buildReviewSession(cards, { now: NOW });
    assert.equal(plan.baseNewLimit, 2);
    assert.equal(plan.dailyNewLimit, 2);
    assert.equal(plan.newAllowanceRemaining, 2);
    assert.equal(plan.cards.length, 27);
    assert.equal(plan.cards.filter((card) => classifyReviewBucket(card) === "new").length, 2);
    assert.equal(plan.deferredNewCount, 3);
  });

  test("daily cap accounts for new cards already introduced today", () => {
    const cards = Array.from({ length: 25 }, (_, i) =>
      reviewCard(`r${i}`, { due_at: new Date(NOW.getTime() - (i + 1) * 60000).toISOString() }),
    );
    const newCards = Array.from({ length: 3 }, (_, i) => newCard(`n${i}`));
    const plan = buildReviewSession([...cards, ...newCards], {
      now: NOW,
      newIntroducedToday: 2,
    });
    assert.equal(plan.dailyNewLimit, 2);
    assert.equal(plan.newAllowanceRemaining, 0);
    assert.equal(plan.deferredNewCount, 3);

    const extra = buildReviewSession([...cards, ...newCards], {
      now: NOW,
      newIntroducedToday: 2,
      extraNewAllowance: 2,
    });
    assert.equal(extra.newAllowanceRemaining, 2);
    assert.equal(extra.cards.filter((card) => classifyReviewBucket(card) === "new").length, 2);
  });

  test("workload summary counts all due cards regardless of new cap", () => {
    const cards = [
      ...Array.from({ length: 45 }, (_, i) => reviewCard(`r${i}`)),
      newCard("n1"),
      reviewCard("future", { due_at: "2026-01-11T00:00:00.000Z" }),
    ];
    const workload = summarizeReviewWorkload(cards, NOW);
    assert.equal(workload.due, 46);
    assert.deepEqual(workload.buckets, { new: 1, learning: 0, review: 45 });
    const plan = buildReviewSession(cards, { now: NOW });
    assert.equal(plan.baseNewLimit, 0);
    assert.equal(plan.cards.filter((card) => classifyReviewBucket(card) === "new").length, 0);
    assert.equal(plan.deferredNewCount, 1);
  });
});
