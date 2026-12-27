import { normalizeCardWordKey } from "./card-dedup";
import type { PronunciationAnalysis } from "./pronunciation-analysis";
import type { PronunciationEvaluation } from "./pronunciation-evaluation";
import {
  normalizePronunciationReferenceContext,
  type PronunciationReferenceAccentTarget,
  type PronunciationReferenceClientResult,
  type PronunciationReferenceContext,
  type PronunciationReferenceValidationState,
} from "./pronunciation-reference-view";

/**
 * Pure pronunciation practice history model.
 *
 * A practice session is one completed recorded take. Analysis generation,
 * browsing references, playing TTS and opening the history are consultations
 * and never create a session. Lexical recognition outcomes are stored as-is
 * and are never converted into a phonetic mastery score.
 */

export type PronunciationLexicalOutcome =
  "recognized_correctly" | "recognized_differently" | "inconclusive" | "unavailable";

export type PronunciationPracticeActivity = "spoken_attempt";

export const PRONUNCIATION_LEXICAL_OUTCOMES: readonly PronunciationLexicalOutcome[] = [
  "recognized_correctly",
  "recognized_differently",
  "inconclusive",
  "unavailable",
];

export const PRONUNCIATION_REFERENCE_VALIDATION_STATES: readonly PronunciationReferenceValidationState[] =
  ["verified_reference", "derived_reference", "candidate_reference"];

const MAX_WORD_LENGTH = 200;
const MAX_VARIANT_LENGTH = 120;
const MAX_SENSE_LENGTH = 240;
const MAX_REFERENCE_SOURCE_LENGTH = 120;
const MAX_IPA_LENGTH = 200;
const MAX_CLIENT_EVENT_ID_LENGTH = 100;
const DAY_MS = 24 * 60 * 60 * 1000;

function isLexicalOutcome(value: unknown): value is PronunciationLexicalOutcome {
  return (
    typeof value === "string" &&
    (PRONUNCIATION_LEXICAL_OUTCOMES as readonly string[]).includes(value)
  );
}

function isAccentTarget(value: unknown): value is PronunciationReferenceAccentTarget {
  return value === "general_american" || value === "ssbe";
}

function isReferenceStatus(value: unknown): value is PronunciationReferenceValidationState {
  return (
    typeof value === "string" &&
    (PRONUNCIATION_REFERENCE_VALIDATION_STATES as readonly string[]).includes(value)
  );
}

function normalizeInlineText(value: string | null | undefined): string {
  return (value ?? "")
    .normalize("NFKC")
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function truncate(value: string, maxLength: number): string {
  if (value.length <= maxLength) return value;
  return `${value.slice(0, maxLength - 1).trimEnd()}…`;
}

function optionalText(value: string | null | undefined, maxLength: number): string | null {
  const normalized = normalizeInlineText(value);
  return normalized ? truncate(normalized, maxLength) : null;
}

export interface PronunciationPracticeContextSnapshot {
  selectedAccent: PronunciationReferenceAccentTarget | null;
  grammaticalVariant: string | null;
  sense: string | null;
  referenceStatus: PronunciationReferenceValidationState | null;
  referenceSource: string | null;
  aiSuggestionAvailable: boolean;
  aiSuggestionIpa: string | null;
}

export interface ResolvedReferenceMetadata {
  status: PronunciationReferenceValidationState;
  source: string;
  entryId: string;
}

/**
 * Extract metadata only from the entry explicitly resolved by the reference
 * contract. Ambiguous, missing, failed or unselected entries produce null so
 * the history never promotes a candidate to a resolved reference.
 */
export function getResolvedPronunciationReferenceMetadata(
  reference: PronunciationReferenceClientResult | null | undefined,
): ResolvedReferenceMetadata | null {
  if (!reference || reference.status !== "resolved" || !reference.resolvedEntryId) return null;
  const entry = reference.entries.find((candidate) => candidate.id === reference.resolvedEntryId);
  if (!entry) return null;
  const source = optionalText(entry.source.providerLabel, MAX_REFERENCE_SOURCE_LENGTH);
  if (!source) return null;
  return {
    status: entry.validation.state,
    source,
    entryId: entry.id,
  };
}

export function buildPracticeContextSnapshot(input: {
  context?: PronunciationReferenceContext | null;
  analysis?: PronunciationAnalysis | null;
  reference?: PronunciationReferenceClientResult | null;
}): PronunciationPracticeContextSnapshot {
  const context = normalizePronunciationReferenceContext(input.context);
  const analysis = input.analysis ?? null;
  const aiAvailable = analysis?.source === "ai_suggestion";
  const reference = getResolvedPronunciationReferenceMetadata(input.reference);

  return {
    selectedAccent: isAccentTarget(context.accent) ? context.accent : null,
    grammaticalVariant: optionalText(context.grammaticalVariant, MAX_VARIANT_LENGTH),
    sense: optionalText(context.sense, MAX_SENSE_LENGTH),
    referenceStatus: reference?.status ?? null,
    referenceSource: reference?.source ?? null,
    aiSuggestionAvailable: aiAvailable,
    aiSuggestionIpa: aiAvailable ? optionalText(analysis?.ipaSuggestion, MAX_IPA_LENGTH) : null,
  };
}

export function mapEvaluationToLexicalOutcome(
  evaluation: PronunciationEvaluation | null | undefined,
  recognitionAvailable: boolean,
): PronunciationLexicalOutcome {
  if (!recognitionAvailable || !evaluation) return "unavailable";
  if (evaluation.outcome === "recognized_correctly") return "recognized_correctly";
  if (evaluation.outcome === "recognized_differently") return "recognized_differently";
  if (evaluation.reason === "recognition_error") {
    // Silence/no speech detected by the recognizer is inconclusive, not a
    // technical availability failure.
    return evaluation.recognitionError === "no-speech" ? "inconclusive" : "unavailable";
  }
  return "inconclusive";
}

let fallbackEventCounter = 0;

export function createPracticeClientEventId(): string {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi && typeof cryptoApi.randomUUID === "function") {
    return cryptoApi.randomUUID();
  }
  fallbackEventCounter += 1;
  const randomPart = Math.random().toString(36).slice(2, 12);
  return `practice-${Date.now().toString(36)}-${fallbackEventCounter.toString(36)}-${randomPart}`;
}

