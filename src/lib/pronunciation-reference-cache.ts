import {
  normalizeReferenceWord,
  parsePronunciationReference,
  type PronunciationReferenceEntry,
} from "./pronunciation-reference";

/**
 * Provider-agnostic cache for external pronunciation reference lookups.
 *
 * Runtime guarantee:
 * - This implementation is intentionally in-memory only. It is scoped to the
 *   lifetime of one JavaScript isolate/process. It is NOT persistent and NOT
 *   shared across Cloudflare Workers isolates or server instances.
 * - The current Nitro Cloudflare build has no KV, D1, R2 or other shared cache
 *   binding, and the Gemini cache in `custom_pronunciation_items` is a separate
 *   system that must not be reused for external references.
 * - Every cache entry is therefore ephemeral and bounded by both TTL and LRU
 *   capacity. A cold isolate simply misses and refetches from the provider.
 *
 * The cache stores complete contract entries as returned by a provider. It
 * never rewrites provenance, licenses, attribution, transcription values or
 * validation states, and it never promotes a candidate/derived reference.
 *
 * Accents and grammatical variants are cached separately as complete entry
 * attributes inside the provider payload: the cache never flattens entries to
 * one pronunciation per word and never caches a context-filtered result. A
 * lookup for one accent or variant therefore cannot hide or replace another;
 * context filtering happens after cache retrieval in the central service.
 */

export const PRONUNCIATION_REFERENCE_CACHE_DEFAULT_MAX_ENTRIES = 1000;

/**
 * Wiktionary pronunciation data changes rarely, while its API is remote and
 * comparatively expensive. Positive entries are reused for 24 hours. Negative
 * outcomes are kept for only 15 minutes so a newly added or corrected entry
 * is picked up quickly without hammering the API for obvious misses.
 */
export const WIKTIONARY_REFERENCE_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
export const WIKTIONARY_REFERENCE_CACHE_NEGATIVE_TTL_MS = 15 * 60 * 1000;

/**
 * CMUdict is a bundled, versioned local snapshot and conversion is
 * deterministic. Positive entries can be reused for 7 days; the cache version
 * includes the dictionary snapshot and conversion version so a deployment
 * change invalidates old keys immediately. Missing words are cheap local
 * misses, but a short 5-minute negative TTL still bounds repeated misses while
 * allowing the next snapshot/reload to refresh them.
 */
export const CMUDICT_REFERENCE_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const CMUDICT_REFERENCE_CACHE_NEGATIVE_TTL_MS = 5 * 60 * 1000;

export interface PronunciationReferenceCachePolicy {
  /** Time-to-live for positive entries. */
  ttlMs: number;
  /** Time-to-live for explicit negative results. Zero disables negative caching. */
  negativeTtlMs: number;
}

export const WIKTIONARY_REFERENCE_CACHE_POLICY: PronunciationReferenceCachePolicy = {
  ttlMs: WIKTIONARY_REFERENCE_CACHE_TTL_MS,
  negativeTtlMs: WIKTIONARY_REFERENCE_CACHE_NEGATIVE_TTL_MS,
};

export const CMUDICT_REFERENCE_CACHE_POLICY: PronunciationReferenceCachePolicy = {
  ttlMs: CMUDICT_REFERENCE_CACHE_TTL_MS,
  negativeTtlMs: CMUDICT_REFERENCE_CACHE_NEGATIVE_TTL_MS,
};

export interface PronunciationReferenceCacheKey {
  provider: string;
  providerVersion: string;
  word: string;
}

/**
 * Build a collision-safe cache key. The word is normalized with the same
 * canonical function as reference lookups (NFKC, collapsed whitespace,
 * lowercase), while provider and version remain isolated dimensions.
 */
export function buildPronunciationReferenceCacheKey(
  input: PronunciationReferenceCacheKey,
): string {
  return JSON.stringify([
    input.provider.trim(),
    input.providerVersion.trim(),
    normalizeReferenceWord(input.word),
  ]);
}

export type PronunciationReferenceCachedValue =
  | {
      kind: "entries";
      entries: readonly PronunciationReferenceEntry[];
    }
  | {
      kind: "negative";
      reason: "not_found";
    };

export interface PronunciationReferenceCacheOptions {
  now?: () => Date;
  /** Maximum number of stored keys; oldest-least-recently-used keys are evicted. */
  maxEntries?: number;
}

