import { supabase } from "@/integrations/supabase/client";
import type { Tables, TablesUpdate } from "@/integrations/supabase/types";
import type { CefrLevel } from "@/integrations/supabase/learner-profile.types";
import { isMissingColumnError, isMissingRelationError } from "./postgrest-errors";
import { normalizeLexeme } from "./recommendations";

export type RecommendationRow = Tables<"vocabulary_recommendations">;
export type RecommendationStatus = "new" | "saved" | "skipped" | "learning";

export interface LearnerPreferences {
  current_level: CefrLevel;
  interests: string[];
  learning_goals: string[];
}

const MAX_ACTIVE_RECOMMENDATIONS = 60;
const DEFAULT_PREFERENCES: LearnerPreferences = {
  current_level: "B1",
  interests: [],
  learning_goals: [],
};

function isCefrLevel(value: unknown): value is CefrLevel {
  return typeof value === "string" && ["A1", "A2", "B1", "B2", "C1", "C2"].includes(value);
}

function cleanTags(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    const clean = raw.trim().replace(/\s+/g, " ").slice(0, 60);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out.slice(0, 12);
}

/** Active (new / saved) recommendations, bounded and ordered by batch + rank. */
export async function fetchRecommendations(): Promise<RecommendationRow[]> {
  const { data, error } = await supabase
    .from("vocabulary_recommendations")
    .select("*")
    .in("status", ["new", "saved"])
    .order("created_at", { ascending: false })
    .order("rank", { ascending: true })
    .limit(MAX_ACTIVE_RECOMMENDATIONS);
  if (error) {
    if (isMissingRelationError(error)) {
      throw new Error(
        "New Words suggestions need the latest database migration (0006_vocabulary_recommendations_and_feedback.sql) to be applied.",
      );
    }
    throw error;
  }
  return (data ?? []) as RecommendationRow[];
}

export async function fetchSkippedRecommendationCount(): Promise<number> {
  const { count, error } = await supabase
    .from("vocabulary_recommendations")
    .select("id", { count: "exact", head: true })
    .eq("status", "skipped");
  if (error) {
    if (isMissingRelationError(error)) return 0;
    throw error;
  }
  return count ?? 0;
}

async function getUserId(): Promise<string> {
  const {
    data: { user },
    error,
  } = await supabase.auth.getUser();
  if (error) throw error;
  if (!user) throw new Error("You need to be signed in.");
  return user.id;
}

async function insertRecommendationEvent(
  userId: string,
  recommendationId: string,
  eventType: "learn" | "save" | "unsave" | "skip" | "restore",
): Promise<void> {
  const { error } = await supabase.from("vocabulary_recommendation_events").insert({
    user_id: userId,
    recommendation_id: recommendationId,
    event_type: eventType,
  });
  // Interaction history is best-effort; the status change itself is the source
  // of truth for what the learner sees.
  if (error && !isMissingRelationError(error)) throw error;
}

export interface RecommendationStatePatch {
  status: RecommendationStatus;
  saved_at?: string | null;
  skipped_at?: string | null;
  learned_at?: string | null;
  card_id?: string | null;
}

/** Update a recommendation and record the matching feedback-loop event. */
export async function updateRecommendationState(
  id: string,
  patch: RecommendationStatePatch,
  eventType: "learn" | "save" | "unsave" | "skip" | "restore",
): Promise<void> {
  const userId = await getUserId();
  const update: TablesUpdate<"vocabulary_recommendations"> = {
    ...patch,
    updated_at: new Date().toISOString(),
  };
  const { error } = await supabase
    .from("vocabulary_recommendations")
    .update(update)
    .eq("id", id)
    .eq("user_id", userId);
  if (error) throw error;
  await insertRecommendationEvent(userId, id, eventType);
}

export async function saveRecommendation(id: string): Promise<void> {
  await updateRecommendationState(
    id,
    { status: "saved", saved_at: new Date().toISOString(), skipped_at: null },
    "save",
  );
}

export async function unsaveRecommendation(id: string): Promise<void> {
  await updateRecommendationState(id, { status: "new", saved_at: null }, "unsave");
}

export async function skipRecommendation(id: string): Promise<void> {
  await updateRecommendationState(
    id,
    { status: "skipped", skipped_at: new Date().toISOString() },
    "skip",
  );
}