export interface PendingPracticeAttempt {
  attemptId: number;
  clientEventId: string;
  word: string;
  snapshot: PronunciationPracticeContextSnapshot;
  recognitionAvailable: boolean;
  recordingCompleted: boolean;
  evaluationFinalized: boolean;
  evaluation: PronunciationEvaluation | null;
  saving: boolean;
  saved: boolean;
}

export function createPendingPracticeAttempt(args: {
  attemptId: number;
  clientEventId: string;
  word: string;
  snapshot: PronunciationPracticeContextSnapshot;
  recognitionAvailable: boolean;
}): PendingPracticeAttempt {
  const clientEventId = args.clientEventId.trim();
  if (!clientEventId) throw new Error("A client event id is required.");
  if (clientEventId.length > MAX_CLIENT_EVENT_ID_LENGTH) {
    throw new Error("The client event id is too long.");
  }
  const word = normalizeInlineText(args.word);
  if (!word) throw new Error("A word or expression is required.");

  return {
    attemptId: args.attemptId,
    clientEventId,
    word: truncate(word, MAX_WORD_LENGTH),
    snapshot: args.snapshot,
    recognitionAvailable: args.recognitionAvailable,
    recordingCompleted: false,
    evaluationFinalized: false,
    evaluation: null,
    saving: false,
    saved: false,
  };
}

export function markPracticeAttemptRecordingCompleted(
  attempt: PendingPracticeAttempt,
): PendingPracticeAttempt {
  if (attempt.recordingCompleted) return attempt;
  return { ...attempt, recordingCompleted: true };
}

export function markPracticeAttemptEvaluationFinal(
  attempt: PendingPracticeAttempt,
  evaluation: PronunciationEvaluation,
): PendingPracticeAttempt {
  if (attempt.evaluationFinalized) return attempt;
  return { ...attempt, evaluationFinalized: true, evaluation };
}

export function markPracticeAttemptSaving(attempt: PendingPracticeAttempt): PendingPracticeAttempt {
  return { ...attempt, saving: true };
}

export function markPracticeAttemptSaved(attempt: PendingPracticeAttempt): PendingPracticeAttempt {
  return { ...attempt, saving: false, saved: true };
}

export function markPracticeAttemptSaveFailed(
  attempt: PendingPracticeAttempt,
): PendingPracticeAttempt {
  return { ...attempt, saving: false };
}

export interface PronunciationPracticeSessionInput extends PronunciationPracticeContextSnapshot {
  clientEventId: string;
  word: string;
  activity: PronunciationPracticeActivity;
  lexicalOutcome: PronunciationLexicalOutcome;
}

