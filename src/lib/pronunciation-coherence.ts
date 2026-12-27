import type { PronunciationAnalysis } from "./pronunciation-analysis";
import type {
  PronunciationReferenceAccentTarget,
  PronunciationReferenceClientEntry,
  PronunciationReferenceClientResult,
  PronunciationReferenceValidationState,
} from "./pronunciation-reference-view";
import {
  formatPronunciationReferenceTargetAccent,
  getPronunciationReferenceValidationDisclosure,
} from "./pronunciation-reference-view";

/**
 * Pure, read-only comparison between an AI transcription suggestion and a
 * documentary reference entry.
 *
 * This module never mutates or promotes either source. Different IPA strings
 * are flagged for attention, not declared errors: transcription breadth,
 * formatting, dialect and unresolved context can all produce legitimate
 * differences. A comparison only reports alignment for the explicitly
 * selected/resolved reference entry.
 */
export type PronunciationReferenceComparisonStatus =
  | "aligned"
  | "accent_difference"
  | "possible_divergence"
  | "unclassified_difference"
  | "reference_ambiguous"
  | "reference_not_found"
  | "reference_unavailable"
  | "reference_without_transcription"
  | "ai_suggestion_missing";

export interface PronunciationReferenceComparison {
  status: PronunciationReferenceComparisonStatus;
  /** Whether both sides supplied an IPA that could be compared. */
  comparable: boolean;
  /** True when both sides supplied different normalized IPA strings. */
  transcriptionDiffers: boolean;
  transcriptionMatches: boolean | null;
  accentRelation: "same" | "different" | "not_comparable";
  referenceEntryId: string | null;
  referenceProviderLabel: string | null;
  referenceValidationState: PronunciationReferenceValidationState | null;
  referenceAccentTarget: PronunciationReferenceAccentTarget | null;
  referenceAccentLabel: string | null;
  aiIpa: string | null;
  aiAccent: string | null;
  aiAccentTarget: PronunciationReferenceAccentTarget | null;
  summary: string;
  detail: string;
}

const AI_ACCENT_TARGETS: Readonly<Record<string, PronunciationReferenceAccentTarget>> = {
  "general american": "general_american",
  "general american english": "general_american",
  "american english": "general_american",
  american: "general_american",
  "us english": "general_american",
  us: "general_american",
  "general american us": "general_american",
  "ga us": "general_american",
  ga: "general_american",
  genam: "general_american",
  ssbe: "ssbe",
  "standard southern british english": "ssbe",
  "southern british english": "ssbe",
  "received pronunciation": "ssbe",
  rp: "ssbe",
  "british english": "ssbe",
  british: "ssbe",
  "uk english": "ssbe",
  "ssbe uk": "ssbe",
  "rp uk": "ssbe",
  uk: "ssbe",
};

