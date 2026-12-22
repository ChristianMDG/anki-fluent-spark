import { supabase } from "@/integrations/supabase/client";
import type { CardRow } from "@/components/VocabCard";
import { computeDayStreak, toDayKey } from "@/lib/day-key";
import { isCardDue, startLearningPatch, type CardContentPatch } from "./library";
import { isMissingColumnError } from "./postgrest-errors";

/**
 * PostgREST filter for cards that have entered the review system: either a
 * real FSRS state (written by Review) or the `card_state` marker set when a
 * New word is started from Library. Unstarted New cards are excluded.
 */
const STARTED_CARD_FILTER =
  "fsrs_state.in.(learning,review,relearning),card_state.in.(learning,review,relearning),fsrs_last_review.not.is.null,last_reviewed_at.not.is.null";

/**
 * Freshness overrides for the queries that must feel live. The QueryClient
 * default is 30s (see src/router.tsx); these are shorter/overridden explicitly.
 */
export const QUERY_FRESHNESS = {
  default: 30_000,
  libraryList: 30_000,
  dueQueue: 15_000,
  dueCount: 15_000,
  dailyGoal: 15_000,
  moduleStatus: 20_000,
} as const;

// ---------------------------------------------------------------------------
// Home / stats
// ---------------------------------------------------------------------------

export interface HomeStats {
  cards: number;
  cardsWeek: number;
  lessons: number;
  lessonsWeek: number;
  videos: number;
  videosWeek: number;
  dueCards: number;
  streak: number;
}

export async function fetchHomeStats(): Promise<HomeStats> {
  const oneWeekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const now = new Date().toISOString();
  const [cards, cardsWeek, lessons, lessonsWeek, videos, videosWeek, dueCardsResult, sessions] =
    await Promise.all([
      supabase.from("cards").select("id", { count: "exact", head: true }),
      supabase
        .from("cards")
        .select("id", { count: "exact", head: true })
        .gte("created_at", oneWeekAgo),
      supabase.from("lessons").select("id", { count: "exact", head: true }),
      supabase
        .from("lessons")
        .select("id", { count: "exact", head: true })
        .gte("created_at", oneWeekAgo),
      supabase.from("shadowing_videos").select("id", { count: "exact", head: true }),
      supabase
        .from("shadowing_videos")
        .select("id", { count: "exact", head: true })
        .gte("created_at", oneWeekAgo),
      supabase
        .from("cards")
        .select("id", { count: "exact", head: true })
        .lte("due_at", now)
        .or(STARTED_CARD_FILTER),
      supabase
        .from("fluency_sessions")
        .select("completed_at")
        .not("completed_at", "is", null)
        .order("completed_at", { ascending: false }),
    ]);

  let dueCardsCount = 0;
  if (dueCardsResult.error) {
    // Fallback if due_at column doesn't exist on remote DB yet: never mark
    // every card as due; reuse the shared due selector instead.
    dueCardsCount = await fetchDueCount();
  } else {
    dueCardsCount = dueCardsResult.count ?? 0;
  }

  const streak = computeDayStreak(
    (sessions.data ?? []).map((r) => r.completed_at as string | null),
  );

  return {
    cards: cards.count ?? 0,
    cardsWeek: cardsWeek.count ?? 0,
    lessons: lessons.count ?? 0,
    lessonsWeek: lessonsWeek.count ?? 0,
    videos: videos.count ?? 0,
    videosWeek: videosWeek.count ?? 0,
    dueCards: dueCardsCount,
    streak,
  };
}

/** Lightweight due-count used by the nav badge and command palette. */
export async function fetchDueCount(): Promise<number> {
  const now = new Date().toISOString();
  const { count, error } = await supabase
    .from("cards")
    .select("id", { count: "exact", head: true })
    .lte("due_at", now)
    .or(STARTED_CARD_FILTER);
  if (error) {
    // Never report every vocabulary entry as due when the scheduling query
    // fails. Fall back to the same light rows and pure selector Library uses.
    try {
      const cards = await fetchLibraryCards();
      return cards.filter((card) => isCardDue(card)).length;
    } catch {
      return 0;
    }
  }
  return count ?? 0;
}

// ---------------------------------------------------------------------------
// Library list (light columns) + full-row fetch for export
// ---------------------------------------------------------------------------

export const LIBRARY_LIST_COLUMNS = [
  "id",
  "word",
  "ipa",
  "pos",
  "level",
  "definition",
  "french",
  "exported",
  "needs_review",
  "due_at",
  "created_at",
  "last_reviewed_at",
  "card_state",
  "learning_step",
  "fsrs_state",
  "fsrs_stability",
  "fsrs_difficulty",
  "fsrs_step",
  "fsrs_last_review",
  "repetitions",
].join(", ");