/**
 * Produce a session only after a recorded take completed and (when speech
 * recognition is available) its evaluation reached a final state. Merely
 * starting or cancelling a take, or only viewing the analysis, returns null.
 */
export function buildCompletedPracticeSessionInput(
  attempt: PendingPracticeAttempt,
): PronunciationPracticeSessionInput | null {
  if (!attempt.recordingCompleted || attempt.saved || attempt.saving) return null;
  if (attempt.recognitionAvailable && !attempt.evaluationFinalized) return null;

  const word = normalizeInlineText(attempt.word);
  if (!word) return null;

  return {
    clientEventId: attempt.clientEventId,
    word: truncate(word, MAX_WORD_LENGTH),
    activity: "spoken_attempt",
    lexicalOutcome: mapEvaluationToLexicalOutcome(
      attempt.recognitionAvailable ? attempt.evaluation : null,
      attempt.recognitionAvailable,
    ),
    selectedAccent: isAccentTarget(attempt.snapshot.selectedAccent)
      ? attempt.snapshot.selectedAccent
      : null,
    grammaticalVariant: optionalText(attempt.snapshot.grammaticalVariant, MAX_VARIANT_LENGTH),
    sense: optionalText(attempt.snapshot.sense, MAX_SENSE_LENGTH),
    referenceStatus: isReferenceStatus(attempt.snapshot.referenceStatus)
      ? attempt.snapshot.referenceStatus
      : null,
    referenceSource: optionalText(attempt.snapshot.referenceSource, MAX_REFERENCE_SOURCE_LENGTH),
    aiSuggestionAvailable: attempt.snapshot.aiSuggestionAvailable === true,
    aiSuggestionIpa: attempt.snapshot.aiSuggestionAvailable
      ? optionalText(attempt.snapshot.aiSuggestionIpa, MAX_IPA_LENGTH)
      : null,
  };
}

export interface PronunciationPracticeSessionInsertRow {
  user_id: string;
  client_event_id: string;
  word: string;
  activity: PronunciationPracticeActivity;
  selected_accent: PronunciationReferenceAccentTarget | null;
  grammatical_variant: string | null;
  sense: string | null;
  reference_status: PronunciationReferenceValidationState | null;
  reference_source: string | null;
  ai_suggestion_available: boolean;
  ai_suggestion_ipa: string | null;
  lexical_outcome: PronunciationLexicalOutcome;
}

export function buildPracticeSessionInsertRow(
  userId: string,
  input: PronunciationPracticeSessionInput,
): PronunciationPracticeSessionInsertRow {
  const cleanUserId = userId.trim();
  if (!cleanUserId) throw new Error("An authenticated user is required.");

  const clientEventId = input.clientEventId.trim();
  if (!clientEventId) throw new Error("A client event id is required.");
  if (clientEventId.length > MAX_CLIENT_EVENT_ID_LENGTH) {
    throw new Error("The client event id is too long.");
  }

  const word = normalizeInlineText(input.word);
  if (!word) throw new Error("A word or expression is required.");
  if (!isLexicalOutcome(input.lexicalOutcome)) {
    throw new Error("A valid lexical outcome is required.");
  }

  return {
    user_id: cleanUserId,
    client_event_id: clientEventId,
    word: truncate(word, MAX_WORD_LENGTH),
    activity: "spoken_attempt",
    selected_accent: isAccentTarget(input.selectedAccent) ? input.selectedAccent : null,
    grammatical_variant: optionalText(input.grammaticalVariant, MAX_VARIANT_LENGTH),
    sense: optionalText(input.sense, MAX_SENSE_LENGTH),
    reference_status: isReferenceStatus(input.referenceStatus) ? input.referenceStatus : null,
    reference_source: optionalText(input.referenceSource, MAX_REFERENCE_SOURCE_LENGTH),
    ai_suggestion_available: input.aiSuggestionAvailable === true,
    ai_suggestion_ipa: input.aiSuggestionAvailable
      ? optionalText(input.aiSuggestionIpa, MAX_IPA_LENGTH)
      : null,
    lexical_outcome: input.lexicalOutcome,
  };
}

export interface PronunciationPracticeSessionRecord extends PronunciationPracticeContextSnapshot {
  id: string;
  word: string;
  activity: PronunciationPracticeActivity;
  lexicalOutcome: PronunciationLexicalOutcome;
  practicedAt: string;
}

