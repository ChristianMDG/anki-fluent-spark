import type { PronunciationAnalysis } from "./pronunciation-analysis";
import {
  formatPronunciationReferenceTargetAccent,
  normalizePronunciationReferenceContext,
  type PronunciationReferenceClientResult,
  type PronunciationReferenceContext,
} from "./pronunciation-reference-view";
import { normalizeCardWordKey } from "./card-dedup";
import { KeyedSingleFlight } from "./single-flight";

/**
 * Pure save model for adding a Pronunciation word/expression to Library.
 *
 * The save is driven only by the word, the selected reference context and the
 * AI analysis when available. Recording, SpeechRecognition and evaluation
 * outcomes are deliberately absent from this contract.
 */

export type PronunciationLibrarySaveStatus =
  "checking" | "ready" | "saving" | "saved" | "already_present" | "error";

export interface PronunciationLibrarySaveState {
  word: string;
  status: PronunciationLibrarySaveStatus;
  cardId: string | null;
  cardWord: string | null;
  error: string | null;
}

export function createPronunciationLibrarySaveState(word: string): PronunciationLibrarySaveState {
  return {
    word: word.trim(),
    status: "checking",
    cardId: null,
    cardWord: null,
    error: null,
  };
}

export function resolvePronunciationExistingCheck(
  state: PronunciationLibrarySaveState,
  word: string,
  existing: { id: string; word: string } | null,
): PronunciationLibrarySaveState {
  if (state.word !== word.trim() || state.status !== "checking") return state;
  if (existing) {
    return {
      ...state,
      status: "already_present",
      cardId: existing.id,
      cardWord: existing.word,
      error: null,
    };
  }
  return {
    ...state,
    status: "ready",
    cardId: null,
    cardWord: null,
    error: null,
  };
}

export function resolvePronunciationExistingCheckFailure(
  state: PronunciationLibrarySaveState,
  word: string,
): PronunciationLibrarySaveState {
  if (state.word !== word.trim() || state.status !== "checking") return state;
  // The client check is only a convenience: let the server verify on save.
  return {
    ...state,
    status: "ready",
    cardId: null,
    cardWord: null,
    error: null,
  };
}

export function beginPronunciationSave(
  state: PronunciationLibrarySaveState,
  word: string,
): { state: PronunciationLibrarySaveState; allowed: boolean } {
  if (state.word !== word.trim()) return { state, allowed: false };
  if (state.status !== "ready" && state.status !== "error") {
    return { state, allowed: false };
  }
  return {
    state: { ...state, status: "saving", error: null },
    allowed: true,
  };
}

export function resolvePronunciationSaveSuccess(
  state: PronunciationLibrarySaveState,
  word: string,
  result: {
    card: { id?: string; word?: string };
    alreadyExists: boolean;
  },
): PronunciationLibrarySaveState {
  if (state.word !== word.trim() || state.status !== "saving") return state;
  return {
    ...state,
    status: result.alreadyExists ? "already_present" : "saved",
    cardId: result.card.id ?? null,
    cardWord: result.card.word ?? word.trim(),
    error: null,
  };
}

export function resolvePronunciationSaveError(
  state: PronunciationLibrarySaveState,
  word: string,
  message: string,
): PronunciationLibrarySaveState {
  if (state.word !== word.trim() || state.status !== "saving") return state;
  return {
    ...state,
    status: "error",
    error: message,
  };
}

const MAX_SOURCE_CONTEXT_LENGTH = 1000;

