import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { Json } from "@/integrations/supabase/types";
import type { CefrLevel } from "@/integrations/supabase/learner-profile.types";
import {
  deriveVocabularySignals,
  normalizeCandidateKind,
  normalizeCandidateLevel,
  normalizeLexeme,
  rankRecommendations,
  RECOMMENDATION_CEFR_LEVELS,
  type CardSignalInput,
  type RecommendationCandidate,
  type RecommendationContext,
  type RecommendationEventSignalInput,
  type ReviewLogSignalInput,
  type UsageEventSignalInput,
  type WeakPointSignalInput,
} from "./recommendations";
import { isMissingColumnError, isMissingRelationError } from "./postgrest-errors";

const AI_URL = "https://ai.gateway.lovable.dev/v1/chat/completions";
const AI_MODEL = "google/gemini-2.5-flash";
const RECOMMENDATION_COOLDOWN_MS = 6 * 60 * 60 * 1000;
const RECOMMENDATION_LIMIT = 10;
const RECOMMENDATION_REQUEST_COUNT = 14;
const STARTED_CARD_FILTER =
  "fsrs_state.in.(learning,review,relearning),card_state.in.(learning,review,relearning)";

const RECOMMENDATION_SYSTEM = `You are an expert English vocabulary coach for French-speaking learners.
Return ONLY valid JSON, no preamble, no markdown.
Schema: {"candidates":[{"word":"...","kind":"word|expression|collocation|phrasal_verb|conversational_pattern","level":"A1|A2|B1|B2|C1|C2","pos":"...","ipa":"/.../","definition":"simple English definition","french":"French translation","example":"one natural English example sentence","exampleTranslation":"French translation of the example","utility":0-100,"speakingUsefulness":0-100,"topics":["..."],"tags":["..."],"relatedWords":["..."]}]}

Rules:
- Suggest real, frequent, useful English items appropriate for the learner's stated CEFR level (or one step above/below at most). Never invent words or fake definitions.
- At least 9 of the ${RECOMMENDATION_REQUEST_COUNT} candidates must be multi-word chunks: expressions, collocations, phrasal verbs or conversational patterns (prefer these over isolated words).
- Write definitions, examples and notes in simple English; French must be an accurate translation.
- utility = how often a learner will meet/need it in everyday life (0-100). speakingUsefulness = how useful it is in spoken conversation (0-100).
- topics: 1-2 short lowercase labels such as work, travel, daily life, relationships, opinions, health, technology, study, feelings.
- tags: 2-4 short lowercase labels for grammar/usage focus or context, e.g. past tense, prepositions, polite requests, phrasal verb, meetings, storytelling.
- relatedWords: 0-3 English words already in the learner's library that this item builds on or contrasts with (copy only words from the supplied library list).
- Never suggest any word/expression present in the avoid list or already suggested.
- Cover diverse topics and kinds within the batch.`;

const candidateSchema = z.object({
  word: z.string().trim().min(1).max(120),
  kind: z.string().optional().catch("word"),
  level: z.string().optional().catch("B1"),
  pos: z.string().trim().max(40).nullable().optional().catch(null),
  ipa: z.string().trim().max(80).nullable().optional().catch(null),
  definition: z.string().trim().min(3).max(500),
  french: z.string().trim().max(500).nullable().optional().catch(null),
  example: z.string().trim().max(600).nullable().optional().catch(null),
  exampleTranslation: z.string().trim().max(600).nullable().optional().catch(null),
  utility: z.coerce.number().min(0).max(100).catch(50),
  speakingUsefulness: z.coerce.number().min(0).max(100).catch(50),
  topics: z.array(z.string().max(40)).max(4).optional().catch([]),
  tags: z.array(z.string().max(40)).max(6).optional().catch([]),
  relatedWords: z.array(z.string().max(80)).max(6).optional().catch([]),
});

function cleanList(
  values: readonly string[] | undefined,
  limit: number,
  lowercase = true,
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values ?? []) {
    const clean = raw.trim().replace(/\s+/g, " ").slice(0, 60);
    if (!clean) continue;
    const normalized = lowercase ? clean.toLowerCase() : clean;
    const key = normalized.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(normalized);
    if (out.length >= limit) break;
  }
  return out;
}