interface StoredCacheEntry {
  value: PronunciationReferenceCachedValue;
  expiresAtMs: number;
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const nested of Object.values(value as Record<string, unknown>)) {
      deepFreeze(nested);
    }
  }
  return value;
}

/**
 * Small bounded TTL/LRU cache with an injectable clock. It has no global
 * singleton and no network/storage dependency.
 */
export class PronunciationReferenceCache {
  private readonly store = new Map<string, StoredCacheEntry>();
  private readonly inFlight = new Map<string, Promise<unknown>>();
  private readonly now: () => Date;
  private readonly maxEntries: number;

  constructor(options: PronunciationReferenceCacheOptions = {}) {
    this.now = options.now ?? (() => new Date());
    const maxEntries =
      options.maxEntries ?? PRONUNCIATION_REFERENCE_CACHE_DEFAULT_MAX_ENTRIES;
    if (!Number.isSafeInteger(maxEntries) || maxEntries < 1) {
      throw new RangeError("Pronunciation reference cache maxEntries must be a positive integer.");
    }
    this.maxEntries = maxEntries;
  }

  private currentTimeMs(): number {
    const value = this.now();
    if (!(value instanceof Date) || Number.isNaN(value.getTime())) {
      throw new RangeError("Pronunciation reference cache clock returned an invalid date.");
    }
    return value.getTime();
  }

  /** Returns the live value and refreshes its LRU position, or null on miss/expiry. */
  get(key: string): PronunciationReferenceCachedValue | null {
    const stored = this.store.get(key);
    if (!stored) return null;
    const nowMs = this.currentTimeMs();
    if (stored.expiresAtMs <= nowMs) {
      this.store.delete(key);
      return null;
    }
    // Refresh recency order.
    this.store.delete(key);
    this.store.set(key, stored);
    return stored.value;
  }

  /**
   * Store a value if `ttlMs > 0`; otherwise remove any existing key. Returns
   * true only when the value was retained.
   */
  set(key: string, value: PronunciationReferenceCachedValue, ttlMs: number): boolean {
    const nowMs = this.currentTimeMs();
    this.store.delete(key);
    if (!Number.isFinite(ttlMs) || ttlMs <= 0) return false;

    this.store.set(key, {
      value,
      expiresAtMs: nowMs + ttlMs,
    });
    this.pruneExpiredAt(nowMs);
    while (this.store.size > this.maxEntries) {
      const oldest = this.store.keys().next();
      if (oldest.done) break;
      this.store.delete(oldest.value);
    }
    return true;
  }

  delete(key: string): boolean {
    return this.store.delete(key);
  }

  clear(): void {
    this.store.clear();
  }

  /**
   * Share one in-flight promise for an identical key across every wrapper
   * using this cache instance. A rejected promise is removed immediately so
   * transient failures are retried rather than retained.
   */
  runDeduplicated<T>(key: string, loader: () => Promise<T>): Promise<T> {
    const existing = this.inFlight.get(key);
    if (existing) {
      return existing as Promise<T>;
    }
    let promise: Promise<T>;
    promise = (async () => await loader())().finally(() => {
      if (this.inFlight.get(key) === promise) {
        this.inFlight.delete(key);
      }
    });
    this.inFlight.set(key, promise);
    return promise;
  }

  /** Removes expired entries and returns how many were purged. */
  pruneExpired(): number {
    return this.pruneExpiredAt(this.currentTimeMs());
  }