export async function markRecommendationLearning(id: string, cardId: string): Promise<void> {
  await updateRecommendationState(
    id,
    {
      status: "learning",
      card_id: cardId,
      learned_at: new Date().toISOString(),
    },
    "learn",
  );
}

// ---------------------------------------------------------------------------
// Learner interests / goals (used as recommendation signals)
// ---------------------------------------------------------------------------

export async function fetchLearnerPreferences(): Promise<LearnerPreferences> {
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return DEFAULT_PREFERENCES;

  const withPrefs = await supabase
    .from("learner_profile")
    .select("current_level, interests, learning_goals")
    .eq("user_id", user.id)
    .maybeSingle();
  if (!withPrefs.error && withPrefs.data) {
    const row = withPrefs.data as {
      current_level?: string;
      interests?: string[] | null;
      learning_goals?: string[] | null;
    };
    return {
      current_level: isCefrLevel(row.current_level) ? row.current_level : "B1",
      interests: cleanTags(row.interests ?? []),
      learning_goals: cleanTags(row.learning_goals ?? []),
    };
  }
  if (withPrefs.error && !isMissingColumnError(withPrefs.error)) {
    if (!isMissingRelationError(withPrefs.error)) throw withPrefs.error;
    return DEFAULT_PREFERENCES;
  }

  // Migration not applied yet: current_level still works.
  const base = await supabase
    .from("learner_profile")
    .select("current_level")
    .eq("user_id", user.id)
    .maybeSingle();
  if (base.error) {
    if (isMissingRelationError(base.error) || isMissingColumnError(base.error)) {
      return DEFAULT_PREFERENCES;
    }
    throw base.error;
  }
  const level = (base.data as { current_level?: string } | null)?.current_level;
  return { ...DEFAULT_PREFERENCES, current_level: isCefrLevel(level) ? level : "B1" };
}

export async function saveLearnerPreferences(input: {
  interests: string[];
  learning_goals: string[];
}): Promise<void> {
  const userId = await getUserId();
  const now = new Date().toISOString();
  const payload = {
    user_id: userId,
    interests: cleanTags(input.interests),
    learning_goals: cleanTags(input.learning_goals),
    updated_at: now,
  };
  const { error } = await supabase
    .from("learner_profile")
    .upsert(payload, { onConflict: "user_id" });
  if (error) {
    if (isMissingColumnError(error) || isMissingRelationError(error)) {
      throw new Error(
        "Your goals could not be saved yet — the latest database migration still needs to be applied.",
      );
    }
    throw new Error(error.message);
  }
}

// ---------------------------------------------------------------------------
// Active vocabulary use in speaking exercises (feedback loop, active_use)
// ---------------------------------------------------------------------------

/**
 * Record that the learner actually produced target vocabulary in a speaking
 * exercise. This is `active_use` evidence, separate from review recall.
 */
export async function recordVocabularyActiveUse(
  words: readonly string[],
  context: string,
  source: "fluency" | "pronunciation" | "shadowing" | "grammar" = "fluency",
): Promise<void> {
  const cleaned = cleanTagsExtended(words).slice(0, 10);
  if (cleaned.length === 0) return;
  try {
    const userId = await getUserId();
    const lowered = cleaned.map((word) => normalizeLexeme(word));
    const { data, error } = await supabase.from("cards").select("id, word").in("word", cleaned);
    let cards = data ?? [];
    if (error) throw error;

    // Fallback for case differences: resolve via the already-normalised list.
    if (cards.length === 0) {
      const all = await supabase
        .from("cards")
        .select("id, word")
        .order("created_at", { ascending: false })
        .limit(200);
      cards = (all.data ?? []).filter((row) =>
        lowered.includes(normalizeLexeme((row as { word: string }).word)),
      );
    }
    if (cards.length === 0) return;

    const now = new Date().toISOString();
    const rows = (cards as { id: string }[]).map((card) => ({
      user_id: userId,
      card_id: card.id,
      source,
      context: context.slice(0, 400),
      used_at: now,
    }));
    const { error: insertError } = await supabase.from("vocabulary_usage_events").insert(rows);
    if (insertError && !isMissingRelationError(insertError)) throw insertError;
  } catch {
    // Feedback capture must never break saving a speaking recording.
  }
}

function cleanTagsExtended(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    const clean = raw.trim();
    if (!clean) continue;
    const key = normalizeLexeme(clean);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out;
}