export async function fetchLibraryCards(): Promise<CardRow[]> {
  // Supabase caps a single response at 1000 rows, so page through until the
  // library is fully loaded instead of silently showing only the newest 500.
  const PAGE_SIZE = 500;
  const rows: CardRow[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await supabase
      .from("cards")
      .select(LIBRARY_LIST_COLUMNS)
      .order("created_at", { ascending: false })
      .order("id", { ascending: true })
      .range(from, from + PAGE_SIZE - 1);
    if (error) throw error;
    const page = (data ?? []) as unknown as CardRow[];
    rows.push(...page);
    if (page.length < PAGE_SIZE) break;
  }
  return rows;
}

export function toLibraryListRow(card: CardRow): CardRow {
  return {
    id: card.id,
    word: card.word,
    ipa: card.ipa,
    pos: card.pos,
    level: card.level,
    definition: card.definition,
    french: card.french,
    exported: card.exported,
    needs_review: card.needs_review,
    due_at: card.due_at,
    created_at: card.created_at,
    last_reviewed_at: card.last_reviewed_at ?? null,
    card_state: card.card_state ?? "new",
    learning_step: card.learning_step ?? 0,
    fsrs_state: card.fsrs_state ?? "new",
    fsrs_stability: card.fsrs_stability ?? null,
    fsrs_difficulty: card.fsrs_difficulty ?? null,
    fsrs_step: card.fsrs_step ?? null,
    fsrs_last_review: card.fsrs_last_review ?? null,
    repetitions: card.repetitions ?? 0,
  };
}

/** Fetch full rows (all 13 fields + provenance) for the selected ids. */
export async function fetchCardsByIds(ids: string[]): Promise<Map<string, CardRow>> {
  const byId = new Map<string, CardRow>();
  const CHUNK = 150;
  for (let i = 0; i < ids.length; i += CHUNK) {
    const chunk = ids.slice(i, i + CHUNK);
    const { data, error } = await supabase.from("cards").select("*").in("id", chunk);
    if (error) throw error;
    for (const row of (data ?? []) as CardRow[]) {
      byId.set(row.id, row);
    }
  }
  return byId;
}

const CARD_DETAIL_BASE_COLUMNS =
  "definition, french, grammar, examples, cloze, speaking_q1, speaking_a1, speaking_q2, speaking_a2";
const CARD_DETAIL_PROVENANCE_COLUMNS = "source_type, source_ref, source_context";

async function selectCardDetail(
  cardId: string,
  columns: string,
): Promise<{ data: Partial<CardRow> | null; error: unknown }> {
  const { data, error } = await supabase
    .from("cards")
    .select(columns)
    .eq("id", cardId)
    .maybeSingle();
  return { data: (data ?? null) as unknown as Partial<CardRow> | null, error };
}

/** Fetch the heavy fields of one card on first flip / preview. */
export async function fetchCardDetail(cardId: string): Promise<Partial<CardRow>> {
  const primary = await selectCardDetail(
    cardId,
    `${CARD_DETAIL_BASE_COLUMNS}, ${CARD_DETAIL_PROVENANCE_COLUMNS}`,
  );
  if (!primary.error) return primary.data ?? {};
  if (!isMissingColumnError(primary.error)) throw primary.error;

  // Provenance columns are added by an optional migration; keep card details
  // readable while the remote database has not applied it yet.
  const fallback = await selectCardDetail(cardId, CARD_DETAIL_BASE_COLUMNS);
  if (fallback.error) throw fallback.error;
  return fallback.data ?? {};
}

// ---------------------------------------------------------------------------
// Card mutations (single data-access point shared by Library, Quick add, Lesson)
// ---------------------------------------------------------------------------

function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, "\\$&");
}

/** Case-insensitive exact word lookup used to avoid paying for duplicate AI cards. */
export async function findExistingCardByWord(word: string): Promise<CardRow | null> {
  const normalized = word.trim().toLowerCase();
  if (!normalized) return null;
  const { data, error } = await supabase
    .from("cards")
    .select("*")
    .ilike("word", escapeLikePattern(normalized))
    .limit(10);
  if (error) throw error;
  return (
    ((data ?? []) as CardRow[]).find((c) => c.word.trim().toLowerCase() === normalized) ?? null
  );
}

function assertNoError(error: { message: string } | null, fallback: string): void {
  if (error) throw new Error(error.message || fallback);
}

export async function setCardExported(cardId: string, exported: boolean): Promise<void> {
  const { error } = await supabase.from("cards").update({ exported }).eq("id", cardId);
  assertNoError(error, "Could not update the export queue.");
}

export async function setCardNeedsReview(cardId: string, needsReview: boolean): Promise<void> {
  const { error } = await supabase
    .from("cards")
    .update({ needs_review: needsReview })
    .eq("id", cardId);
  assertNoError(error, "Could not update the review flag.");
}

/**
 * Admit a New card into the learning path. Only the lightweight start marker
 * and due date are written; the first Review grade runs the real FSRS
 * New -> Learning transition.
 */
