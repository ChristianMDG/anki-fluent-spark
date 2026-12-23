import { z } from "zod";
import { normalizePronunciationKey } from "./pronunciation-analysis";
import type { VerifiedPronunciationIpa } from "./pronunciation-challenges";

/**
 * Provider-independent contract for external pronunciation references.
 *
 * AI-generated pronunciation analyses remain in `PronunciationAnalysis` and
 * `PronunciationIpa` (`source: "ai_suggestion"`). They are never reference
 * entries and cannot be promoted to `verified_reference`.
 */

export const PRONUNCIATION_REFERENCE_STATES = [
  "verified_reference",
  "derived_reference",
  "candidate_reference",
] as const;

export type PronunciationReferenceState = (typeof PRONUNCIATION_REFERENCE_STATES)[number];

export const REFERENCE_VALIDATION_METHODS = [
  "source_reviewed",
  "rule_validated",
  "derived_conversion",
  "unvalidated_import",
] as const;

export type ReferenceValidationMethod = (typeof REFERENCE_VALIDATION_METHODS)[number];

export const TARGET_ACCENTS = ["general_american", "ssbe"] as const;

export type TargetAccent = (typeof TARGET_ACCENTS)[number];

export const TRANSCRIPTION_TYPES = ["phonemic", "phonetic"] as const;

export type TranscriptionType = (typeof TRANSCRIPTION_TYPES)[number];

export const ABSENT_DATA_REASONS = ["not_in_source", "not_supported", "not_applicable"] as const;

export type AbsentDataReason = (typeof ABSENT_DATA_REASONS)[number];

export const UNKNOWN_DATA_REASONS = [
  "lookup_failed",
  "parse_failed",
  "provider_unavailable",
  "invalid_source_data",
  "not_checked",
] as const;

export type UnknownDataReason = (typeof UNKNOWN_DATA_REASONS)[number];

/**
 * Explicit three-way availability. An empty array or `null` must not be used
 * to conflate missing source data, unsupported data and failed retrieval.
 */
export type Presence<T> =
  | { state: "available"; value: T }
  | { state: "absent"; reason: AbsentDataReason }
  | { state: "unknown"; reason: UnknownDataReason };

export function available<T>(value: T): Presence<T> {
  return { state: "available", value };
}

export function absent<T>(reason: AbsentDataReason = "not_in_source"): Presence<T> {
  return { state: "absent", reason };
}

export function unknownData<T>(reason: UnknownDataReason): Presence<T> {
  return { state: "unknown", reason };
}

export function isAvailable<T>(value: Presence<T>): value is { state: "available"; value: T } {
  return value.state === "available";
}

export function isAbsent<T>(
  value: Presence<T>,
): value is { state: "absent"; reason: AbsentDataReason } {
  return value.state === "absent";
}

export function isUnknown<T>(
  value: Presence<T>,
): value is { state: "unknown"; reason: UnknownDataReason } {
  return value.state === "unknown";
}

export function normalizeReferenceWord(word: string): string {
  return normalizePronunciationKey(word);
}

export interface LicenseInfo {
  /** Stable identifier such as `CC-BY-SA-4.0`, `CC0-1.0` or `BSD-2-Clause`. */
  id: string;
  name: string;
  url: Presence<string>;
  shareAlike: boolean;
}

export interface AttributionInfo {
  text: string;
  author: Presence<string>;
  url: Presence<string>;
}

const UNIDENTIFIABLE_LICENSE_PATTERN =
  /^(unknown|unidentified|none|n\/?a|not available|not specified|-|—)$/i;

/** A license only counts as identifiable when it has a real id and name. */
export function isIdentifiableLicense(license: LicenseInfo): boolean {
  return (
    license.id.trim().length > 0 &&
    license.name.trim().length > 0 &&
    !UNIDENTIFIABLE_LICENSE_PATTERN.test(license.id.trim()) &&
    !UNIDENTIFIABLE_LICENSE_PATTERN.test(license.name.trim())
  );
}

export interface ReferenceAudioFile {
  url: string;
  mimeType: Presence<string>;
  sourcePageUrl: Presence<string>;
  /** License of this specific file, never inherited from the source page. */
  license: Presence<LicenseInfo>;
  /** Attribution of this specific file. */
  attribution: Presence<AttributionInfo>;
}

/**
 * Audio is exploitable only when its own license is identifiable and its
 * attribution text is present. Other audio files remain visible in the raw
 * contract for auditability but must not be presented as usable references.
 */
export function isExploitableAudioFile(audio: ReferenceAudioFile): boolean {
  if (!audio.url.trim()) return false;
  if (audio.license.state !== "available" || !isIdentifiableLicense(audio.license.value)) {
    return false;
  }
  return audio.attribution.state === "available" && audio.attribution.value.text.trim().length > 0;
}

