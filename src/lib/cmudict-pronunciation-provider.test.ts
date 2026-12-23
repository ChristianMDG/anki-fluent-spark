import { describe, it as test } from "node:test";
import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  ARPABET_CONSONANT_BASES,
  ARPABET_TO_IPA_NORMALIZATION_VERSION,
  ARPABET_TO_IPA_PHONEMES,
  ARPABET_TO_IPA_TRANSFORMATION_ID,
  ARPABET_TO_IPA_VERSION,
  ARPABET_VOWEL_BASES,
  CMUDICT_DICTIONARY_SHA256,
  CMUDICT_LOCAL_ASSET_URL,
  CMUDICT_SOURCE_ATTRIBUTION,
  CMUDICT_SOURCE_COMMIT,
  CMUDICT_SOURCE_COMMIT_DATE,
  CMUDICT_SOURCE_LICENSE,
  CMUDICT_SOURCE_REVISION,
  CMUDICT_SOURCE_URL,
  CmudictPronunciationProviderError,
  analyzeArpabetStress,
  convertArpabetToIpa,
  createCmudictPronunciationProvider,
  createCmudictPronunciationProviderFromLocalAsset,
  loadCmudictDictionaryFromLocalAsset,
  lookupCmudictPronunciation,
  parseCmudictDictionary,
} from "./cmudict-pronunciation-provider";
import {
  absent,
  available,
  parsePronunciationReference,
  resolvePronunciationReference,
  toVerifiedPronunciationIpa,
  type PronunciationReferenceEntry,
} from "./pronunciation-reference";

const FIXED_NOW = () => new Date("2026-12-23T12:00:00.000Z");
const FIXED_RETRIEVED_AT = "2026-12-23T12:00:00.000Z";

/**
 * Exact excerpts observed in the official CMUdict snapshot bundled at
 * `public/data/cmudict/cmudict.dict` (commit 74790861f652b15e4ac49015a90074ad62a27690).
 * No synthetic dictionary entries are used in this fixture.
 */
const OBSERVED_CMUDICT_FIXTURE = `aalborg AO1 L B AO0 R G # place, danish
aalborg(2) AA1 L B AO0 R G
ab AE1 B
ab(2) EY1 B IY1
accredit AH0 K R EH2 D AH0 T
and AH0 N D
and(2) AE1 N D
cat K AE1 T
church CH ER1 CH
dog D AO1 G
exclamation EH2 K S K L AH0 M EY1 SH AH0 N
hello HH AH0 L OW1
hello(2) HH EH0 L OW1
judge JH AH1 JH
live L AY1 V
live(2) L IH1 V
measure M EH1 ZH ER0
read R EH1 D
read(2) R IY1 D
record R AH0 K AO1 R D
record(2) R EH1 K ER0 D
record(3) R IH0 K AO1 R D
thing TH IH1 NG
thorough TH ER1 OW0
thorough(2) TH AO1 R OW0
water W AO1 T ER0
yes Y EH1 S`;

// Constructed fixture for malformed CMUdict records and parser diagnostics.
const INVALID_CMUDICT_FIXTURE = `# comment ignored
valid AE1 B
broken NOT_A_PHONE
malformed
badstress B AE9 T
dup AE1 B
dup AE1 B
bad(0) AE1 B`;

function createFixtureProvider(
  options: Parameters<typeof createCmudictPronunciationProvider>[0] = {},
) {
  return createCmudictPronunciationProvider({
    dictionaryText: OBSERVED_CMUDICT_FIXTURE,
    now: FIXED_NOW,
    ...options,
  });
}

async function captureProviderError(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof CmudictPronunciationProviderError);
    return error;
  }
  assert.fail("Expected the CMUdict provider call to reject.");
}

function ipaOf(entry: PronunciationReferenceEntry): string {
  assert.equal(entry.transcription.state, "available");
  if (entry.transcription.state !== "available") return "";
  return entry.transcription.value.ipa;
}

function rawOf(entry: PronunciationReferenceEntry): string {
  assert.equal(entry.transcription.state, "available");
  if (entry.transcription.state !== "available") return "";
  return entry.transcription.value.raw;
}

