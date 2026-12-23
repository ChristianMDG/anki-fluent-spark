import { describe, it as test } from "node:test";
import { strict as assert } from "node:assert";
import {
  CMUDICT_REFERENCE_CACHE_POLICY,
  WIKTIONARY_REFERENCE_CACHE_POLICY,
  buildPronunciationReferenceCacheKey,
  createCachedPronunciationReferenceProvider,
  createPronunciationReferenceCache,
  type PronunciationReferenceCache,
} from "./pronunciation-reference-cache";
import {
  createPronunciationReferenceService,
  type PronunciationReferenceServiceResult,
} from "./pronunciation-reference-service";
import {
  absent,
  available,
  classifyAccent,
  parsePronunciationReference,
  type AccentMappingRule,
  type PronunciationReferenceEntry,
} from "./pronunciation-reference";
import {
  CMUDICT_SOURCE_ATTRIBUTION,
  CMUDICT_SOURCE_LICENSE,
  CMUDICT_SOURCE_URL,
} from "./cmudict-pronunciation-provider";
import {
  WIKTIONARY_TEXT_LICENSE,
  WIKTIONARY_WIKITEXT_ATTRIBUTION,
  WiktionaryPronunciationProviderError,
} from "./wiktionary-pronunciation-provider";

const FIXED_ISO = "2026-12-23T12:00:00.000Z";

interface TestClock {
  readonly now: () => Date;
  advance(ms: number): void;
}

function createClock(startIso: string = FIXED_ISO): TestClock {
  let nowMs = Date.parse(startIso);
  return {
    now: () => new Date(nowMs),
    advance(ms: number) {
      nowMs += ms;
    },
  };
}

interface EntryFixtureOptions {
  id: string;
  word: string;
  ipa?: string;
  provider?: "wiktionary" | "cmudict";
  state?: "candidate_reference" | "derived_reference" | "verified_reference";
  variant?: string;
  sense?: string;
  originalLabel?: string;
  accentRules?: readonly AccentMappingRule[];
  revision?: string | null;
  retrievedAt?: string;
}

function createEntryFixture(options: EntryFixtureOptions): PronunciationReferenceEntry {
  const provider = options.provider ?? "wiktionary";
  const sourceUrl =
    provider === "wiktionary"
      ? `https://en.wiktionary.org/wiki/${encodeURIComponent(options.word)}`
      : CMUDICT_SOURCE_URL;
  const retrievedAt = options.retrievedAt ?? FIXED_ISO;
  const revision =
    options.revision === null
      ? absent<string>("not_in_source")
      : available(options.revision ?? "100");
  const accent = options.originalLabel
    ? classifyAccent(available(options.originalLabel), options.accentRules ?? [])
    : {
        originalLabel: absent<string>("not_in_source"),
        classification: absent<never>("not_in_source"),
      };
  const state = options.state ?? "candidate_reference";
  const validation =
    state === "candidate_reference"
      ? {
          state,
          method: "unvalidated_import" as const,
          checkedAt: absent<string>("not_applicable"),
          transformation: absent<{ id: string; version: string }>("not_applicable"),
          issues: ["Imported automatically; no editorial review yet."],
        }
      : state === "derived_reference"
        ? {
            state,
            method: "derived_conversion" as const,
            checkedAt: absent<string>("not_applicable"),
            transformation: available({
              id: "fixture-conversion",
              version: "1.0.0",
            }),
            issues: ["Derived conversion fixture."],
          }
        : {
            state,
            method: "source_reviewed" as const,
            checkedAt: available("2026-12-01T00:00:00.000Z"),
            transformation: absent<{ id: string; version: string }>("not_applicable"),
            issues: [],
          };
  const ipa = options.ipa ?? "/ˈwɔː.tə/";
  const license =
    provider === "wiktionary" ? WIKTIONARY_TEXT_LICENSE : CMUDICT_SOURCE_LICENSE;
  const attribution =
    provider === "wiktionary"
      ? {
          ...WIKTIONARY_WIKITEXT_ATTRIBUTION,
          url: available(sourceUrl),
        }
      : CMUDICT_SOURCE_ATTRIBUTION;

  return parsePronunciationReference({
    id: options.id,
    word: options.word,
    grammaticalVariant: options.variant
      ? available(options.variant)
      : absent("not_in_source"),
    sense: options.sense ? available(options.sense) : absent("not_in_source"),
    accent,
    transcription: available({
      ipa,
      type: available("phonemic"),
      raw: ipa,
      normalizationVersion: available("fixture-ipa@1"),
    }),
    syllables: absent("not_supported"),
    stress: absent("not_supported"),
    audio: absent("not_in_source"),
    source: {
      provider,
      sourceUrl,
      revision,
      retrievedAt,
      license: available(license),
      attribution: available(attribution),
    },
    validation,
  });
}

