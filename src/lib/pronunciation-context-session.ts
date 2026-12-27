import type { PronunciationAnalysis } from "./pronunciation-analysis";
import {
  buildPronunciationReferenceQueryKey,
  hasPronunciationReferenceContext,
  normalizePronunciationReferenceContext,
  type PronunciationReferenceClientResult,
  type PronunciationReferenceContext,
  type PronunciationReferenceQueryKey,
} from "./pronunciation-reference-view";

/**
 * Pure client-side context state for a pronunciation session.
 *
 * Every context change increments a request id and replaces the active context
 * immediately. A response is accepted only when both its request id and its
 * canonical context key still match the active state, so late responses from
 * an older word or context can never overwrite the current one.
 */
export type PronunciationContextualAnalysisStatus = "idle" | "loading" | "resolved" | "error";

export interface PronunciationContextSessionState {
  word: string;
  context: PronunciationReferenceContext;
  contextKey: PronunciationReferenceQueryKey;
  requestId: number;
  status: PronunciationContextualAnalysisStatus;
  /** Present only when status === "resolved". */
  analysis: PronunciationAnalysis | null;
  /** Present only when status === "error". */
  error: string | null;
}

export interface PronunciationContextAnalysisRequest {
  requestId: number;
  word: string;
  context: PronunciationReferenceContext;
  contextKey: PronunciationReferenceQueryKey;
}

export interface PronunciationContextAnalysisResponse {
  analysis: PronunciationAnalysis;
  reference: PronunciationReferenceClientResult | null;
}

export function arePronunciationReferenceQueryKeysEqual(
  left: PronunciationReferenceQueryKey,
  right: PronunciationReferenceQueryKey,
): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

export function createPronunciationContextSession(word: string): PronunciationContextSessionState {
  const context = normalizePronunciationReferenceContext({});
  return {
    word,
    context,
    contextKey: buildPronunciationReferenceQueryKey(word, context),
    requestId: 0,
    status: "idle",
    analysis: null,
    error: null,
  };
}

export function beginPronunciationContextChange(
  state: PronunciationContextSessionState,
  word: string,
  nextContext: PronunciationReferenceContext,
): {
  state: PronunciationContextSessionState;
  request: PronunciationContextAnalysisRequest | null;
} {
  const context = normalizePronunciationReferenceContext(nextContext);
  const contextKey = buildPronunciationReferenceQueryKey(word, context);

  // Re-selecting the same context must not trigger another lookup/re-analysis.
  if (arePronunciationReferenceQueryKeysEqual(state.contextKey, contextKey)) {
    return { state, request: null };
  }

  const requestId = state.requestId + 1;
  const hasContext = hasPronunciationReferenceContext(context);
  const nextState: PronunciationContextSessionState = {
    word,
    context,
    contextKey,
    requestId,
    status: hasContext ? "loading" : "idle",
    analysis: null,
    error: null,
  };

  return {
    state: nextState,
    request: hasContext ? { requestId, word, context, contextKey } : null,
  };
}

export function isCurrentPronunciationContextRequest(
  state: PronunciationContextSessionState,
  request: PronunciationContextAnalysisRequest,
): boolean {
  return (
    state.requestId === request.requestId &&
    arePronunciationReferenceQueryKeysEqual(state.contextKey, request.contextKey)
  );
}

export function applyPronunciationContextAnalysisSuccess(
  state: PronunciationContextSessionState,
  request: PronunciationContextAnalysisRequest,
  response: PronunciationContextAnalysisResponse,
): { state: PronunciationContextSessionState; accepted: boolean } {
  if (!isCurrentPronunciationContextRequest(state, request)) {
    return { state, accepted: false };
  }
  return {
    state: {
      ...state,
      status: "resolved",
      analysis: response.analysis,
      error: null,
    },
    accepted: true,
  };
}

export function applyPronunciationContextAnalysisFailure(
  state: PronunciationContextSessionState,
  request: PronunciationContextAnalysisRequest,
  message: string,
): { state: PronunciationContextSessionState; accepted: boolean } {
  if (!isCurrentPronunciationContextRequest(state, request)) {
    return { state, accepted: false };
  }
  return {
    state: {
      ...state,
      status: "error",
      analysis: null,
      error: message,
    },
    accepted: true,
  };
}

/**
 * The analysis to present for the active context. During loading/error the
 * previous contextual analysis is never returned, so it cannot be mistaken
 * for a result of the newly selected context.
 */
export function getDisplayedPronunciationAnalysis(
  state: PronunciationContextSessionState,
  baseAnalysis: PronunciationAnalysis | null | undefined,
): PronunciationAnalysis | null {
  if (hasPronunciationReferenceContext(state.context)) {
    return state.status === "resolved" ? state.analysis : null;
  }
  return baseAnalysis ?? null;
}

export function isPronunciationContextLoading(state: PronunciationContextSessionState): boolean {
  return hasPronunciationReferenceContext(state.context) && state.status === "loading";
}

export function isPronunciationContextError(state: PronunciationContextSessionState): boolean {
  return hasPronunciationReferenceContext(state.context) && state.status === "error";
}