function cleanAiAccentLabel(label: string): string {
  return label
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\((?:ai\s+)?suggestion[^)]*\)/g, " ")
    .replace(/\b(?:ai[- ]generated|ai|suggestion)\b/g, " ")
    .replace(/[()[\]{},.;:]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Recognize only explicit accent labels stated by the AI suggestion. This is
 * used for comparison wording and never writes back to a source entry.
 */
export function inferAiSuggestedAccentTarget(
  label: string | null | undefined,
): PronunciationReferenceAccentTarget | null {
  if (!label) return null;
  return AI_ACCENT_TARGETS[cleanAiAccentLabel(label)] ?? null;
}

/**
 * Normalize only outer transcription delimiters and whitespace. Stress marks,
 * length marks and individual phonemes are preserved so a difference remains
 * visible instead of being silently erased.
 */
export function normalizeIpaForComparison(value: string): string {
  let normalized = value.normalize("NFC").trim();
  const wrappers: readonly [string, string][] = [
    ["/", "/"],
    ["[", "]"],
    ["⟨", "⟩"],
  ];
  for (const [start, end] of wrappers) {
    if (normalized.startsWith(start) && normalized.endsWith(end) && normalized.length > 1) {
      normalized = normalized.slice(1, -1).trim();
      break;
    }
  }
  return normalized.replace(/\s+/g, " ");
}

function findEntry(
  result: PronunciationReferenceClientResult,
  selectedEntryId: string | null | undefined,
): PronunciationReferenceClientEntry | null {
  const targetId = selectedEntryId ?? result.resolvedEntryId;
  if (!targetId) return null;
  return result.entries.find((entry) => entry.id === targetId) ?? null;
}

function emptyComparison(
  status: PronunciationReferenceComparisonStatus,
  summary: string,
  detail: string,
  extras: Partial<PronunciationReferenceComparison> = {},
): PronunciationReferenceComparison {
  return {
    status,
    comparable: false,
    transcriptionDiffers: false,
    transcriptionMatches: null,
    accentRelation: "not_comparable",
    referenceEntryId: null,
    referenceProviderLabel: null,
    referenceValidationState: null,
    referenceAccentTarget: null,
    referenceAccentLabel: null,
    aiIpa: null,
    aiAccent: null,
    aiAccentTarget: null,
    summary,
    detail,
    ...extras,
  };
}

function validationReferenceText(entry: PronunciationReferenceClientEntry): string {
  const disclosure = getPronunciationReferenceValidationDisclosure(entry.validation.state);
  return `${entry.source.providerLabel} entry (${disclosure.label})`;
}

export function comparePronunciationReferenceWithAnalysis(input: {
  reference: PronunciationReferenceClientResult | null | undefined;
  analysis: PronunciationAnalysis | null | undefined;
  /** Optional explicit entry id; defaults to the service's resolved entry. */
  selectedEntryId?: string | null;
}): PronunciationReferenceComparison {
  const { reference, analysis } = input;
  const aiIpaRaw = analysis?.ipaSuggestion?.trim() || null;
  const aiAccent = analysis?.accent?.trim() || null;
  const aiAccentTarget = inferAiSuggestedAccentTarget(aiAccent);
  const baseAi = { aiIpa: aiIpaRaw, aiAccent, aiAccentTarget };

  if (!reference || reference.status === "unavailable" || reference.status === "error") {
    return emptyComparison(
      "reference_unavailable",
      "No documentary reference is available to compare with the AI suggestion.",
      aiIpaRaw
        ? "The AI transcription remains an unverified pedagogical suggestion only; no source entry is replaced or fabricated."
        : "Neither a documentary reference nor an AI transcription suggestion is available.",
      baseAi,
    );
  }

  if (reference.status === "not_found") {
    return emptyComparison(
      "reference_not_found",
      "No documentary entry matches this word or selected context.",
      "The AI suggestion, if present, remains a separate unverified suggestion and no variant is chosen automatically.",
      baseAi,
    );
  }

  if (reference.status === "invalid_word") {
    return emptyComparison(
      "reference_not_found",
      "No documentary reference was looked up for this input.",
      "The AI suggestion, if present, remains a separate unverified suggestion.",
      baseAi,
    );
  }

  if (reference.status === "ambiguous" && !input.selectedEntryId) {
    return emptyComparison(
      "reference_ambiguous",
      "Multiple documentary variants remain available — select a grammatical or accent context to compare.",
      "No variant is chosen automatically. The AI suggestion keeps its own ambiguity notes and is not treated as matching any specific documentary entry.",
      baseAi,
    );
  }

  const entry =
    findEntry(reference, input.selectedEntryId) ??
    (reference.status === "ambiguous" && input.selectedEntryId
      ? (reference.entries.find((candidate) => candidate.id === input.selectedEntryId) ?? null)
      : null);
  if (!entry) {
    return emptyComparison(
      "reference_ambiguous",
      "The documentary variant to compare could not be identified safely.",
      "No reference or AI result is overwritten; choose a context again to compare.",
      baseAi,
    );
  }

  const referenceAccentTarget =
    entry.accent.classification === "classified" ? entry.accent.targetAccent : null;
  const referenceAccentLabel =
    entry.accent.classification === "classified" && referenceAccentTarget
      ? formatPronunciationReferenceTargetAccent(referenceAccentTarget)
      : entry.accent.originalLabel
        ? `${entry.accent.originalLabel} (unclassified)`
        : null;
  const referenceMetadata = {
    referenceEntryId: entry.id,
    referenceProviderLabel: entry.source.providerLabel,
    referenceValidationState: entry.validation.state,
    referenceAccentTarget,
    referenceAccentLabel,
  };

  if (!entry.transcription) {
    return emptyComparison(
      "reference_without_transcription",
      "The documentary entry does not include a transcription to compare.",
      `${validationReferenceText(entry)} keeps its provenance; the AI suggestion, if present, remains an unverified suggestion.`,
      { ...baseAi, ...referenceMetadata },
    );
  }

  if (!aiIpaRaw) {
    return emptyComparison(
      "ai_suggestion_missing",
      "No AI transcription suggestion is available to compare with the documentary entry.",
      `${validationReferenceText(entry)} remains displayed unchanged; no AI transcription was invented for comparison.`,
      { ...baseAi, ...referenceMetadata },
    );
  }

  const referenceIpa = entry.transcription.ipa;
  const normalizedReference = normalizeIpaForComparison(referenceIpa);
  const normalizedAi = normalizeIpaForComparison(aiIpaRaw);
  const matches = normalizedReference === normalizedAi;
  const accentRelation: "same" | "different" | "not_comparable" =
    referenceAccentTarget && aiAccentTarget
      ? referenceAccentTarget === aiAccentTarget
        ? "same"
        : "different"
      : "not_comparable";

  if (matches) {
    if (accentRelation === "different" && referenceAccentTarget && aiAccentTarget) {
      return {
        status: "accent_difference",
        comparable: true,
        transcriptionDiffers: false,
        transcriptionMatches: true,
        accentRelation,
        ...referenceMetadata,
        ...baseAi,
        summary:
          "AI suggestion labels a different accent from the documentary entry, although the transcription matches.",
        detail: `The AI suggestion describes ${formatPronunciationReferenceTargetAccent(aiAccentTarget)}, while ${validationReferenceText(entry)} is classified as ${formatPronunciationReferenceTargetAccent(referenceAccentTarget)}. The transcribed phonemes agree textually, so the accent labels differ without a transcription divergence; neither source is overwritten and this is not automatically an error.`,
      };
    }

    return {
      status: "aligned",
      comparable: true,
      transcriptionDiffers: false,
      transcriptionMatches: true,
      accentRelation,
      ...referenceMetadata,
      ...baseAi,
      summary: "AI transcription suggestion matches the selected documentary entry.",
      detail: `${validationReferenceText(entry)} keeps its own validation state and provenance. Textual agreement does not verify the AI suggestion or turn it into a documentary source.`,
    };
  }

  if (referenceAccentTarget && aiAccentTarget && referenceAccentTarget !== aiAccentTarget) {
    return {
      status: "accent_difference",
      comparable: true,
      transcriptionDiffers: true,
      transcriptionMatches: false,
      accentRelation,
      ...referenceMetadata,
      ...baseAi,
      summary: "AI suggestion describes a different accent from the documentary entry.",
      detail: `The AI suggestion describes ${formatPronunciationReferenceTargetAccent(aiAccentTarget)}, while ${validationReferenceText(entry)} is classified as ${formatPronunciationReferenceTargetAccent(referenceAccentTarget)}. Dialectal variants can both be legitimate and this difference is not automatically an error; each source keeps its own accent and provenance.`,
    };
  }

  if (referenceAccentTarget && aiAccentTarget && referenceAccentTarget === aiAccentTarget) {
    return {
      status: "possible_divergence",
      comparable: true,
      transcriptionDiffers: true,
      transcriptionMatches: false,
      accentRelation,
      ...referenceMetadata,
      ...baseAi,
      summary:
        "AI transcription suggestion differs from the documentary entry for the same classified accent.",
      detail: `The AI suggestion differs from ${validationReferenceText(entry)} for ${formatPronunciationReferenceTargetAccent(referenceAccentTarget)}. This is flagged for attention, not declared an error: transcription breadth or formatting may vary. The documentary entry is not overwritten and the AI suggestion remains unverified.`,
    };
  }

  return {
    status: "unclassified_difference",
    comparable: true,
    transcriptionDiffers: true,
    transcriptionMatches: false,
    accentRelation,
    ...referenceMetadata,
    ...baseAi,
    summary:
      "AI transcription suggestion differs from the documentary entry, but the accent comparison is not conclusive.",
    detail: `At least one side has an unclassified, absent or unrecognized accent label, so the difference is not attributed to dialect and not declared an error. ${validationReferenceText(entry)} and the unverified AI suggestion keep their own provenance.`,
  };
}
