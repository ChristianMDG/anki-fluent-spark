/**
 * Client-safe view model for the documentary pronunciation reference.
 *
 * This module intentionally contains no provider adapters, dictionary loaders
 * or server-side cache logic. The server serializes validated contract entries
 * into these plain, already-sanitized structures before they reach the browser.
 */

export type PronunciationReferenceClientStatus =
  "resolved" | "ambiguous" | "not_found" | "unavailable" | "invalid_word" | "error";

export type PronunciationReferenceAccentTarget = "general_american" | "ssbe";

export type PronunciationReferenceValidationState =
  "verified_reference" | "derived_reference" | "candidate_reference";

export type PronunciationReferenceProviderKey = "wiktionary" | "cmudict";

export type PronunciationReferenceProviderFailureCode =
  "provider_unavailable" | "invalid_source_data" | "unexpected_error";

export interface PronunciationReferenceContext {
  accent?: PronunciationReferenceAccentTarget;
  grammaticalVariant?: string;
  sense?: string;
}

export interface PronunciationReferenceLookupRequest extends PronunciationReferenceContext {
  word: string;
}

export type PronunciationReferenceQueryKey = readonly [
  "pronunciation-reference",
  string,
  PronunciationReferenceAccentTarget | null,
  string | null,
  string | null,
];

function normalizePronunciationReferenceKeyPart(value: string): string {
  return value.normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();
}

/**
 * Canonical context shared by the coach request, the client reference query
 * and its cache key. Empty/whitespace values are dropped rather than treated
 * as an active context.
 */
export function normalizePronunciationReferenceContext(
  context: PronunciationReferenceContext | null | undefined,
): PronunciationReferenceContext {
  const normalized: PronunciationReferenceContext = {};
  if (context?.accent) normalized.accent = context.accent;
  const variant = context?.grammaticalVariant?.trim();
  if (variant) normalized.grammaticalVariant = variant;
  const sense = context?.sense?.trim();
  if (sense) normalized.sense = sense;
  return normalized;
}

export function hasPronunciationReferenceContext(
  context: PronunciationReferenceContext | null | undefined,
): boolean {
  const normalized = normalizePronunciationReferenceContext(context);
  return Boolean(normalized.accent || normalized.grammaticalVariant || normalized.sense);
}

export function buildPronunciationReferenceLookupRequest(
  word: string,
  context: PronunciationReferenceContext = {},
): PronunciationReferenceLookupRequest {
  const normalized = normalizePronunciationReferenceContext(context);
  const request: PronunciationReferenceLookupRequest = {
    word: typeof word === "string" ? word.trim() : "",
  };
  if (normalized.accent) request.accent = normalized.accent;
  if (normalized.grammaticalVariant) request.grammaticalVariant = normalized.grammaticalVariant;
  if (normalized.sense) request.sense = normalized.sense;
  return request;
}

/**
 * One shared client cache key for the documentary reference. Word and context
 * values are normalized so casing/whitespace or a missing sense cannot alias
 * another context or another word.
 */
export function buildPronunciationReferenceQueryKey(
  word: string,
  context: PronunciationReferenceContext = {},
): PronunciationReferenceQueryKey {
  const normalized = normalizePronunciationReferenceContext(context);
  return [
    "pronunciation-reference",
    normalizePronunciationReferenceKeyPart(typeof word === "string" ? word : ""),
    normalized.accent ?? null,
    normalized.grammaticalVariant
      ? normalizePronunciationReferenceKeyPart(normalized.grammaticalVariant)
      : null,
    normalized.sense ? normalizePronunciationReferenceKeyPart(normalized.sense) : null,
  ] as const;
}

export interface PronunciationReferenceClientLicense {
  id: string;
  name: string;
  url: string | null;
  shareAlike: boolean;
}

export interface PronunciationReferenceClientAttribution {
  text: string;
  author: string | null;
  url: string | null;
}

export interface PronunciationReferenceClientAudioFile {
  url: string;
  mimeType: string | null;
  sourcePageUrl: string | null;
  license: PronunciationReferenceClientLicense;
  attribution: PronunciationReferenceClientAttribution;
}

export type PronunciationReferenceClientAudio =
  | { status: "available"; files: readonly PronunciationReferenceClientAudioFile[] }
  | { status: "absent"; reason: "not_in_source" | "not_supported" | "not_applicable" }
  | { status: "unknown"; reason: string }
  | { status: "unusable" };

