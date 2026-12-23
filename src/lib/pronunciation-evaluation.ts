export type PronunciationEvaluationOutcome =
  "recognized_correctly" | "recognized_differently" | "inconclusive";

export type PronunciationEvaluationReason =
  | "exact_match"
  | "alternative_match"
  | "different_transcript"
  | "empty_transcript"
  | "no_final_result"
  | "malformed_result"
  | "recognition_error"
  | "invalid_expected";

export interface PronunciationEvaluationOptions {
  confusable?: string | null;
}

export interface EvaluatedRecognitionAlternative {
  transcript: string;
  rawTranscript: string;
  confidence: number | null;
  matchesExpected: boolean;
  matchesConfusable: boolean;
}

export interface PronunciationEvaluation {
  outcome: PronunciationEvaluationOutcome;
  reason: PronunciationEvaluationReason;
  expected: string;
  expectedRaw: string;
  transcript: string;
  rawTranscript: string;
  confidence: number | null;
  matchedConfusable: boolean;
  alternatives: EvaluatedRecognitionAlternative[];
  recognitionError: string | null;
}

export interface EvaluateTranscriptOptions extends PronunciationEvaluationOptions {
  confidence?: unknown;
}

const MAX_RESULTS = 32;
const MAX_ALTERNATIVES = 32;
const PUNCTUATION_OR_SYMBOL = /[\p{P}\p{S}]+/gu;
const ZERO_WIDTH = /[\u200B-\u200D\uFEFF]/g;
const WHITESPACE = /\s+/gu;

/**
 * Normalize a browser transcript or expected word/phrase for lexical comparison.
 * Case, punctuation, symbols, zero-width characters and whitespace are ignored;
 * word boundaries are preserved so substrings do not accidentally match.
 */
export function normalizeTranscript(value: unknown): string {
  if (typeof value !== "string") return "";
  return value
    .normalize("NFKC")
    .replace(ZERO_WIDTH, "")
    .toLowerCase()
    .replace(PUNCTUATION_OR_SYMBOL, " ")
    .replace(WHITESPACE, " ")
    .trim();
}

/**
 * A browser confidence is usable only when it is a finite number in [0, 1].
 * Missing, malformed or out-of-range values become null rather than being
 * treated as high confidence.
 */
