import {
  normalizeReferenceWord,
  parsePronunciationReference,
  resolvePronunciationReference,
  type AccentMappingRule,
  type PronunciationReferenceEntry,
  type PronunciationReferenceLookupContext,
  type PronunciationReferenceResolution,
} from "./pronunciation-reference";
import {
  ARPABET_TO_IPA_NORMALIZATION_VERSION,
  CMUDICT_SOURCE_REVISION,
  CmudictPronunciationProviderError,
  createCmudictPronunciationProvider,
  loadCmudictDictionaryFromLocalAsset,
  type CmudictDictionary,
} from "./cmudict-pronunciation-provider";
import {
  CMUDICT_REFERENCE_CACHE_POLICY,
  PronunciationReferenceCache,
  WIKTIONARY_REFERENCE_CACHE_POLICY,
  createCachedPronunciationReferenceProvider,
} from "./pronunciation-reference-cache";
import {
  DEFAULT_WIKTIONARY_ACCENT_RULES,
  WIKTIONARY_IPA_NORMALIZATION_VERSION,
  WiktionaryPronunciationProviderError,
  createWiktionaryPronunciationProvider,
  type WiktionaryPronunciationProvider,
  type WiktionaryPronunciationProviderOptions,
} from "./wiktionary-pronunciation-provider";

/**
 * Central pronunciation reference service.
 *
 * Orchestration is explicit and fixed:
 * - Wiktionary is the primary provider (IPA, audio, candidate references,
 *   optional classification only through explicit accent rules).
 * - CMUdict is the local US complement (raw ARPAbet preserved, IPA calculated
 *   as `derived_reference` by the CMUdict adapter).
 *
 * The service never creates transcriptions, classifies accents, promotes a
 * validation state, merges variants across providers or picks a preferred
 * variant. Contract entries returned by providers are validated and preserved
 * as-is, in provider order and then source order.
 *
 * Runtime notes:
 * - This module is safe to import in server and browser bundles: it uses no
 *   Node-only API.
 * - The CMUdict index is initialized lazily, once per configured loader (or
 *   once for the default process-level loader), and reused in memory.
 * - Provider results can be cached in an injected or per-service in-memory
 *   TTL/LRU cache (see `pronunciation-reference-cache.ts`). That cache is
 *   ephemeral and isolate-local, never persistent or shared across Cloudflare
 *   Workers isolates. Pass `cache: false` to disable it.
 * - In a browser runtime the default CMUdict loader is intentionally disabled
 *   so a full 3.6 MB dictionary is never downloaded just by asking for a word.
 *   Server integration must supply a local/server-side loader (or provider)
 *   through `loadCmudictDictionary`; without one, CMUdict safely reports
 *   `provider_unavailable` while Wiktionary results remain usable.
 */

export const PRONUNCIATION_REFERENCE_SERVICE_STATUSES = [
  "resolved",
  "ambiguous",
  "not_found",
  "unavailable",
  "invalid_word",
] as const;

export type PronunciationReferenceServiceStatus =
  (typeof PRONUNCIATION_REFERENCE_SERVICE_STATUSES)[number];

export const PRONUNCIATION_REFERENCE_PROVIDER_IDS = ["wiktionary", "cmudict"] as const;

export type PronunciationReferenceProviderId =
  (typeof PRONUNCIATION_REFERENCE_PROVIDER_IDS)[number];

export const PRONUNCIATION_PROVIDER_ROLES = ["primary", "complement"] as const;

export type PronunciationProviderRole = (typeof PRONUNCIATION_PROVIDER_ROLES)[number];

export const PRONUNCIATION_PROVIDER_OUTCOME_STATUSES = [
  "results",
  "partial",
  "empty",
  "error",
] as const;

export type PronunciationProviderOutcomeStatus =
  (typeof PRONUNCIATION_PROVIDER_OUTCOME_STATUSES)[number];

export const PRONUNCIATION_PROVIDER_FAILURE_CODES = [
  "provider_unavailable",
  "invalid_source_data",
  "unexpected_error",
] as const;

export type PronunciationProviderFailureCode =
  (typeof PRONUNCIATION_PROVIDER_FAILURE_CODES)[number];

const PROVIDER_LABELS: Readonly<Record<PronunciationReferenceProviderId, string>> = {
  wiktionary: "Wiktionary",
  cmudict: "CMUdict",
};