/** Parse a raw database row defensively; rows for another user are rejected. */
export function parsePracticeSessionRow(
  row: Record<string, unknown>,
  expectedUserId?: string,
): PronunciationPracticeSessionRecord | null {
  if (expectedUserId !== undefined && row.user_id !== expectedUserId) return null;
  if (typeof row.id !== "string" || !row.id) return null;
  if (typeof row.practiced_at !== "string" || !row.practiced_at) return null;
  if (!isLexicalOutcome(row.lexical_outcome)) return null;

  const word = normalizeInlineText(typeof row.word === "string" ? row.word : "");
  if (!word) return null;

  return {
    id: row.id,
    word: truncate(word, MAX_WORD_LENGTH),
    activity: "spoken_attempt",
    lexicalOutcome: row.lexical_outcome,
    practicedAt: row.practiced_at,
    selectedAccent: isAccentTarget(row.selected_accent) ? row.selected_accent : null,
    grammaticalVariant:
      typeof row.grammatical_variant === "string"
        ? optionalText(row.grammatical_variant, MAX_VARIANT_LENGTH)
        : null,
    sense: typeof row.sense === "string" ? optionalText(row.sense, MAX_SENSE_LENGTH) : null,
    referenceStatus: isReferenceStatus(row.reference_status) ? row.reference_status : null,
    referenceSource:
      typeof row.reference_source === "string"
        ? optionalText(row.reference_source, MAX_REFERENCE_SOURCE_LENGTH)
        : null,
    aiSuggestionAvailable: row.ai_suggestion_available === true,
    aiSuggestionIpa:
      row.ai_suggestion_available === true && typeof row.ai_suggestion_ipa === "string"
        ? optionalText(row.ai_suggestion_ipa, MAX_IPA_LENGTH)
        : null,
  };
}

export interface PronunciationOutcomeCounts {
  recognizedCorrectly: number;
  recognizedDifferently: number;
  inconclusive: number;
  unavailable: number;
}

export interface PronunciationWordProgress extends PronunciationPracticeContextSnapshot {
  wordKey: string;
  word: string;
  sessionCount: number;
  firstPracticedAt: string;
  lastPracticedAt: string;
  lastLexicalOutcome: PronunciationLexicalOutcome;
  outcomeCounts: PronunciationOutcomeCounts;
}

export interface PronunciationHistorySummary {
  wordsPracticed: number;
  totalSessions: number;
  sessionsLast7Days: number;
  sessionsLast30Days: number;
  outcomeCounts: PronunciationOutcomeCounts;
  firstPracticedAt: string | null;
  lastPracticedAt: string | null;
}

export interface PronunciationHistory {
  words: PronunciationWordProgress[];
  summary: PronunciationHistorySummary;
  sessions: PronunciationPracticeSessionRecord[];
}

function emptyOutcomeCounts(): PronunciationOutcomeCounts {
  return {
    recognizedCorrectly: 0,
    recognizedDifferently: 0,
    inconclusive: 0,
    unavailable: 0,
  };
}

function incrementOutcomeCount(
  counts: PronunciationOutcomeCounts,
  outcome: PronunciationLexicalOutcome,
) {
  switch (outcome) {
    case "recognized_correctly":
      counts.recognizedCorrectly += 1;
      break;
    case "recognized_differently":
      counts.recognizedDifferently += 1;
      break;
    case "inconclusive":
      counts.inconclusive += 1;
      break;
    case "unavailable":
      counts.unavailable += 1;
      break;
  }
}

function compareSessionsAscending(
  left: PronunciationPracticeSessionRecord,
  right: PronunciationPracticeSessionRecord,
): number {
  const leftTime = Date.parse(left.practicedAt);
  const rightTime = Date.parse(right.practicedAt);
  if (leftTime !== rightTime) return leftTime - rightTime;
  return left.id.localeCompare(right.id);
}

/**
 * Derive per-word progress and honest activity indicators from the session
 * history. No counters are persisted separately, and no mastery percentage is
 * produced from lexical recognition outcomes.
 */
