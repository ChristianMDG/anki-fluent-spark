import type { QueryClient } from "@tanstack/react-query";
import type { CardRow } from "@/components/VocabCard";
import { toLibraryListRow } from "@/lib/queries";

/**
 * Cache helpers for card mutations. Single-card edits patch the cached rows
 * directly instead of invalidating and re-downloading every page of the
 * library; only the small count queries are refreshed.
 */

const LIBRARY_LIST_KEY = ["cards", "list"] as const;
const PENDING_COUNT_KEY = ["cards", "pending-count"] as const;
const DUE_COUNT_KEY = ["cards", "due-count"] as const;
const DUE_QUEUE_KEY = ["cards", "due-queue"] as const;

export function patchLibraryCardCache(
  qc: QueryClient,
  cardId: string,
  patch: Partial<CardRow>,
): void {
  qc.setQueryData<CardRow[]>(LIBRARY_LIST_KEY, (cards) =>
    cards?.map((card) => (card.id === cardId ? { ...card, ...patch } : card)),
  );
  qc.setQueryData<Partial<CardRow>>(["card-detail", cardId], (detail) =>
    detail ? { ...detail, ...patch } : detail,
  );
}

/** Mark a batch of exported cards in the cached list without refetching it. */
export function markCardsExportedInCache(qc: QueryClient, cardIds: readonly string[]): void {
  const ids = new Set(cardIds);
  if (ids.size === 0) return;
  qc.setQueryData<CardRow[]>(LIBRARY_LIST_KEY, (cards) =>
    cards?.map((card) => (ids.has(card.id) && !card.exported ? { ...card, exported: true } : card)),
  );
}

/** Insert a freshly generated card at the top of the newest-first list cache. */
export function prependLibraryCard(qc: QueryClient, card: CardRow): void {
  qc.setQueryData<CardRow[]>(LIBRARY_LIST_KEY, (cards) => {
    if (!cards) return cards;
    return [toLibraryListRow(card), ...cards.filter((c) => c.id !== card.id)];
  });
}

export function removeLibraryCardFromCache(qc: QueryClient, cardId: string): void {
  qc.setQueryData<CardRow[]>(LIBRARY_LIST_KEY, (cards) =>
    cards?.filter((card) => card.id !== cardId),
  );
  removeCardDetailCaches(qc, cardId);
}

export function removeCardDetailCaches(qc: QueryClient, cardId: string): void {
  qc.removeQueries({ queryKey: ["card-detail", cardId] });
  qc.removeQueries({ queryKey: ["lesson", cardId] });
}

export function clearLibraryCaches(qc: QueryClient): void {
  qc.setQueryData<CardRow[]>(LIBRARY_LIST_KEY, []);
  qc.removeQueries({ queryKey: ["card-detail"] });
  qc.removeQueries({ queryKey: ["lesson"] });
}

/** Counts affected by an `exported` flag change (header export badge). */
export function invalidateExportBadges(qc: QueryClient): void {
  qc.invalidateQueries({ queryKey: PENDING_COUNT_KEY });
}

/** Counts affected by a `needs_review` flag change (home/review stats). */
export function invalidateReviewBadges(qc: QueryClient): void {
  qc.invalidateQueries({ queryKey: ["stats"] });
}

/**
 * Refresh every derived count/queue after a card is created, started, graded
 * or deleted: dashboard, due badges, review queue and practice statuses.
 * Library lifecycle counts are derived directly from the cached card list.
 */
export function invalidateCardAggregates(qc: QueryClient): void {
  qc.invalidateQueries({ queryKey: PENDING_COUNT_KEY });
  qc.invalidateQueries({ queryKey: DUE_COUNT_KEY });
  qc.invalidateQueries({ queryKey: DUE_QUEUE_KEY });
  qc.invalidateQueries({ queryKey: ["stats"] });
  qc.invalidateQueries({ queryKey: ["daily_count"] });
  qc.invalidateQueries({ queryKey: ["module-status"] });
  qc.invalidateQueries({ queryKey: ["cards", "grammar-ready-count"] });
  qc.invalidateQueries({ queryKey: ["cards", "streak-heatmap"] });
}
