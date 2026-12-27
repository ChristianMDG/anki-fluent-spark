import {
  PRONUNCIATION_ANALYSIS_SYSTEM,
  buildPronunciationAnalysisUserMessage,
  normalizePronunciationKey,
  parsePronunciationAnalysis,
  type PronunciationAnalysis,
  type PronunciationCoachContext,
} from "./pronunciation-analysis";
import {
  getCachedPronunciationAnalysis,
  persistPronunciationAnalysis,
  type PronunciationCacheStore,
} from "./pronunciation-cache";
import {
  buildPronunciationReferenceLookupRequest,
  hasPronunciationReferenceContext,
  normalizePronunciationReferenceContext,
  type PronunciationReferenceClientResult,
  type PronunciationReferenceLookupRequest,
} from "./pronunciation-reference-view";

/**
 * PronunciationCoachService orchestration.
 *
 * The documentary reference lookup is injected and always goes through the
 * existing PronunciationReferenceService adapter (or its server helper). A
 * reference failure never prevents a clearly labeled AI pedagogical
 * suggestion; Gemini errors still fail safely and never produce analysis.
 */
export interface PronunciationCoachDependencies {
  requestAi(system: string, userMessage: string): Promise<string>;
  lookupReference(
    request: PronunciationReferenceLookupRequest,
  ): Promise<PronunciationReferenceClientResult>;
}

export interface PronunciationCoachAnalysisInput {
  word: string;
  context?: PronunciationCoachContext;
}

export interface PronunciationCoachAnalysisOutcome {
  analysis: PronunciationAnalysis;
  reference: PronunciationReferenceClientResult | null;
}

async function lookupReferenceSafely(
  request: PronunciationReferenceLookupRequest,
  deps: PronunciationCoachDependencies,
): Promise<PronunciationReferenceClientResult | null> {
  try {
    return await deps.lookupReference(request);
  } catch (error) {
    // The reference lookup is optional context; never let it block coaching.
    // Log only a safe error name, not provider bodies or internal details.
    console.warn(
      "[pronunciation-coach] reference context unavailable",
      error instanceof Error ? error.name : "unknown",
    );
    return null;
  }
}

export async function runPronunciationCoachAnalysis(
  input: PronunciationCoachAnalysisInput,
  deps: PronunciationCoachDependencies,
): Promise<PronunciationCoachAnalysisOutcome> {
  const word = input.word.trim();
  const context = normalizePronunciationReferenceContext(input.context);
  const referenceRequest = buildPronunciationReferenceLookupRequest(word, context);
  const reference = await lookupReferenceSafely(referenceRequest, deps);

  const userMessage = buildPronunciationAnalysisUserMessage(word, reference, context);
  const raw = await deps.requestAi(PRONUNCIATION_ANALYSIS_SYSTEM, userMessage);
  const analysis = parsePronunciationAnalysis(raw, word);
  return { analysis, reference };
}

export interface PronunciationAnalysisRequestDependencies extends PronunciationCoachDependencies {
  store: PronunciationCacheStore;
  userId: string;
}

/**
 * One request flow shared by the server function and deterministic tests:
 * word-only cache reads/writes are allowed only without explicit context, and
 * the reference result is returned together with the analysis so the client
 * can reuse it in the documentary panel instead of issuing a second lookup.
 */
export async function runPronunciationAnalysisRequest(
  input: PronunciationCoachAnalysisInput,
  deps: PronunciationAnalysisRequestDependencies,
): Promise<PronunciationCoachAnalysisOutcome> {
  const word = input.word.trim();
  const context = normalizePronunciationReferenceContext(input.context);
  const hasExplicitContext = hasPronunciationReferenceContext(context);
  const cacheKey = normalizePronunciationKey(word);

  let cachedRowId: string | null = null;
  if (!hasExplicitContext) {
    const cached = await getCachedPronunciationAnalysis(deps.store, deps.userId, cacheKey, word);
    if (cached.analysis) {
      const reference = await lookupReferenceSafely(
        buildPronunciationReferenceLookupRequest(word, context),
        deps,
      );
      return { analysis: cached.analysis, reference };
    }
    cachedRowId = cached.rowId;
    if (cached.error) {
      console.warn("[pronunciation-cache] read failed", cached.error.code ?? "unknown");
    }
  }

  const outcome = await runPronunciationCoachAnalysis({ word, context }, deps);

  if (!hasExplicitContext) {
    const persistError = await persistPronunciationAnalysis(
      deps.store,
      deps.userId,
      cacheKey,
      outcome.analysis,
      cachedRowId,
    );
    if (persistError) {
      console.warn("[pronunciation-cache] save failed", persistError.code ?? "unknown");
    }
  }

  return outcome;
}
