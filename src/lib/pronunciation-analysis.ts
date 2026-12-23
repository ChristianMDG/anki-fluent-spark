import { z } from "zod";

export const PRONUNCIATION_CHALLENGE_CATEGORIES = [
  "th_sounds",
  "vowels",
  "english_r",
  "h_sounds",
  "w_vs_v",
  "word_stress",
  "consonant_cluster",
  "other",
] as const;

export type PronunciationChallengeCategory = (typeof PRONUNCIATION_CHALLENGE_CATEGORIES)[number];

export const PRONUNCIATION_ANALYSIS_SYSTEM = `You are an English pronunciation coach for French-speaking learners. Analyse ONE English word or short expression supplied by the user and return ONLY a valid JSON object with exactly these fields (no markdown, no preamble):

{
  "analyzedWord": "the exact word or expression analysed, copied from the user input",
  "challengeCategory": "one of: th_sounds | vowels | english_r | h_sounds | w_vs_v | word_stress | consonant_cluster | other",
  "ipaSuggestion": "/one AI-generated phonetic transcription suggestion/" or null,
  "accent": "the accent this suggestion describes, only if genuinely identifiable (for example General American)" or null,
  "syllables": ["syllable", "breakdown"] or [],
  "stressSuggestion": "short suggested stress / rhythm note" or null,
  "articulationExplanation": "1-3 simple English sentences explaining how to produce the main challenge, for a French speaker",
  "placement": {
    "tongue": "tongue placement when relevant" or null,
    "lips": "lip placement when relevant" or null,
    "jaw": "jaw placement when relevant" or null
  },
  "frenchSpeakerDifficulties": ["1-3 concrete likely difficulties for French speakers"],
  "confusableAlternative": "a real English word or short expression a French speaker might confuse this with" or null,
  "contrastNote": "short explanation of the contrast or confusion" or null,
  "practiceSentence": "one short natural English sentence using the target" or null,
  "ambiguityNote": "homograph / sense / grammatical-function assumption, or null" or null,
  "uncertaintyNote": "anything uncertain in your suggestion, or null" or null
}

Rules:
- Everything you return is an AI-generated pedagogical SUGGESTION, not a verified phonetic reference, not dictionary audio, and not an evaluation of the learner's voice.
- Do not invent phonetic transcriptions, phonemes, syllable boundaries, stress, or phonetic rules. If you are not confident, return null for a nullable field, [] for syllables when no reliable breakdown is available, and explain why in uncertaintyNote.
- Return only ONE transcription suggestion. Never present the same transcription as two separate US and UK variants, and never invent a missing accent variant. Set accent only when it is genuinely identifiable; otherwise use null.
- If the input is a homograph or has an ambiguous sense or grammatical function, use the surrounding context when it is provided. If the input alone is insufficient, state the reading you assume in ambiguityNote and flag the uncertainty; do not present one reading as the only possible pronunciation.
- challengeCategory must reflect the PRIMARY pronunciation challenge, not a secondary one.
- articulationExplanation must be clear, simple English. Include tongue/lips/jaw placement only when relevant and avoid invented anatomical precision.
- frenchSpeakerDifficulties must contain 1 to 3 concrete, plausible difficulties; do not present them as guarantees.
- confusableAlternative must be a real English word or expression, never a non-word or invented spelling. Use null when no plausible real-word contrast exists. contrastNote explains the useful contrast when present.
- practiceSentence must be short and natural, and include the target word or expression when possible; otherwise use null.
- Use null instead of empty strings for unavailable optional fields. syllables must be [] when not confidently segmentable.
- All output text must be in English only.`;

const MAX_OPTIONAL_TEXT = 600;

const requiredText = (max: number) =>
  z.preprocess(
    (value) => (typeof value === "string" ? value.trim() : value),
    z.string().min(1).max(max),
  );

function emptyToNull(value: unknown): unknown {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (/^(n\/a|na|none|unknown|not available|-|—)$/i.test(trimmed)) return null;
  return trimmed;
}

const optionalText = (max: number) => z.preprocess(emptyToNull, z.string().max(max).nullable());

const optionalIpa = z.preprocess(emptyToNull, z.string().max(160).nullable());

const syllablesSchema = z.preprocess(
  (value) => (value === undefined || value === null ? [] : value),
  z.array(requiredText(40)).max(12),
);

const placementSchema = z.preprocess(
  (value) => (value === undefined || value === null ? {} : value),
  z.object({
    tongue: optionalText(240),
    lips: optionalText(240),
    jaw: optionalText(240),
  }),
);

