import { supabase } from "@/integrations/supabase/client";
import type { CardRow } from "@/components/VocabCard";
import { computeDayStreak, toDayKey } from "@/lib/day-key";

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
  const [
    cards,
    cardsWeek,
    lessons,
    lessonsWeek,
    videos,
    videosWeek,
    dueCardsResult,
    sessions,
  ] = await Promise.all([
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
      .lte("due_at", now),
    supabase
      .from("fluency_sessions")
      .select("completed_at")
      .not("completed_at", "is", null)
      .order("completed_at", { ascending: false }),
  ]);

  let dueCardsCount = 0;
  if (dueCardsResult.error) {
    // Fallback if due_at column doesn't exist on remote DB yet
    const { count: allCardsCount } = await supabase
      .from("cards")
      .select("id", { count: "exact", head: true });
    dueCardsCount = allCardsCount ?? 0;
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
    .lte("due_at", now);
  if (error) {
    const { count: all } = await supabase
      .from("cards")
      .select("id", { count: "exact", head: true });
    return all ?? 0;
  }
  return count ?? 0;
}

// ---------------------------------------------------------------------------
// Library list (light columns) + counts + full-row fetch for export
// ---------------------------------------------------------------------------

/**
 * Light list projection. Definition/French stay in the payload so the existing
 * client-side search/filter/sort/grouping behaviour stays identical (payload
 * for 3,000 cards is ~1.3 MB, under the 1.5 MB budget). Heavy fields
 * (grammar/examples/cloze/speaking/source_*) are fetched lazily on first flip.
 */
export const LIBRARY_LIST_COLUMNS =
  "id, word, ipa, pos, level, definition, french, exported, tags, needs_review, due_at, created_at";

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
    tags: card.tags,
    needs_review: card.needs_review,
    due_at: card.due_at,
    created_at: card.created_at,
  };
}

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

export interface LibraryCounts {
  total: number;
  queued: number;
  exported: number;
  review: number;
}

export async function fetchLibraryCounts(): Promise<LibraryCounts> {
  const [total, queued, exported, review] = await Promise.all([
    supabase.from("cards").select("id", { count: "exact", head: true }),
    supabase
      .from("cards")
      .select("id", { count: "exact", head: true })
      .eq("exported", false),
    supabase
      .from("cards")
      .select("id", { count: "exact", head: true })
      .eq("exported", true),
    supabase
      .from("cards")
      .select("id", { count: "exact", head: true })
      .eq("needs_review", true),
  ]);
  if (total.error) throw total.error;
  return {
    total: total.count ?? 0,
    queued: queued.count ?? 0,
    exported: exported.count ?? 0,
    review: review.count ?? 0,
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

/** Fetch the heavy fields of one card on first flip / preview. */
export async function fetchCardDetail(cardId: string): Promise<Partial<CardRow>> {
  const { data, error } = await supabase
    .from("cards")
    .select(
      "definition, french, grammar, examples, cloze, speaking_q1, speaking_a1, speaking_q2, speaking_a2, source_type, source_ref, source_context",
    )
    .eq("id", cardId)
    .maybeSingle();
  if (error) throw error;
  return (data ?? {}) as Partial<CardRow>;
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

  // Fallback query if due_at column does not exist on remote database yet
  const { data: fallbackData, error: fallbackErr } = await supabase
    .from("cards")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(500);

  if (fallbackErr) {
    throw fallbackErr;
  }

  const nowMs = Date.now();
  return ((fallbackData ?? []) as CardRow[]).filter((c) => {
    if (!c.due_at) return true;
    return new Date(c.due_at).getTime() <= nowMs;
  });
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
