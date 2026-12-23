import type { PronunciationAnalysis } from "./pronunciation-analysis";

/**
 * Decouples Library card generation from the pronunciation cache internals.
 * The server adapter supplies this port; tests inject in-memory providers.
 */
export interface PronunciationAnalysisProvider {
  lookup(word: string): Promise<{
    analysis: PronunciationAnalysis | null;
    error: { code?: string | null } | null;
  }>;
}

export interface CardPronunciationLookup {
  analysis: PronunciationAnalysis | null;
  error: { code?: string | null } | null;
}

/**
 * Reuse an existing Pronunciation analysis only when the card explicitly comes
 * from the Pronunciation flow. Failures are returned as data, never thrown,
 * so card creation can fall back to the existing card-generation path.
 */
export async function findPronunciationAnalysisForCard(
  provider: PronunciationAnalysisProvider | null | undefined,
  sourceType: string | null | undefined,
  word: string,
): Promise<CardPronunciationLookup> {
  if (sourceType !== "pronunciation") return { analysis: null, error: null };
  const cleanWord = word.trim();
  if (!cleanWord || !provider) return { analysis: null, error: null };
  try {
    const result = await provider.lookup(cleanWord);
    return {
      analysis: result.analysis?.source === "ai_suggestion" ? result.analysis : null,
      error: result.error ?? null,
    };
  } catch {
    return { analysis: null, error: { code: "lookup_failed" } };
  }
}

export interface CardIpaResolution {
  /** Single transcription suggestion stored on the card, or null when none is reliable. */
  ipa: string | null;
  /** Both paths are AI suggestions; a Pronunciation analysis never becomes verified. */
  provenance: "ai_suggestion";
  /** True when the card reused the existing Pronunciation analysis. */
  reusedPronunciationAnalysis: boolean;
}

/**
 * Resolve the card's IPA.
 *
 * - If a Pronunciation analysis exists, its `ipaSuggestion` is authoritative
 *   for the card; the card-language model's own IPA is discarded. When the
 *   analysis has no suggestion, the card keeps null rather than inventing one.
 * - Without a Pronunciation analysis, the card-generation AI IPA is kept.
 */
export function resolveCardIpa(args: {
  cardAiIpa: string | null | undefined;
  pronunciationAnalysis: PronunciationAnalysis | null;
}): CardIpaResolution {
  const reused = args.pronunciationAnalysis;
  if (reused) {
    return {
      ipa: reused.ipaSuggestion?.trim() || null,
      provenance: "ai_suggestion",
      reusedPronunciationAnalysis: true,
    };
  }
  return {
    ipa: args.cardAiIpa?.trim() || null,
    provenance: "ai_suggestion",
    reusedPronunciationAnalysis: false,
  };
}

/**
 * Build the card-generation user message. When an existing Pronunciation
 * analysis is reused, it is injected as labelled AI pedagogical context and
 * the model is told not to invent a second transcription.
 */
export function buildCardUserMessage(
  word: string,
  level?: string,
  analysis?: PronunciationAnalysis | null,
): string {
  const base = level ? `Mot : ${word}\nNiveau visé : ${level}` : `Mot : ${word}`;
  if (!analysis) return base;

  const contextLines = [
    "Contexte de prononciation issu de l'analyse Pronunciation existante — suggestion pédagogique générée par IA, non vérifiée, à ne pas présenter comme une référence phonétique :",
    `- Mot analysé : ${analysis.analyzedWord}`,
    analysis.ipaSuggestion
      ? `- Transcription IA suggérée : ${analysis.ipaSuggestion}${analysis.accent ? ` (accent suggéré : ${analysis.accent})` : ""}`
      : "- Aucune transcription IA fiable n'a été fournie : laisse la section IPA vide.",
    analysis.syllables.length > 0
      ? `- Syllabes suggérées : ${analysis.syllables.join(" · ")}`
      : null,
    analysis.stressSuggestion ? `- Stress suggéré : ${analysis.stressSuggestion}` : null,
    analysis.articulationExplanation
      ? `- Conseil d'articulation : ${analysis.articulationExplanation}`
      : null,
    analysis.practiceSentence ? `- Phrase d'exemple : ${analysis.practiceSentence}` : null,
    analysis.ambiguityNote ? `- Hypothèse de contexte : ${analysis.ambiguityNote}` : null,
    analysis.uncertaintyNote ? `- Note d'incertitude : ${analysis.uncertaintyNote}` : null,
    "Dans la section IPA, recopie uniquement la transcription IA suggérée ci-dessus si elle existe ; sinon laisse la section IPA vide. Ne produis pas d'autre transcription.",
  ];

  return `${base}\n\n${contextLines.filter((line): line is string => Boolean(line)).join("\n")}`;
}

export const AI_IPA_SUGGESTION_LABEL = "AI IPA suggestion — not a verified reference";

/**
 * Library cards created from Pronunciation reuse/derive their IPA from AI.
 * Their existing provenance column is enough to label it; no new schema field
 * or backfill is required. Other/legacy cards stay unchanged.
 */
export function isAiSuggestedCardIpa(card: { source_type?: string | null }): boolean {
  return card.source_type === "pronunciation";
}