export function getExploitableAudioFiles(
  entry: PronunciationReferenceEntry,
): readonly ReferenceAudioFile[] {
  if (entry.audio.state !== "available") return [];
  return entry.audio.value.filter(isExploitableAudioFile);
}

export interface IpaTranscription {
  /** Normalized IPA transcription used for display and future lookup. */
  ipa: string;
  type: Presence<TranscriptionType>;
  /** Exact value returned by the source before app normalization. */
  raw: string;
  normalizationVersion: Presence<string>;
}

export interface LexicalStress {
  /** Zero-based syllable index carrying primary stress. */
  primarySyllable: number;
  /** Zero-based syllable indexes carrying secondary stress. */
  secondarySyllables: readonly number[];
}

export interface AccentMappingRule {
  /** Stable id of the documented mapping rule. */
  id: string;
  sourceLabel: string;
  accent: TargetAccent;
}

export type AccentClassification =
  | { kind: "classified"; accent: TargetAccent; ruleId: string }
  | { kind: "unclassified"; reason: "unrecognized_label" | "ambiguous_label" };

export interface ReferenceAccent {
  /** Original regional label preserved from the provider, e.g. `GA`, `RP`. */
  originalLabel: Presence<string>;
  /** Target accent is set only through an explicit documented mapping rule. */
  classification: Presence<AccentClassification>;
}

function normalizeSourceLabel(label: string): string {
  return label.normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();
}

/**
 * Classify a provider accent label against explicit rules only. With no rule,
 * labels such as `General American`, `RP`, `UK` or `Southern England` remain
 * unclassified. No dialect label is implicitly mapped to `general_american`
 * or `ssbe`.
 */
export function classifyAccent(
  originalLabel: Presence<string>,
  rules: readonly AccentMappingRule[] = [],
): ReferenceAccent {
  if (originalLabel.state === "unknown") {
    return {
      originalLabel,
      classification: unknownData(originalLabel.reason),
    };
  }
  if (originalLabel.state === "absent") {
    return {
      originalLabel,
      classification: absent(originalLabel.reason),
    };
  }

  const label = originalLabel.value.normalize("NFKC").replace(/\s+/g, " ").trim();
  if (!label) {
    return {
      originalLabel: absent("not_in_source"),
      classification: absent("not_in_source"),
    };
  }

  const normalizedLabel = normalizeSourceLabel(label);
  const matches = rules.filter(
    (rule) => normalizeSourceLabel(rule.sourceLabel) === normalizedLabel,
  );
  if (matches.length === 0) {
    return {
      originalLabel: available(label),
      classification: available({
        kind: "unclassified",
        reason: "unrecognized_label",
      }),
    };
  }

  const matchedAccents = new Set(matches.map((rule) => rule.accent));
  if (matchedAccents.size > 1) {
    return {
      originalLabel: available(label),
      classification: available({
        kind: "unclassified",
        reason: "ambiguous_label",
      }),
    };
  }

  return {
    originalLabel: available(label),
    classification: available({
      kind: "classified",
      accent: matches[0].accent,
      ruleId: matches[0].id,
    }),
  };
}

export interface DerivedTransformation {
  id: string;
  version: string;
}

export interface ReferenceSource {
  /** Provider identifier, e.g. `wiktionary` or `cmudict`. */
  provider: string;
  sourceUrl: string;
  revision: Presence<string>;
  /** ISO 8601 timestamp of data retrieval. */
  retrievedAt: string;
  license: Presence<LicenseInfo>;
  attribution: Presence<AttributionInfo>;
}

/**
 * `verified_reference` requires `source_reviewed` or `rule_validated`.
 * `derived_reference` requires `derived_conversion`. `candidate_reference`
 * requires `unvalidated_import`. Provenance alone never promotes an entry.
 */
export interface ReferenceValidation {
  state: PronunciationReferenceState;
  method: ReferenceValidationMethod;
  checkedAt: Presence<string>;
  transformation: Presence<DerivedTransformation>;
  issues: readonly string[];
}

export interface PronunciationReferenceEntry {
  id: string;
  /** Word or expression as represented by the source. */
  word: string;
  /** Grammatical variant such as noun, verb, past tense or adjective. */
  grammaticalVariant: Presence<string>;
  /** Sense or usage note when the source provides one. */
  sense: Presence<string>;
  accent: ReferenceAccent;
  transcription: Presence<IpaTranscription>;
  syllables: Presence<readonly string[]>;
  stress: Presence<LexicalStress>;
  audio: Presence<readonly ReferenceAudioFile[]>;
  source: ReferenceSource;
  validation: ReferenceValidation;
}

export interface PronunciationReferenceLookupContext {
  word: string;
  accent?: TargetAccent;
  grammaticalVariant?: string;
  sense?: string;
}

