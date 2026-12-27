import { createServerFn } from "@tanstack/react-start";
import type { SupabaseClient } from "@supabase/supabase-js";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";
import type { CardSourceType } from "@/components/VocabCard";
import type { Database, Json } from "@/integrations/supabase/types";
import {
  AI_CONFIG_ERROR_MESSAGE,
  AI_INVALID_RESPONSE_MESSAGE,
  AI_TIMEOUT_MESSAGE,
  aiErrorMessageForNetworkFailure,
  aiErrorMessageForStatus,
} from "./ai-errors";
import { parseCard } from "./parse-card";
import { isMissingColumnError } from "./postgrest-errors";
import {
  normalizePronunciationKey,
  parseCachedPronunciationAnalysis,
  type PronunciationCoachContext,
} from "./pronunciation-analysis";
import {
  getCachedPronunciationAnalysis,
  type PronunciationCacheRecord,
  type PronunciationCacheStore,
} from "./pronunciation-cache";
import {
  buildCardUserMessage,
  findPronunciationAnalysisForCard,
  resolveCardIpa,
  type PronunciationAnalysisProvider,
} from "./pronunciation-library";
import { runPronunciationAnalysisRequest } from "./pronunciation-coach";
import { TARGET_ACCENTS } from "./pronunciation-reference";
import {
  getServerPronunciationReferenceService,
  lookupPronunciationReferenceWithService,
} from "./pronunciation-reference-server";
import { findMatchingCard } from "./card-dedup";
import { isPronunciationLibrarySource, savePronunciationCard } from "./pronunciation-library-save";

export interface FullLesson {
  explanation: string;
  pronunciationTips: string;
  registerVariants: { register: string; example: string }[];
  synonyms: { word: string; nuance: string }[];
  antonyms: { word: string; nuance: string }[];
  relatedIdioms: { phrase: string; meaning: string }[];
  commonMistakes: string[];
  collocations: string[];
  dialogue: { title: string; lines: { speaker: string; text: string }[] };
  readingPassage: string;
  speakingPrompts: string[];
  quiz: { question: string; options: string[]; correctIndex: number; explanation: string }[];
}

const AI_URL = "https://ai.gateway.lovable.dev/v1/chat/completions";
const AI_MODEL = "google/gemini-2.5-flash";

const CARD_SYSTEM = `Tu es un générateur de fiches de vocabulaire anglais pour un apprenant francophone de niveau A2-B2. Quand on te donne un mot, une expression, ou une phrase en anglais, tu réponds UNIQUEMENT avec la fiche au format exact suivant, sans préambule ni markdown :

WORD
[le mot ou l'expression exacte]
LEVEL
[A1, A2, B1, B2, C1 ou C2]
IPA
[transcription phonétique entre / /]
PART OF SPEECH
[nature grammaticale]
DEFINITION (simple English)
[définition en anglais simple, 1-2 phrases]
FRENCH
[traduction en français]
GRAMMAR (how to use it)
Structure:
* [structure]
Used to:
* [usage 1]
* [usage 2]
Common forms:
* [variante 1]
* [variante 2]
* [variante 3]
EXAMPLES (2–3 sentences)
[3 phrases d'exemple]
CLOZE (1–3 sentences)
[3 phrases à trous avec ______ et → réponse]
SPEAKING (questions + answer)
Question: [question naturelle]
Answer: [réponse modèle]
Question: [deuxième question]
Answer: [deuxième réponse]

Respecte cet ordre et ces en-têtes à la lettre près.`;

