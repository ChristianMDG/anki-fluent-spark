import { describe, it as test } from "node:test";
import { strict as assert } from "node:assert";
import { ZodError } from "zod";
import {
  absent,
  available,
  classifyAccent,
  parsePronunciationReference,
  type AttributionInfo,
  type LicenseInfo,
  type PronunciationReferenceEntry,
  type ReferenceAudioFile,
} from "./pronunciation-reference";
import {
  createPronunciationReferenceService,
  type PronunciationReferenceProvider,
  type PronunciationReferenceService,
} from "./pronunciation-reference-service";
import {
  CmudictPronunciationProviderError,
  parseCmudictDictionary,
} from "./cmudict-pronunciation-provider";
import {
  WIKTIONARY_IPA_NORMALIZATION_VERSION,
  WIKTIONARY_TEXT_LICENSE,
  WIKTIONARY_WIKITEXT_ATTRIBUTION,
  WiktionaryPronunciationProviderError,
} from "./wiktionary-pronunciation-provider";
import {
  PronunciationReferenceUnauthorizedError,
  executeAuthenticatedPronunciationReferenceLookup,
  loadCmudictDictionaryFromServerAsset,
  lookupPronunciationReferenceWithService,
  parsePronunciationReferenceLookupInput,
} from "./pronunciation-reference-server";
import {
  describePronunciationReferenceAccent,
  getPronunciationReferenceValidationDisclosure,
  type PronunciationReferenceClientEntry,
} from "./pronunciation-reference-view";

const FIXED_NOW = () => new Date("2026-12-23T12:00:00.000Z");
const FIXED_RETRIEVED_AT = "2026-12-23T12:00:00.000Z";

const CMUDICT_FIXTURE = `hello HH AH0 L OW1
water W AO1 T ER0
record R AH0 K AO1 R D
record(2) R EH1 K ER0 D`;

const VALID_AUDIO_LICENSE: LicenseInfo = {
  id: "CC-BY-SA-3.0",
  name: "Creative Commons Attribution-ShareAlike 3.0 Unported",
  url: available("https://creativecommons.org/licenses/by-sa/3.0/"),
  shareAlike: true,
};

const VALID_AUDIO_ATTRIBUTION: AttributionInfo = {
  text: "Dvortygirl — own work",
  author: available("Dvortygirl"),
  url: available("https://commons.wikimedia.org/wiki/User:Dvortygirl"),
};

function validAudioFile(url: string): ReferenceAudioFile {
  return {
    url,
    mimeType: available("application/ogg"),
    sourcePageUrl: available("https://commons.wikimedia.org/wiki/File:En-us-water.ogg"),
    license: available(VALID_AUDIO_LICENSE),
    attribution: available(VALID_AUDIO_ATTRIBUTION),
  };
}