async function callAI(system: string, user: string): Promise<string> {
  const apiKey = process.env.LOVABLE_API_KEY;
  if (!apiKey) {
    throw new Error(
      "Vocabulary suggestions are unavailable because the AI service is not configured on this environment.",
    );
  }
  const res = await fetch(AI_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: AI_MODEL,
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
      response_format: { type: "json_object" },
    }),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`AI Gateway ${res.status}: ${text.slice(0, 300)}`);
  }
  const json = (await res.json()) as {
    choices?: { message?: { content?: string } }[];
  };
  return json.choices?.[0]?.message?.content ?? "";
}

function parseCandidates(raw: string, currentLevel: CefrLevel): RecommendationCandidate[] {
  const cleaned = raw.replace(/```(?:json)?|```/gi, "").trim();
  const match = cleaned.match(/\{[\s\S]*\}|\[[\s\S]*\]/);
  if (!match) throw new Error("The AI response did not contain JSON.");
  let parsed: unknown;
  try {
    parsed = JSON.parse(match[0]);
  } catch {
    throw new Error("The AI response could not be parsed.");
  }
  const list = Array.isArray(parsed)
    ? parsed
    : parsed &&
        typeof parsed === "object" &&
        Array.isArray((parsed as { candidates?: unknown }).candidates)
      ? (parsed as { candidates: unknown[] }).candidates
      : [];
  const candidates: RecommendationCandidate[] = [];
  for (const item of list) {
    const result = candidateSchema.safeParse(item);
    if (!result.success) continue;
    const data = result.data;
    const word = data.word.replace(/\s+/g, " ").trim();
    if (!/[a-zA-Z]/.test(word)) continue;
    const french = data.french?.trim() ?? "";
    const example = data.example?.trim() ?? "";
    // Every recommendation shown in New Words must carry a translation and
    // an example sentence; incomplete AI items are dropped, never padded.
    if (!french || !example) continue;
    candidates.push({
      word,
      kind: normalizeCandidateKind(data.kind),
      level: normalizeCandidateLevel(data.level, currentLevel),
      pos: data.pos?.trim() || null,
      ipa: data.ipa?.trim() || null,
      definition: data.definition.trim(),
      french,
      example,
      exampleTranslation: data.exampleTranslation?.trim() || null,
      utility: Math.round(Math.min(100, Math.max(0, data.utility))),
      speakingUsefulness: Math.round(Math.min(100, Math.max(0, data.speakingUsefulness))),
      topics: cleanList(data.topics, 2),
      tags: cleanList(data.tags, 4),
      relatedWords: cleanList(data.relatedWords, 3, false),
    });
  }
  return candidates;
}

async function optional<T>(
  promise: PromiseLike<{ data: T | null; error: unknown }>,
): Promise<T | null> {
  try {
    const { data, error } = await promise;
    if (error && !isMissingRelationError(error) && !isMissingColumnError(error)) {
      return null;
    }
    return data;
  } catch {
    return null;
  }
}

export interface GenerateRecommendationsResult {
  generated: number;
  cooldown: boolean;
  activeCount: number;
  candidatesReceived: number;
}

/**
 * Generate a bounded batch of recommendations with the AI gateway, score and
 * filter them deterministically, and cache them in `vocabulary_recommendations`.
 * A cooldown plus cached rows means opening Library never triggers per-render
 * AI calls.
 */