const LESSON_SYSTEM = `You are an experienced English teacher creating immersive learning content for a French-speaking learner motivated to improve fast in speaking and listening comprehension. You receive a word or expression with its CECRL level. Always aim slightly ABOVE the given level in your examples and reading passage (if B1, aim for B1+/B2), while keeping the explanations themselves clear and accessible. Respond ONLY with valid JSON, no text before or after, no markdown, following exactly this schema. Every single field must be written entirely in English — do not use any French anywhere in your response:

{
  "explanation": "3-4 sentences explaining the word's nuance, connotation (positive/neutral/negative), and register (formal/neutral/casual/slang)",
  "pronunciationTips": "concrete pronunciation guidance for a French speaker: stressed syllable, sounds that are hard for French speakers, typical intonation mistake",
  "registerVariants": [
    {"register": "formal", "example": "example sentence in a formal/professional context"},
    {"register": "neutral", "example": "example sentence in a neutral everyday context"},
    {"register": "casual", "example": "example sentence in a casual/friendly context"}
  ],
  "synonyms": [{"word": "...", "nuance": "subtle difference in meaning or register"}],
  "antonyms": [{"word": "...", "nuance": "..."}],
  "relatedIdioms": [{"phrase": "related idiomatic expression", "meaning": "meaning explained in English"}],
  "commonMistakes": ["common mistake a French speaker makes with this word, explained in English"],
  "collocations": ["natural, frequent word pairing"],
  "dialogue": {
    "title": "short title describing the dialogue context",
    "lines": [{"speaker": "A", "text": "..."}, {"speaker": "B", "text": "..."}]
  },
  "readingPassage": "rich narrative passage of 6-8 sentences, slightly above-level, using the target word naturally",
  "speakingPrompts": ["open-ended question encouraging a developed spoken answer using the target word"],
  "quiz": [{"question": "...", "options": ["...", "...", "..."], "correctIndex": 0, "explanation": "why this is correct, in English"}]
}

Generate: 3-4 synonyms, 2-3 antonyms, 2 relatedIdioms, 2-3 commonMistakes, 4-5 collocations, a natural 6-8 line alternating dialogue, a coherent readingPassage, 2 speakingPrompts, 2 quiz questions. Everything in English only, zero French.`;

const AI_REQUEST_TIMEOUT_MS = 25_000;

async function callAI(system: string, user: string, jsonMode = false): Promise<string> {
  const apiKey = process.env.LOVABLE_API_KEY;
  if (!apiKey) throw new Error(AI_CONFIG_ERROR_MESSAGE);
  const body: Record<string, unknown> = {
    model: AI_MODEL,
    messages: [
      { role: "system", content: system },
      { role: "user", content: user },
    ],
  };
  if (jsonMode) body.response_format = { type: "json_object" };

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), AI_REQUEST_TIMEOUT_MS);
  try {
    let res: Response;
    try {
      res = await fetch(AI_URL, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    } catch (error) {
      if (controller.signal.aborted) throw new Error(AI_TIMEOUT_MESSAGE);
      throw new Error(aiErrorMessageForNetworkFailure(error));
    }

    if (!res.ok) {
      // Do not forward provider bodies: they may contain internal details.
      await res.text().catch(() => "");
      throw new Error(aiErrorMessageForStatus(res.status));
    }

    let json: { choices?: { message?: { content?: unknown } }[] };
    try {
      json = (await res.json()) as typeof json;
    } catch {
      if (controller.signal.aborted) throw new Error(AI_TIMEOUT_MESSAGE);
      throw new Error(AI_INVALID_RESPONSE_MESSAGE);
    }

    const content = json.choices?.[0]?.message?.content;
    if (typeof content !== "string" || !content.trim()) {
      throw new Error(AI_INVALID_RESPONSE_MESSAGE);
    }
    return content;
  } finally {
    clearTimeout(timeout);
  }
}

function createPronunciationCacheStore(
  supabase: SupabaseClient<Database>,
): PronunciationCacheStore {
  return {
    async findExact(uid, key) {
      const { data: row, error } = await supabase
        .from("custom_pronunciation_items")
        .select(
          "id, word_or_phrase, ipa, challenge_category, articulation_tip, confusable_alternative, stress_note, analysis",
        )
        .eq("user_id", uid)
        .eq("word_or_phrase", key)
        .limit(1)
        .maybeSingle();
      return {
        data: (row as PronunciationCacheRecord | null) ?? null,
        error,
      };
    },
    async listUserKeys(uid) {
      const { data: rows, error } = await supabase
        .from("custom_pronunciation_items")
        .select("id, word_or_phrase")
        .eq("user_id", uid);
      return { data: rows ?? null, error };
    },
    async getById(uid, id) {
      const { data: row, error } = await supabase
        .from("custom_pronunciation_items")
        .select(
          "id, word_or_phrase, ipa, challenge_category, articulation_tip, confusable_alternative, stress_note, analysis",
        )
        .eq("user_id", uid)
        .eq("id", id)
        .maybeSingle();
      return {
        data: (row as PronunciationCacheRecord | null) ?? null,
        error,
      };
    },
    async insert(payload) {
      const { data: row, error } = await supabase
        .from("custom_pronunciation_items")
        .insert({ ...payload, analysis: payload.analysis as Json })
        .select("id")
        .single();
      return { data: row ?? null, error };
    },
    async updateById(uid, id, payload) {
      const { error } = await supabase
        .from("custom_pronunciation_items")
        .update({ ...payload, analysis: payload.analysis as Json })
        .eq("user_id", uid)
        .eq("id", id);
      return { error };
    },
  };
}