function normalizeInlineText(value: string | null | undefined): string {
  return (value ?? "")
    .normalize("NFKC")
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function truncateSourceContext(value: string): string {
  if (value.length <= MAX_SOURCE_CONTEXT_LENGTH) return value;
  return `${value.slice(0, MAX_SOURCE_CONTEXT_LENGTH - 1).trimEnd()}…`;
}

function formatResolvedReferenceForCard(
  reference: PronunciationReferenceClientResult | null | undefined,
): string | null {
  if (!reference || reference.status !== "resolved" || !reference.resolvedEntryId) return null;
  const entry = reference.entries.find((candidate) => candidate.id === reference.resolvedEntryId);
  if (!entry) return null;

  const accentLabel =
    entry.accent.classification === "classified" && entry.accent.targetAccent
      ? formatPronunciationReferenceTargetAccent(entry.accent.targetAccent)
      : "accent not classified";
  const transcription = normalizeInlineText(entry.transcription?.ipa);

  return [
    `Documentary reference (${entry.validation.state})`,
    `provider: ${normalizeInlineText(entry.source.providerLabel)}`,
    `accent: ${accentLabel}`,
    transcription ? `IPA: ${transcription}` : "IPA: not provided",
  ].join(", ");
}

export function buildPronunciationCardSourceContext(input: {
  context?: PronunciationReferenceContext | null;
  analysis?: PronunciationAnalysis | null;
  reference?: PronunciationReferenceClientResult | null;
}): string {
  const context = normalizePronunciationReferenceContext(input.context);
  const analysis = input.analysis ?? null;
  const parts: string[] = [
    "Pronunciation practice",
    "IPA origin: AI suggestion (unverified; not a verified reference)",
  ];

  if (context.accent) {
    parts.push(`Selected accent: ${formatPronunciationReferenceTargetAccent(context.accent)}`);
  }
  if (context.grammaticalVariant) {
    parts.push(`Selected grammatical variant: ${normalizeInlineText(context.grammaticalVariant)}`);
  }
  if (context.sense) {
    parts.push(`Selected sense: ${normalizeInlineText(context.sense)}`);
  }

  if (analysis) {
    const ipa = normalizeInlineText(analysis.ipaSuggestion);
    parts.push(
      ipa
        ? `AI IPA suggestion: ${ipa} (unverified)`
        : "AI IPA suggestion: none provided (no IPA fabricated)",
    );
    const accent = normalizeInlineText(analysis.accent);
    if (accent) parts.push(`AI-suggested accent: ${accent} (unverified)`);
  }

  const referenceSummary = formatResolvedReferenceForCard(input.reference);
  if (referenceSummary) parts.push(referenceSummary);

  if (analysis) {
    const ambiguityNote = normalizeInlineText(analysis.ambiguityNote);
    if (ambiguityNote) parts.push(`AI context assumption: ${ambiguityNote}`);
    const uncertaintyNote = normalizeInlineText(analysis.uncertaintyNote);
    if (uncertaintyNote) parts.push(`AI uncertainty note: ${uncertaintyNote}`);
  }

  return truncateSourceContext(parts.join(" · "));
}

export interface PronunciationCardSaveRequest {
  word: string;
  sourceType: "pronunciation";
  sourceRef: string;
  sourceContext: string;
  pronunciationAnalysis?: PronunciationAnalysis;
}

export function buildPronunciationCardSaveRequest(input: {
  word: string;
  context?: PronunciationReferenceContext | null;
  analysis?: PronunciationAnalysis | null;
  reference?: PronunciationReferenceClientResult | null;
}): PronunciationCardSaveRequest {
  const word = normalizeInlineText(input.word);
  if (!word) throw new Error("A word or expression is required.");

  const request: PronunciationCardSaveRequest = {
    word,
    sourceType: "pronunciation",
    sourceRef: word,
    sourceContext: buildPronunciationCardSourceContext(input),
  };
  if (input.analysis?.source === "ai_suggestion") {
    request.pronunciationAnalysis = input.analysis;
  }
  return request;
}

export function isPronunciationLibrarySource(
  sourceType: string | null | undefined,
): sourceType is "pronunciation" {
  return sourceType === "pronunciation";
}

export interface CardIdWordRow {
  id: string;
  word: string;
}

export interface PronunciationCardSaveOutcome<TCard extends CardIdWordRow> {
  card: TCard;
  alreadyExists: boolean;
}

/**
 * Coalesce simultaneous saves for the same user and canonical word inside one
 * server process. The first caller performs the check/create; concurrent
 * callers receive the same resulting card as an existing card. A future
 * database unique index remains the cross-process guarantee.
 */
export class CardSaveCoordinator extends KeyedSingleFlight {}

const defaultCardSaveCoordinator = new CardSaveCoordinator();

export async function savePronunciationCard<TCard extends CardIdWordRow>(args: {
  userId: string;
  word: string;
  findExistingCard: (userId: string, word: string) => Promise<TCard | null>;
  insertCard: (userId: string, payload: Record<string, unknown>) => Promise<TCard>;
  buildCardPayload: () => Promise<Record<string, unknown>>;
  coordinator?: CardSaveCoordinator;
}): Promise<PronunciationCardSaveOutcome<TCard>> {
  const key = normalizeCardWordKey(args.word);
  if (!key) throw new Error("A word or expression is required.");

  const coordinator = args.coordinator ?? defaultCardSaveCoordinator;
  const { value, shared } = await coordinator.run(
    `${args.userId}:${key}`,
    async (): Promise<PronunciationCardSaveOutcome<TCard>> => {
      const existing = await args.findExistingCard(args.userId, args.word);
      if (existing) return { card: existing, alreadyExists: true };

      const payload = await args.buildCardPayload();
      const inserted = await args.insertCard(args.userId, payload);
      return { card: inserted, alreadyExists: false };
    },
  );

  if (shared) {
    return { card: value.card, alreadyExists: true };
  }
  return value;
}