describe("local CMUdict asset and parser", () => {
  test("ships the documented official CMUdict snapshot with its BSD license", () => {
    const dictionaryPath = fileURLToPath(
      new URL("../../public/data/cmudict/cmudict.dict", import.meta.url),
    );
    const licensePath = fileURLToPath(
      new URL("../../public/data/cmudict/LICENSE", import.meta.url),
    );
    const sourcePath = fileURLToPath(
      new URL("../../public/data/cmudict/SOURCE.json", import.meta.url),
    );
    const dictionaryBuffer = readFileSync(dictionaryPath);
    const licenseText = readFileSync(licensePath, "utf8");
    const source = JSON.parse(readFileSync(sourcePath, "utf8")) as Record<string, unknown>;

    const actualHash = createHash("sha256").update(dictionaryBuffer).digest("hex");
    assert.equal(actualHash, CMUDICT_DICTIONARY_SHA256);
    assert.equal(source.repository, CMUDICT_SOURCE_URL);
    assert.equal(source.commit, CMUDICT_SOURCE_COMMIT);
    assert.equal(source.commitDate, CMUDICT_SOURCE_COMMIT_DATE);
    assert.equal(source.sourceFileSha256, CMUDICT_DICTIONARY_SHA256);
    assert.equal(source.license, "BSD-2-Clause");
    assert.match(licenseText, /Redistribution and use in source and binary forms/);
    assert.match(licenseText, /Redistributions of source code must retain/);
    assert.match(licenseText, /Redistributions in binary form must reproduce/);
    assert.match(licenseText, /Carnegie Mellon University/);
    assert.equal(CMUDICT_LOCAL_ASSET_URL, "/data/cmudict/cmudict.dict");
  });

  test("parses the full bundled dictionary and preserves observed entries and variants", () => {
    const dictionaryText = readFileSync(
      new URL("../../public/data/cmudict/cmudict.dict", import.meta.url),
      "utf8",
    );
    const dictionary = parseCmudictDictionary(dictionaryText);

    assert.equal(dictionary.entryCount, 135166);
    assert.equal(dictionary.wordCount, 126052);
    assert.deepEqual(dictionary.issues, []);

    const recordVariants = dictionary.entries.get("record");
    assert.ok(recordVariants);
    assert.deepEqual(
      recordVariants.map((variant) => [variant.sourceWord, variant.order, variant.rawArpabet]),
      [
        ["record", 1, "R AH0 K AO1 R D"],
        ["record(2)", 2, "R EH1 K ER0 D"],
        ["record(3)", 3, "R IH0 K AO1 R D"],
      ],
    );

    const aalborg = dictionary.entries.get("aalborg");
    assert.ok(aalborg);
    assert.equal(aalborg[0].rawArpabet, "AO1 L B AO0 R G");
    assert.equal(aalborg[0].sourceWord, "aalborg");
  });

  test("loads only the injected local static asset and rejects unavailable or empty assets safely", async () => {
    const calls: Array<{ url: string; method: string | undefined; accept: string | undefined }> =
      [];
    const dictionary = await loadCmudictDictionaryFromLocalAsset({
      fetch: async (url, init) => {
        calls.push({
          url,
          method: init?.method,
          accept: init?.headers?.Accept,
        });
        return new Response(OBSERVED_CMUDICT_FIXTURE, { status: 200 });
      },
    });

    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, CMUDICT_LOCAL_ASSET_URL);
    assert.equal(calls[0].method, "GET");
    assert.equal(calls[0].accept, "text/plain");
    assert.equal(dictionary.entryCount, 27);

    const unavailable = await captureProviderError(
      loadCmudictDictionaryFromLocalAsset({
        fetch: async () => new Response("RAW_LOCAL_ERROR_BODY", { status: 404 }),
      }),
    );
    assert.equal(unavailable.code, "dictionary_unavailable");
    assert.equal(unavailable.message.includes("RAW_LOCAL_ERROR_BODY"), false);
    assert.equal(unavailable.message.includes("404"), false);

    const networkFailure = await captureProviderError(
      loadCmudictDictionaryFromLocalAsset({
        fetch: async () => {
          throw new Error("RAW_LOCAL_FETCH_SECRET");
        },
      }),
    );
    assert.equal(networkFailure.code, "dictionary_unavailable");
    assert.equal(networkFailure.message.includes("RAW_LOCAL_FETCH_SECRET"), false);

    const emptyAsset = await captureProviderError(
      loadCmudictDictionaryFromLocalAsset({
        fetch: async () => new Response("# only a comment\n", { status: 200 }),
      }),
    );
    assert.equal(emptyAsset.code, "invalid_dictionary");
  });

  test("rejects malformed dictionary records and unsupported phonemes without approximations", async () => {
    const dictionary = parseCmudictDictionary(INVALID_CMUDICT_FIXTURE);
    assert.equal(dictionary.entryCount, 2);
    assert.equal(dictionary.wordCount, 2);
    assert.deepEqual(dictionary.issues, [
      { lineNumber: 3, reason: "invalid_phoneme" },
      { lineNumber: 4, reason: "invalid_format" },
      { lineNumber: 5, reason: "invalid_phoneme" },
      { lineNumber: 7, reason: "duplicate_variant" },
      { lineNumber: 8, reason: "invalid_variant" },
    ]);

    const provider = createCmudictPronunciationProvider({
      dictionaryText: INVALID_CMUDICT_FIXTURE,
      now: FIXED_NOW,
    });
    assert.deepEqual(await provider.lookup("broken"), []);
    assert.deepEqual(await provider.lookup("badstress"), []);
    assert.deepEqual(await provider.lookup("malformed"), []);
    assert.deepEqual(await provider.lookup("bad"), []);

    const valid = await provider.lookup("valid");
    assert.equal(valid.length, 1);
    assert.equal(ipaOf(valid[0]), "/ˈæb/");

    assert.deepEqual(convertArpabetToIpa([]), {
      status: "unsupported",
      reason: "empty_phonemes",
      invalidSymbol: null,
    });
    assert.deepEqual(convertArpabetToIpa(["ZZ"]), {
      status: "unsupported",
      reason: "invalid_phoneme",
      invalidSymbol: "ZZ",
    });
    assert.deepEqual(convertArpabetToIpa(["B", "AE9", "T"]), {
      status: "unsupported",
      reason: "invalid_phoneme",
      invalidSymbol: "AE9",
    });
  });
});

