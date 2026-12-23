import { describe, it as test } from "node:test";
import { strict as assert } from "node:assert";
import {
  createPronunciationReferenceService,
  type PronunciationReferenceProvider,
  type PronunciationReferenceServiceResult,
} from "./pronunciation-reference-service";
import {
  absent,
  available,
  classifyAccent,
  parsePronunciationReference,
  toVerifiedPronunciationIpa,
  type AccentMappingRule,
  type PronunciationReferenceEntry,
} from "./pronunciation-reference";
import {
  CMUDICT_SOURCE_ATTRIBUTION,
  CMUDICT_SOURCE_LICENSE,
  CMUDICT_SOURCE_REVISION,
  CMUDICT_SOURCE_URL,
  CmudictPronunciationProviderError,
  parseCmudictDictionary,
} from "./cmudict-pronunciation-provider";
import {
  WIKTIONARY_IPA_NORMALIZATION_VERSION,
  WIKTIONARY_TEXT_LICENSE,
  WIKTIONARY_WIKITEXT_ATTRIBUTION,
  WiktionaryPronunciationProviderError,
  type WiktionaryFetch,
} from "./wiktionary-pronunciation-provider";

const FIXED_NOW = () => new Date("2026-12-23T12:00:00.000Z");
const FIXED_RETRIEVED_AT = "2026-12-23T12:00:00.000Z";

/**
 * Observed official CMUdict excerpts (commit
 * 74790861f652b15e4ac49015a90074ad62a27690), used through the real CMUdict
 * adapter so the service is tested against actual derived entries.
 */
const CMUDICT_FIXTURE = `hello HH AH0 L OW1
hello(2) HH EH0 L OW1
record R AH0 K AO1 R D
record(2) R EH1 K ER0 D
record(3) R IH0 K AO1 R D
thorough TH ER1 OW0
thorough(2) TH AO1 R OW0
water W AO1 T ER0`;

function candidateEntry(options: {
  id: string;
  word: string;
  ipa: string;
  variant?: string;
  originalLabel?: string;
}): PronunciationReferenceEntry {
  const sourceUrl = `https://en.wiktionary.org/wiki/${encodeURIComponent(options.word)}`;
  const accent = options.originalLabel
    ? classifyAccent(available(options.originalLabel))
    : {
        originalLabel: absent<string>("not_in_source"),
        classification: absent<never>("not_in_source"),
      };

  return parsePronunciationReference({
    id: options.id,
    word: options.word,
    grammaticalVariant: options.variant ? available(options.variant) : absent("not_in_source"),
    sense: absent("not_in_source"),
    accent,
    transcription: available({
      ipa: options.ipa,
      type: available("phonemic"),
      raw: options.ipa,
      normalizationVersion: available(WIKTIONARY_IPA_NORMALIZATION_VERSION),
    }),
    syllables: absent("not_supported"),
    stress: absent("not_supported"),
    audio: absent("not_in_source"),
    source: {
      provider: "wiktionary",
      sourceUrl,
      revision: available("900000001"),
      retrievedAt: FIXED_RETRIEVED_AT,
      license: available(WIKTIONARY_TEXT_LICENSE),
      attribution: available({
        ...WIKTIONARY_WIKITEXT_ATTRIBUTION,
        url: available(sourceUrl),
      }),
    },
    validation: {
      state: "candidate_reference",
      method: "unvalidated_import",
      checkedAt: absent("not_applicable"),
      transformation: absent("not_applicable"),
      issues: ["Imported automatically from Wiktionary; no editorial review yet."],
    },
  });
}

interface FakeProvider extends PronunciationReferenceProvider {
  readonly calls: string[];
}

function createFakeProvider(
  handler: (
    word: string,
  ) => readonly PronunciationReferenceEntry[] | Promise<readonly PronunciationReferenceEntry[]>,
): FakeProvider {
  const calls: string[] = [];
  return {
    calls,
    async lookup(word: string): Promise<readonly PronunciationReferenceEntry[]> {
      calls.push(word);
      return await handler(word);
    },
  };
}