export interface PronunciationReferenceClientAccent {
  originalLabel: string | null;
  targetAccent: PronunciationReferenceAccentTarget | null;
  classification: "classified" | "unclassified" | "unknown" | "absent";
  unclassifiedReason: "unrecognized_label" | "ambiguous_label" | null;
}

export interface PronunciationReferenceClientEntry {
  id: string;
  word: string;
  grammaticalVariant: string | null;
  sense: string | null;
  accent: PronunciationReferenceClientAccent;
  transcription: {
    ipa: string;
    type: "phonemic" | "phonetic" | null;
  } | null;
  audio: PronunciationReferenceClientAudio;
  source: {
    provider: PronunciationReferenceProviderKey;
    providerLabel: string;
    sourceUrl: string;
    revision: string | null;
    retrievedAt: string;
    license: PronunciationReferenceClientLicense | null;
    attribution: PronunciationReferenceClientAttribution | null;
  };
  validation: {
    state: PronunciationReferenceValidationState;
    method: "source_reviewed" | "rule_validated" | "derived_conversion" | "unvalidated_import";
    checkedAt: string | null;
    issues: readonly string[];
  };
}

export interface PronunciationReferenceClientProviderOutcome {
  provider: PronunciationReferenceProviderKey;
  providerLabel: string;
  role: "primary" | "complement";
  status: "results" | "partial" | "empty" | "error";
  entryCount: number;
  rejectedEntryCount: number;
  error: {
    code: PronunciationReferenceProviderFailureCode;
    message: string;
  } | null;
  issues: readonly string[];
}

export interface PronunciationReferenceClientResult {
  status: PronunciationReferenceClientStatus;
  word: string;
  entries: readonly PronunciationReferenceClientEntry[];
  resolvedEntryId: string | null;
  ambiguousCandidateIds: readonly string[];
  providers: readonly PronunciationReferenceClientProviderOutcome[];
  issues: readonly string[];
}

export function getPronunciationReferenceProviderLabel(
  provider: PronunciationReferenceProviderKey,
): string {
  if (provider === "wiktionary") return "Wiktionary";
  return "CMUdict (Carnegie Mellon Pronouncing Dictionary)";
}

export interface PronunciationReferenceValidationDisclosure {
  label: string;
  detail: string;
  verified: boolean;
}

/**
 * A validation state is always displayed as-is. Candidate and derived entries
 * are explicitly marked as not verified and are never promoted by the UI.
 */
export function getPronunciationReferenceValidationDisclosure(
  state: PronunciationReferenceValidationState,
): PronunciationReferenceValidationDisclosure {
  switch (state) {
    case "verified_reference":
      return {
        label: "Verified reference",
        detail: "Reviewed source or explicitly rule-validated reference.",
        verified: true,
      };
    case "derived_reference":
      return {
        label: "Derived reference — not verified",
        detail: "Calculated by a documented conversion; not independently verified.",
        verified: false,
      };
    case "candidate_reference":
      return {
        label: "Candidate reference — not verified",
        detail: "Imported automatically; no editorial verification yet.",
        verified: false,
      };
  }
}

export function formatPronunciationReferenceTargetAccent(
  accent: PronunciationReferenceAccentTarget,
): string {
  return accent === "general_american" ? "General American (US)" : "SSBE (UK)";
}

export interface PronunciationReferenceAccentDescription {
  label: string;
  detail: string | null;
  classified: boolean;
}

/**
 * Accent labels are shown as classified only when an explicit mapping rule
 * identified the target accent. Raw labels such as RP or UK remain unclassified
 * and are never silently presented as US/UK.
 */
export function describePronunciationReferenceAccent(
  accent: PronunciationReferenceClientAccent,
): PronunciationReferenceAccentDescription {
  if (accent.classification === "classified" && accent.targetAccent) {
    const label = formatPronunciationReferenceTargetAccent(accent.targetAccent);
    return {
      label,
      detail: accent.originalLabel ? `Source label: ${accent.originalLabel}` : null,
      classified: true,
    };
  }
  if (accent.classification === "unclassified") {
    return {
      label: "Accent not classified",
      detail: accent.originalLabel
        ? `Source label: "${accent.originalLabel}" — not automatically mapped to US or UK.`
        : "The source supplied an accent label that could not be interpreted.",
      classified: false,
    };
  }
  if (accent.classification === "unknown") {
    return {
      label: "Accent not identified",
      detail: "Accent data could not be read from this source.",
      classified: false,
    };
  }
  return {
    label: "Accent not provided",
    detail: "The source did not provide an accent label.",
    classified: false,
  };
}
