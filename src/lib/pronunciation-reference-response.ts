import {
  getExploitableAudioFiles,
  type PronunciationReferenceEntry,
  type ReferenceAudioFile,
  type ReferenceValidation,
  type TargetAccent,
} from "./pronunciation-reference";
import type { PronunciationReferenceServiceResult } from "./pronunciation-reference-service";
import {
  getPronunciationReferenceProviderLabel,
  type PronunciationReferenceClientAttribution,
  type PronunciationReferenceClientAudioFile,
  type PronunciationReferenceClientEntry,
  type PronunciationReferenceClientLicense,
  type PronunciationReferenceClientProviderOutcome,
  type PronunciationReferenceClientResult,
} from "./pronunciation-reference-view";

/**
 * Convert the central service result into a safe, serializable client view.
 * Only explicit, validated fields are copied: provider internals, cache
 * details, raw errors and non-exploitable audio URLs never cross this boundary.
 */

function mapLicense(
  license: Extract<ReferenceAudioFile["license"], { state: "available" }>["value"],
): PronunciationReferenceClientLicense {
  return {
    id: license.id,
    name: license.name,
    url: license.url.state === "available" ? license.url.value : null,
    shareAlike: license.shareAlike,
  };
}

function mapAttribution(
  attribution: Extract<ReferenceAudioFile["attribution"], { state: "available" }>["value"],
): PronunciationReferenceClientAttribution {
  return {
    text: attribution.text,
    author: attribution.author.state === "available" ? attribution.author.value : null,
    url: attribution.url.state === "available" ? attribution.url.value : null,
  };
}

function mapAudioFile(file: ReferenceAudioFile): PronunciationReferenceClientAudioFile {
  // getExploitableAudioFiles guarantees identifiable license and attribution.
  const license =
    file.license.state === "available"
      ? mapLicense(file.license.value)
      : { id: "", name: "", url: null, shareAlike: false };
  const attribution =
    file.attribution.state === "available"
      ? mapAttribution(file.attribution.value)
      : { text: "", author: null, url: null };
  return {
    url: file.url,
    mimeType: file.mimeType.state === "available" ? file.mimeType.value : null,
    sourcePageUrl: file.sourcePageUrl.state === "available" ? file.sourcePageUrl.value : null,
    license,
    attribution,
  };
}

function mapValidation(validation: ReferenceValidation) {
  return {
    state: validation.state,
    method: validation.method,
    checkedAt: validation.checkedAt.state === "available" ? validation.checkedAt.value : null,
    issues: [...validation.issues],
  };
}

function mapAccentTarget(accent: PronunciationReferenceEntry["accent"]): TargetAccent | null {
  const classification = accent.classification;
  if (classification.state !== "available") return null;
  return classification.value.kind === "classified" ? classification.value.accent : null;
}

function mapEntry(entry: PronunciationReferenceEntry): PronunciationReferenceClientEntry {
  const classification = entry.accent.classification;
  const targetAccent = mapAccentTarget(entry.accent);
  const accent =
    classification.state === "available"
      ? {
          originalLabel:
            entry.accent.originalLabel.state === "available"
              ? entry.accent.originalLabel.value
              : null,
          targetAccent,
          classification: classification.value.kind,
          unclassifiedReason:
            classification.value.kind === "unclassified" ? classification.value.reason : null,
        }
      : {
          originalLabel:
            entry.accent.originalLabel.state === "available"
              ? entry.accent.originalLabel.value
              : null,
          targetAccent: null,
          classification: classification.state,
          unclassifiedReason: null,
        };

  const transcription =
    entry.transcription.state === "available"
      ? {
          ipa: entry.transcription.value.ipa,
          type:
            entry.transcription.value.type.state === "available"
              ? entry.transcription.value.type.value
              : null,
        }
      : null;

  let audio: PronunciationReferenceClientEntry["audio"];
  if (entry.audio.state === "unknown") {
    audio = { status: "unknown", reason: entry.audio.reason };
  } else if (entry.audio.state === "absent") {
    audio = { status: "absent", reason: entry.audio.reason };
  } else {
    const exploitable = getExploitableAudioFiles(entry).map(mapAudioFile);
    audio =
      exploitable.length > 0 ? { status: "available", files: exploitable } : { status: "unusable" };
  }

  return {
    id: entry.id,
    word: entry.word,
    grammaticalVariant:
      entry.grammaticalVariant.state === "available" ? entry.grammaticalVariant.value : null,
    sense: entry.sense.state === "available" ? entry.sense.value : null,
    accent,
    transcription,
    audio,
    source: {
      provider: entry.source.provider === "cmudict" ? "cmudict" : "wiktionary",
      providerLabel: getPronunciationReferenceProviderLabel(
        entry.source.provider === "cmudict" ? "cmudict" : "wiktionary",
      ),
      sourceUrl: entry.source.sourceUrl,
      revision: entry.source.revision.state === "available" ? entry.source.revision.value : null,
      retrievedAt: entry.source.retrievedAt,
      license:
        entry.source.license.state === "available" ? mapLicense(entry.source.license.value) : null,
      attribution:
        entry.source.attribution.state === "available"
          ? mapAttribution(entry.source.attribution.value)
          : null,
    },
    validation: mapValidation(entry.validation),
  };
}

function mapProviderOutcome(
  outcome: PronunciationReferenceServiceResult["providers"][number],
): PronunciationReferenceClientProviderOutcome {
  return {
    provider: outcome.provider,
    providerLabel: getPronunciationReferenceProviderLabel(outcome.provider),
    role: outcome.role,
    status: outcome.status,
    entryCount: outcome.entryCount,
    rejectedEntryCount: outcome.rejectedEntryCount,
    error: outcome.error ? { code: outcome.error.code, message: outcome.error.message } : null,
    issues: [...outcome.issues],
  };
}

export function toPronunciationReferenceClientResult(
  result: PronunciationReferenceServiceResult,
): PronunciationReferenceClientResult {
  const resolvedEntryId =
    result.status === "resolved" && result.resolution.status === "resolved"
      ? result.resolution.entry.id
      : null;
  const ambiguousCandidateIds =
    result.status === "ambiguous" && result.resolution.status === "ambiguous"
      ? result.resolution.candidates.map((candidate) => candidate.id)
      : [];

  return {
    status: result.status,
    word: result.word,
    entries: result.entries.map(mapEntry),
    resolvedEntryId,
    ambiguousCandidateIds,
    providers: result.providers.map(mapProviderOutcome),
    issues: [...result.issues],
  };
}

export function createPronunciationReferenceErrorResult(
  word: string,
): PronunciationReferenceClientResult {
  return {
    status: "error",
    word,
    entries: [],
    resolvedEntryId: null,
    ambiguousCandidateIds: [],
    providers: [],
    issues: [
      "The documentary pronunciation reference is temporarily unavailable. Please try again.",
    ],
  };
}