describe("CMUdict lookups, variants and preserved ARPAbet", () => {
  test("finds existing words and normalizes lookup case and whitespace", async () => {
    const provider = createFixtureProvider();
    const lower = await provider.lookup("thorough");
    const mixed = await provider.lookup("  ThOrOuGh  ");

    assert.equal(lower.length, 2);
    assert.deepEqual(
      lower.map((entry) => [entry.id, rawOf(entry), ipaOf(entry)]),
      [
        ["cmudict-thorough-1", "TH ER1 OW0", "/ˈθɝoʊ/"],
        ["cmudict-thorough-2", "TH AO1 R OW0", "/ˈθɔɹoʊ/"],
      ],
    );
    assert.deepEqual(
      mixed.map((entry) => [entry.id, rawOf(entry), ipaOf(entry)]),
      lower.map((entry) => [entry.id, rawOf(entry), ipaOf(entry)]),
    );

    const convenience = await lookupCmudictPronunciation("hello", {
      dictionaryText: OBSERVED_CMUDICT_FIXTURE,
      now: FIXED_NOW,
    });
    assert.deepEqual(
      convenience.map((entry) => ipaOf(entry)),
      ["/həˈloʊ/", "/hɛˈloʊ/"],
    );
  });

  test("returns an empty list for an absent word and rejects an empty lookup word", async () => {
    const provider = createFixtureProvider();
    assert.deepEqual(await provider.lookup("zzzz-not-a-word"), []);

    const error = await captureProviderError(provider.lookup("   "));
    assert.equal(error.code, "invalid_word");
    assert.equal(error.message, "Enter a word to look up.");
  });

  test("returns every variant in source order without choosing a preferred one", async () => {
    const provider = createFixtureProvider();
    const entries = await provider.lookup("record");

    assert.deepEqual(
      entries.map((entry) => [entry.id, rawOf(entry), ipaOf(entry)]),
      [
        ["cmudict-record-1", "R AH0 K AO1 R D", "/ɹəˈkɔɹd/"],
        ["cmudict-record-2", "R EH1 K ER0 D", "/ˈɹɛkɚd/"],
        ["cmudict-record-3", "R IH0 K AO1 R D", "/ɹɪˈkɔɹd/"],
      ],
    );

    const resolution = resolvePronunciationReference(entries, { word: "record" });
    assert.equal(resolution.status, "ambiguous");
    if (resolution.status === "ambiguous") {
      assert.equal(resolution.candidates.length, 3);
      assert.deepEqual(
        resolution.candidates.map((entry) => entry.id),
        ["cmudict-record-1", "cmudict-record-2", "cmudict-record-3"],
      );
    }

    const live = await provider.lookup("live");
    assert.deepEqual(
      live.map((entry) => rawOf(entry)),
      ["L AY1 V", "L IH1 V"],
    );
  });

  test("retains exact source ARPAbet tokens, stress digits and comments are not phonetic data", async () => {
    const dictionary = parseCmudictDictionary(OBSERVED_CMUDICT_FIXTURE);
    const aalborg = dictionary.entries.get("aalborg");
    assert.ok(aalborg);
    assert.deepEqual(aalborg[0].arpabet, ["AO1", "L", "B", "AO0", "R", "G"]);
    assert.equal(aalborg[0].rawArpabet, "AO1 L B AO0 R G");
    assert.equal(aalborg[0].arpabet.includes("#"), false);
    assert.equal(aalborg[0].arpabet.includes("danish"), false);

    const provider = createFixtureProvider();
    const entries = await provider.lookup("exclamation");
    assert.equal(entries.length, 1);
    assert.equal(entries[0].transcription.state, "available");
    if (entries[0].transcription.state === "available") {
      assert.equal(entries[0].transcription.value.raw, "EH2 K S K L AH0 M EY1 SH AH0 N");
      assert.equal(entries[0].transcription.value.raw.includes("2"), true);
      assert.equal(entries[0].transcription.value.raw.includes("1"), true);
    }
  });
});