const SERVER_CARD_PAGE_SIZE = 500;

type ServerCardRow = Database["public"]["Tables"]["cards"]["Row"];

async function findExistingCardForUser(
  supabase: SupabaseClient<Database>,
  userId: string,
  word: string,
): Promise<ServerCardRow | null> {
  // Page through lightweight rows and compare canonical keys in JS so Unicode
  // forms, apostrophes, multiple spaces and ILIKE metacharacters all behave
  // consistently with the client-side check.
  for (let from = 0; ; from += SERVER_CARD_PAGE_SIZE) {
    const { data, error } = await supabase
      .from("cards")
      .select("id, word")
      .eq("user_id", userId)
      .order("id", { ascending: true })
      .range(from, from + SERVER_CARD_PAGE_SIZE - 1);
    if (error) throw new Error(error.message);

    const rows = (data ?? []) as Array<{ id: string; word: string }>;
    const match = findMatchingCard(rows, word);
    if (match) {
      const { data: card, error: cardError } = await supabase
        .from("cards")
        .select("*")
        .eq("user_id", userId)
        .eq("id", match.id)
        .maybeSingle();
      if (cardError) throw new Error(cardError.message);
      if (card) return card;
    }
    if (rows.length < SERVER_CARD_PAGE_SIZE) break;
  }
  return null;
}

async function insertCardRow(
  supabase: SupabaseClient<Database>,
  payload: Record<string, unknown>,
): Promise<ServerCardRow> {
  let result = await supabase
    .from("cards")
    .insert(payload as Database["public"]["Tables"]["cards"]["Insert"])
    .select()
    .single();
  if (result.error && isMissingColumnError(result.error)) {
    // Provenance columns are optional until their migration is applied.
    const basePayload = { ...payload };
    delete basePayload.source_type;
    delete basePayload.source_ref;
    delete basePayload.source_context;
    result = await supabase
      .from("cards")
      .insert(basePayload as Database["public"]["Tables"]["cards"]["Insert"])
      .select()
      .single();
  }
  const { data: inserted, error } = result;
  if (error) throw new Error(error.message);
  if (!inserted) throw new Error("Could not create the vocabulary card.");
  return inserted;
}

// ---------- Generate Card ----------
export const generateVocabCard = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    (d: {
      word: string;
      level?: string;
      sourceType?: CardSourceType;
      sourceRef?: string;
      sourceContext?: string;
      pronunciationAnalysis?: unknown;
    }) =>
      z
        .object({
          word: z.string().trim().min(1).max(200),
          level: z.string().max(10).optional(),
          sourceType: z
            .enum(["manual", "shadowing", "reading", "pronunciation", "grammar", "recommendation"])
            .optional(),
          sourceRef: z.string().trim().max(300).optional(),
          sourceContext: z.string().trim().max(1000).optional(),
          pronunciationAnalysis: z.unknown().optional(),
        })
        .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;

    const buildCardPayload = async (): Promise<Record<string, unknown>> => {
      // Reuse the existing structured pronunciation analysis when the card comes
      // from Pronunciation. The provider isolates card generation from the cache
      // internals; failures fall back to the normal card-AI IPA path.
      const pronunciationProvider: PronunciationAnalysisProvider = {
        async lookup(word) {
          const cached = await getCachedPronunciationAnalysis(
            createPronunciationCacheStore(supabase),
            userId,
            normalizePronunciationKey(word),
            word,
          );
          return { analysis: cached.analysis, error: cached.error };
        },
      };
      // The active Pronunciation session may carry a context-specific AI
      // suggestion that is intentionally not written to the word-only cache.
      // Accept it only through the same schema/provenance validation as a
      // cached payload; invalid or promoted payloads fall back to the cache.
      const suppliedAnalysis = isPronunciationLibrarySource(data.sourceType)
        ? parseCachedPronunciationAnalysis(data.pronunciationAnalysis, data.word)
        : null;
      const reusedPronunciation = suppliedAnalysis
        ? { analysis: suppliedAnalysis, error: null }
        : await findPronunciationAnalysisForCard(pronunciationProvider, data.sourceType, data.word);
      if (reusedPronunciation.error) {
        console.warn(
          "[pronunciation-card] lookup failed",
          reusedPronunciation.error.code ?? "unknown",
        );
      }

      const userMsg = buildCardUserMessage(data.word, data.level, reusedPronunciation.analysis);
      const raw = await callAI(CARD_SYSTEM, userMsg);
      const parsed = parseCard(raw);
      if (!parsed.word) parsed.word = data.word;
      if (data.level && !parsed.level) parsed.level = data.level;
      const ipa = resolveCardIpa({
        cardAiIpa: parsed.ipa,
        pronunciationAnalysis: reusedPronunciation.analysis,
      });

      const cardRow = {
        user_id: userId,
        word: parsed.word,
        ipa: ipa.ipa,
        pos: parsed.pos,
        level: parsed.level,
        definition: parsed.definition,
        french: parsed.french,
        grammar: parsed.grammar,
        examples: parsed.examples,
        cloze: parsed.cloze,
        speaking_q1: parsed.speaking_q1,
        speaking_a1: parsed.speaking_a1,
        speaking_q2: parsed.speaking_q2,
        speaking_a2: parsed.speaking_a2,
      };
      const provenanceRow = {
        source_type: data.sourceType ?? null,
        source_ref: data.sourceRef || null,
        source_context: data.sourceContext || null,
      };
      return { ...cardRow, ...provenanceRow };
    };

    if (isPronunciationLibrarySource(data.sourceType)) {
      const outcome = await savePronunciationCard({
        userId,
        word: data.word,
        findExistingCard: (uid, word) => findExistingCardForUser(supabase, uid, word),
        insertCard: (_uid, payload) => insertCardRow(supabase, payload),
        buildCardPayload,
      });
      return { ...outcome.card, alreadyExists: outcome.alreadyExists };
    }

    const payload = await buildCardPayload();
    return await insertCardRow(supabase, payload);
  });