export type PronunciationReferenceResolution =
  | { status: "resolved"; entry: PronunciationReferenceEntry }
  | {
      status: "ambiguous";
      word: string;
      candidates: readonly PronunciationReferenceEntry[];
    }
  | { status: "not_found"; word: string };

/**
 * Resolve one pronunciation only when the requested context selects it
 * unambiguously. With multiple homograph entries and no disambiguating
 * context, the result is `ambiguous`; no variant is picked arbitrarily.
 */
export function resolvePronunciationReference(
  entries: readonly PronunciationReferenceEntry[],
  context: PronunciationReferenceLookupContext,
): PronunciationReferenceResolution {
  const requestedWord = normalizeReferenceWord(context.word);
  if (!requestedWord) return { status: "not_found", word: context.word };

  let candidates = entries.filter((entry) => normalizeReferenceWord(entry.word) === requestedWord);

  if (context.accent) {
    const requestedAccent = context.accent;
    candidates = candidates.filter((entry) => {
      const classification = entry.accent.classification;
      return (
        classification.state === "available" &&
        classification.value.kind === "classified" &&
        classification.value.accent === requestedAccent
      );
    });
  }

  const requestedVariant = context.grammaticalVariant
    ? normalizeReferenceWord(context.grammaticalVariant)
    : "";
  if (requestedVariant) {
    candidates = candidates.filter(
      (entry) =>
        entry.grammaticalVariant.state === "available" &&
        normalizeReferenceWord(entry.grammaticalVariant.value) === requestedVariant,
    );
  }

  const requestedSense = context.sense ? normalizeReferenceWord(context.sense) : "";
  if (requestedSense) {
    candidates = candidates.filter(
      (entry) =>
        entry.sense.state === "available" &&
        normalizeReferenceWord(entry.sense.value) === requestedSense,
    );
  }

  if (candidates.length === 0) return { status: "not_found", word: context.word };
  if (candidates.length === 1) return { status: "resolved", entry: candidates[0] };
  return { status: "ambiguous", word: context.word, candidates };
}

const nonEmptyText = z.string().trim().min(1);

function presenceSchema<T extends z.ZodTypeAny>(valueSchema: T) {
  return z.discriminatedUnion("state", [
    z.object({ state: z.literal("available"), value: valueSchema }).strict(),
    z.object({ state: z.literal("absent"), reason: z.enum(ABSENT_DATA_REASONS) }).strict(),
    z.object({ state: z.literal("unknown"), reason: z.enum(UNKNOWN_DATA_REASONS) }).strict(),
  ]);
}

const licenseSchema = z
  .object({
    id: nonEmptyText,
    name: nonEmptyText,
    url: presenceSchema(nonEmptyText.url()),
    shareAlike: z.boolean(),
  })
  .strict();

const attributionSchema = z
  .object({
    text: nonEmptyText,
    author: presenceSchema(nonEmptyText),
    url: presenceSchema(nonEmptyText.url()),
  })
  .strict();

const audioFileSchema = z
  .object({
    url: nonEmptyText.url(),
    mimeType: presenceSchema(nonEmptyText),
    sourcePageUrl: presenceSchema(nonEmptyText.url()),
    license: presenceSchema(licenseSchema),
    attribution: presenceSchema(attributionSchema),
  })
  .strict();

const transcriptionSchema = z
  .object({
    ipa: nonEmptyText,
    type: presenceSchema(z.enum(TRANSCRIPTION_TYPES)),
    raw: nonEmptyText,
    normalizationVersion: presenceSchema(nonEmptyText),
  })
  .strict();

const stressSchema = z
  .object({
    primarySyllable: z.number().int().nonnegative(),
    secondarySyllables: z.array(z.number().int().nonnegative()),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (new Set(value.secondarySyllables).size !== value.secondarySyllables.length) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["secondarySyllables"],
        message: "Secondary stress indexes must be unique.",
      });
    }
    if (value.secondarySyllables.includes(value.primarySyllable)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["secondarySyllables"],
        message: "Primary stress cannot also be a secondary stress index.",
      });
    }
  });

const accentClassificationSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("classified"),
      accent: z.enum(TARGET_ACCENTS),
      ruleId: nonEmptyText,
    })
    .strict(),
  z
    .object({
      kind: z.literal("unclassified"),
      reason: z.enum(["unrecognized_label", "ambiguous_label"]),
    })
    .strict(),
]);

const accentSchema = z
  .object({
    originalLabel: presenceSchema(nonEmptyText),
    classification: presenceSchema(accentClassificationSchema),
  })
  .strict();

const transformationSchema = z
  .object({
    id: nonEmptyText,
    version: nonEmptyText,
  })
  .strict();