function safeFailureMessage(
  code: PronunciationProviderFailureCode,
  provider: PronunciationReferenceProviderId,
): string {
  const label = PROVIDER_LABELS[provider];
  switch (code) {
    case "provider_unavailable":
      return `${label} pronunciation lookup is temporarily unavailable.`;
    case "invalid_source_data":
      return `${label} returned pronunciation data that could not be used safely.`;
    case "unexpected_error":
      return `${label} pronunciation lookup failed unexpectedly.`;
  }
}

export interface PronunciationProviderFailure {
  code: PronunciationProviderFailureCode;
  /** Safe user-facing message; raw provider bodies and exceptions are never kept. */
  message: string;
}

export interface PronunciationProviderOutcome {
  provider: PronunciationReferenceProviderId;
  role: PronunciationProviderRole;
  status: PronunciationProviderOutcomeStatus;
  /** Number of contract-valid entries retained from this provider. */
  entryCount: number;
  /** Number of entries returned by the provider but rejected by contract validation. */
  rejectedEntryCount: number;
  /** Present only when no usable result came from this provider. */
  error: PronunciationProviderFailure | null;
  /** Safe provider-specific issue messages (for example partial validation). */
  issues: readonly string[];
}

export interface PronunciationReferenceServiceResultBase {
  /** Normalized requested word, or trimmed input when it is invalid. */
  word: string;
  /** Every retained contract entry, in Wiktionary-then-CMUdict provider order. */
  entries: readonly PronunciationReferenceEntry[];
  /** Stable per-provider status used to inspect partial failures. */
  providers: readonly PronunciationProviderOutcome[];
  /** Safe, deduplicated issues from all providers. */
  issues: readonly string[];
}

export type PronunciationReferenceServiceResult =
  | (PronunciationReferenceServiceResultBase & {
      status: "resolved";
      resolution: Extract<PronunciationReferenceResolution, { status: "resolved" }>;
    })
  | (PronunciationReferenceServiceResultBase & {
      status: "ambiguous";
      resolution: Extract<PronunciationReferenceResolution, { status: "ambiguous" }>;
    })
  | (PronunciationReferenceServiceResultBase & {
      status: "not_found";
      resolution: Extract<PronunciationReferenceResolution, { status: "not_found" }>;
    })
  | (PronunciationReferenceServiceResultBase & {
      status: "unavailable";
      resolution: null;
    })
  | (PronunciationReferenceServiceResultBase & {
      status: "invalid_word";
      resolution: null;
    });

export type PronunciationReferenceServiceContext = Omit<
  PronunciationReferenceLookupContext,
  "word"
>;

export interface PronunciationReferenceProvider {
  lookup(word: string): Promise<readonly PronunciationReferenceEntry[]>;
}

export type CmudictDictionaryLoader = () => Promise<CmudictDictionary>;

export interface PronunciationReferenceServiceOptions {
  /**
   * Primary Wiktionary provider instance. Omit to create the default adapter;
   * pass `false` to disable Wiktionary explicitly.
   */
  wiktionary?: PronunciationReferenceProvider | false;
  /**
   * Local CMUdict complement provider instance. Omit to initialize the default
   * adapter once from `loadCmudictDictionary`; pass `false` to disable it.
   */
  cmudict?: PronunciationReferenceProvider | false;
  /**
   * Local, server-side CMUdict index loader. It is called at most once for the
   * lifetime of the service (and retried after a failure). When omitted, the
   * default loader reads the local static asset once per process in non-browser
   * runtimes and fails safely in browsers.
   */
  loadCmudictDictionary?: CmudictDictionaryLoader;
  /** Options for the default Wiktionary adapter, including explicit accent rules. */
  wiktionaryOptions?: WiktionaryPronunciationProviderOptions;
  /** Shared injectable clock for default providers and the default cache. */
  now?: () => Date;
  /**
   * Bounded in-memory cache for provider results. Omit to create one isolated
   * cache for this service, inject a shared cache to reuse entries across
   * services in the same runtime isolate, or pass `false` to disable caching.
   * The cache is ephemeral; it is never persistent or shared across isolates.
   */
  cache?: PronunciationReferenceCache | false;
  /**
   * Cache generation for Wiktionary entries. Defaults to the default adapter's
   * normalization version plus a fingerprint of its explicit accent rules.
   * Change it to invalidate entries after a custom provider/rule change.
   */
  wiktionaryCacheVersion?: string;
  /**
   * Cache generation for CMUdict entries. Defaults to the default adapter's
   * dictionary snapshot revision and ARPAbet-to-IPA conversion version.
   */
  cmudictCacheVersion?: string;
}