// ---------- Generate Full Lesson ----------
export const generateFullLesson = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { cardId: string; force?: boolean }) =>
    z.object({ cardId: z.string().uuid(), force: z.boolean().optional() }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;

    if (!data.force) {
      const { data: existing } = await supabase
        .from("lessons")
        .select("content")
        .eq("card_id", data.cardId)
        .maybeSingle();
      if (existing) return existing.content as unknown as FullLesson;
    }

    const { data: card, error: cardErr } = await supabase
      .from("cards")
      .select("word, level")
      .eq("id", data.cardId)
      .single();
    if (cardErr || !card) throw new Error("Card not found");

    const userMsg = `Word: ${card.word}\nLevel: ${card.level || "B1"}`;

    const parseWithRetry = async (): Promise<FullLesson> => {
      const raw = await callAI(LESSON_SYSTEM, userMsg, true);
      try {
        return JSON.parse(raw);
      } catch {
        // retry once
        const raw2 = await callAI(LESSON_SYSTEM, userMsg + "\n\nReturn ONLY valid JSON.", true);
        return JSON.parse(raw2);
      }
    };
    const content = await parseWithRetry();

    // upsert (unique on card_id)
    const { error: upErr } = await supabase
      .from("lessons")
      .upsert(
        { user_id: userId, card_id: data.cardId, content: content as never },
        { onConflict: "card_id" },
      );
    if (upErr) throw new Error(upErr.message);
    return content;
  });

// ---------- Analyse Pronunciation Challenge ----------

const pronunciationCoachContextSchema = z
  .object({
    accent: z.enum(TARGET_ACCENTS).optional(),
    grammaticalVariant: z.string().trim().min(1).max(60).optional(),
    sense: z.string().trim().min(1).max(120).optional(),
  })
  .strict();

export type AnalyzePronunciationChallengeInput = {
  wordOrPhrase: string;
  context?: PronunciationCoachContext;
};

export const analyzePronunciationChallenge = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: AnalyzePronunciationChallengeInput) =>
    z
      .object({
        wordOrPhrase: z.string().trim().min(1).max(120),
        context: pronunciationCoachContextSchema.optional(),
      })
      .strict()
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    return await runPronunciationAnalysisRequest(
      {
        word: data.wordOrPhrase.trim(),
        context: data.context ?? {},
      },
      {
        store: createPronunciationCacheStore(supabase),
        userId,
        requestAi: (system, user) => callAI(system, user, true),
        lookupReference: async (request) =>
          await lookupPronunciationReferenceWithService(
            getServerPronunciationReferenceService(),
            request,
          ),
      },
    );
  });