const basePronunciationAnalysisSchema = z.object({
  analyzedWord: requiredText(200),
  challengeCategory: z.enum(PRONUNCIATION_CHALLENGE_CATEGORIES),
  ipaSuggestion: optionalIpa,
  accent: optionalText(80),
  syllables: syllablesSchema,
  stressSuggestion: optionalText(240),
  articulationExplanation: requiredText(600),
  placement: placementSchema,
  frenchSpeakerDifficulties: z.array(requiredText(300)).min(1).max(4),
  confusableAlternative: optionalText(120),
  contrastNote: optionalText(300),
  practiceSentence: optionalText(240),
  ambiguityNote: optionalText(300),
  uncertaintyNote: optionalText(300),
});

const aiPronunciationResponseSchema = basePronunciationAnalysisSchema;

/**
 * Stored JSON may include the app-assigned provenance and generation date.
 * A payload claiming any other provenance (for example verified_reference) is
 * rejected so cached AI output can never be promoted to a verified reference.
 */
const cachedPronunciationAnalysisSchema = basePronunciationAnalysisSchema.extend({
  source: z.literal("ai_suggestion").optional(),
  generatedAt: optionalText(50),
});

export interface PronunciationPlacement {
  tongue: string | null;
  lips: string | null;
  jaw: string | null;
}

export interface PronunciationAnalysis {
  /** Provenance is assigned by the app, never by the AI response. */
  source: "ai_suggestion";
  /** ISO timestamp when the analysis was generated; null for fresh/legacy rows. */
  generatedAt: string | null;
  analyzedWord: string;
  challengeCategory: PronunciationChallengeCategory;
  ipaSuggestion: string | null;
  accent: string | null;
  syllables: string[];
  stressSuggestion: string | null;
  articulationExplanation: string;
  placement: PronunciationPlacement;
  frenchSpeakerDifficulties: string[];
  confusableAlternative: string | null;
  contrastNote: string | null;
  practiceSentence: string | null;
  ambiguityNote: string | null;
  uncertaintyNote: string | null;
}

export type PronunciationAnalysisErrorCode = "invalid_json" | "invalid_schema" | "word_mismatch";

export class PronunciationAnalysisError extends Error {
  readonly code: PronunciationAnalysisErrorCode;

  constructor(code: PronunciationAnalysisErrorCode, message: string) {
    super(message);
    this.name = "PronunciationAnalysisError";
    this.code = code;
  }
}

const INVALID_ANALYSIS_MESSAGE =
  "The AI returned an incomplete or invalid pronunciation analysis. Please try again.";
const UNREADABLE_ANALYSIS_MESSAGE =
  "The AI returned an unreadable pronunciation analysis. Please try again.";
const WORD_MISMATCH_MESSAGE = "The AI analysed a different word than requested. Please try again.";

/**
 * Canonical cache/lookup key. Keeps `%` and `_` as literal characters because
 * cache reads use equality filters, never LIKE/ILIKE patterns.
 */
export function normalizePronunciationKey(value: string): string {
  return value.normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();
}

function isAllowedCategory(value: unknown): value is PronunciationChallengeCategory {
  return (
    typeof value === "string" &&
    (PRONUNCIATION_CHALLENGE_CATEGORIES as readonly string[]).includes(value)
  );
}

function cleanConfusable(confusable: string | null, expectedWord: string): string | null {
  if (!confusable) return null;
  const targetKey = normalizePronunciationKey(expectedWord);
  if (targetKey && normalizePronunciationKey(confusable) === targetKey) return null;
  return confusable;
}

function finalizeAnalysis(
  parsed: z.infer<typeof basePronunciationAnalysisSchema>,
  expectedWord?: string,
  generatedAt: string | null = null,
): PronunciationAnalysis {
  const confusableAlternative = expectedWord
    ? cleanConfusable(parsed.confusableAlternative, expectedWord)
    : parsed.confusableAlternative;

  return {
    source: "ai_suggestion",
    generatedAt,
    analyzedWord: parsed.analyzedWord,
    challengeCategory: parsed.challengeCategory,
    ipaSuggestion: parsed.ipaSuggestion,
    accent: parsed.accent,
    syllables: parsed.syllables,
    stressSuggestion: parsed.stressSuggestion,
    articulationExplanation: parsed.articulationExplanation,
    placement: {
      tongue: parsed.placement.tongue,
      lips: parsed.placement.lips,
      jaw: parsed.placement.jaw,
    },
    frenchSpeakerDifficulties: parsed.frenchSpeakerDifficulties,
    confusableAlternative,
    contrastNote: parsed.contrastNote,
    practiceSentence: parsed.practiceSentence,
    ambiguityNote: parsed.ambiguityNote,
    uncertaintyNote: parsed.uncertaintyNote,
  };
}