function assertAmbiguous(
  result: PronunciationReferenceServiceResult,
): asserts result is Extract<PronunciationReferenceServiceResult, { status: "ambiguous" }> {
  assert.equal(result.status, "ambiguous");
}

interface MutableEntriesProvider {
  calls: number;
  lookup(word: string): Promise<readonly PronunciationReferenceEntry[]>;
}

function createProvider(
  handler: (
    word: string,
  ) =>
    | readonly PronunciationReferenceEntry[]
    | Promise<readonly PronunciationReferenceEntry[]>,
): MutableEntriesProvider {
  let calls = 0;
  return {
    get calls() {
      return calls;
    },
    set calls(value: number) {
      calls = value;
    },
    async lookup(word: string) {
      calls += 1;
      return await handler(word);
    },
  };
}

function wiktionaryNegativeClassifier(error: unknown): "negative" | "transient" {
  return error instanceof WiktionaryPronunciationProviderError &&
    (error.code === "page_not_found" || error.code === "no_pronunciation")
    ? "negative"
    : "transient";
}

describe("pronunciation reference cache", () => {
  test("returns normalized cache hits while preserving licenses, attribution and provenance", async () => {
    const clock = createClock();
    const entry = createEntryFixture({
      id: "wiktionary-water-1",
      word: "water",
      variant: "noun",
      originalLabel: "RP",
      revision: "900000001",
      retrievedAt: "2026-12-22T10:30:00.000Z",
    });
    const provider = createProvider((word) => {
      assert.equal(word, "water");
      return [entry];
    });
    const cache = createPronunciationReferenceCache({ now: clock.now });
    const cachedProvider = createCachedPronunciationReferenceProvider({
      provider,
      cache,
      providerId: "wiktionary",
      providerVersion: "wiktionary-test@1",
      ttlMs: WIKTIONARY_REFERENCE_CACHE_POLICY.ttlMs,
      negativeTtlMs: WIKTIONARY_REFERENCE_CACHE_POLICY.negativeTtlMs,
      classifyError: wiktionaryNegativeClassifier,
    });

    const first = await cachedProvider.lookup("  WaTer  ");
    const second = await cachedProvider.lookup("water");

    assert.equal(provider.calls, 1);
    assert.deepEqual(first, [entry]);
    assert.deepEqual(second, first);
    const cachedEntry = second[0];
    assert.deepEqual(cachedEntry.source.license, available(WIKTIONARY_TEXT_LICENSE));
    assert.equal(cachedEntry.source.attribution.state, "available");
    assert.equal(
      cachedEntry.source.attribution.state === "available"
        ? cachedEntry.source.attribution.value.text
        : null,
      WIKTIONARY_WIKITEXT_ATTRIBUTION.text,
    );
    assert.deepEqual(cachedEntry.source.revision, available("900000001"));
    assert.equal(cachedEntry.source.retrievedAt, "2026-12-22T10:30:00.000Z");
    assert.equal(cachedEntry.source.sourceUrl, "https://en.wiktionary.org/wiki/water");
    assert.equal(cachedEntry.validation.state, "candidate_reference");
    assert.equal(cachedEntry.validation.method, "unvalidated_import");
    assert.equal(Object.isFrozen(second), true);
    assert.equal(Object.isFrozen(cachedEntry), true);
    assert.equal(Object.isFrozen(cachedEntry.source.license), true);
    assert.equal(cache.size, 1);
  });

  test("treats distinct normalized words as cache misses", async () => {
    const provider = createProvider((word) => [
      createEntryFixture({ id: `wiktionary-${word}`, word }),
    ]);
    const cache = createPronunciationReferenceCache();
    const cachedProvider = createCachedPronunciationReferenceProvider({
      provider,
      cache,
      providerId: "wiktionary",
      providerVersion: "v1",
      ttlMs: 1000,
    });

    const first = await cachedProvider.lookup("water");
    const second = await cachedProvider.lookup("thorough");
    const third = await cachedProvider.lookup("WATER");

    assert.equal(provider.calls, 2);
    assert.equal(first[0].id, "wiktionary-water");
    assert.equal(second[0].id, "wiktionary-thorough");
    assert.deepEqual(third, first);
    assert.equal(cache.size, 2);
  });

  test("expires positive entries and renews them with fresh provider provenance", async () => {
    const clock = createClock();
    const provider = createProvider(() => {
      const call = provider.calls;
      return [
        createEntryFixture({
          id: `wiktionary-water-${call}`,
          word: "water",
          revision: `rev-${call}`,
          retrievedAt: clock.now().toISOString(),
        }),
      ];
    });
    const cache = createPronunciationReferenceCache({ now: clock.now });
    const cachedProvider = createCachedPronunciationReferenceProvider({
      provider,
      cache,
      providerId: "wiktionary",
      providerVersion: "v1",
      ttlMs: 1000,
      negativeTtlMs: 100,
    });

    const original = await cachedProvider.lookup("water");
    assert.equal(original[0].id, "wiktionary-water-1");

    clock.advance(999);
    const stillFresh = await cachedProvider.lookup("water");
    assert.deepEqual(stillFresh, original);
    assert.equal(provider.calls, 1);

    clock.advance(1);
    const renewed = await cachedProvider.lookup("water");
    assert.equal(provider.calls, 2);
    assert.equal(renewed[0].id, "wiktionary-water-2");
    assert.deepEqual(renewed[0].source.revision, available("rev-2"));
    assert.equal(renewed[0].source.retrievedAt, clock.now().toISOString());

    const renewedHit = await cachedProvider.lookup("water");
    assert.deepEqual(renewedHit, renewed);
    assert.equal(provider.calls, 2);
  });

  test("invalidates one normalized word without evicting unrelated entries", async () => {
    const provider = createProvider((word) => {
      const call = provider.calls;
      return [createEntryFixture({ id: `wiktionary-${word}-${call}`, word })];
    });
    const cache = createPronunciationReferenceCache();
    const cachedProvider = createCachedPronunciationReferenceProvider({
      provider,
      cache,
      providerId: "wiktionary",
      providerVersion: "v1",
      ttlMs: 1000,
    });

    const water = await cachedProvider.lookup("water");
    const thorough = await cachedProvider.lookup("thorough");
    assert.equal(provider.calls, 2);

    assert.equal(cachedProvider.invalidate("  WATER  "), true);
    assert.equal(cachedProvider.invalidate("missing"), false);
    assert.equal(cache.size, 1);

    const refreshedWater = await cachedProvider.lookup("water");
    const cachedThorough = await cachedProvider.lookup("thorough");
    assert.equal(provider.calls, 3);
    assert.notDeepEqual(refreshedWater, water);
    assert.deepEqual(cachedThorough, thorough);
  });

  test("isolates providers sharing one cache", async () => {
    const cache = createPronunciationReferenceCache();
    const wiktionaryProvider = createProvider(() => [
      createEntryFixture({
        id: "wiktionary-water-1",
        word: "water",
        provider: "wiktionary",
      }),
    ]);
    const cmudictProvider = createProvider(() => [
      createEntryFixture({
        id: "cmudict-water-1",
        word: "water",
        provider: "cmudict",
        state: "derived_reference",
      }),
    ]);
    const cachedWiktionary = createCachedPronunciationReferenceProvider({
      provider: wiktionaryProvider,
      cache,
      providerId: "wiktionary",
      providerVersion: "shared-v1",
      ttlMs: 1000,
    });
    const cachedCmudict = createCachedPronunciationReferenceProvider({
      provider: cmudictProvider,
      cache,
      providerId: "cmudict",
      providerVersion: "shared-v1",
      ttlMs: 1000,
    });

    const wiktionary = await cachedWiktionary.lookup("water");
    const cmudict = await cachedCmudict.lookup("water");
    const wiktionaryAgain = await cachedWiktionary.lookup("water");

    assert.equal(wiktionaryProvider.calls, 1);
    assert.equal(cmudictProvider.calls, 1);
    assert.equal(wiktionary[0].id, "wiktionary-water-1");
    assert.equal(wiktionary[0].source.provider, "wiktionary");
    assert.equal(cmudict[0].id, "cmudict-water-1");
    assert.equal(cmudict[0].source.provider, "cmudict");
    assert.equal(cmudict[0].validation.state, "derived_reference");
    assert.deepEqual(wiktionaryAgain, wiktionary);
    assert.equal(cache.size, 2);
    assert.notEqual(
      buildPronunciationReferenceCacheKey({
        provider: "wiktionary",
        providerVersion: "shared-v1",
        word: "water",
      }),
      buildPronunciationReferenceCacheKey({
        provider: "cmudict",
        providerVersion: "shared-v1",
        word: "water",
      }),
    );
  });

  test("refreshes entries after a provider version change", async () => {
    const cache = createPronunciationReferenceCache();
    const provider = createProvider(() => [
      createEntryFixture({
        id: `wiktionary-water-${provider.calls}`,
        word: "water",
        revision: `rev-${provider.calls}`,
      }),
    ]);
    const v1 = createCachedPronunciationReferenceProvider({
      provider,
      cache,
      providerId: "wiktionary",
      providerVersion: "wiktionary-adapter@1",
      ttlMs: 1000,
    });
    const v2 = createCachedPronunciationReferenceProvider({
      provider,
      cache,
      providerId: "wiktionary",
      providerVersion: "wiktionary-adapter@2",
      ttlMs: 1000,
    });

    const oldResult = await v1.lookup("water");
    assert.equal(provider.calls, 1);
    assert.equal(oldResult[0].source.revision.state, "available");
    assert.equal(
      oldResult[0].source.revision.state === "available"
        ? oldResult[0].source.revision.value
        : null,
      "rev-1",
    );

    const newResult = await v2.lookup("water");
    assert.equal(provider.calls, 2);
    assert.equal(newResult[0].id, "wiktionary-water-2");
    assert.equal(
      newResult[0].source.revision.state === "available"
        ? newResult[0].source.revision.value
        : null,
      "rev-2",
    );

    const newResultAgain = await v2.lookup(" WATER ");
    assert.deepEqual(newResultAgain, newResult);
    assert.equal(provider.calls, 2);

    const oldResultAgain = await v1.lookup("water");
    assert.deepEqual(oldResultAgain, oldResult);
    assert.equal(provider.calls, 2);
    assert.equal(cache.size, 2);
  });

  test("isolates accents and grammatical variants while sharing complete cached entries", async () => {
    const rules: AccentMappingRule[] = [
      { id: "fixture-ga", sourceLabel: "General American", accent: "general_american" },
      { id: "fixture-ssbe", sourceLabel: "SSBE", accent: "ssbe" },
    ];
    const entries = [
      createEntryFixture({
        id: "ga-noun",
        word: "record",
        variant: "noun",
        originalLabel: "General American",
        accentRules: rules,
        ipa: "/ˈɹɛk.ɚd/",
      }),
      createEntryFixture({
        id: "ga-verb",
        word: "record",
        variant: "verb",
        originalLabel: "General American",
        accentRules: rules,
        ipa: "/ɹɪˈkɔɹd/",
      }),
      createEntryFixture({
        id: "ssbe-noun",
        word: "record",
        variant: "noun",
        originalLabel: "SSBE",
        accentRules: rules,
        ipa: "/ˈɹɛk.ɔːd/",
      }),
      createEntryFixture({
        id: "ssbe-verb",
        word: "record",
        variant: "verb",
        originalLabel: "SSBE",
        accentRules: rules,
        ipa: "/ɹɪˈkɔːd/",
      }),
    ];
    const provider = createProvider(() => entries);
    const cache = createPronunciationReferenceCache();
    const service = createPronunciationReferenceService({
      wiktionary: provider,
      cmudict: false,
      cache,
      wiktionaryCacheVersion: "fixture-accents@1",
    });

    const gaOnly = await service.lookup("record", { accent: "general_american" });
    assertAmbiguous(gaOnly);
    assert.deepEqual(
      gaOnly.resolution.candidates.map((entry) => entry.id),
      ["ga-noun", "ga-verb"],
    );
    assert.deepEqual(
      gaOnly.entries.map((entry) => entry.id),
      ["ga-noun", "ga-verb", "ssbe-noun", "ssbe-verb"],
    );

    const gaVerb = await service.lookup(
      "record",
      { accent: "general_american", grammaticalVariant: "verb" },
    );
    assert.equal(gaVerb.status, "resolved");
    assert.equal(gaVerb.resolution.entry.id, "ga-verb");

    const ssbeNoun = await service.lookup(
      "record",
      { accent: "ssbe", grammaticalVariant: "noun" },
    );
    assert.equal(ssbeNoun.status, "resolved");
    assert.equal(ssbeNoun.resolution.entry.id, "ssbe-noun");

    const nounWithoutAccent = await service.lookup("record", {
      grammaticalVariant: "noun",
    });
    assertAmbiguous(nounWithoutAccent);
    assert.deepEqual(
      nounWithoutAccent.resolution.candidates.map((entry) => entry.id),
      ["ga-noun", "ssbe-noun"],
    );

    const impossible = await service.lookup("record", {
      accent: "ssbe",
      grammaticalVariant: "adjective",
    });
    assert.equal(impossible.status, "not_found");
    assert.equal(impossible.entries.length, 4);
    assert.equal(provider.calls, 1);

    for (const accent of ["general_american", "ssbe"] as const) {
      const matching = await service.lookup("record", {
        accent,
        grammaticalVariant: "verb",
      });
      assert.equal(matching.status, "resolved");
      assert.equal(
        matching.resolution.entry.id,
        accent === "general_american" ? "ga-verb" : "ssbe-verb",
      );
    }
    assert.equal(provider.calls, 1);
  });

  test("keeps empty results only for the negative TTL and then refetches", async () => {
    const clock = createClock();
    const entry = createEntryFixture({ id: "wiktionary-quiet-1", word: "quiet" });
    const provider = createProvider(() => (provider.calls === 1 ? [] : [entry]));
    const cache = createPronunciationReferenceCache({ now: clock.now });
    const cachedProvider = createCachedPronunciationReferenceProvider({
      provider,
      cache,
      providerId: "wiktionary",
      providerVersion: "v1",
      ttlMs: 1000,
      negativeTtlMs: 100,
    });

    const first = await cachedProvider.lookup("quiet");
    assert.deepEqual(first, []);
    assert.equal(provider.calls, 1);
    assert.equal(cache.size, 1);

    clock.advance(50);
    const cachedNegative = await cachedProvider.lookup("quiet");
    assert.deepEqual(cachedNegative, []);
    assert.equal(provider.calls, 1);

    clock.advance(51);
    const renewed = await cachedProvider.lookup("quiet");
    assert.equal(provider.calls, 2);
    assert.deepEqual(renewed, [entry]);
    assert.equal(cache.size, 1);
  });

  test("caches definitive negative provider errors only for the negative TTL", async () => {
    const clock = createClock();
    const entry = createEntryFixture({ id: "wiktionary-quiet-1", word: "quiet" });
    const provider = createProvider(() => {
      if (provider.calls === 1) {
        throw new WiktionaryPronunciationProviderError("no_pronunciation");
      }
      return [entry];
    });
    const cache = createPronunciationReferenceCache({ now: clock.now });
    const cachedProvider = createCachedPronunciationReferenceProvider({
      provider,
      cache,
      providerId: "wiktionary",
      providerVersion: "v1",
      ttlMs: 1000,
      negativeTtlMs: 100,
      classifyError: wiktionaryNegativeClassifier,
    });

    const first = await cachedProvider.lookup("quiet");
    assert.deepEqual(first, []);
    assert.equal(provider.calls, 1);
    assert.equal(cache.size, 1);

    clock.advance(100);
    const expired = await cachedProvider.lookup("quiet");
    assert.equal(provider.calls, 2);
    assert.deepEqual(expired, [entry]);
  });

  test("does not cache temporary errors and retries after concurrent failures", async () => {
    const entry = createEntryFixture({ id: "wiktionary-water-1", word: "water" });
    const provider = createProvider(() => {
      if (provider.calls === 1) {
        throw new WiktionaryPronunciationProviderError("http_error");
      }
      return [entry];
    });
    const cache = createPronunciationReferenceCache();
    const cachedProvider = createCachedPronunciationReferenceProvider({
      provider,
      cache,
      providerId: "wiktionary",
      providerVersion: "v1",
      ttlMs: 1000,
      negativeTtlMs: 100,
      classifyError: wiktionaryNegativeClassifier,
    });

    const failures = await Promise.allSettled([
      cachedProvider.lookup("water"),
      cachedProvider.lookup(" WATER "),
    ]);
    assert.equal(provider.calls, 1);
    assert.equal(cache.size, 0);
    for (const failure of failures) {
      assert.equal(failure.status, "rejected");
      if (failure.status === "rejected") {
        assert.equal(failure.reason instanceof WiktionaryPronunciationProviderError, true);
      }
    }

    const retry = await cachedProvider.lookup("water");
    assert.equal(provider.calls, 2);
    assert.deepEqual(retry, [entry]);
    assert.equal(cache.size, 1);
  });

  test("deduplicates concurrent identical lookups and reuses the result afterward", async () => {
    const entry = createEntryFixture({ id: "wiktionary-water-1", word: "water" });
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const provider = createProvider(async () => {
      await gate;
      return [entry];
    });
    const cache = createPronunciationReferenceCache();
    const cachedProvider = createCachedPronunciationReferenceProvider({
      provider,
      cache,
      providerId: "wiktionary",
      providerVersion: "v1",
      ttlMs: 1000,
    });
    const otherWrapperSharingCache = createCachedPronunciationReferenceProvider({
      provider,
      cache,
      providerId: "wiktionary",
      providerVersion: "v1",
      ttlMs: 1000,
    });

    const lookups = [
      cachedProvider.lookup("water"),
      cachedProvider.lookup(" WATER "),
      cachedProvider.lookup("WaTer"),
      otherWrapperSharingCache.lookup("water"),
    ];
    assert.equal(provider.calls, 1);
    release?.();
    const results = await Promise.all(lookups);
    assert.equal(provider.calls, 1);
    for (const result of results) {
      assert.deepEqual(result, [entry]);
    }

    const afterCacheHit = await otherWrapperSharingCache.lookup("water");
    assert.deepEqual(afterCacheHit, [entry]);
    assert.equal(provider.calls, 1);
  });

  test("preserves candidate, derived and verified states without automatic promotion", async () => {
    const entries = [
      createEntryFixture({
        id: "candidate-entry",
        word: "water",
        state: "candidate_reference",
      }),
      createEntryFixture({
        id: "derived-entry",
        word: "water",
        state: "derived_reference",
        provider: "cmudict",
      }),
      createEntryFixture({
        id: "verified-entry",
        word: "water",
        state: "verified_reference",
      }),
    ];
    const provider = createProvider(() => entries);
    const cache = createPronunciationReferenceCache();
    const cachedProvider = createCachedPronunciationReferenceProvider({
      provider,
      cache,
      providerId: "wiktionary",
      providerVersion: "v1",
      ttlMs: 1000,
      negativeTtlMs: 100,
    });

    const first = await cachedProvider.lookup("water");
    const second = await cachedProvider.lookup("water");

    assert.equal(provider.calls, 1);
    assert.deepEqual(first, entries);
    assert.deepEqual(second, entries);
    assert.deepEqual(
      second.map((entry) => [entry.id, entry.validation.state, entry.validation.method]),
      [
        ["candidate-entry", "candidate_reference", "unvalidated_import"],
        ["derived-entry", "derived_reference", "derived_conversion"],
        ["verified-entry", "verified_reference", "source_reviewed"],
      ],
    );
    const derived = second[1];
    assert.equal(derived.validation.transformation.state, "available");
    if (derived.validation.transformation.state === "available") {
      assert.deepEqual(derived.validation.transformation.value, {
        id: "fixture-conversion",
        version: "1.0.0",
      });
    }
    const verified = second[2];
    assert.equal(verified.validation.checkedAt.state, "available");
    assert.deepEqual(verified.source.license, available(WIKTIONARY_TEXT_LICENSE));
  });

  test("does not cache malformed or partially invalid payloads", async () => {
    const valid = createEntryFixture({ id: "wiktionary-water-1", word: "water" });
    const invalid = { id: "incomplete-entry" };
    let mode: "non-array" | "partial" = "non-array";
    const cache = createPronunciationReferenceCache({ now: () => new Date(FIXED_ISO) });
    const provider = createProvider(
      () =>
        (mode === "non-array"
          ? "malformed-provider-payload"
          : [valid, invalid]) as unknown as readonly PronunciationReferenceEntry[],
    );
    const cachedProvider = createCachedPronunciationReferenceProvider({
      provider,
      cache,
      providerId: "wiktionary",
      providerVersion: "v1",
      ttlMs: 1000,
      negativeTtlMs: 100,
    });

    const nonArray = await cachedProvider.lookup("water");
    assert.equal(nonArray as unknown, "malformed-provider-payload");
    await cachedProvider.lookup("water");
    assert.equal(provider.calls, 2);
    assert.equal(cache.size, 0);

    mode = "partial";
    const partial = await cachedProvider.lookup("water");
    assert.equal(partial.length, 2);
    await cachedProvider.lookup("water");
    assert.equal(provider.calls, 4);
    assert.equal(cache.size, 0);
  });

  test("service applies provider-specific negative TTL and retries transient failures", async () => {
    const clock = createClock();
    const quietEntry = createEntryFixture({ id: "wiktionary-quiet-1", word: "quiet" });
    const waterEntry = createEntryFixture({ id: "wiktionary-water-1", word: "water" });
    let quietCalls = 0;
    let waterCalls = 0;
    const provider = createProvider((word) => {
      if (word === "quiet") {
        quietCalls += 1;
        if (quietCalls === 1) {
          throw new WiktionaryPronunciationProviderError("page_not_found");
        }
        return [quietEntry];
      }
      if (word === "water") {
        waterCalls += 1;
        if (waterCalls === 1) {
          throw new WiktionaryPronunciationProviderError("http_error");
        }
        return [waterEntry];
      }
      return [];
    });
    const cache = createPronunciationReferenceCache({ now: clock.now });
    const service = createPronunciationReferenceService({
      wiktionary: provider,
      cmudict: false,
      cache,
      now: clock.now,
      wiktionaryCacheVersion: "fixture-policy@1",
    });

    const firstQuiet = await service.lookup("quiet");
    assert.equal(firstQuiet.status, "not_found");
    assert.equal(quietCalls, 1);

    const secondQuiet = await service.lookup("quiet");
    assert.equal(secondQuiet.status, "not_found");
    assert.equal(quietCalls, 1);

    clock.advance(WIKTIONARY_REFERENCE_CACHE_POLICY.negativeTtlMs);
    const renewedQuiet = await service.lookup("quiet");
    assert.equal(renewedQuiet.status, "resolved");
    assert.equal(quietCalls, 2);

    const failedWater = await service.lookup("water");
    assert.equal(failedWater.status, "unavailable");
    assert.equal(failedWater.providers[0].error?.code, "provider_unavailable");
    assert.equal(waterCalls, 1);

    const retriedWater = await service.lookup("water");
    assert.equal(retriedWater.status, "resolved");
    assert.equal(waterCalls, 2);
  });

  test("service exposes cache policy per provider and handles invalid entries without caching them", async () => {
    assert.equal(WIKTIONARY_REFERENCE_CACHE_POLICY.ttlMs, 24 * 60 * 60 * 1000);
    assert.equal(WIKTIONARY_REFERENCE_CACHE_POLICY.negativeTtlMs, 15 * 60 * 1000);
    assert.equal(CMUDICT_REFERENCE_CACHE_POLICY.ttlMs, 7 * 24 * 60 * 60 * 1000);
    assert.equal(CMUDICT_REFERENCE_CACHE_POLICY.negativeTtlMs, 5 * 60 * 1000);

    const valid = createEntryFixture({ id: "wiktionary-water-1", word: "water" });
    const invalid = { id: "invalid-entry" };
    const provider = createProvider(
      () => [valid, invalid] as unknown as readonly PronunciationReferenceEntry[],
    );
    const cache: PronunciationReferenceCache = createPronunciationReferenceCache();
    const service = createPronunciationReferenceService({
      wiktionary: provider,
      cmudict: false,
      cache,
      wiktionaryCacheVersion: "fixture-partial@1",
    });

    const first = await service.lookup("water");
    assert.equal(first.status, "resolved");
    assert.deepEqual(first.entries, [valid]);
    assert.equal(first.providers[0].status, "partial");
    assert.equal(first.providers[0].rejectedEntryCount, 1);
    assert.equal(provider.calls, 1);
    assert.equal(cache.size, 0);

    const second = await service.lookup("water");
    assert.equal(second.status, "resolved");
    assert.equal(provider.calls, 2);
    assert.equal(cache.size, 0);
  });
});