export interface PronunciationReferenceService {
  lookup(
    word: string,
    context?: PronunciationReferenceServiceContext,
  ): Promise<PronunciationReferenceServiceResult>;
}

type ProviderErrorClassification =
  { kind: "empty" } | { kind: "error"; failure: PronunciationProviderFailure };

function failure(
  code: PronunciationProviderFailureCode,
  provider: PronunciationReferenceProviderId,
): PronunciationProviderFailure {
  return { code, message: safeFailureMessage(code, provider) };
}

function classifyWiktionaryError(error: unknown): ProviderErrorClassification {
  if (!(error instanceof WiktionaryPronunciationProviderError)) {
    return { kind: "error", failure: failure("unexpected_error", "wiktionary") };
  }
  switch (error.code) {
    case "page_not_found":
    case "no_pronunciation":
      return { kind: "empty" };
    case "http_error":
    case "timeout":
    case "network_error":
      return { kind: "error", failure: failure("provider_unavailable", "wiktionary") };
    case "invalid_api_response":
    case "unknown_structure":
    case "ambiguous_phonetic_data":
    case "invalid_word":
      return { kind: "error", failure: failure("invalid_source_data", "wiktionary") };
  }
}

function classifyCmudictError(error: unknown): ProviderErrorClassification {
  if (!(error instanceof CmudictPronunciationProviderError)) {
    return { kind: "error", failure: failure("unexpected_error", "cmudict") };
  }
  switch (error.code) {
    case "dictionary_unavailable":
      return { kind: "error", failure: failure("provider_unavailable", "cmudict") };
    case "invalid_dictionary":
    case "invalid_clock":
    case "invalid_word":
      return { kind: "error", failure: failure("invalid_source_data", "cmudict") };
  }
}

function classifyThrownError(
  provider: PronunciationReferenceProviderId,
  error: unknown,
): ProviderErrorClassification {
  return provider === "wiktionary" ? classifyWiktionaryError(error) : classifyCmudictError(error);
}

function emptyOutcome(
  provider: PronunciationReferenceProviderId,
  role: PronunciationProviderRole,
): PronunciationProviderOutcome {
  return {
    provider,
    role,
    status: "empty",
    entryCount: 0,
    rejectedEntryCount: 0,
    error: null,
    issues: [],
  };
}

interface ProviderExecution {
  outcome: PronunciationProviderOutcome;
  entries: readonly PronunciationReferenceEntry[];
  issues: readonly string[];
  /** Empty/results/partial all mean the provider was reachable and usable. */
  succeeded: boolean;
}

function failedExecution(
  provider: PronunciationReferenceProviderId,
  role: PronunciationProviderRole,
  providerFailure: PronunciationProviderFailure,
): ProviderExecution {
  return {
    outcome: {
      provider,
      role,
      status: "error",
      entryCount: 0,
      rejectedEntryCount: 0,
      error: providerFailure,
      issues: [providerFailure.message],
    },
    entries: [],
    issues: [providerFailure.message],
    succeeded: false,
  };
}

function validateProviderEntries(
  provider: PronunciationReferenceProviderId,
  role: PronunciationProviderRole,
  rawEntries: readonly unknown[],
): ProviderExecution {
  if (rawEntries.length === 0) {
    return {
      outcome: emptyOutcome(provider, role),
      entries: [],
      issues: [],
      succeeded: true,
    };
  }

  const entries: PronunciationReferenceEntry[] = [];
  let rejectedEntryCount = 0;

  for (const candidate of rawEntries) {
    try {
      entries.push(parsePronunciationReference(candidate));
    } catch {
      rejectedEntryCount += 1;
    }
  }

  if (entries.length === 0) {
    return {
      ...failedExecution(provider, role, failure("invalid_source_data", provider)),
      outcome: {
        provider,
        role,
        status: "error",
        entryCount: 0,
        rejectedEntryCount,
        error: failure("invalid_source_data", provider),
        issues: [safeFailureMessage("invalid_source_data", provider)],
      },
    };
  }

  const issues =
    rejectedEntryCount > 0
      ? [
          `Some ${PROVIDER_LABELS[provider]} pronunciation entries could not be validated and were omitted.`,
        ]
      : [];

  return {
    outcome: {
      provider,
      role,
      status: rejectedEntryCount > 0 ? "partial" : "results",
      entryCount: entries.length,
      rejectedEntryCount,
      error: null,
      issues,
    },
    entries,
    issues,
    succeeded: true,
  };
}