export async function startCardLearning(cardId: string): Promise<void> {
  const { error } = await supabase.from("cards").update(startLearningPatch()).eq("id", cardId);
  assertNoError(error, "Could not start learning for this card.");
}

export async function updateCardContent(
  cardId: string,
  patch: CardContentPatch,
  options: { wordChanged?: boolean } = {},
): Promise<void> {
  const { error } = await supabase.from("cards").update(patch).eq("id", cardId);
  assertNoError(error, "Could not save the card.");
  if (options.wordChanged) {
    // The cached lesson was written for the previous word; drop it so the next
    // "Full lesson" is generated from the corrected word.
    await supabase.from("lessons").delete().eq("card_id", cardId);
  }
}

export async function deleteCardById(cardId: string): Promise<void> {
  const { error } = await supabase.from("cards").delete().eq("id", cardId);
  assertNoError(error, "Could not delete the card.");
}

export async function deleteAllCards(): Promise<void> {
  const {
    data: { user },
    error: userError,
  } = await supabase.auth.getUser();
  assertNoError(userError, "Could not verify your session.");
  if (!user) throw new Error("You need to be signed in to clear your library.");
  const { error } = await supabase.from("cards").delete().eq("user_id", user.id);
  assertNoError(error, "Could not clear the library.");
}

/**
 * Mark exported cards in chunks: one `.in()` with thousands of UUIDs overflows
 * the PostgREST request URL.
 */
export async function markCardsExported(cardIds: string[]): Promise<void> {
  const CHUNK = 200;
  for (let i = 0; i < cardIds.length; i += CHUNK) {
    const { error } = await supabase
      .from("cards")
      .update({ exported: true })
      .in("id", cardIds.slice(i, i + CHUNK));
    assertNoError(error, "Could not update the export queue.");
  }
}

// ---------------------------------------------------------------------------
// Review due queue
// ---------------------------------------------------------------------------

export async function fetchDueQueue(): Promise<CardRow[]> {
  const nowIso = new Date().toISOString();

  // Primary query: filter by due_at <= now().
  // Page through every due card: a fixed cap made the session end with
  // "All caught up" while hundreds of cards were still due.
  const PAGE_SIZE = 500;
  const dueRows: CardRow[] = [];
  let pageError: { message: string } | null = null;
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await supabase
      .from("cards")
      .select("*")
      .lte("due_at", nowIso)
      .or(STARTED_CARD_FILTER)
      .order("due_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, from + PAGE_SIZE - 1);
    if (error) {
      pageError = error;
      break;
    }
    const page = (data ?? []) as CardRow[];
    dueRows.push(...page);
    if (page.length < PAGE_SIZE) break;
  }

  if (!pageError) {
    return dueRows;
  }

  // Fallback query if due_at/FSRS columns do not exist on remote database yet.
  const { data: fallbackData, error: fallbackErr } = await supabase
    .from("cards")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(500);

  if (fallbackErr) {
    throw fallbackErr;
  }

  const now = new Date(nowIso);
  return ((fallbackData ?? []) as CardRow[]).filter((c) => isCardDue(c, now));
}

// ---------------------------------------------------------------------------
// Practice module live status lines
// ---------------------------------------------------------------------------

export async function fetchShadowingStatus(): Promise<string> {
  const { data, error } = await supabase
    .from("shadowing_videos")
    .select("title, last_watched_at, created_at")
    .order("last_watched_at", { ascending: false, nullsFirst: false })
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  if (!data) return "No videos yet";
  return `Last video: ${data.title || "Untitled video"}`;
}

export async function fetchFluencyStatus(): Promise<string> {
  const { data, error } = await supabase
    .from("fluency_sessions")
    .select("completed_at")
    .not("completed_at", "is", null)
    .order("completed_at", { ascending: false })
    .limit(365);
  if (error) throw error;
  const rows = data ?? [];
  const streak = computeDayStreak(rows.map((r) => r.completed_at as string | null));
  const today = toDayKey(new Date());
  const doneToday = rows.some(
    (r) => r.completed_at && toDayKey(new Date(r.completed_at)) === today,
  );
  if (streak === 0 && !doneToday) return "No sessions yet";
  if (doneToday) return `${streak}-day streak · done today`;
  return `${streak}-day streak · not done today`;
}

export async function fetchGrammarReadyCount(): Promise<number> {
  const { count, error } = await supabase
    .from("cards")
    .select("id", { count: "exact", head: true });
  if (error) return 0;
  return count ?? 0;
}

export async function fetchReadingStatus(): Promise<string> {
  const { data, error } = await supabase
    .from("reading_progress")
    .select("book_title")
    .order("updated_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  if (!data?.book_title) return "No book in progress";
  return `Continue: ${data.book_title}`;
}

export async function fetchPronunciationStatus(): Promise<string> {
  const { data, error } = await supabase
    .from("custom_pronunciation_items")
    .select("word_or_phrase")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  if (!data?.word_or_phrase) return "No items yet";
  return `Last item: ${data.word_or_phrase}`;
}