function createCmudictLoader() {
  let calls = 0;
  const loader = async () => {
    calls += 1;
    return parseCmudictDictionary(CMUDICT_FIXTURE);
  };
  return {
    get calls() {
      return calls;
    },
    loader,
  };
}

function assertResolved(
  result: PronunciationReferenceServiceResult,
): asserts result is Extract<PronunciationReferenceServiceResult, { status: "resolved" }> {
  assert.equal(result.status, "resolved");
}

function assertAmbiguous(
  result: PronunciationReferenceServiceResult,
): asserts result is Extract<PronunciationReferenceServiceResult, { status: "ambiguous" }> {
  assert.equal(result.status, "ambiguous");
}

describe("pronunciation reference service orchestration", () => {
  test("returns a Wiktionary-only result and preserves its candidate entry", async () => {
    const entry = candidateEntry({
      id: "wiktionary-thorough-rp",
      word: "thorough",
      ipa: "/ˈθʌɹə/",
      originalLabel: "RP",
    });
    const wiktionary = createFakeProvider(() => [entry]);
    const cmudictLoader = createCmudictLoader();
    const service = createPronunciationReferenceService({
      wiktionary,
      cmudict: false,
      loadCmudictDictionary: cmudictLoader.loader,
      now: FIXED_NOW,
    });

    const result = await service.lookup("  THOROUGH  ");
    assertResolved(result);
    assert.equal(result.word, "thorough");
    assert.deepEqual(result.entries, [entry]);
    assert.deepEqual(result.resolution.entry, entry);
    assert.deepEqual(wiktionary.calls, ["thorough"]);
    assert.equal(cmudictLoader.calls, 0);
    assert.deepEqual(result.providers, [
      {
        provider: "wiktionary",
        role: "primary",
        status: "results",
        entryCount: 1,
        rejectedEntryCount: 0,
        error: null,
        issues: [],
      },
    ]);
    assert.deepEqual(result.issues, []);
  });

  test("returns a CMUdict-only result with its derived reference intact", async () => {
    const cmudictLoader = createCmudictLoader();
    const service = createPronunciationReferenceService({
      wiktionary: false,
      loadCmudictDictionary: cmudictLoader.loader,
      now: FIXED_NOW,
    });

    const result = await service.lookup("water");
    assertResolved(result);
    assert.equal(cmudictLoader.calls, 1);
    assert.equal(result.entries.length, 1);
    const entry = result.entries[0];
    assert.equal(entry.id, "cmudict-water-1");
    assert.equal(entry.validation.state, "derived_reference");
    assert.equal(entry.validation.method, "derived_conversion");
    assert.equal(entry.source.provider, "cmudict");
    assert.deepEqual(result.resolution.entry, entry);
    assert.deepEqual(result.providers, [
      {
        provider: "cmudict",
        role: "complement",
        status: "results",
        entryCount: 1,
        rejectedEntryCount: 0,
        error: null,
        issues: [],
      },
    ]);
  });

  test("combines both providers without merging or losing variants", async () => {
    const wiktionaryEntry = candidateEntry({
      id: "wiktionary-record-noun",
      word: "record",
      ipa: "/ˈɹɛk.ɚd/",
      variant: "noun",
      originalLabel: "General American",
    });
    const wiktionary = createFakeProvider(() => [wiktionaryEntry]);
    const cmudictLoader = createCmudictLoader();
    const service = createPronunciationReferenceService({
      wiktionary,
      loadCmudictDictionary: cmudictLoader.loader,
      now: FIXED_NOW,
    });

    const result = await service.lookup("record");
    assertAmbiguous(result);
    assert.deepEqual(
      result.entries.map((entry) => entry.id),
      ["wiktionary-record-noun", "cmudict-record-1", "cmudict-record-2", "cmudict-record-3"],
    );
    assert.deepEqual(result.entries[0], wiktionaryEntry);
    assert.equal(result.entries[1].validation.state, "derived_reference");
    assert.deepEqual(
      result.providers.map((outcome) => [outcome.provider, outcome.role, outcome.status]),
      [
        ["wiktionary", "primary", "results"],
        ["cmudict", "complement", "results"],
      ],
    );
    assert.equal(result.resolution.candidates.length, 4);
    assert.deepEqual(
      result.resolution.candidates.map((entry) => entry.id),
      result.entries.map((entry) => entry.id),
    );

    const nounResult = await service.lookup("record", { grammaticalVariant: "noun" });
    assertResolved(nounResult);
    assert.equal(nounResult.resolution.entry.id, "wiktionary-record-noun");
    assert.equal(nounResult.entries.length, 4);
    assert.equal(cmudictLoader.calls, 1);
  });

  test("keeps CMUdict results when Wiktionary is unavailable", async () => {
    const wiktionary = createFakeProvider(async () => {
      throw new WiktionaryPronunciationProviderError("http_error");
    });
    const cmudictLoader = createCmudictLoader();
    const service = createPronunciationReferenceService({
      wiktionary,
      loadCmudictDictionary: cmudictLoader.loader,
      now: FIXED_NOW,
    });

    const result = await service.lookup("water");
    assertResolved(result);
    assert.equal(result.entries.length, 1);
    assert.equal(result.entries[0].id, "cmudict-water-1");
    assert.equal(result.providers[0].status, "error");
    assert.equal(result.providers[0].error?.code, "provider_unavailable");
    assert.equal(result.providers[1].status, "results");
    assert.equal(result.providers[1].entryCount, 1);
    assert.match(
      result.issues.join(" "),
      /Wiktionary pronunciation lookup is temporarily unavailable/,
    );
  });

  test("keeps Wiktionary results when CMUdict is unavailable", async () => {
    const wiktionaryEntry = candidateEntry({
      id: "wiktionary-water-1",
      word: "water",
      ipa: "/ˈwɔː.tə/",
      originalLabel: "UK",
    });
    const wiktionary = createFakeProvider(() => [wiktionaryEntry]);
    let loadAttempts = 0;
    const service = createPronunciationReferenceService({
      wiktionary,
      loadCmudictDictionary: async () => {
        loadAttempts += 1;
        throw new CmudictPronunciationProviderError("dictionary_unavailable");
      },
      now: FIXED_NOW,
    });

    const result = await service.lookup("water");
    assertResolved(result);
    assert.deepEqual(result.entries, [wiktionaryEntry]);
    assert.equal(loadAttempts, 1);
    assert.equal(result.providers[0].status, "results");
    assert.equal(result.providers[1].status, "error");
    assert.equal(result.providers[1].error?.code, "provider_unavailable");
    assert.match(
      result.issues.join(" "),
      /CMUdict pronunciation lookup is temporarily unavailable/,
    );
  });

  test("returns unavailable when every configured provider fails or none are configured", async () => {
    const wiktionary = createFakeProvider(async () => {
      throw new WiktionaryPronunciationProviderError("timeout");
    });
    const service = createPronunciationReferenceService({
      wiktionary,
      loadCmudictDictionary: async () => {
        throw new CmudictPronunciationProviderError("dictionary_unavailable");
      },
      now: FIXED_NOW,
    });

    const result = await service.lookup("water");
    assert.equal(result.status, "unavailable");
    assert.equal(result.resolution, null);
    assert.deepEqual(result.entries, []);
    assert.deepEqual(
      result.providers.map((outcome) => [outcome.provider, outcome.status, outcome.error?.code]),
      [
        ["wiktionary", "error", "provider_unavailable"],
        ["cmudict", "error", "provider_unavailable"],
      ],
    );
    assert.equal(result.issues.length, 2);

    const noneConfigured = createPronunciationReferenceService({
      wiktionary: false,
      cmudict: false,
    });
    const none = await noneConfigured.lookup("water");
    assert.equal(none.status, "unavailable");
    assert.deepEqual(none.providers, []);
    assert.deepEqual(none.issues, ["No pronunciation providers are configured."]);
  });

  test("returns not_found when successful providers have no matching entry", async () => {
    const wiktionary = createFakeProvider(() => []);
    const cmudictLoader = createCmudictLoader();
    const service = createPronunciationReferenceService({
      wiktionary,
      loadCmudictDictionary: cmudictLoader.loader,
      now: FIXED_NOW,
    });

    const result = await service.lookup("notaword");
    assert.equal(result.status, "not_found");
    assert.equal(result.word, "notaword");
    assert.deepEqual(result.entries, []);
    assert.deepEqual(result.resolution, { status: "not_found", word: "notaword" });
    assert.deepEqual(
      result.providers.map((outcome) => [outcome.provider, outcome.status, outcome.entryCount]),
      [
        ["wiktionary", "empty", 0],
        ["cmudict", "empty", 0],
      ],
    );
    assert.deepEqual(result.issues, []);
  });
});