/**
 * Parse and validate one raw AI response. Unknown fields are discarded;
 * missing required fields, wrong types, empty values and word mismatches are
 * rejected with user-friendly errors.
 */
export function parsePronunciationAnalysis(
  raw: string,
  expectedWord: string,
): PronunciationAnalysis {
  if (typeof raw !== "string" || !raw.trim()) {
    throw new PronunciationAnalysisError("invalid_json", UNREADABLE_ANALYSIS_MESSAGE);
  }

  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new PronunciationAnalysisError("invalid_json", UNREADABLE_ANALYSIS_MESSAGE);
  }

  const result = aiPronunciationResponseSchema.safeParse(json);
  if (!result.success) {
    throw new PronunciationAnalysisError("invalid_schema", INVALID_ANALYSIS_MESSAGE);
  }

  const expectedKey = normalizePronunciationKey(expectedWord);
  const analyzedKey = normalizePronunciationKey(result.data.analyzedWord);
  if (!expectedKey || !analyzedKey || analyzedKey !== expectedKey) {
    throw new PronunciationAnalysisError("word_mismatch", WORD_MISMATCH_MESSAGE);
  }

  return finalizeAnalysis(result.data, expectedWord);
}

/**
 * Validate a stored `analysis` JSONB payload. Corrupt or mismatched cache data
 * returns null so the caller can fall back to legacy columns or call the AI.
 */
export function parseCachedPronunciationAnalysis(
  value: unknown,
  expectedWord?: string,
): PronunciationAnalysis | null {
  if (value === null || value === undefined) return null;

  let candidate: unknown = value;
  if (typeof value === "string") {
    try {
      candidate = JSON.parse(value);
    } catch {
      return null;
    }
  }

  const result = cachedPronunciationAnalysisSchema.safeParse(candidate);
  if (!result.success) return null;

  if (expectedWord !== undefined) {
    const expectedKey = normalizePronunciationKey(expectedWord);
    const analyzedKey = normalizePronunciationKey(result.data.analyzedWord);
    if (!expectedKey || analyzedKey !== expectedKey) return null;
  }

  return finalizeAnalysis(result.data, expectedWord, result.data.generatedAt ?? null);
}

export interface LegacyPronunciationCacheFields {
  word_or_phrase: string;
  ipa?: string | null;
  challenge_category?: string | null;
  articulation_tip?: string | null;
  confusable_alternative?: string | null;
  stress_note?: string | null;
}

/**
 * Map a pre-Mission-08 cache row. Its single `ipa` column was AI-generated, so
 * it becomes an explicitly unverified AI suggestion, never a US/UK reference.
 */
export function legacyAnalysisFromCache(
  row: LegacyPronunciationCacheFields,
): PronunciationAnalysis | null {
  const analyzedWord = row.word_or_phrase.trim();
  const articulationExplanation = row.articulation_tip?.trim() ?? "";
  if (!analyzedWord || !articulationExplanation) return null;

  const ipaSuggestion = row.ipa?.trim() || null;
  const stressSuggestion = row.stress_note?.trim() || null;
  const confusableAlternative = cleanConfusable(
    row.confusable_alternative?.trim() || null,
    analyzedWord,
  );

  return {
    source: "ai_suggestion",
    generatedAt: null,
    analyzedWord,
    challengeCategory: isAllowedCategory(row.challenge_category) ? row.challenge_category : "other",
    ipaSuggestion,
    accent: null,
    syllables: [],
    stressSuggestion,
    articulationExplanation,
    placement: { tongue: null, lips: null, jaw: null },
    frenchSpeakerDifficulties: [],
    confusableAlternative,
    contrastNote: null,
    practiceSentence: null,
    ambiguityNote: null,
    uncertaintyNote:
      "Legacy cached AI note: structured phonetic details were not stored and this transcription is not a verified accent reference.",
  };
}

export interface PronunciationCacheRow extends LegacyPronunciationCacheFields {
  analysis?: unknown;
}

/**
 * Resolve a cache row to the structured analysis format. New structured rows
 * are validated first; legacy rows are mapped explicitly as AI suggestions.
 */
export function pronunciationAnalysisFromCacheRow(
  row: PronunciationCacheRow,
  expectedWord?: string,
): PronunciationAnalysis | null {
  const stored = parseCachedPronunciationAnalysis(row.analysis, expectedWord);
  if (stored) return stored;
  return legacyAnalysisFromCache(row);
}