  private pruneExpiredAt(nowMs: number): number {
    let removed = 0;
    for (const [key, stored] of this.store) {
      if (stored.expiresAtMs <= nowMs) {
        this.store.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  get size(): number {
    return this.store.size;
  }
}

export function createPronunciationReferenceCache(
  options: PronunciationReferenceCacheOptions = {},
): PronunciationReferenceCache {
  return new PronunciationReferenceCache(options);
}

export interface PronunciationReferenceCacheableProvider {
  lookup(word: string): Promise<readonly PronunciationReferenceEntry[]>;
}

export type PronunciationReferenceCacheErrorKind = "negative" | "transient";

export interface CachedPronunciationReferenceProviderOptions {
  provider: PronunciationReferenceCacheableProvider;
  cache: PronunciationReferenceCache;
  /** Stable provider id, e.g. `wiktionary` or `cmudict`. */
  providerId: string;
  /** Provider/adapter/snapshot version; changing it creates fresh cache keys. */
  providerVersion: string;
  /** TTL for positive entries returned by the provider. */
  ttlMs: number;
  /** TTL for explicit empty/not-found outcomes; defaults to zero (disabled). */
  negativeTtlMs?: number;
  /**
   * Classify a thrown provider error. `negative` errors represent a definitive
   * "no entry" answer and may be cached with `negativeTtlMs`; all other errors
   * default to `transient` and are never cached.
   */
  classifyError?: (error: unknown) => PronunciationReferenceCacheErrorKind;
}

export interface CachedPronunciationReferenceProvider
  extends PronunciationReferenceCacheableProvider {
  /** Remove one normalized-word entry for this provider/version. */
  invalidate(word: string): boolean;
}

/**
 * Wrap one provider with TTL caching and in-flight request deduplication.
 *
 * - Words are normalized before the key is built; the underlying provider
 *   receives the normalized word too.
 * - Empty arrays and explicitly classified negative errors are cached with the
 *   shorter negative TTL (when enabled) and exposed as an empty result.
 * - Transient errors and invalid provider payloads are never cached.
 * - Concurrent lookups with the same provider/version/normalized word share
 *   one underlying promise.
 */
export function createCachedPronunciationReferenceProvider(
  options: CachedPronunciationReferenceProviderOptions,
): CachedPronunciationReferenceProvider {
  const providerId = options.providerId.trim();
  const providerVersion = options.providerVersion.trim();
  if (!providerId) {
    throw new RangeError("Cached pronunciation provider requires a non-empty providerId.");
  }
  if (!providerVersion) {
    throw new RangeError("Cached pronunciation provider requires a non-empty providerVersion.");
  }

  const negativeTtlMs = options.negativeTtlMs ?? 0;
  const classifyError =
    options.classifyError ??
    (() => {
      return "transient" as const;
    });

  const keyFor = (normalizedWord: string) =>
    buildPronunciationReferenceCacheKey({
      provider: providerId,
      providerVersion,
      word: normalizedWord,
    });

  return {
    async lookup(word: string): Promise<readonly PronunciationReferenceEntry[]> {
      const normalizedWord = normalizeReferenceWord(word);
      if (!normalizedWord) {
        // Invalid words are not cached or deduplicated; the provider/service
        // keeps responsibility for rejecting them with its stable error.
        return options.provider.lookup(word);
      }

      const key = keyFor(normalizedWord);
      const cached = options.cache.get(key);
      if (cached) {
        return cached.kind === "entries" ? cached.entries : [];
      }

      return await options.cache.runDeduplicated(
        key,
        async (): Promise<readonly PronunciationReferenceEntry[]> => {
          let entries: readonly PronunciationReferenceEntry[];
          try {
            entries = await options.provider.lookup(normalizedWord);
          } catch (error) {
            if (classifyError(error) === "negative") {
              if (negativeTtlMs > 0) {
                options.cache.set(
                  key,
                  { kind: "negative", reason: "not_found" },
                  negativeTtlMs,
                );
              }
              return [];
            }
            throw error;
          }

          if (!Array.isArray(entries)) {
            // Preserve the malformed payload for the central service's own
            // validation/error normalization; never cache it.
            return entries;
          }
          if (entries.length === 0) {
            if (negativeTtlMs > 0) {
              options.cache.set(key, { kind: "negative", reason: "not_found" }, negativeTtlMs);
            }
            return entries;
          }

          let parsedEntries: PronunciationReferenceEntry[];
          try {
            // Validate a clone of every entry. If any entry is invalid, do not
            // cache the payload and return the original array so the central
            // service can keep valid entries and report a partial/invalid source.
            parsedEntries = entries.map((entry) => parsePronunciationReference(entry));
          } catch {
            return entries;
          }

          const storedEntries = deepFreeze([...parsedEntries]);
          options.cache.set(key, { kind: "entries", entries: storedEntries }, options.ttlMs);
          return storedEntries;
        },
      );
    },

    invalidate(word: string): boolean {
      const normalizedWord = normalizeReferenceWord(word);
      if (!normalizedWord) return false;
      return options.cache.delete(keyFor(normalizedWord));
    },
  };
}
