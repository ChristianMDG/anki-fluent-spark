import {
  legacyAnalysisFromCache,
  normalizePronunciationKey,
  parseCachedPronunciationAnalysis,
  type PronunciationAnalysis,
  type PronunciationCacheRow,
} from "./pronunciation-analysis";

export interface PronunciationCacheError {
  code?: string | null;
}

export interface PronunciationCacheRecord extends PronunciationCacheRow {
  id: string;
  user_id: string;
  ipa: string;
  challenge_category: string;
  articulation_tip: string;
}

export interface PronunciationCacheKeyRow {
  id: string;
  word_or_phrase: string;
}

export interface PronunciationCacheInsertPayload {
  user_id: string;
  word_or_phrase: string;
  ipa: string;
  challenge_category: string;
  articulation_tip: string;
  confusable_alternative: string | null;
  stress_note: string | null;
  analysis: Record<string, unknown>;
}

export interface PronunciationCacheUpdatePayload {
  ipa: string;
  challenge_category: string;
  articulation_tip: string;
  confusable_alternative: string | null;
  stress_note: string | null;
  analysis: Record<string, unknown>;
}

export interface PronunciationCacheStore {
  findExact(
    userId: string,
    key: string,
  ): Promise<{ data: PronunciationCacheRecord | null; error: PronunciationCacheError | null }>;
  listUserKeys(
    userId: string,
  ): Promise<{ data: PronunciationCacheKeyRow[] | null; error: PronunciationCacheError | null }>;
  getById(
    userId: string,
    id: string,
  ): Promise<{ data: PronunciationCacheRecord | null; error: PronunciationCacheError | null }>;
  insert(
    payload: PronunciationCacheInsertPayload,
  ): Promise<{ data: { id: string } | null; error: PronunciationCacheError | null }>;
  updateById(
    userId: string,
    id: string,
    payload: PronunciationCacheUpdatePayload,
  ): Promise<{ error: PronunciationCacheError | null }>;
}

/**
 * Store the structured analysis as a self-describing JSON payload. `source`
 * is always written as `ai_suggestion`; a generation timestamp is added when
 * the analysis does not already carry one. Legacy columns stay populated for
 * backwards-compatible reads.
 */
export function serializePronunciationAnalysis(
  analysis: PronunciationAnalysis,
  generatedAt: string = analysis.generatedAt ?? new Date().toISOString(),
): Record<string, unknown> {
  return {
    source: "ai_suggestion",
    generatedAt,
    analyzedWord: analysis.analyzedWord,
    challengeCategory: analysis.challengeCategory,
    ipaSuggestion: analysis.ipaSuggestion,
    accent: analysis.accent,
    syllables: analysis.syllables,
    stressSuggestion: analysis.stressSuggestion,
    articulationExplanation: analysis.articulationExplanation,
    placement: analysis.placement,
    frenchSpeakerDifficulties: analysis.frenchSpeakerDifficulties,
    confusableAlternative: analysis.confusableAlternative,
    contrastNote: analysis.contrastNote,
    practiceSentence: analysis.practiceSentence,
    ambiguityNote: analysis.ambiguityNote,
    uncertaintyNote: analysis.uncertaintyNote,
  };
}

function legacyColumns(analysis: PronunciationAnalysis) {
  return {
    ipa: analysis.ipaSuggestion ?? "",
    challenge_category: analysis.challengeCategory,
    articulation_tip: analysis.articulationExplanation,
    confusable_alternative: analysis.confusableAlternative,
    stress_note: analysis.stressSuggestion,
  };
}

export function buildPronunciationCacheInsertPayload(
  userId: string,
  key: string,
  analysis: PronunciationAnalysis,
): PronunciationCacheInsertPayload {
  return {
    user_id: userId,
    word_or_phrase: normalizePronunciationKey(key),
    ...legacyColumns(analysis),
    analysis: serializePronunciationAnalysis(analysis),
  };
}

export function buildPronunciationCacheUpdatePayload(
  analysis: PronunciationAnalysis,
): PronunciationCacheUpdatePayload {
  return {
    ...legacyColumns(analysis),
    analysis: serializePronunciationAnalysis(analysis),
  };
}

export interface CachedPronunciationLookup {
  analysis: PronunciationAnalysis | null;
  rowId: string | null;
  error: PronunciationCacheError | null;
}

/**
 * Read the cache for one normalized key.
 *
 * Uses equality on the canonical key instead of ILIKE (so `%`/`_` cannot act
 * as wildcards). If the exact key misses, compares user-owned rows in JS to
 * support legacy rows saved with different casing/whitespace.
 */
export async function getCachedPronunciationAnalysis(
  store: PronunciationCacheStore,
  userId: string,
  key: string,
  targetWord: string,
): Promise<CachedPronunciationLookup> {
  const normalizedKey = normalizePronunciationKey(key);
  if (!normalizedKey) return { analysis: null, rowId: null, error: null };

  const exact = await store.findExact(userId, normalizedKey);
  if (exact.error) return { analysis: null, rowId: null, error: exact.error };

  let row = exact.data;
  if (!row) {
    const keys = await store.listUserKeys(userId);
    if (keys.error) return { analysis: null, rowId: null, error: keys.error };
    const match = keys.data?.find(
      (candidate) => normalizePronunciationKey(candidate.word_or_phrase) === normalizedKey,
    );
    if (match) {
      const byId = await store.getById(userId, match.id);
      if (byId.error) return { analysis: null, rowId: null, error: byId.error };
      row = byId.data;
    }
  }

  if (!row) return { analysis: null, rowId: null, error: null };

  const analysis =
    parseCachedPronunciationAnalysis(row.analysis, targetWord) ?? legacyAnalysisFromCache(row);
  return { analysis, rowId: row.id, error: null };
}

/**
 * Persist an analysis without assuming a specific unique index shape.
 *
 * Existing rows are updated by primary key. New rows are inserted without an
 * `ON CONFLICT (user_id, word_or_phrase)` target, because one migration defines
 * a case-insensitive expression index on `lower(word_or_phrase)` while another
 * defines the plain columns. A 23505 race/legacy conflict falls back to finding
 * the normalized row and updating it by id.
 */
export async function persistPronunciationAnalysis(
  store: PronunciationCacheStore,
  userId: string,
  key: string,
  analysis: PronunciationAnalysis,
  existingRowId: string | null = null,
): Promise<PronunciationCacheError | null> {
  const normalizedKey = normalizePronunciationKey(key);
  const updatePayload = buildPronunciationCacheUpdatePayload(analysis);

  if (existingRowId) {
    const updated = await store.updateById(userId, existingRowId, updatePayload);
    return updated.error;
  }

  const inserted = await store.insert(
    buildPronunciationCacheInsertPayload(userId, normalizedKey, analysis),
  );
  if (!inserted.error) return null;
  if (inserted.error.code !== "23505") return inserted.error;

  const keys = await store.listUserKeys(userId);
  if (keys.error) return keys.error;
  const match = keys.data?.find(
    (candidate) => normalizePronunciationKey(candidate.word_or_phrase) === normalizedKey,
  );
  if (!match) return inserted.error;

  const updated = await store.updateById(userId, match.id, updatePayload);
  return updated.error;
}