export function normalizeRecognitionConfidence(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  if (value < 0 || value > 1) return null;
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function readLength(value: unknown, max: number): number | null {
  if (!isRecord(value)) return null;
  const length = value.length;
  if (typeof length !== "number" || !Number.isInteger(length) || length < 0) return null;
  if (length > max) return null;
  return length;
}

function cleanRawTranscript(value: unknown): string | null {
  if (typeof value !== "string") return null;
  return value.trim();
}

interface ParsedAlternative {
  rawTranscript: string;
  normalizedTranscript: string;
  confidence: number | null;
}

interface ParsedResult {
  isFinal: boolean;
  alternatives: ParsedAlternative[];
  malformed: boolean;
}

function parseRecognitionResult(raw: unknown): ParsedResult {
  if (!isRecord(raw)) {
    return { isFinal: false, alternatives: [], malformed: true };
  }
  if (raw.isFinal !== undefined && typeof raw.isFinal !== "boolean") {
    return { isFinal: false, alternatives: [], malformed: true };
  }
  const areFinal = typeof raw.isFinal === "boolean" ? raw.isFinal : true;
  const length = readLength(raw, MAX_ALTERNATIVES);
  if (length === null || length === 0) {
    return { isFinal: areFinal, alternatives: [], malformed: true };
  }

  const alternatives: ParsedAlternative[] = [];
  let sawMalformedAlternative = false;

  for (let index = 0; index < length; index += 1) {
    const entry = raw[String(index)];
    if (!isRecord(entry)) {
      sawMalformedAlternative = true;
      continue;
    }
    const rawTranscript = cleanRawTranscript(entry.transcript);
    if (rawTranscript === null) {
      sawMalformedAlternative = true;
      continue;
    }
    alternatives.push({
      rawTranscript,
      normalizedTranscript: normalizeTranscript(rawTranscript),
      confidence: normalizeRecognitionConfidence(entry.confidence),
    });
  }

  return {
    isFinal: areFinal,
    alternatives,
    malformed: alternatives.length === 0 && sawMalformedAlternative,
  };
}

interface CombinedCandidate {
  rawTranscript: string;
  normalizedTranscript: string;
  confidence: number | null;
}

function combineFinalResults(results: ParsedResult[]): CombinedCandidate[] {
  const usableResults = results.filter((result) => result.alternatives.length > 0);
  if (usableResults.length === 0) return [];

  const alternativeCount = Math.max(...usableResults.map((result) => result.alternatives.length));
  const candidates: CombinedCandidate[] = [];
  const seen = new Set<string>();

  for (let rank = 0; rank < alternativeCount; rank += 1) {
    const selected = usableResults.map((result) => {
      return result.alternatives[rank] ?? result.alternatives[0];
    });

    const rawTranscript = selected
      .map((alternative) => alternative.rawTranscript)
      .filter((transcript) => transcript.length > 0)
      .join(" ");
    const normalizedTranscript = selected
      .map((alternative) => alternative.normalizedTranscript)
      .filter((transcript) => transcript.length > 0)
      .join(" ");

    if (!normalizedTranscript || seen.has(normalizedTranscript)) continue;
    seen.add(normalizedTranscript);

    const confidences = selected.map((alternative) => alternative.confidence);
    const confidence = confidences.every((value) => value !== null)
      ? Math.min(...(confidences as number[]))
      : null;

    candidates.push({ rawTranscript, normalizedTranscript, confidence });
  }

  return candidates;
}

type CandidateExtraction =
  | { status: "ok"; candidates: CombinedCandidate[] }
  | { status: "empty" | "no_final_result" | "malformed_result" };

function extractCandidates(event: unknown): CandidateExtraction {
  if (event === null || event === undefined) return { status: "empty" };
  if (!isRecord(event)) return { status: "malformed_result" };

  const results = event.results;
  if (!isRecord(results)) return { status: "malformed_result" };

  const length = readLength(results, MAX_RESULTS);
  if (length === null) return { status: "malformed_result" };
  if (length === 0) return { status: "empty" };

  const parsedResults: ParsedResult[] = [];
  let sawInterimResult = false;
  let sawMalformedResult = false;

  for (let index = 0; index < length; index += 1) {
    const parsed = parseRecognitionResult(results[String(index)]);
    if (parsed.malformed) {
      sawMalformedResult = true;
      continue;
    }
    if (!parsed.isFinal) {
      sawInterimResult = true;
      continue;
    }
    parsedResults.push(parsed);
  }

  if (parsedResults.length === 0) {
    if (sawMalformedResult) return { status: "malformed_result" };
    if (sawInterimResult) return { status: "no_final_result" };
    return { status: "empty" };
  }

  const candidates = combineFinalResults(parsedResults);
  if (candidates.length === 0) return { status: "empty" };
  return { status: "ok", candidates };
}

function buildEvaluation(
  outcome: PronunciationEvaluationOutcome,
  reason: PronunciationEvaluationReason,
  expectedRaw: string,
  expectedNormalized: string,
  candidates: CombinedCandidate[],
  options: PronunciationEvaluationOptions,
  extra: {
    selected?: CombinedCandidate;
    matchedConfusable?: boolean;
    recognitionError?: string | null;
  } = {},
): PronunciationEvaluation {
  const confusableNormalized = normalizeTranscript(options.confusable);
  const selected = extra.selected;

  const alternatives: EvaluatedRecognitionAlternative[] = candidates.map((candidate) => ({
    transcript: candidate.normalizedTranscript,
    rawTranscript: candidate.rawTranscript,
    confidence: candidate.confidence,
    matchesExpected:
      expectedNormalized.length > 0 && candidate.normalizedTranscript === expectedNormalized,
    matchesConfusable:
      confusableNormalized.length > 0 &&
      candidate.normalizedTranscript === confusableNormalized &&
      confusableNormalized !== expectedNormalized,
  }));

  return {
    outcome,
    reason,
    expected: expectedNormalized,
    expectedRaw,
    transcript: selected?.normalizedTranscript ?? "",
    rawTranscript: selected?.rawTranscript ?? "",
    confidence: selected?.confidence ?? null,
    matchedConfusable: extra.matchedConfusable ?? false,
    alternatives,
    recognitionError: extra.recognitionError ?? null,
  };
}

function evaluateCandidates(
  candidates: CombinedCandidate[],
  expected: string,
  options: PronunciationEvaluationOptions,
): PronunciationEvaluation {
  const expectedRaw = typeof expected === "string" ? expected.trim() : "";
  const expectedNormalized = normalizeTranscript(expected);

  if (!expectedNormalized) {
    return buildEvaluation(
      "inconclusive",
      "invalid_expected",
      expectedRaw,
      expectedNormalized,
      candidates,
      options,
      { selected: candidates[0] },
    );
  }

  const matchIndex = candidates.findIndex(
    (candidate) => candidate.normalizedTranscript === expectedNormalized,
  );
  if (matchIndex >= 0) {
    return buildEvaluation(
      "recognized_correctly",
      matchIndex === 0 ? "exact_match" : "alternative_match",
      expectedRaw,
      expectedNormalized,
      candidates,
      options,
      { selected: candidates[matchIndex], matchedConfusable: false },
    );
  }

  const confusableNormalized = normalizeTranscript(options.confusable);
  const confusableMatchesExpected =
    confusableNormalized.length > 0 && confusableNormalized === expectedNormalized;
  const confusableIndex =
    confusableNormalized.length > 0 && !confusableMatchesExpected
      ? candidates.findIndex((candidate) => candidate.normalizedTranscript === confusableNormalized)
      : -1;
  const selected = confusableIndex >= 0 ? candidates[confusableIndex] : candidates[0];

  return buildEvaluation(
    "recognized_differently",
    "different_transcript",
    expectedRaw,
    expectedNormalized,
    candidates,
    options,
    { selected, matchedConfusable: confusableIndex >= 0 },
  );
}

/**
 * Evaluate a plain transcript against an expected word/phrase.
 */
export function evaluateTranscript(
  rawTranscript: unknown,
  expected: string,
  options: EvaluateTranscriptOptions = {},
): PronunciationEvaluation {
  const raw = cleanRawTranscript(rawTranscript) ?? "";
  const normalized = normalizeTranscript(raw);
  const expectedNormalized = normalizeTranscript(expected);
  const expectedRaw = typeof expected === "string" ? expected.trim() : "";
  const candidate: CombinedCandidate = {
    rawTranscript: raw,
    normalizedTranscript: normalized,
    confidence: normalizeRecognitionConfidence(options.confidence),
  };

  if (!expectedNormalized) {
    return buildEvaluation(
      "inconclusive",
      "invalid_expected",
      expectedRaw,
      expectedNormalized,
      normalized ? [candidate] : [],
      options,
      { selected: normalized ? candidate : undefined },
    );
  }
  if (!normalized) {
    return buildEvaluation(
      "inconclusive",
      "empty_transcript",
      expectedRaw,
      expectedNormalized,
      [],
      options,
    );
  }
  return evaluateCandidates([candidate], expected, options);
}

/**
 * Evaluate a SpeechRecognition event defensively. All final results are
 * considered, along with each result's ranked alternatives. A matching
 * alternative counts as a lexical match; high confidence is never treated as
 * proof of pronunciation quality.
 */
export function evaluateSpeechRecognitionEvent(
  event: unknown,
  expected: string,
  options: PronunciationEvaluationOptions = {},
): PronunciationEvaluation {
  const expectedRaw = typeof expected === "string" ? expected.trim() : "";
  const expectedNormalized = normalizeTranscript(expected);

  let extraction: CandidateExtraction;
  try {
    extraction = extractCandidates(event);
  } catch {
    extraction = { status: "malformed_result" };
  }

  if (extraction.status !== "ok") {
    const reason: PronunciationEvaluationReason =
      extraction.status === "malformed_result"
        ? "malformed_result"
        : extraction.status === "no_final_result"
          ? "no_final_result"
          : "empty_transcript";
    return buildEvaluation("inconclusive", reason, expectedRaw, expectedNormalized, [], options);
  }

  return evaluateCandidates(extraction.candidates, expected, options);
}

/**
 * A recognition error cannot be turned into a lexical result, even if a
 * partial transcript arrived earlier.
 */
export function evaluateRecognitionError(
  error: unknown,
  expected: string,
  options: PronunciationEvaluationOptions = {},
): PronunciationEvaluation {
  const expectedRaw = typeof expected === "string" ? expected.trim() : "";
  const expectedNormalized = normalizeTranscript(expected);
  const errorCode =
    typeof error === "string"
      ? error.trim() || "unknown"
      : isRecord(error) && typeof error.error === "string" && error.error.trim()
        ? error.error.trim()
        : "unknown";

  return buildEvaluation(
    "inconclusive",
    "recognition_error",
    expectedRaw,
    expectedNormalized,
    [],
    options,
    { recognitionError: errorCode },
  );
}