export function aggregatePronunciationHistory(
  sessions: readonly PronunciationPracticeSessionRecord[],
  now: Date = new Date(),
): PronunciationHistory {
  const sortedAscending = [...sessions].sort(compareSessionsAscending);
  const buckets = new Map<
    string,
    {
      word: string;
      wordKey: string;
      sessionCount: number;
      firstPracticedAt: string;
      lastPracticedAt: string;
      lastLexicalOutcome: PronunciationLexicalOutcome;
      outcomeCounts: PronunciationOutcomeCounts;
      snapshot: PronunciationPracticeContextSnapshot;
    }
  >();
  const summaryOutcomeCounts = emptyOutcomeCounts();
  let firstPracticedAt: string | null = null;
  let lastPracticedAt: string | null = null;
  const nowMs = now.getTime();
  let sessionsLast7Days = 0;
  let sessionsLast30Days = 0;

  for (const session of sortedAscending) {
    const wordKey = normalizeCardWordKey(session.word) || session.word;
    incrementOutcomeCount(summaryOutcomeCounts, session.lexicalOutcome);
    firstPracticedAt = firstPracticedAt ?? session.practicedAt;
    lastPracticedAt = session.practicedAt;

    const practicedMs = Date.parse(session.practicedAt);
    if (Number.isFinite(practicedMs)) {
      if (practicedMs >= nowMs - 7 * DAY_MS) sessionsLast7Days += 1;
      if (practicedMs >= nowMs - 30 * DAY_MS) sessionsLast30Days += 1;
    }

    const snapshot: PronunciationPracticeContextSnapshot = {
      selectedAccent: session.selectedAccent,
      grammaticalVariant: session.grammaticalVariant,
      sense: session.sense,
      referenceStatus: session.referenceStatus,
      referenceSource: session.referenceSource,
      aiSuggestionAvailable: session.aiSuggestionAvailable,
      aiSuggestionIpa: session.aiSuggestionIpa,
    };

    const existing = buckets.get(wordKey);
    if (!existing) {
      const outcomeCounts = emptyOutcomeCounts();
      incrementOutcomeCount(outcomeCounts, session.lexicalOutcome);
      buckets.set(wordKey, {
        word: session.word,
        wordKey,
        sessionCount: 1,
        firstPracticedAt: session.practicedAt,
        lastPracticedAt: session.practicedAt,
        lastLexicalOutcome: session.lexicalOutcome,
        outcomeCounts,
        snapshot,
      });
      continue;
    }

    existing.sessionCount += 1;
    existing.lastPracticedAt = session.practicedAt;
    existing.lastLexicalOutcome = session.lexicalOutcome;
    existing.word = session.word;
    existing.snapshot = snapshot;
    incrementOutcomeCount(existing.outcomeCounts, session.lexicalOutcome);
  }

  const words: PronunciationWordProgress[] = [...buckets.values()]
    .map((bucket) => ({
      wordKey: bucket.wordKey,
      word: bucket.word,
      sessionCount: bucket.sessionCount,
      firstPracticedAt: bucket.firstPracticedAt,
      lastPracticedAt: bucket.lastPracticedAt,
      lastLexicalOutcome: bucket.lastLexicalOutcome,
      outcomeCounts: bucket.outcomeCounts,
      ...bucket.snapshot,
    }))
    .sort((left, right) => {
      const leftTime = Date.parse(left.lastPracticedAt);
      const rightTime = Date.parse(right.lastPracticedAt);
      if (leftTime !== rightTime) return rightTime - leftTime;
      return left.wordKey.localeCompare(right.wordKey);
    });

  return {
    words,
    summary: {
      wordsPracticed: words.length,
      totalSessions: sortedAscending.length,
      sessionsLast7Days,
      sessionsLast30Days,
      outcomeCounts: summaryOutcomeCounts,
      firstPracticedAt,
      lastPracticedAt,
    },
    sessions: [...sortedAscending].reverse(),
  };
}

export type PronunciationPracticeResumePlan<T extends { word_or_phrase: string }> =
  { kind: "cached"; item: T } | { kind: "analyse"; word: string };

/**
 * Decide how to reopen a word from history: reuse a matching cached analysis
 * when available, otherwise request analysis. Opening never records a session.
 */
export function resolvePronunciationPracticeResume<T extends { word_or_phrase: string }>(
  word: string,
  cachedItems: readonly T[],
): PronunciationPracticeResumePlan<T> {
  const cleanWord = normalizeInlineText(word);
  const key = normalizeCardWordKey(cleanWord);
  if (key) {
    const match = cachedItems.find((item) => normalizeCardWordKey(item.word_or_phrase) === key);
    if (match) return { kind: "cached", item: match };
  }
  return { kind: "analyse", word: cleanWord };
}