async function executeProviderLookup(
  providerId: PronunciationReferenceProviderId,
  role: PronunciationProviderRole,
  provider: PronunciationReferenceProvider,
  word: string,
): Promise<ProviderExecution> {
  let rawEntries: unknown;
  try {
    rawEntries = await provider.lookup(word);
  } catch (error) {
    const classification = classifyThrownError(providerId, error);
    if (classification.kind === "empty") {
      return {
        outcome: emptyOutcome(providerId, role),
        entries: [],
        issues: [],
        succeeded: true,
      };
    }
    return failedExecution(providerId, role, classification.failure);
  }

  if (!Array.isArray(rawEntries)) {
    return failedExecution(providerId, role, failure("invalid_source_data", providerId));
  }

  return validateProviderEntries(providerId, role, rawEntries);
}

function collectUniqueIssues(issues: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const issue of issues) {
    const trimmed = issue.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

function isBrowserRuntime(): boolean {
  return typeof window !== "undefined";
}

let sharedDefaultCmudictDictionaryPromise: Promise<CmudictDictionary> | undefined;

function loadSharedDefaultCmudictDictionary(): Promise<CmudictDictionary> {
  if (isBrowserRuntime()) {
    return Promise.reject(new CmudictPronunciationProviderError("dictionary_unavailable"));
  }
  if (!sharedDefaultCmudictDictionaryPromise) {
    const promise = loadCmudictDictionaryFromLocalAsset();
    sharedDefaultCmudictDictionaryPromise = promise;
    promise.catch(() => {
      if (sharedDefaultCmudictDictionaryPromise === promise) {
        sharedDefaultCmudictDictionaryPromise = undefined;
      }
    });
  }
  return sharedDefaultCmudictDictionaryPromise;
}

function createDefaultWiktionaryProvider(
  options: PronunciationReferenceServiceOptions,
): WiktionaryPronunciationProvider {
  const wiktionaryOptions: WiktionaryPronunciationProviderOptions = {
    ...options.wiktionaryOptions,
    now: options.wiktionaryOptions?.now ?? options.now,
  };
  return createWiktionaryPronunciationProvider(wiktionaryOptions);
}

function resolveWiktionaryCacheVersion(
  options: PronunciationReferenceServiceOptions,
): string {
  if (options.wiktionaryCacheVersion !== undefined) {
    return options.wiktionaryCacheVersion;
  }
  if (options.wiktionary) return "wiktionary-provider@1";
  const rules: readonly AccentMappingRule[] =
    options.wiktionaryOptions?.accentRules ?? DEFAULT_WIKTIONARY_ACCENT_RULES;
  const ruleFingerprint = JSON.stringify(
    rules.map((rule) => [rule.id, rule.sourceLabel, rule.accent]),
  );
  return `wiktionary-adapter@10.2|${WIKTIONARY_IPA_NORMALIZATION_VERSION}|${ruleFingerprint}`;
}

function resolveCmudictCacheVersion(options: PronunciationReferenceServiceOptions): string {
  if (options.cmudictCacheVersion !== undefined) return options.cmudictCacheVersion;
  if (options.cmudict) return "cmudict-provider@1";
  return `cmudict-adapter@10.3|${CMUDICT_SOURCE_REVISION}|${ARPABET_TO_IPA_NORMALIZATION_VERSION}`;
}

function isWiktionaryNegativeError(error: unknown): boolean {
  return (
    error instanceof WiktionaryPronunciationProviderError &&
    (error.code === "page_not_found" || error.code === "no_pronunciation")
  );
}

export function createPronunciationReferenceService(
  options: PronunciationReferenceServiceOptions = {},
): PronunciationReferenceService {
  const cache =
    options.cache === false
      ? null
      : (options.cache ?? new PronunciationReferenceCache({ now: options.now }));

  const rawWiktionaryProvider: PronunciationReferenceProvider | null =
    options.wiktionary === false
      ? null
      : (options.wiktionary ?? createDefaultWiktionaryProvider(options));
  const wiktionaryProvider: PronunciationReferenceProvider | null =
    rawWiktionaryProvider && cache
      ? createCachedPronunciationReferenceProvider({
          provider: rawWiktionaryProvider,
          cache,
          providerId: "wiktionary",
          providerVersion: resolveWiktionaryCacheVersion(options),
          ttlMs: WIKTIONARY_REFERENCE_CACHE_POLICY.ttlMs,
          negativeTtlMs: WIKTIONARY_REFERENCE_CACHE_POLICY.negativeTtlMs,
          classifyError: (error) =>
            isWiktionaryNegativeError(error) ? "negative" : "transient",
        })
      : rawWiktionaryProvider;

  const cmudictEnabled = options.cmudict !== false;
  const explicitCmudictProvider: PronunciationReferenceProvider | null = options.cmudict
    ? options.cmudict
    : null;

  let cmudictProviderPromise: Promise<PronunciationReferenceProvider> | undefined;

  const resolveCmudictProvider = (): Promise<PronunciationReferenceProvider> => {
    if (explicitCmudictProvider) {
      return Promise.resolve(explicitCmudictProvider);
    }
    if (!cmudictProviderPromise) {
      const dictionaryLoader = options.loadCmudictDictionary ?? loadSharedDefaultCmudictDictionary;
      const promise = dictionaryLoader().then((dictionary) =>
        createCmudictPronunciationProvider({
          dictionary,
          now: options.now,
        }),
      );
      cmudictProviderPromise = promise;
      promise.catch(() => {
        if (cmudictProviderPromise === promise) {
          cmudictProviderPromise = undefined;
        }
      });
    }
    return cmudictProviderPromise;
  };

  const rawCmudictProvider: PronunciationReferenceProvider | null = !cmudictEnabled
    ? null
    : (explicitCmudictProvider ?? {
        async lookup(word: string): Promise<readonly PronunciationReferenceEntry[]> {
          const provider = await resolveCmudictProvider();
          return provider.lookup(word);
        },
      });
  const cmudictProvider: PronunciationReferenceProvider | null =
    rawCmudictProvider && cache
      ? createCachedPronunciationReferenceProvider({
          provider: rawCmudictProvider,
          cache,
          providerId: "cmudict",
          providerVersion: resolveCmudictCacheVersion(options),
          ttlMs: CMUDICT_REFERENCE_CACHE_POLICY.ttlMs,
          negativeTtlMs: CMUDICT_REFERENCE_CACHE_POLICY.negativeTtlMs,
        })
      : rawCmudictProvider;

  return {
    async lookup(
      word: string,
      context: PronunciationReferenceServiceContext = {},
    ): Promise<PronunciationReferenceServiceResult> {
      const normalizedWord = typeof word === "string" ? normalizeReferenceWord(word) : "";
      if (!normalizedWord) {
        const invalidWord = typeof word === "string" ? word.trim() : "";
        const issue = "Enter a word to look up.";
        return {
          status: "invalid_word",
          word: invalidWord,
          entries: [],
          providers: [],
          issues: [issue],
          resolution: null,
        };
      }

      const tasks: Array<Promise<ProviderExecution>> = [];
      if (wiktionaryProvider) {
        tasks.push(
          executeProviderLookup("wiktionary", "primary", wiktionaryProvider, normalizedWord),
        );
      }
      if (cmudictProvider) {
        tasks.push(
          executeProviderLookup("cmudict", "complement", cmudictProvider, normalizedWord),
        );
      }

      if (tasks.length === 0) {
        const issue = "No pronunciation providers are configured.";
        return {
          status: "unavailable",
          word: normalizedWord,
          entries: [],
          providers: [],
          issues: [issue],
          resolution: null,
        };
      }

      const executions = await Promise.all(tasks);
      const providers = executions.map((execution) => execution.outcome);
      const entries = executions.flatMap((execution) => execution.entries);
      const issues = collectUniqueIssues(executions.flatMap((execution) => execution.issues));

      if (!executions.some((execution) => execution.succeeded)) {
        return {
          status: "unavailable",
          word: normalizedWord,
          entries: [],
          providers,
          issues,
          resolution: null,
        };
      }

      const resolutionContext: PronunciationReferenceLookupContext = {
        word: normalizedWord,
      };
      if (context.accent) resolutionContext.accent = context.accent;
      if (context.grammaticalVariant) {
        resolutionContext.grammaticalVariant = context.grammaticalVariant;
      }
      if (context.sense) resolutionContext.sense = context.sense;

      const resolution = resolvePronunciationReference(entries, resolutionContext);

      if (resolution.status === "resolved") {
        return {
          status: "resolved",
          word: normalizedWord,
          entries,
          providers,
          issues,
          resolution,
        };
      }
      if (resolution.status === "ambiguous") {
        return {
          status: "ambiguous",
          word: normalizedWord,
          entries,
          providers,
          issues,
          resolution,
        };
      }
      return {
        status: "not_found",
        word: normalizedWord,
        entries,
        providers,
        issues,
        resolution,
      };
    },
  };
}
