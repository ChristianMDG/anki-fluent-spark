// Pure review-session organisation.
//
// FSRS remains the single source of truth for *when* a card is due. This module
// only organises the due queue for a daily session: workload visibility,
// overdue vs due-today split, new-vs-review balance, and a daily cap on
// never-reviewed cards so a large backlog is not buried under new words.

export interface ReviewCardLike {
  id: string;
  word: string;
  due_at?: string | null;
  fsrs_state?: string | null;
  fsrs_stability?: number | null;
  card_state?: string | null;
  learning_step?: number | null;
  fsrs_last_review?: string | null;
  last_reviewed_at?: string | null;
  repetitions?: number | null;
}

export type ReviewBucket = "new" | "learning" | "review";

export const REVIEW_DEFAULT_DAILY_NEW = 10;
export const REVIEW_ESTIMATE_SECONDS: Record<ReviewBucket, number> = {
  new: 25,
  learning: 15,
  review: 20,
};

/**
 * - new: started card that has never been graded (no recall history yet)
 * - learning: in FSRS learning/relearning steps
 * - review: in FSRS review state (including previously mastered cards)
 */
export function classifyReviewBucket(card: ReviewCardLike): ReviewBucket {
  const hasRecallHistory =
    Boolean(card.fsrs_last_review || card.last_reviewed_at) ||
    (card.repetitions ?? 0) > 0 ||
    card.fsrs_state === "review" ||
    card.fsrs_state === "relearning" ||
    card.card_state === "review";
  if (!hasRecallHistory) return "new";
  if (card.fsrs_state === "review" || (!card.fsrs_state && card.card_state === "review")) {
    return "review";
  }
  return "learning";
}

function hasStarted(card: ReviewCardLike): boolean {
  if (card.fsrs_state && card.fsrs_state !== "new") return true;
  if (card.card_state && card.card_state !== "new") return true;
  return Boolean(card.fsrs_last_review || card.last_reviewed_at);
}

/** Mirrors `isCardDue` in library.ts, using the stored FSRS due timestamp. */
export function isReviewCardDue(card: ReviewCardLike, now: Date = new Date()): boolean {
  if (!hasStarted(card) || !card.due_at) return false;
  const dueMs = new Date(card.due_at).getTime();
  return Number.isFinite(dueMs) && dueMs <= now.getTime();
}

function dueMs(card: ReviewCardLike): number {
  const ms = card.due_at ? new Date(card.due_at).getTime() : Number.NaN;
  return Number.isFinite(ms) ? ms : Number.POSITIVE_INFINITY;
}

function sortByDueAsc<T extends ReviewCardLike>(cards: T[]): T[] {
  return [...cards].sort((a, b) => dueMs(a) - dueMs(b) || a.id.localeCompare(b.id));
}

function startOfLocalDay(now: Date): number {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  return start.getTime();
}

/** Daily new-card allowance shrinks as the review backlog grows. */
export function dailyNewAllowanceForBacklog(reviewBacklog: number): number {
  const backlog = Math.max(0, Math.floor(reviewBacklog || 0));
  if (backlog >= 40) return 0;
  if (backlog >= 20) return 2;
  if (backlog >= 10) return 5;
  return REVIEW_DEFAULT_DAILY_NEW;
}

export interface ReviewWorkload {
  due: number;
  overdue: number;
  dueToday: number;
  buckets: Record<ReviewBucket, number>;
  estimateSeconds: number;
}

function collectDue<T extends ReviewCardLike>(
  cards: readonly T[],
  now: Date,
): { dueCards: T[]; workload: ReviewWorkload } {
  const dayStart = startOfLocalDay(now);
  const dueCards: T[] = [];
  const buckets: Record<ReviewBucket, number> = { new: 0, learning: 0, review: 0 };
  let overdue = 0;

  for (const card of cards) {
    if (!isReviewCardDue(card, now)) continue;
    dueCards.push(card);
    buckets[classifyReviewBucket(card)] += 1;
    if (dueMs(card) < dayStart) overdue += 1;
  }

  const estimateSeconds =
    buckets.new * REVIEW_ESTIMATE_SECONDS.new +
    buckets.learning * REVIEW_ESTIMATE_SECONDS.learning +
    buckets.review * REVIEW_ESTIMATE_SECONDS.review;

  return {
    dueCards,
    workload: {
      due: dueCards.length,
      overdue,
      dueToday: dueCards.length - overdue,
      buckets,
      estimateSeconds,
    },
  };
}

/** Workload snapshot over every due card, before any daily session capping. */
export function summarizeReviewWorkload(
  cards: readonly ReviewCardLike[],
  now: Date = new Date(),
): ReviewWorkload {
  return collectDue(cards, now).workload;
}

export interface BuildReviewSessionOptions {
  now?: Date;
  /** New cards already introduced today (counted from review_logs). */
  newIntroducedToday?: number;
  /** User explicitly chose to study extra new cards despite the balance cap. */
  extraNewAllowance?: number;
  /** Override the base daily cap (tests / power users). */
  maxNewPerDay?: number;
}

export interface ReviewSessionPlan<T extends ReviewCardLike = ReviewCardLike> {
  /** Ordered cards to study now (FSRS due order, reviews before new). */
  cards: T[];
  /** New cards held back to protect the review/new balance. */
  deferredNewCards: T[];
  deferredNewCount: number;
  workload: ReviewWorkload;
  baseNewLimit: number;
  dailyNewLimit: number;
  newAllowanceRemaining: number;
  /** Estimated time for the cards in this session. */
  estimateSeconds: number;
}

export function buildReviewSession<T extends ReviewCardLike>(
  cards: readonly T[],
  options: BuildReviewSessionOptions = {},
): ReviewSessionPlan<T> {
  const now = options.now ?? new Date();
  const introducedToday = Math.max(0, Math.floor(options.newIntroducedToday ?? 0));
  const extra = Math.max(0, Math.floor(options.extraNewAllowance ?? 0));
  const { dueCards, workload } = collectDue(cards, now);

  const reviewBacklog = workload.buckets.learning + workload.buckets.review;
  const baseNewLimit = options.maxNewPerDay ?? dailyNewAllowanceForBacklog(reviewBacklog);
  const dailyNewLimit = baseNewLimit + extra;
  const newAllowanceRemaining = Math.max(0, dailyNewLimit - introducedToday);

  const reviewAndLearning = sortByDueAsc(
    dueCards.filter((card) => classifyReviewBucket(card) !== "new"),
  );
  const allNew = sortByDueAsc(dueCards.filter((card) => classifyReviewBucket(card) === "new"));
  const visibleNew = allNew.slice(0, newAllowanceRemaining);
  const deferredNewCards = allNew.slice(newAllowanceRemaining);

  const ordered = [...reviewAndLearning, ...visibleNew];
  const estimateSeconds = ordered.reduce(
    (acc, card) => acc + REVIEW_ESTIMATE_SECONDS[classifyReviewBucket(card)],
    0,
  );

  return {
    cards: ordered,
    deferredNewCards,
    deferredNewCount: deferredNewCards.length,
    workload,
    baseNewLimit,
    dailyNewLimit,
    newAllowanceRemaining,
    estimateSeconds,
  };
}