describe("stress extraction and ARPAbet-to-IPA conversion", () => {
  test("extracts primary stress into the contract stress field", async () => {
    const provider = createFixtureProvider();
    const thorough = await provider.lookup("thorough");
    assert.deepEqual(
      thorough[0].stress,
      available({
        primarySyllable: 0,
        secondarySyllables: [],
      }),
    );

    const hello = await provider.lookup("hello");
    assert.deepEqual(
      hello[0].stress,
      available({
        primarySyllable: 1,
        secondarySyllables: [],
      }),
    );
  });

  test("extracts secondary stress alongside primary stress", async () => {
    const provider = createFixtureProvider();
    const exclamation = await provider.lookup("exclamation");
    assert.deepEqual(
      exclamation[0].stress,
      available({
        primarySyllable: 2,
        secondarySyllables: [0],
      }),
    );

    assert.deepEqual(
      analyzeArpabetStress(["EH2", "K", "S", "K", "L", "AH0", "M", "EY1", "SH", "AH0", "N"]),
      {
        vowelNuclei: 4,
        primaryIndexes: [2],
        secondaryIndexes: [0],
      },
    );
  });

  test("reports absence of primary stress, secondary-only stress and incompatible multiple primary stress", async () => {
    const provider = createFixtureProvider();

    const andEntries = await provider.lookup("and");
    assert.equal(andEntries.length, 2);
    assert.deepEqual(andEntries[0].stress, absent("not_in_source"));
    assert.deepEqual(
      andEntries[1].stress,
      available({
        primarySyllable: 0,
        secondarySyllables: [],
      }),
    );
    assert.match(andEntries[0].validation.issues.join(" "), /No primary stress marker/);
    assert.deepEqual(andEntries[1].validation.issues, []);

    const accredit = await provider.lookup("accredit");
    assert.deepEqual(accredit[0].stress, absent("not_in_source"));
    assert.equal(ipaOf(accredit[0]), "/əˌkɹɛdət/");

    const abEntries = await provider.lookup("ab");
    assert.equal(abEntries.length, 2);
    assert.equal(rawOf(abEntries[1]), "EY1 B IY1");
    assert.equal(ipaOf(abEntries[1]), "/ˈeɪˈbi/");
    assert.deepEqual(abEntries[1].stress, absent("not_supported"));
    assert.match(abEntries[1].validation.issues.join(" "), /Multiple primary stress markers/);
  });

  test("converts simple phonemes to the documented broad IPA", async () => {
    assert.equal(ARPABET_VOWEL_BASES.length, 15);
    assert.equal(ARPABET_CONSONANT_BASES.length, 24);
    assert.equal(Object.keys(ARPABET_TO_IPA_PHONEMES).length, 39);
    assert.equal(ARPABET_TO_IPA_PHONEMES.TH, "θ");
    assert.equal(ARPABET_TO_IPA_PHONEMES.OW, "oʊ");
    assert.equal(ARPABET_TO_IPA_PHONEMES.ER, "ɝ");
    assert.equal(ARPABET_TO_IPA_PHONEMES.NG, "ŋ");
    assert.equal(ARPABET_TO_IPA_PHONEMES.G, "ɡ");

    const provider = createFixtureProvider();
    const expected: Array<[string, string]> = [
      ["cat", "/ˈkæt/"],
      ["dog", "/ˈdɔɡ/"],
      ["church", "/ˈtʃɝtʃ/"],
      ["judge", "/ˈdʒʌdʒ/"],
      ["thing", "/ˈθɪŋ/"],
      ["measure", "/ˈmɛʒɚ/"],
      ["yes", "/ˈjɛs/"],
      ["water", "/ˈwɔtɚ/"],
    ];
    for (const [word, ipa] of expected) {
      const entries = await provider.lookup(word);
      assert.equal(entries.length, 1, `${word} should have one fixture entry`);
      assert.equal(ipaOf(entries[0]), ipa, `${word} conversion mismatch`);
    }
  });

  test("converts multi-syllable words with stress marks on the right onset", async () => {
    const provider = createFixtureProvider();
    const cases: Array<[string, string]> = [
      ["hello", "/həˈloʊ/"],
      ["exclamation", "/ˌɛkskləˈmeɪʃən/"],
      ["record", "/ɹəˈkɔɹd/"],
      ["thorough", "/ˈθɝoʊ/"],
    ];
    for (const [word, expectedFirstIpa] of cases) {
      const entries = await provider.lookup(word);
      assert.equal(ipaOf(entries[0]), expectedFirstIpa);
    }
  });
});