function candidateEntry(options: {
  id: string;
  word: string;
  ipa: string;
  variant?: string;
  originalLabel?: string;
  audio?: readonly ReferenceAudioFile[] | "absent";
}): PronunciationReferenceEntry {
  const sourceUrl = `https://en.wiktionary.org/wiki/${encodeURIComponent(options.word)}`;
  return parsePronunciationReference({
    id: options.id,
    word: options.word,
    grammaticalVariant: options.variant ? available(options.variant) : absent("not_in_source"),
    sense: absent("not_in_source"),
    accent: options.originalLabel
      ? classifyAccent(available(options.originalLabel))
      : {
          originalLabel: absent("not_in_source"),
          classification: absent("not_in_source"),
        },
    transcription: available({
      ipa: options.ipa,
      type: available("phonemic"),
      raw: options.ipa,
      normalizationVersion: available(WIKTIONARY_IPA_NORMALIZATION_VERSION),
    }),
    syllables: absent("not_supported"),
    stress: absent("not_supported"),
    audio:
      options.audio && options.audio !== "absent"
        ? available(options.audio)
        : absent("not_in_source"),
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

function createFakeProvider(
  handler: (
    word: string,
  ) => readonly PronunciationReferenceEntry[] | Promise<readonly PronunciationReferenceEntry[]>,
): PronunciationReferenceProvider & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    async lookup(word: string) {
      calls.push(word);
      return await handler(word);
    },
  };
}

function createService(options: {
  wiktionaryEntries?: readonly PronunciationReferenceEntry[];
  wiktionaryError?: Error;
  cmudict?: boolean;
  cmudictFixture?: string;
  cmudictError?: Error;
}) {
  const wiktionary = createFakeProvider(async () => {
    if (options.wiktionaryError) throw options.wiktionaryError;
    return options.wiktionaryEntries ?? [];
  });
  return {
    wiktionary,
    service: createPronunciationReferenceService({
      wiktionary,
      cmudict: options.cmudict === false ? false : undefined,
      loadCmudictDictionary: async () => {
        if (options.cmudictError) throw options.cmudictError;
        return parseCmudictDictionary(options.cmudictFixture ?? CMUDICT_FIXTURE);
      },
      now: FIXED_NOW,
    }),
  };
}

describe("documentary reference server input and authentication", () => {
  test("validates and normalizes lookup inputs with Zod", () => {
    assert.throws(() => parsePronunciationReferenceLookupInput(null), ZodError);
    assert.throws(() => parsePronunciationReferenceLookupInput({ word: "   " }), ZodError);
    assert.throws(
      () => parsePronunciationReferenceLookupInput({ word: "a".repeat(101) }),
      ZodError,
    );
    assert.throws(
      () => parsePronunciationReferenceLookupInput({ word: "water", accent: "british" }),
      ZodError,
    );
    assert.throws(
      () => parsePronunciationReferenceLookupInput({ word: "water", extra: true }),
      ZodError,
    );
    assert.deepEqual(
      parsePronunciationReferenceLookupInput({
        word: "  record  ",
        accent: "ssbe",
        grammaticalVariant: "  verb ",
        sense: " noun sense ",
      }),
      {
        word: "record",
        accent: "ssbe",
        grammaticalVariant: "verb",
        sense: "noun sense",
      },
    );
  });

  test("requires an authenticated user id before touching the reference service", async () => {
    let calls = 0;
    const service: PronunciationReferenceService = {
      async lookup() {
        calls += 1;
        throw new Error("should not be called");
      },
    };

    await assert.rejects(
      () =>
        executeAuthenticatedPronunciationReferenceLookup({
          userId: null,
          input: { word: "water" },
          service,
        }),
      (error: unknown) =>
        error instanceof PronunciationReferenceUnauthorizedError &&
        error.message === "Unauthorized",
    );
    await assert.rejects(
      () =>
        executeAuthenticatedPronunciationReferenceLookup({
          userId: "   ",
          input: { word: "water" },
          service,
        }),
      PronunciationReferenceUnauthorizedError,
    );
    await assert.rejects(
      () =>
        executeAuthenticatedPronunciationReferenceLookup({
          userId: "user-1",
          input: { word: " " },
          service,
        }),
      ZodError,
    );
    assert.equal(calls, 0);
  });
});

describe("documentary reference server serialization", () => {
  test("returns a simple Wiktionary candidate reference while preserving provenance and audio", async () => {
    const url = "https://upload.wikimedia.org/wikipedia/commons/example/En-us-water.ogg";
    const entry = candidateEntry({
      id: "wiktionary-water-1",
      word: "water",
      ipa: "/ˈwɔː.tə/",
      originalLabel: "RP",
      audio: [validAudioFile(url)],
    });
    const { service } = createService({ wiktionaryEntries: [entry], cmudict: false });

    const result = await executeAuthenticatedPronunciationReferenceLookup({
      userId: "user-1",
      input: { word: "  water  " },
      service,
    });

    assert.equal(result.status, "resolved");
    assert.equal(result.word, "water");
    assert.equal(result.resolvedEntryId, entry.id);
    assert.equal(result.ambiguousCandidateIds.length, 0);
    assert.equal(result.entries.length, 1);

    const clientEntry = result.entries[0];
    assert.equal(clientEntry.validation.state, "candidate_reference");
    assert.equal(clientEntry.validation.method, "unvalidated_import");
    assert.equal(clientEntry.transcription?.ipa, "/ˈwɔː.tə/");
    assert.equal(clientEntry.source.provider, "wiktionary");
    assert.match(clientEntry.source.providerLabel, /Wiktionary/);
    assert.equal(clientEntry.source.sourceUrl, entry.source.sourceUrl);
    assert.equal(clientEntry.source.license?.id, "CC-BY-SA-4.0");
    assert.equal(clientEntry.source.attribution?.text.includes("Wiktionary"), true);
    assert.equal(clientEntry.accent.originalLabel, "RP");
    assert.equal(clientEntry.accent.targetAccent, null);
    assert.equal(clientEntry.accent.classification, "unclassified");
    assert.equal(clientEntry.audio.status, "available");
    if (clientEntry.audio.status === "available") {
      assert.equal(clientEntry.audio.files.length, 1);
      assert.equal(clientEntry.audio.files[0].url, url);
      assert.equal(clientEntry.audio.files[0].license.id, "CC-BY-SA-3.0");
      assert.equal(clientEntry.audio.files[0].attribution.text, "Dvortygirl — own work");
    }

    const disclosure = getPronunciationReferenceValidationDisclosure(clientEntry.validation.state);
    assert.equal(disclosure.verified, false);
    assert.match(disclosure.label, /not verified/i);
    assert.equal("analysis" in clientEntry, false);
    assert.equal(JSON.stringify(result).includes("ipaSuggestion"), false);
  });

  test("returns CMUdict as a derived reference without promoting it or leaking dictionary data", async () => {
    const { service } = createService({ wiktionaryEntries: [], cmudictFixture: CMUDICT_FIXTURE });

    const result = await executeAuthenticatedPronunciationReferenceLookup({
      userId: "user-1",
      input: { word: "water" },
      service,
    });

    assert.equal(result.status, "resolved");
    assert.equal(result.entries.length, 1);
    const entry = result.entries[0];
    assert.equal(entry.validation.state, "derived_reference");
    assert.equal(entry.validation.method, "derived_conversion");
    assert.equal(entry.source.provider, "cmudict");
    assert.match(entry.source.providerLabel, /CMUdict/);
    assert.equal(entry.audio.status, "absent");
    assert.equal(entry.accent.classification, "absent");
    assert.equal(entry.accent.targetAccent, null);
    assert.equal(Boolean(entry.transcription?.ipa.length), true);

    const disclosure = getPronunciationReferenceValidationDisclosure(entry.validation.state);
    assert.equal(disclosure.verified, false);
    assert.match(disclosure.label, /not verified/i);

    const serialized = JSON.stringify(result);
    assert.equal(serialized.includes("W AO1 T ER0"), false);
    assert.equal(serialized.includes("HH AH0 L OW1"), false);
    assert.equal(serialized.includes("entryCount"), true);
  });

  test("preserves candidate state and marks an unclassified accent without inventing US/UK", async () => {
    const entry = candidateEntry({
      id: "wiktionary-thorough-1",
      word: "thorough",
      ipa: "/ˈθʌɹə/",
      originalLabel: "RP",
    });
    const { service } = createService({ wiktionaryEntries: [entry], cmudict: false });

    const result = await lookupPronunciationReferenceWithService(service, {
      word: "thorough",
    });

    assert.equal(result.status, "resolved");
    assert.equal(result.entries[0].validation.state, "candidate_reference");
    assert.equal(result.entries[0].accent.targetAccent, null);
    assert.equal(result.entries[0].accent.unclassifiedReason, "unrecognized_label");

    const accent = describePronunciationReferenceAccent(result.entries[0].accent);
    assert.equal(accent.classified, false);
    assert.equal(accent.label, "Accent not classified");
    assert.match(accent.detail ?? "", /RP/);
    assert.match(accent.detail ?? "", /not automatically mapped/);
  });

  test("reports an unlicensed audio file as unusable and removes its URL from the payload", async () => {
    const url = "https://upload.wikimedia.org/wikipedia/commons/example/unlicensed-audio.ogg";
    const entry = candidateEntry({
      id: "wiktionary-water-unlicensed",
      word: "water",
      ipa: "/ˈwɔː.tə/",
      audio: [
        {
          ...validAudioFile(url),
          license: available({
            id: "unknown",
            name: "Unknown",
            url: absent("not_supported"),
            shareAlike: false,
          }),
        },
      ],
    });
    const { service } = createService({ wiktionaryEntries: [entry], cmudict: false });

    const result = await lookupPronunciationReferenceWithService(service, {
      word: "water",
    });

    assert.equal(result.status, "resolved");
    assert.equal(result.entries[0].audio.status, "unusable");
    assert.equal(JSON.stringify(result).includes("unlicensed-audio.ogg"), false);
  });

  test("keeps source entries without audio explicit", async () => {
    const entry = candidateEntry({
      id: "wiktionary-water-no-audio",
      word: "water",
      ipa: "/ˈwɔ.tɚ/",
      audio: "absent",
    });
    const { service } = createService({ wiktionaryEntries: [entry], cmudict: false });

    const result = await lookupPronunciationReferenceWithService(service, {
      word: "water",
    });

    assert.equal(result.status, "resolved");
    assert.deepEqual(result.entries[0].audio, {
      status: "absent",
      reason: "not_in_source",
    });
  });

  test("returns all homograph variants as ambiguous and resolves only with context", async () => {
    const noun = candidateEntry({
      id: "wiktionary-record-noun",
      word: "record",
      ipa: "/ˈɹɛk.ɚd/",
      variant: "noun",
      originalLabel: "GA",
    });
    const verb = candidateEntry({
      id: "wiktionary-record-verb",
      word: "record",
      ipa: "/ɹɪˈkɔɹd/",
      variant: "verb",
      originalLabel: "GA",
    });
    const { service } = createService({ wiktionaryEntries: [noun, verb], cmudict: false });

    const ambiguous = await lookupPronunciationReferenceWithService(service, {
      word: "record",
    });
    assert.equal(ambiguous.status, "ambiguous");
    assert.equal(ambiguous.resolvedEntryId, null);
    assert.deepEqual(ambiguous.ambiguousCandidateIds, [
      "wiktionary-record-noun",
      "wiktionary-record-verb",
    ]);
    assert.deepEqual(
      ambiguous.entries.map((entry) => entry.grammaticalVariant),
      ["noun", "verb"],
    );
    assert.deepEqual(
      ambiguous.entries.map((entry) => entry.accent.originalLabel),
      ["GA", "GA"],
    );
    assert.deepEqual(
      ambiguous.entries.map((entry) => entry.accent.targetAccent),
      [null, null],
    );

    const resolved = await lookupPronunciationReferenceWithService(service, {
      word: "record",
      grammaticalVariant: "verb",
    });
    assert.equal(resolved.status, "resolved");
    assert.equal(resolved.resolvedEntryId, "wiktionary-record-verb");
    assert.equal(resolved.entries.length, 2);
    assert.equal(resolved.entries[0].grammaticalVariant, "noun");
    assert.equal(resolved.entries[1].grammaticalVariant, "verb");
  });

  test("keeps the available provider when one provider fails", async () => {
    const { service } = createService({
      wiktionaryError: new WiktionaryPronunciationProviderError("http_error"),
      cmudictFixture: CMUDICT_FIXTURE,
    });

    const result = await lookupPronunciationReferenceWithService(service, {
      word: "water",
    });

    assert.equal(result.status, "resolved");
    assert.equal(result.entries.length, 1);
    assert.equal(result.entries[0].source.provider, "cmudict");
    assert.equal(result.entries[0].validation.state, "derived_reference");
    const providers = result.providers.map((provider) => [
      provider.provider,
      provider.status,
      provider.error?.code ?? null,
    ]);
    assert.deepEqual(providers, [
      ["wiktionary", "error", "provider_unavailable"],
      ["cmudict", "results", null],
    ]);
    assert.match(
      result.issues.join(" "),
      /Wiktionary pronunciation lookup is temporarily unavailable/,
    );
  });

  test("returns unavailable when both providers fail, with safe messages only", async () => {
    const { service } = createService({
      wiktionaryError: new WiktionaryPronunciationProviderError("timeout"),
      cmudictError: new CmudictPronunciationProviderError("dictionary_unavailable"),
    });

    const result = await lookupPronunciationReferenceWithService(service, {
      word: "water",
    });

    assert.equal(result.status, "unavailable");
    assert.equal(result.word, "water");
    assert.deepEqual(result.entries, []);
    assert.equal(result.resolvedEntryId, null);
    assert.deepEqual(
      result.providers.map((provider) => [
        provider.provider,
        provider.status,
        provider.error?.code,
      ]),
      [
        ["wiktionary", "error", "provider_unavailable"],
        ["cmudict", "error", "provider_unavailable"],
      ],
    );
    assert.equal(result.issues.length, 2);
    assert.equal(
      result.issues.some((issue) =>
        /Wiktionary pronunciation lookup is temporarily unavailable/.test(issue),
      ),
      true,
    );
    assert.equal(
      result.issues.some((issue) =>
        /CMUdict pronunciation lookup is temporarily unavailable/.test(issue),
      ),
      true,
    );
  });

  test("returns a safe server error without leaking internal exceptions", async () => {
    const service: PronunciationReferenceService = {
      async lookup() {
        throw new Error("SECRET_INTERNAL_CMUDICT_PATH_123");
      },
    };

    const result = await lookupPronunciationReferenceWithService(service, {
      word: "  water ",
    });

    assert.equal(result.status, "error");
    assert.equal(result.word, "water");
    assert.deepEqual(result.entries, []);
    assert.equal(result.issues.length, 1);
    assert.equal(JSON.stringify(result).includes("SECRET_INTERNAL"), false);
    assert.equal(JSON.stringify(result).includes("CMUDICT_PATH"), false);
  });
});

describe("server CMUdict static asset loading", () => {
  test("loads the local dictionary through the Cloudflare ASSETS binding", async () => {
    const paths: string[] = [];
    let originFetchCalls = 0;
    const dictionary = await loadCmudictDictionaryFromServerAsset({
      requestUrl: "https://app.example/pronunciation",
      assetsFetch: async (request) => {
        paths.push(new URL(request.url).pathname);
        return new Response(CMUDICT_FIXTURE, {
          status: 200,
          headers: { "Content-Type": "text/plain" },
        });
      },
      fetchImpl: (async () => {
        originFetchCalls += 1;
        throw new Error("should not fall back");
      }) as typeof fetch,
    });

    assert.deepEqual(paths, ["/data/cmudict/cmudict.dict"]);
    assert.equal(originFetchCalls, 0);
    assert.equal(dictionary.entries.has("water"), true);
  });

  test("falls back to the same-origin server asset URL when ASSETS is unavailable", async () => {
    const urls: string[] = [];
    const dictionary = await loadCmudictDictionaryFromServerAsset({
      requestUrl: "https://app.example/pronunciation",
      assetsFetch: async () => new Response("missing", { status: 404 }),
      fetchImpl: (async (input: RequestInfo | URL) => {
        urls.push(String(input));
        return new Response(CMUDICT_FIXTURE, { status: 200 });
      }) as typeof fetch,
    });

    assert.deepEqual(urls, ["https://app.example/data/cmudict/cmudict.dict"]);
    assert.equal(dictionary.entries.has("water"), true);
  });

  test("maps an unavailable server asset to dictionary_unavailable", async () => {
    await assert.rejects(
      () =>
        loadCmudictDictionaryFromServerAsset({
          requestUrl: "https://app.example/pronunciation",
          assetsFetch: async () => new Response("missing", { status: 500 }),
          fetchImpl: (async () => new Response("missing", { status: 500 })) as typeof fetch,
        }),
      (error: unknown) =>
        error instanceof CmudictPronunciationProviderError &&
        error.code === "dictionary_unavailable",
    );
  });
});

describe("documentary reference validation labels", () => {
  test("never labels candidate or derived references as verified", () => {
    const candidate = getPronunciationReferenceValidationDisclosure("candidate_reference");
    const derived = getPronunciationReferenceValidationDisclosure("derived_reference");
    const verified = getPronunciationReferenceValidationDisclosure("verified_reference");

    assert.equal(candidate.verified, false);
    assert.match(candidate.label, /not verified/i);
    assert.equal(derived.verified, false);
    assert.match(derived.label, /not verified/i);
    assert.equal(verified.verified, true);
    assert.equal(verified.label, "Verified reference");
  });

  test("describes only explicitly classified accents as US/UK", () => {
    const classified = describePronunciationReferenceAccent({
      originalLabel: "GA",
      targetAccent: "general_american",
      classification: "classified",
      unclassifiedReason: null,
    });
    assert.equal(classified.classified, true);
    assert.equal(classified.label, "General American (US)");
    assert.match(classified.detail ?? "", /Source label: GA/);

    const absentAccent: PronunciationReferenceClientEntry["accent"] = {
      originalLabel: null,
      targetAccent: null,
      classification: "absent",
      unclassifiedReason: null,
    };
    const description = describePronunciationReferenceAccent(absentAccent);
    assert.equal(description.classified, false);
    assert.equal(description.label, "Accent not provided");
  });
});