describe("homographs, variants and accents", () => {
  test("reports an ambiguous homograph and resolves only with sufficient context", async () => {
    const noun = candidateEntry({
      id: "wiktionary-record-noun",
      word: "record",
      ipa: "/ˈɹɛk.ɚd/",
      variant: "noun",
    });
    const verb = candidateEntry({
      id: "wiktionary-record-verb",
      word: "record",
      ipa: "/ɹəˈkɔɹd/",
      variant: "verb",
    });
    const wiktionary = createFakeProvider(() => [noun, verb]);
    const service = createPronunciationReferenceService({
      wiktionary,
      cmudict: false,
      now: FIXED_NOW,
    });

    const unconstrained = await service.lookup("record");
    assertAmbiguous(unconstrained);
    assert.equal(unconstrained.entries.length, 2);
    assert.deepEqual(
      unconstrained.resolution.candidates.map((entry) => entry.id),
      ["wiktionary-record-noun", "wiktionary-record-verb"],
    );

    const verbResult = await service.lookup("record", { grammaticalVariant: "verb" });
    assertResolved(verbResult);
    assert.equal(verbResult.resolution.entry.id, "wiktionary-record-verb");
    assert.deepEqual(
      verbResult.entries.map((entry) => entry.id),
      ["wiktionary-record-noun", "wiktionary-record-verb"],
    );

    const unmatchedContext = await service.lookup("record", {
      grammaticalVariant: "adjective",
    });
    assert.equal(unmatchedContext.status, "not_found");
    assert.equal(unmatchedContext.entries.length, 2);
    assert.equal(unmatchedContext.resolution.status, "not_found");
  });

  test("retains all CMUdict variants in source order and supplies stable IDs", async () => {
    const cmudictLoader = createCmudictLoader();
    const service = createPronunciationReferenceService({
      wiktionary: false,
      loadCmudictDictionary: cmudictLoader.loader,
      now: FIXED_NOW,
    });

    const result = await service.lookup("record");
    assertAmbiguous(result);
    assert.deepEqual(
      result.entries.map((entry) => entry.id),
      ["cmudict-record-1", "cmudict-record-2", "cmudict-record-3"],
    );
    assert.deepEqual(
      result.entries.map((entry) =>
        entry.transcription.state === "available" ? entry.transcription.value.raw : null,
      ),
      ["R AH0 K AO1 R D", "R EH1 K ER0 D", "R IH0 K AO1 R D"],
    );
    assert.deepEqual(
      result.providers.map((outcome) => [outcome.provider, outcome.entryCount]),
      [["cmudict", 3]],
    );
  });

  test("keeps RP, UK and Southern England unclassified and classifies only with explicit rules", async () => {
    const wikitext = `==English==
===Pronunciation===
* {{IPA|en|/ˈθʌɹə/|a=RP}}
* {{IPA|en|/ˈθʌɹə/|a=UK}}
* {{IPA|en|/ˈθʌɹoʊ/|a=Southern England}}
`;
    const fetchImpl: WiktionaryFetch = async (input) => {
      const url = new URL(input);
      assert.equal(url.hostname, "en.wiktionary.org");
      return new Response(
        JSON.stringify({
          parse: {
            title: "thorough",
            pageid: 1,
            revid: 42,
            wikitext,
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    const defaultService = createPronunciationReferenceService({
      cmudict: false,
      wiktionaryOptions: { fetch: fetchImpl, timeoutMs: 200 },
      now: FIXED_NOW,
    });

    const unclassifiedResult = await defaultService.lookup("thorough");
    assert.equal(unclassifiedResult.status, "ambiguous");
    assert.equal(unclassifiedResult.entries.length, 3);
    for (const entry of unclassifiedResult.entries) {
      assert.equal(entry.accent.classification.state, "available");
      if (entry.accent.classification.state === "available") {
        assert.equal(entry.accent.classification.value.kind, "unclassified");
      }
    }
    assert.deepEqual(
      unclassifiedResult.entries.map((entry) =>
        entry.accent.originalLabel.state === "available" ? entry.accent.originalLabel.value : null,
      ),
      ["RP", "UK", "Southern England"],
    );

    const unclassifiedSsbe = await defaultService.lookup("thorough", { accent: "ssbe" });
    assert.equal(unclassifiedSsbe.status, "not_found");
    assert.equal(unclassifiedSsbe.entries.length, 3);

    const rules: AccentMappingRule[] = [{ id: "documented-rp", sourceLabel: "RP", accent: "ssbe" }];
    const explicitService = createPronunciationReferenceService({
      cmudict: false,
      wiktionaryOptions: { fetch: fetchImpl, timeoutMs: 200, accentRules: rules },
      now: FIXED_NOW,
    });

    const classifiedResult = await explicitService.lookup("thorough", { accent: "ssbe" });
    assertResolved(classifiedResult);
    assert.equal(classifiedResult.resolution.entry.accent.originalLabel.state, "available");
    if (classifiedResult.resolution.entry.accent.originalLabel.state === "available") {
      assert.equal(classifiedResult.resolution.entry.accent.originalLabel.value, "RP");
    }
    assert.deepEqual(classifiedResult.resolution.entry.accent.classification, {
      state: "available",
      value: { kind: "classified", accent: "ssbe", ruleId: "documented-rp" },
    });
    assert.equal(classifiedResult.entries.length, 3);
  });
});

describe("provenance, validation states and normalized failures", () => {
  test("preserves provenance and never promotes candidate or derived references", async () => {
    const candidate = candidateEntry({
      id: "wiktionary-water-1",
      word: "water",
      ipa: "/ˈwɔː.tə/",
      originalLabel: "RP",
    });
    const wiktionary = createFakeProvider(() => [candidate]);
    const cmudictLoader = createCmudictLoader();
    const service = createPronunciationReferenceService({
      wiktionary,
      loadCmudictDictionary: cmudictLoader.loader,
      now: FIXED_NOW,
    });

    const result = await service.lookup("water");
    assertAmbiguous(result);
    assert.equal(result.entries.length, 2);

    const wiktionaryEntry = result.entries[0];
    assert.deepEqual(wiktionaryEntry, candidate);
    assert.equal(wiktionaryEntry.validation.state, "candidate_reference");
    assert.equal(wiktionaryEntry.validation.method, "unvalidated_import");
    assert.equal(wiktionaryEntry.source.provider, "wiktionary");
    assert.equal(wiktionaryEntry.source.sourceUrl, "https://en.wiktionary.org/wiki/water");
    assert.deepEqual(wiktionaryEntry.source.revision, available("900000001"));
    assert.equal(wiktionaryEntry.source.retrievedAt, FIXED_RETRIEVED_AT);
    assert.deepEqual(wiktionaryEntry.source.license, available(WIKTIONARY_TEXT_LICENSE));
    assert.equal(wiktionaryEntry.source.attribution.state, "available");

    const derivedEntry = result.entries[1];
    assert.equal(derivedEntry.id, "cmudict-water-1");
    assert.equal(derivedEntry.validation.state, "derived_reference");
    assert.equal(derivedEntry.validation.method, "derived_conversion");
    assert.deepEqual(derivedEntry.validation.transformation, {
      state: "available",
      value: { id: "arpabet-to-ipa", version: "1.0.0" },
    });
    assert.equal(derivedEntry.source.provider, "cmudict");
    assert.equal(derivedEntry.source.sourceUrl, CMUDICT_SOURCE_URL);
    assert.deepEqual(derivedEntry.source.revision, available(CMUDICT_SOURCE_REVISION));
    assert.equal(derivedEntry.source.retrievedAt, FIXED_RETRIEVED_AT);
    assert.deepEqual(derivedEntry.source.license, available(CMUDICT_SOURCE_LICENSE));
    assert.deepEqual(derivedEntry.source.attribution, available(CMUDICT_SOURCE_ATTRIBUTION));
    assert.equal(
      derivedEntry.transcription.state === "available"
        ? derivedEntry.transcription.value.raw
        : null,
      "W AO1 T ER0",
    );

    assert.equal(toVerifiedPronunciationIpa(wiktionaryEntry, derivedEntry), null);
    assert.equal(toVerifiedPronunciationIpa(derivedEntry, wiktionaryEntry), null);
  });

  test("normalizes invalid input and never calls providers for an empty word", async () => {
    const wiktionary = createFakeProvider(() => []);
    const cmudictLoader = createCmudictLoader();
    const service = createPronunciationReferenceService({
      wiktionary,
      loadCmudictDictionary: cmudictLoader.loader,
      now: FIXED_NOW,
    });

    const result = await service.lookup("   ");
    assert.equal(result.status, "invalid_word");
    assert.equal(result.word, "");
    assert.equal(result.resolution, null);
    assert.deepEqual(result.entries, []);
    assert.deepEqual(result.providers, []);
    assert.deepEqual(result.issues, ["Enter a word to look up."]);
    assert.deepEqual(wiktionary.calls, []);
    assert.equal(cmudictLoader.calls, 0);
  });

  test("maps known provider errors to stable codes and empty lookups without leaking internals", async () => {
    const unavailable = createPronunciationReferenceService({
      wiktionary: createFakeProvider(async () => {
        throw new Error("RAW_HTTP_BODY_SECRET_123");
      }),
      cmudict: false,
    });
    const unavailableResult = await unavailable.lookup("water");
    assert.equal(unavailableResult.status, "unavailable");
    assert.equal(unavailableResult.providers[0].error?.code, "unexpected_error");
    assert.equal(unavailableResult.providers[0].error?.message.includes("RAW_"), false);
    assert.equal(JSON.stringify(unavailableResult).includes("RAW_HTTP_BODY_SECRET_123"), false);

    const invalidData = createPronunciationReferenceService({
      wiktionary: createFakeProvider(async () => {
        throw new WiktionaryPronunciationProviderError("ambiguous_phonetic_data");
      }),
      cmudict: false,
    });
    const invalidDataResult = await invalidData.lookup("water");
    assert.equal(invalidDataResult.status, "unavailable");
    assert.equal(invalidDataResult.providers[0].error?.code, "invalid_source_data");

    const noPronunciation = createPronunciationReferenceService({
      wiktionary: createFakeProvider(async () => {
        throw new WiktionaryPronunciationProviderError("no_pronunciation");
      }),
      cmudict: false,
    });
    const noPronunciationResult = await noPronunciation.lookup("quiet");
    assert.equal(noPronunciationResult.status, "not_found");
    assert.equal(noPronunciationResult.providers[0].status, "empty");
    assert.equal(noPronunciationResult.providers[0].error, null);
    assert.deepEqual(noPronunciationResult.issues, []);

    const invalidCmuData = createPronunciationReferenceService({
      wiktionary: false,
      loadCmudictDictionary: async () => {
        throw new CmudictPronunciationProviderError("invalid_dictionary");
      },
    });
    const invalidCmuResult = await invalidCmuData.lookup("water");
    assert.equal(invalidCmuResult.status, "unavailable");
    assert.equal(invalidCmuResult.providers[0].error?.code, "invalid_source_data");
  });

  test("retains valid entries from a provider while reporting rejected invalid entries", async () => {
    const valid = candidateEntry({
      id: "wiktionary-water-valid",
      word: "water",
      ipa: "/ˈwɔː.tə/",
    });
    const partialProvider = createFakeProvider(
      () =>
        [
          valid,
          { id: "invalid-entry-without-contract-fields" },
        ] as unknown as readonly PronunciationReferenceEntry[],
    );
    const partialService = createPronunciationReferenceService({
      wiktionary: partialProvider,
      cmudict: false,
    });

    const partialResult = await partialService.lookup("water");
    assertResolved(partialResult);
    assert.deepEqual(partialResult.entries, [valid]);
    assert.equal(partialResult.providers[0].status, "partial");
    assert.equal(partialResult.providers[0].entryCount, 1);
    assert.equal(partialResult.providers[0].rejectedEntryCount, 1);
    assert.equal(partialResult.providers[0].error, null);
    assert.match(partialResult.issues.join(" "), /could not be validated and were omitted/);

    const allInvalidService = createPronunciationReferenceService({
      wiktionary: createFakeProvider(
        () => [{ id: "invalid" }] as unknown as readonly PronunciationReferenceEntry[],
      ),
      cmudict: false,
    });
    const allInvalidResult = await allInvalidService.lookup("water");
    assert.equal(allInvalidResult.status, "unavailable");
    assert.deepEqual(allInvalidResult.entries, []);
    assert.equal(allInvalidResult.providers[0].status, "error");
    assert.equal(allInvalidResult.providers[0].rejectedEntryCount, 1);
    assert.equal(allInvalidResult.providers[0].error?.code, "invalid_source_data");

    const nonArrayService = createPronunciationReferenceService({
      wiktionary: createFakeProvider(
        () => "not-an-array" as unknown as readonly PronunciationReferenceEntry[],
      ),
      cmudict: false,
    });
    const nonArrayResult = await nonArrayService.lookup("water");
    assert.equal(nonArrayResult.status, "unavailable");
    assert.equal(nonArrayResult.providers[0].error?.code, "invalid_source_data");
  });
});

describe("CMUdict loading strategy", () => {
  test("initializes the dictionary once for concurrent and later lookups", async () => {
    let loadCalls = 0;
    let releaseInitialization: (() => void) | undefined;
    const initializationGate = new Promise<void>((resolve) => {
      releaseInitialization = resolve;
    });

    const service = createPronunciationReferenceService({
      wiktionary: false,
      now: FIXED_NOW,
      loadCmudictDictionary: async () => {
        loadCalls += 1;
        await initializationGate;
        return parseCmudictDictionary(CMUDICT_FIXTURE);
      },
    });

    const waterLookup = service.lookup("water");
    const recordLookup = service.lookup("record");
    const helloLookup = service.lookup("hello");
    assert.equal(loadCalls, 1);
    releaseInitialization?.();

    const [waterResult, recordResult, helloResult] = await Promise.all([
      waterLookup,
      recordLookup,
      helloLookup,
    ]);
    assertResolved(waterResult);
    assertAmbiguous(recordResult);
    assertAmbiguous(helloResult);
    assert.equal(waterResult.entries[0].id, "cmudict-water-1");
    assert.equal(recordResult.entries.length, 3);
    assert.equal(helloResult.entries.length, 2);
    assert.equal(loadCalls, 1);

    const laterLookup = await service.lookup("thorough");
    assertAmbiguous(laterLookup);
    assert.equal(laterLookup.entries.length, 2);
    assert.equal(loadCalls, 1);
  });

  test("retries initialization after a failed load without caching the failure", async () => {
    let loadCalls = 0;
    const service = createPronunciationReferenceService({
      wiktionary: false,
      now: FIXED_NOW,
      loadCmudictDictionary: async () => {
        loadCalls += 1;
        if (loadCalls === 1) {
          throw new CmudictPronunciationProviderError("dictionary_unavailable");
        }
        return parseCmudictDictionary(CMUDICT_FIXTURE);
      },
    });

    const first = await service.lookup("water");
    assert.equal(first.status, "unavailable");
    assert.equal(loadCalls, 1);

    const second = await service.lookup("water");
    assertResolved(second);
    assert.equal(second.entries[0].id, "cmudict-water-1");
    assert.equal(loadCalls, 2);

    const third = await service.lookup("thorough");
    assertAmbiguous(third);
    assert.equal(loadCalls, 2);
  });
});