function isValidationCombinationAllowed(
  state: PronunciationReferenceState,
  method: ReferenceValidationMethod,
): boolean {
  switch (state) {
    case "verified_reference":
      return method === "source_reviewed" || method === "rule_validated";
    case "derived_reference":
      return method === "derived_conversion";
    case "candidate_reference":
      return method === "unvalidated_import";
  }
}

const validationSchema = z
  .object({
    state: z.enum(PRONUNCIATION_REFERENCE_STATES),
    method: z.enum(REFERENCE_VALIDATION_METHODS),
    checkedAt: presenceSchema(nonEmptyText.datetime({ offset: true })),
    transformation: presenceSchema(transformationSchema),
    issues: z.array(nonEmptyText),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (!isValidationCombinationAllowed(value.state, value.method)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["method"],
        message: "Validation method is incompatible with reference state.",
      });
    }
    if (value.state === "verified_reference" && value.checkedAt.state !== "available") {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["checkedAt"],
        message: "A verified reference requires a review timestamp.",
      });
    }
    if (value.state === "derived_reference" && value.transformation.state !== "available") {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["transformation"],
        message: "A derived reference requires transformation provenance.",
      });
    }
  });

const sourceSchema = z
  .object({
    provider: nonEmptyText,
    sourceUrl: nonEmptyText.url(),
    revision: presenceSchema(nonEmptyText),
    retrievedAt: nonEmptyText.datetime({ offset: true }),
    license: presenceSchema(licenseSchema),
    attribution: presenceSchema(attributionSchema),
  })
  .strict();

const referenceEntrySchema = z
  .object({
    id: nonEmptyText,
    word: nonEmptyText,
    grammaticalVariant: presenceSchema(nonEmptyText),
    sense: presenceSchema(nonEmptyText),
    accent: accentSchema,
    transcription: presenceSchema(transcriptionSchema),
    syllables: presenceSchema(z.array(nonEmptyText).min(1)),
    stress: presenceSchema(stressSchema),
    audio: presenceSchema(z.array(audioFileSchema).min(1)),
    source: sourceSchema,
    validation: validationSchema,
  })
  .strict();

export type PronunciationReferenceErrorCode = "ai_suggestion_not_reference" | "invalid_schema";

export class PronunciationReferenceError extends Error {
  readonly code: PronunciationReferenceErrorCode;

  constructor(code: PronunciationReferenceErrorCode, message: string) {
    super(message);
    this.name = "PronunciationReferenceError";
    this.code = code;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isAiSuggestionPayload(value: unknown): boolean {
  if (!isRecord(value)) return false;
  if (value.source === "ai_suggestion") return true;
  if (isRecord(value.validation) && value.validation.state === "ai_suggestion") return true;
  return false;
}

/**
 * Validate a reference entry without changing its validation state. AI
 * suggestion payloads and invalid state/method combinations are rejected;
 * a candidate entry is never silently promoted.
 */
export function parsePronunciationReference(value: unknown): PronunciationReferenceEntry {
  if (isAiSuggestionPayload(value)) {
    throw new PronunciationReferenceError(
      "ai_suggestion_not_reference",
      "An AI pronunciation suggestion cannot be parsed as a pronunciation reference.",
    );
  }

  const parsed = referenceEntrySchema.safeParse(value);
  if (!parsed.success) {
    throw new PronunciationReferenceError(
      "invalid_schema",
      "Invalid pronunciation reference payload.",
    );
  }
  return parsed.data;
}

function verifiedIpaForAccent(
  entry: PronunciationReferenceEntry | null | undefined,
  accent: TargetAccent,
): string | null {
  if (!entry || entry.validation.state !== "verified_reference") return null;

  const classification = entry.accent.classification;
  if (
    classification.state !== "available" ||
    classification.value.kind !== "classified" ||
    classification.value.accent !== accent
  ) {
    return null;
  }

  if (entry.transcription.state !== "available") return null;
  const ipa = entry.transcription.value.ipa.trim();
  if (!ipa) return null;

  if (entry.source.license.state !== "available") return null;
  if (!isIdentifiableLicense(entry.source.license.value)) return null;
  if (entry.source.attribution.state !== "available") return null;
  if (!entry.source.attribution.value.text.trim()) return null;

  return ipa;
}

/**
 * Compatibility bridge for the existing `PronunciationIpa` union. Only two
 * explicitly verified entries with identifiable source licenses can produce a
 * legacy verified reference; derived/candidate/AI data returns `null`.
 */
export function toVerifiedPronunciationIpa(
  usEntry: PronunciationReferenceEntry | null | undefined,
  ukEntry: PronunciationReferenceEntry | null | undefined,
): VerifiedPronunciationIpa | null {
  const us = verifiedIpaForAccent(usEntry, "general_american");
  const uk = verifiedIpaForAccent(ukEntry, "ssbe");
  if (!us || !uk) return null;
  return {
    source: "verified_reference",
    us,
    uk,
  };
}
