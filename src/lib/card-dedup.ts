/**
 * Canonical comparison helpers for Library card words.
 *
 * Duplicate detection must not depend on raw string equality: users type the
 * same word or expression with different case, Unicode forms, whitespace or
 * typographic apostrophes. These helpers are pure and shared by client
 * lookups and server-side saves so both paths agree on what is a duplicate.
 */

export function normalizeCardWordKey(value: string): string {
  return value
    .normalize("NFKC")
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(/[\u2018\u2019\u201B\u2032\u00B4`]/g, "'")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/** Escape SQL LIKE/PostgREST wildcard characters so a word is matched literally. */
export function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_*]/g, "\\$&");
}

/**
 * Build an ILIKE candidate pattern that tolerates the normalization variants
 * this app treats as duplicates: apostrophe variants and whitespace runs. The
 * caller must still confirm the match with `findMatchingCard` in JS because
 * ILIKE is only a candidate filter.
 */
export function buildCardWordLookupPattern(value: string): string {
  const key = normalizeCardWordKey(value);
  if (!key) return "";
  return escapeLikePattern(key).replace(/'/g, "_").replace(/ /g, "%");
}

export function findMatchingCard<T extends { word: string }>(
  cards: readonly T[],
  word: string,
): T | null {
  const key = normalizeCardWordKey(word);
  if (!key) return null;
  return cards.find((card) => normalizeCardWordKey(card.word) === key) ?? null;
}