export const generateVocabularyRecommendations = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { force?: boolean } | undefined) =>
    z.object({ force: z.boolean().optional() }).parse(d ?? {}),
  )
  .handler(async ({ data, context }): Promise<GenerateRecommendationsResult> => {
    const { supabase, userId } = context;
    const now = new Date();
    const nowIso = now.toISOString();

    // 1. Existing recommendations (cooldown, dedupe, feedback history) --------
    const existingRes = await supabase
      .from("vocabulary_recommendations")
      .select("id, normalized_word, word, kind, topics, status, created_at")
      .order("created_at", { ascending: false })
      .limit(400);
    if (existingRes.error) {
      if (isMissingRelationError(existingRes.error)) {
        throw new Error(
          "Recommendations need migration 0006_vocabulary_recommendations_and_feedback.sql to be applied first.",
        );
      }
      throw new Error(existingRes.error.message);
    }
    const existing = existingRes.data ?? [];
    const activeRecs = existing.filter((rec) => rec.status === "new" || rec.status === "saved");
    const latestCreatedMs = existing.reduce((max, rec) => {
      const ts = rec.created_at ? new Date(rec.created_at).getTime() : 0;
      return Math.max(max, Number.isFinite(ts) ? ts : 0);
    }, 0);
    const recent =
      existing.length > 0 && now.getTime() - latestCreatedMs < RECOMMENDATION_COOLDOWN_MS;

    if (!data.force && (recent || activeRecs.length > 0)) {
      return {
        generated: 0,
        cooldown: true,
        activeCount: activeRecs.length,
        candidatesReceived: 0,
      };
    }

    const recById = new Map(existing.map((rec) => [rec.id, rec]));

    // 2. Load learner signals in parallel (missing optional tables degrade) ----
    const profileWithPrefs = await supabase
      .from("learner_profile")
      .select("current_level, interests, learning_goals")
      .eq("user_id", userId)
      .maybeSingle();
    let profileLevel: string | undefined;
    let interests: string[] = [];
    let goals: string[] = [];
    if (!profileWithPrefs.error && profileWithPrefs.data) {
      profileLevel = profileWithPrefs.data.current_level ?? undefined;
      interests = cleanList(profileWithPrefs.data.interests ?? [], 8, false);
      goals = cleanList(profileWithPrefs.data.learning_goals ?? [], 8, false);
    } else {
      const baseProfile = await optional(
        supabase
          .from("learner_profile")
          .select("current_level")
          .eq("user_id", userId)
          .maybeSingle(),
      );
      profileLevel = (baseProfile as { current_level?: string } | null)?.current_level;
    }
    const currentLevel: CefrLevel = (RECOMMENDATION_CEFR_LEVELS as readonly string[]).includes(
      profileLevel ?? "",
    )
      ? (profileLevel as CefrLevel)
      : "B1";

    // Page through all library cards (needed to exclude duplicates + deadlines).
    const cards: CardSignalInput[] = [];
    for (let from = 0; ; from += 500) {
      const page = await supabase
        .from("cards")
        .select(
          "id, word, level, tags, source_context, fsrs_state, fsrs_stability, fsrs_difficulty, repetitions, card_state, last_reviewed_at, fsrs_last_review, needs_review",
        )
        .order("created_at", { ascending: false })
        .order("id", { ascending: true })
        .range(from, from + 499);
      if (page.error) throw new Error(page.error.message);
      const rows = (page.data ?? []) as unknown as CardSignalInput[];
      cards.push(...rows);
      if (rows.length < 500) break;
    }

    const [
      dueRes,
      weakRes,
      grammarRes,
      reviewLogsRes,
      usageRes,
      eventsRes,
      videosRes,
      readingRes,
      fluencyRes,
      notesRes,
    ] = await Promise.all([
      supabase
        .from("cards")
        .select("id", { count: "exact", head: true })
        .lte("due_at", nowIso)
        .or(STARTED_CARD_FILTER),
      supabase
        .from("learner_weak_points")
        .select("tag, occurrences")
        .eq("resolved", false)
        .order("occurrences", { ascending: false })
        .limit(8),
      // Optional table from migration 0004: not yet in generated Supabase types.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (supabase as any)
        .from("grammar_error_patterns")
        .select("pattern_tag, occurrences")
        .eq("resolved", false)
        .order("occurrences", { ascending: false })
        .limit(8),
      supabase
        .from("review_logs")
        .select("card_id, grade, evidence_type, reviewed_at")
        .order("reviewed_at", { ascending: false })
        .limit(1000),
      supabase
        .from("vocabulary_usage_events")
        .select("card_id, used_at")
        .order("used_at", { ascending: false })
        .limit(500),
      supabase
        .from("vocabulary_recommendation_events")
        .select("recommendation_id, event_type")
        .order("created_at", { ascending: false })
        .limit(1000),
      supabase
        .from("shadowing_videos")
        .select("title")
        .order("created_at", { ascending: false })
        .limit(5),
      supabase
        .from("reading_progress")
        .select("book_title")
        .order("updated_at", { ascending: false, nullsFirst: false })
        .limit(1)
        .maybeSingle(),
      supabase
        .from("fluency_sessions")
        .select("week_theme")
        .order("created_at", { ascending: false })
        .limit(5),
      supabase
        .from("shadowing_notes")
        .select("word, context")
        .is("card_id", null)
        .order("created_at", { ascending: false })
        .limit(20),
    ]);

    const dueBacklog = dueRes.error ? 0 : (dueRes.count ?? 0);
    const weakPoints: WeakPointSignalInput[] = [
      ...(weakRes.data ?? []).map((row) => ({
        tag: row.tag,
        occurrences: row.occurrences,
      })),
      ...(grammarRes.error
        ? []
        : ((grammarRes.data ?? []) as { pattern_tag: string; occurrences: number }[]).map(
            (row) => ({
              tag: row.pattern_tag,
              occurrences: row.occurrences,
            }),
          )),
    ];
    const reviewLogs: ReviewLogSignalInput[] = reviewLogsRes.error
      ? []
      : (reviewLogsRes.data ?? []).map((row) => ({
          card_id: row.card_id,
          grade: row.grade,
          evidence_type: row.evidence_type,
          reviewed_at: row.reviewed_at,
        }));
    const usageEvents: UsageEventSignalInput[] = usageRes.error
      ? []
      : (usageRes.data ?? []).map((row) => ({
          card_id: row.card_id,
          used_at: row.used_at,
        }));

    const recommendationEvents: RecommendationEventSignalInput[] = [];
    const recsWithSkipEvent = new Set<string>();
    if (!eventsRes.error) {
      for (const event of eventsRes.data ?? []) {
        const rec = recById.get(event.recommendation_id);
        if (event.event_type === "skip") recsWithSkipEvent.add(event.recommendation_id);
        recommendationEvents.push({
          event_type: event.event_type,
          topic: rec?.topics?.[0] ?? null,
          kind: rec?.kind ?? null,
        });
      }
    }
    for (const rec of existing) {
      if (rec.status === "skipped" && !recsWithSkipEvent.has(rec.id)) {
        recommendationEvents.push({
          event_type: "skip",
          topic: rec.topics?.[0] ?? null,
          kind: rec.kind ?? null,
        });
      }
    }

    const contextKeywords: string[] = [
      ...((videosRes.error ? [] : (videosRes.data ?? [])) as { title?: string | null }[]).map(
        (video) => video.title ?? "",
      ),
      (readingRes.data as { book_title?: string } | null)?.book_title ?? "",
      ...(
        (fluencyRes.error ? [] : (fluencyRes.data ?? [])) as { week_theme?: string | null }[]
      ).map((session) => session.week_theme ?? ""),
      ...weakPoints.map((point) => point.tag),
    ].filter(Boolean);

    const shadowingNotes = (notesRes.error ? [] : (notesRes.data ?? [])) as {
      word: string;
      context?: string | null;
    }[];
    for (const note of shadowingNotes) {
      if (note.word) contextKeywords.push(note.word);
    }

    const signals = deriveVocabularySignals({
      cards,
      reviewLogs,
      usageEvents,
      recommendationEvents,
      weakPoints,
      now,
    });

    const libraryWords = new Set(cards.map((card) => normalizeLexeme(card.word)).filter(Boolean));
    const scheduledWords = new Set(
      cards
        .filter((card) => {
          if (card.fsrs_last_review || card.last_reviewed_at) return true;
          if (card.fsrs_state && card.fsrs_state !== "new") return true;
          if (card.card_state && card.card_state !== "new") return true;
          return (card.repetitions ?? 0) > 0;
        })
        .map((card) => normalizeLexeme(card.word))
        .filter(Boolean),
    );
    const knownRecommendationWords = new Set(
      existing.map((rec) => rec.normalized_word || normalizeLexeme(rec.word)).filter(Boolean),
    );
    const skippedWords = new Set(
      existing
        .filter((rec) => rec.status === "skipped")
        .map((rec) => rec.normalized_word || normalizeLexeme(rec.word))
        .filter(Boolean),
    );

    const recContext: RecommendationContext = {
      currentLevel,
      libraryWords,
      scheduledWords,
      skippedWords,
      knownRecommendationWords,
      backlogDue: dueBacklog,
      reviewCompletionRate: signals.reviewCompletionRate,
      weakPointTags: signals.weakPointTags,
      forgottenWords: signals.forgottenWords,
      difficultExpressions: signals.difficultExpressions,
      consistentlyRecalledWords: signals.consistentlyRecalledWords,
      activeUseWords: signals.activeUseWords,
      skippedTopics: signals.skippedTopics,
      skippedKinds: signals.skippedKinds,
      savedTopics: signals.savedTopics,
      savedKinds: signals.savedKinds,
      interestKeywords: interests,
      goalKeywords: goals,
      contextKeywords: cleanList(contextKeywords, 24),
    };

    // 3. Ask the AI for a bounded batch of real candidates ---------------------
    const avoidList = cleanList(
      [
        ...cards.slice(0, 80).map((card) => card.word),
        ...existing.slice(0, 40).map((rec) => rec.word),
      ],
      120,
      false,
    );
    const noteHints = shadowingNotes
      .slice(0, 12)
      .map(
        (note) => `${note.word}${note.context ? ` (seen in: ${note.context.slice(0, 90)})` : ""}`,
      );

    const promptLines = [
      `Learner CEFR level: ${currentLevel}. Only suggest items at this level or one step above/below.`,
      `Interests: ${interests.length ? interests.join(", ") : "not specified"}.`,
      `Learning goals: ${goals.length ? goals.join(", ") : "not specified"}.`,
      `Weak points to address: ${
        weakPoints.length
          ? weakPoints
              .slice(0, 6)
              .map((point) => `${point.tag} (x${point.occurrences})`)
              .join(", ")
          : "none recorded"
      }.`,
      `Words/expressions the learner keeps forgetting: ${
        signals.forgottenWords.slice(0, 10).join(", ") || "none"
      }.`,
      `Tricky expressions: ${signals.difficultExpressions.slice(0, 8).join(", ") || "none"}.`,
      `Words already used in speaking: ${signals.activeUseWords.slice(0, 8).join(", ") || "none"}.`,
      `Recent recall success: ${
        signals.reviewCompletionRate == null
          ? "not enough history"
          : `${Math.round(signals.reviewCompletionRate * 100)}% over ${signals.reviewLogCount} reviews`
      }.`,
      `Skip topics preferred: ${
        Object.keys(signals.skippedTopics).join(", ") || "none"
      }; avoid kinds: ${Object.keys(signals.skippedKinds).join(", ") || "none"}.`,
      `Recent context: ${cleanList(contextKeywords, 12).join(", ") || "none"}.`,
      noteHints.length
        ? `Words the learner noted while watching videos (use if genuinely useful, with full accurate metadata): ${noteHints.join("; ")}.`
        : "",
      `Avoid these already-known items: ${avoidList.join(", ") || "none"}.`,
      `Return exactly ${RECOMMENDATION_REQUEST_COUNT} candidates as {"candidates":[...]}.`,
    ].filter(Boolean);

    const raw = await callAI(RECOMMENDATION_SYSTEM, promptLines.join("\n"));
    const candidates = parseCandidates(raw, currentLevel);
    if (candidates.length === 0) {
      throw new Error("No valid vocabulary suggestions were returned. Please try again.");
    }

    // 4. Deterministic filter, score, diversify and explanation ---------------
    const ranked = rankRecommendations(candidates, recContext, {
      limit: RECOMMENDATION_LIMIT,
    });
    if (ranked.length === 0) {
      return {
        generated: 0,
        cooldown: false,
        activeCount: activeRecs.length,
        candidatesReceived: candidates.length,
      };
    }

    const rows = ranked.map((item) => ({
      user_id: userId,
      word: item.candidate.word.trim(),
      normalized_word: item.normalizedWord,
      kind: item.candidate.kind,
      level: item.candidate.level ?? currentLevel,
      pos: item.candidate.pos ?? null,
      ipa: item.candidate.ipa ?? null,
      definition: item.candidate.definition,
      french: item.candidate.french ?? null,
      example: item.candidate.example ?? null,
      example_translation: item.candidate.exampleTranslation ?? null,
      utility: item.candidate.utility,
      speaking_usefulness: item.candidate.speakingUsefulness,
      topics: item.candidate.topics,
      tags: item.candidate.tags,
      related_words: item.candidate.relatedWords ?? [],
      score: item.score,
      score_breakdown: item.breakdown as unknown as Json,
      reason: item.reason,
      status: "new" as const,
      rank: item.rank,
      created_at: nowIso,
      updated_at: nowIso,
    }));

    const insertRes = await supabase
      .from("vocabulary_recommendations")
      .upsert(rows, {
        onConflict: "user_id,normalized_word",
        ignoreDuplicates: true,
      })
      .select("id");
    if (insertRes.error) {
      if (isMissingRelationError(insertRes.error)) {
        throw new Error(
          "Recommendations are not available until migration 0006_vocabulary_recommendations_and_feedback.sql is applied.",
        );
      }
      throw new Error(insertRes.error.message);
    }

    return {
      generated: insertRes.data?.length ?? rows.length,
      cooldown: false,
      activeCount: activeRecs.length + (insertRes.data?.length ?? rows.length),
      candidatesReceived: candidates.length,
    };
  });