describe("CMUdict provenance, licensing and contract compatibility", () => {
  test("emits derived_reference entries with transformation provenance and BSD-2-Clause source metadata", async () => {
    const provider = createFixtureProvider();
    const entries = await provider.lookup("thorough");

    for (const entry of entries) {
      const parsed = parsePronunciationReference(entry);
      assert.deepEqual(parsed, entry);
      assert.equal(parsed.validation.state, "derived_reference");
      assert.equal(parsed.validation.method, "derived_conversion");
      assert.deepEqual(parsed.validation.checkedAt, absent("not_applicable"));
      assert.deepEqual(
        parsed.validation.transformation,
        available({
          id: ARPABET_TO_IPA_TRANSFORMATION_ID,
          version: ARPABET_TO_IPA_VERSION,
        }),
      );
      assert.equal(parsed.syllables.state, "absent");
      if (parsed.syllables.state === "absent") {
        assert.equal(parsed.syllables.reason, "not_supported");
      }
      assert.equal(parsed.audio.state, "absent");
      if (parsed.audio.state === "absent") {
        assert.equal(parsed.audio.reason, "not_in_source");
      }
      assert.deepEqual(parsed.grammaticalVariant, absent("not_in_source"));
      assert.deepEqual(parsed.sense, absent("not_in_source"));
      assert.equal(parsed.transcription.state, "available");
      if (parsed.transcription.state === "available") {
        assert.deepEqual(parsed.transcription.value.type, available("phonemic"));
        assert.equal(parsed.transcription.value.normalizationVersion.state, "available");
        if (parsed.transcription.value.normalizationVersion.state === "available") {
          assert.equal(
            parsed.transcription.value.normalizationVersion.value,
            ARPABET_TO_IPA_NORMALIZATION_VERSION,
          );
        }
      }

      assert.equal(parsed.source.provider, "cmudict");
      assert.equal(parsed.source.sourceUrl, CMUDICT_SOURCE_URL);
      assert.deepEqual(parsed.source.revision, available(CMUDICT_SOURCE_REVISION));
      assert.equal(parsed.source.retrievedAt, FIXED_RETRIEVED_AT);
      assert.deepEqual(parsed.source.license, available(CMUDICT_SOURCE_LICENSE));
      assert.equal(parsed.source.license.state, "available");
      if (parsed.source.license.state === "available") {
        assert.equal(parsed.source.license.value.id, "BSD-2-Clause");
        assert.equal(parsed.source.license.value.shareAlike, false);
      }
      assert.deepEqual(parsed.source.attribution, available(CMUDICT_SOURCE_ATTRIBUTION));
      assert.equal(parsed.source.attribution.state, "available");
      if (parsed.source.attribution.state === "available") {
        assert.equal(parsed.source.attribution.value.text, "Carnegie Mellon University — CMUdict");
        assert.equal(parsed.source.attribution.value.author.state, "available");
      }
    }
  });

  test("never creates an SSBE or verified reference from CMUdict", async () => {
    const provider = createFixtureProvider();
    const entries = await provider.lookup("record");

    for (const entry of entries) {
      assert.deepEqual(entry.accent.originalLabel, absent("not_in_source"));
      assert.deepEqual(entry.accent.classification, absent("not_in_source"));
      assert.equal(entry.validation.state, "derived_reference");
      assert.equal(toVerifiedPronunciationIpa(entry, entry), null);
    }

    assert.equal(
      entries.some(
        (entry) =>
          entry.accent.classification.state === "available" &&
          entry.accent.classification.value.kind === "classified" &&
          entry.accent.classification.value.accent === "ssbe",
      ),
      false,
    );
    assert.equal(
      entries.some(
        (entry) =>
          entry.accent.classification.state === "available" &&
          entry.accent.classification.value.kind === "classified" &&
          entry.accent.classification.value.accent === "general_american",
      ),
      false,
    );

    assert.deepEqual(resolvePronunciationReference(entries, { word: "record", accent: "ssbe" }), {
      status: "not_found",
      word: "record",
    });
    assert.deepEqual(
      resolvePronunciationReference(entries, { word: "record", accent: "general_american" }),
      { status: "not_found", word: "record" },
    );
  });

  test("loads the dictionary once through the explicit local asset helper without a hidden cache", async () => {
    const calls: string[] = [];
    const provider = await createCmudictPronunciationProviderFromLocalAsset({
      now: FIXED_NOW,
      fetch: async (url) => {
        calls.push(url);
        return new Response(OBSERVED_CMUDICT_FIXTURE, { status: 200 });
      },
    });

    const entries = await provider.lookup("water");
    assert.equal(entries.length, 1);
    assert.equal(ipaOf(entries[0]), "/ˈwɔtɚ/");
    assert.deepEqual(calls, [CMUDICT_LOCAL_ASSET_URL]);

    const missingDictionary = await captureProviderError(
      Promise.resolve().then(() => createCmudictPronunciationProvider({ now: FIXED_NOW })),
    );
    assert.equal(missingDictionary.code, "dictionary_unavailable");

    const failedLookup = await captureProviderError(
      lookupCmudictPronunciation("water", {
        now: FIXED_NOW,
        fetch: async () => new Response("RAW_BODY", { status: 503 }),
      }),
    );
    assert.equal(failedLookup.code, "dictionary_unavailable");
    assert.equal(failedLookup.message.includes("RAW_BODY"), false);
  });
});
