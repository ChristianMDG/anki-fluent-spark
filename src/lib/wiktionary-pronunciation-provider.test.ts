import { describe, it as test } from "node:test";
import { strict as assert } from "node:assert";
import {
  COMMONS_API_URL,
  WIKTIONARY_API_URL,
  WIKTIONARY_TEXT_LICENSE,
  WiktionaryPronunciationProviderError,
  buildCommonsImageInfoRequest,
  buildWiktionaryParseRequest,
  createWiktionaryPronunciationProvider,
  type WiktionaryFetch,
  type WiktionaryPronunciationProviderOptions,
} from "./wiktionary-pronunciation-provider";
import {
  available,
  getExploitableAudioFiles,
  isExploitableAudioFile,
  parsePronunciationReference,
  resolvePronunciationReference,
  toVerifiedPronunciationIpa,
  type AccentMappingRule,
  type PronunciationReferenceEntry,
} from "./pronunciation-reference";

const FIXED_NOW = () => new Date("2026-12-23T12:00:00.000Z");

/**
 * Trimmed excerpts of real English Wiktionary pronunciation sections observed
 * through the official MediaWiki API. API envelopes and revision ids are
 * deterministic test fixtures, not extra encyclopedic content.
 */
// Observed excerpt: en.wiktionary.org/wiki/thorough (Pronunciation section)
const THOROUGH_WIKITEXT = `==English==
===Pronunciation===
* {{IPA|en|/ˈθʌɹə/|a=RP,SSB}}
* {{IPA|en|/ˈθʊɹə/|a=Northern England}}
* {{IPA|en|/ˈθʌɾə/|a=Scotland,Wales}}
* {{IPA|en|/ˈθʌɹoʊ/|a=GA}}
** {{audio|en|En-us-ne-thorough.ogg|a=US,non-hurry-furry}}
* {{IPA|en|/ˈθɝoʊ/|a=GA,Canada}}
`;

// Observed excerpt: en.wiktionary.org/wiki/comfortable (Pronunciation section)
const COMFORTABLE_WIKITEXT = `==English==
===Pronunciation===
* {{a|en|RP|SSB}}
** {{IPA|en|/ˈkʌm(p)f.tə.bəl/|/ˈkʌm.fə.tə.bəl/}}
* {{a|en|GA}}
** {{IPA|en|/ˈkʌmf.tə.bəl/|/ˈkʌm.fɚ.tə.bəl/}}
** {{audio|en|En-us-comfortable.ogg|a=California}}
===Adjective===
`;

// Observed excerpt: en.wiktionary.org/wiki/water (Pronunciation section)
const WATER_WIKITEXT = `==English==
===Pronunciation===
* {{a|en|UK}}
** {{IPA|en|/ˈwɔː.tə/|[ˈwo̞ː.tʰə]|a=RP}}
*** {{audio|en|En-uk-water.ogg|a=RP}}
* {{a|en|GA}}
** {{IPA|en|/ˈwɑ.tɚ/|[ˈwɑ.ɾɚ]|/ˈwɒ-/|[ˈwɒ-]|a=cot-caught}}
*** {{audio|en|En-us-water.ogg|a=US,cot-caught}}
`;

// Observed excerpt: en.wiktionary.org/wiki/record (homograph sections)
const RECORD_WIKITEXT = `==English==
===Etymology 1===
====Pronunciation====
* {{enPR|rĕkʹôrd|a=RP}}, {{IPA|en|/ˈɹɛk.ɔːd/}}
* {{enPR|rĕkʹərd|rĕkʹôrd|a=GA}}, {{IPA|en|/ˈɹɛk.ɚd/|/ˈɹɛk.oɹd/}}
** {{audio|en|en-us-record-noun.ogg|a=US}}
====Noun====
====Adjective====
===Etymology 2===
====Pronunciation====
* {{IPA|en|/ɹɪˈkɔːd/|/ɹə-/|a=RP}}
* {{IPA|en|/ɹəˈkoɹd/|/ɹɪ-/|/ɹi-/|a=GA}}
** {{audio|en|en-us-record-verb.ogg|IPA=/ɹiˈkoɹd/|a=US}}
====Verb====
`;

// Observed excerpt: en.wiktionary.org/wiki/present (Pronunciation section)
const PRESENT_WIKITEXT = `==English==
===Pronunciation===
* {{a|en|adjective|noun}}
** {{enPR|prĕzʹənt|a=RP,GA,CA}}, {{IPA|en|/ˈpɹɛz.ənt/}}
** {{IPA|en|/ˈpɹez.ənt/|a=AU,NZ}}
* {{a|en|verb}}
** {{enPR|prĭzĕnt'|a=RP}}, {{IPA|en|/pɹɪˈzɛnt/}}
** {{IPA|en|/pɹɪˈzɛnt/|a=GA}}
`;

interface CommonsFixturePage {
  title: string;
  url: string;
  mime: string;
  extmetadata: Record<string, { value: string }>;
}

function metadataFields(fields: Record<string, string>): Record<string, { value: string }> {
  return Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, { value }]));
}

function commonsPage(
  fileName: string,
  fields: Record<string, string>,
  url = `https://upload.wikimedia.org/wikipedia/commons/fixture/${encodeURIComponent(fileName)}`,
  mime = "application/ogg",
): CommonsFixturePage {
  return {
    title: `File:${fileName}`,
    url,
    mime,
    extmetadata: metadataFields(fields),
  };
}

// Observed Commons metadata values (upload.wikimedia.org URLs simplified).
const COMMONS_NE_THOROUGH = commonsPage(
  "En-us-ne-thorough.ogg",
  {
    LicenseShortName: "Public domain",
    UsageTerms: "Public domain",
    Artist: "Tharthan",
    Credit: "Own work",
  },
  "https://upload.wikimedia.org/wikipedia/commons/7/76/En-us-ne-thorough.ogg",
);

const COMMONS_COMFORTABLE = commonsPage(
  "En-us-comfortable.ogg",
  {
    LicenseShortName: "CC BY-SA 3.0",
    UsageTerms: "Creative Commons Attribution-Share Alike 3.0",
    LicenseUrl: "http://creativecommons.org/licenses/by-sa/3.0/",
    Artist: "Dvortygirl",
    Credit: "Own work",
  },
  "https://upload.wikimedia.org/wikipedia/commons/5/58/En-us-comfortable.ogg",
);

const COMMONS_UK_WATER = commonsPage(
  "En-uk-water.ogg",
  {
    LicenseShortName: "CC BY 3.0 us",
    UsageTerms: "Creative Commons Attribution 3.0 us",
    LicenseUrl: "https://creativecommons.org/licenses/by/3.0/us/deed.en",
    Artist: "Association Shtooka, Judith Franck",
    Credit: "Shtooka Project",
  },
  "https://upload.wikimedia.org/wikipedia/commons/1/1a/En-uk-water.ogg",
);

const COMMONS_US_WATER = commonsPage(
  "En-us-water.ogg",
  {
    LicenseShortName: "CC BY-SA 3.0",
    UsageTerms: "Creative Commons Attribution-Share Alike 3.0",
    LicenseUrl: "http://creativecommons.org/licenses/by-sa/3.0/",
    Artist: "Dvortygirl",
    Credit: "Own work",
  },
  "https://upload.wikimedia.org/wikipedia/commons/b/bd/En-us-water.ogg",
);

const COMMONS_RECORD_NOUN = commonsPage(
  "en-us-record-noun.ogg",
  {
    LicenseShortName: "Public domain",
    UsageTerms: "Public domain",
    Artist: "Dvortygirl",
    Credit: "Own work",
  },
  "https://upload.wikimedia.org/wikipedia/commons/f/f3/En-us-record-noun.ogg",
);

const COMMONS_RECORD_VERB = commonsPage(
  "en-us-record-verb.ogg",
  {
    LicenseShortName: "Public domain",
    UsageTerms: "Public domain",
    Artist: "Dvortygirl",
    Credit: "Own work",
  },
  "https://upload.wikimedia.org/wikipedia/commons/4/4c/En-us-record-verb.ogg",
);

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

interface RecordedCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  signal: AbortSignal;
}

interface MockApiOptions {
  wikitext?: string;
  title?: string;
  revid?: number;
  wikiPayload?: unknown;
  wikiResult?: () => Response | Promise<Response>;
  commonsPages?: readonly CommonsFixturePage[];
  commonsPayload?: unknown;
  commonsResult?: () => Response | Promise<Response>;
}

function createMockApi(options: MockApiOptions = {}) {
  const calls: RecordedCall[] = [];
  const fetchImpl: WiktionaryFetch = async (input, init) => {
    calls.push({
      url: input,
      method: init.method,
      headers: init.headers,
      signal: init.signal,
    });
    const url = new URL(input);
    if (url.hostname === "en.wiktionary.org") {
      if (options.wikiResult) return options.wikiResult();
      if (options.wikiPayload !== undefined) return jsonResponse(options.wikiPayload);
      return jsonResponse({
        parse: {
          title: options.title ?? "test",
          pageid: 1,
          revid: options.revid ?? 900000001,
          wikitext: options.wikitext ?? "",
        },
      });
    }
    if (url.hostname === "commons.wikimedia.org") {
      if (options.commonsResult) return options.commonsResult();
      if (options.commonsPayload !== undefined) return jsonResponse(options.commonsPayload);
      return jsonResponse({
        query: {
          pages: (options.commonsPages ?? []).map((page) => ({
            title: page.title,
            imageinfo: [
              {
                url: page.url,
                mime: page.mime,
                extmetadata: page.extmetadata,
              },
            ],
          })),
        },
      });
    }
    throw new Error(`Unexpected test network host: ${url.hostname}`);
  };
  return { fetchImpl, calls };
}

function providerFor(
  apiOptions: MockApiOptions,
  providerOptions: WiktionaryPronunciationProviderOptions = {},
) {
  const mock = createMockApi(apiOptions);
  const provider = createWiktionaryPronunciationProvider({
    fetch: mock.fetchImpl,
    now: FIXED_NOW,
    timeoutMs: 200,
    ...providerOptions,
  });
  return { provider, calls: mock.calls };
}

async function captureProviderError(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof WiktionaryPronunciationProviderError);
    return error;
  }
  assert.fail("Expected the provider lookup to reject.");
}

function ipaOf(entry: PronunciationReferenceEntry): string {
  assert.equal(entry.transcription.state, "available");
  if (entry.transcription.state !== "available") return "";
  return entry.transcription.value.ipa;
}

function rawIpaOf(entry: PronunciationReferenceEntry): string {
  assert.equal(entry.transcription.state, "available");
  if (entry.transcription.state !== "available") return "";
  return entry.transcription.value.raw;
}

function originalLabelOf(entry: PronunciationReferenceEntry): string | null {
  if (entry.accent.originalLabel.state !== "available") return null;
  return entry.accent.originalLabel.value;
}

function variantOf(entry: PronunciationReferenceEntry): string | null {
  if (entry.grammaticalVariant.state !== "available") return null;
  return entry.grammaticalVariant.value;
}

function assertUnclassifiedAccent(entry: PronunciationReferenceEntry, expectedLabel: string) {
  assert.deepEqual(entry.accent.originalLabel, available(expectedLabel));
  assert.deepEqual(
    entry.accent.classification,
    available({
      kind: "unclassified",
      reason: "unrecognized_label",
    }),
  );
}

function firstAudioFile(entry: PronunciationReferenceEntry) {
  assert.equal(entry.audio.state, "available");
  if (entry.audio.state !== "available") return null;
  return entry.audio.value[0];
}

describe("Wiktionary request construction", () => {
  test("builds official MediaWiki parse and Commons imageinfo requests", () => {
    const parseRequest = buildWiktionaryParseRequest("thorough");
    const parseUrl = new URL(parseRequest.url);
    assert.equal(parseUrl.origin + parseUrl.pathname, WIKTIONARY_API_URL);
    assert.equal(parseUrl.searchParams.get("action"), "parse");
    assert.equal(parseUrl.searchParams.get("page"), "thorough");
    assert.equal(parseUrl.searchParams.get("prop"), "wikitext|revid");
    assert.equal(parseUrl.searchParams.get("format"), "json");
    assert.equal(parseUrl.searchParams.get("formatversion"), "2");
    assert.equal(parseUrl.searchParams.get("redirects"), "1");
    assert.equal(parseRequest.method, "GET");
    assert.ok(parseRequest.headers["User-Agent"]?.includes("anki-fluent-spark/1.0"));

    const commonsRequest = buildCommonsImageInfoRequest(
      [" File:En-uk-water.ogg ", "En-us-water.ogg", "En-uk-water.ogg"],
      { userAgent: "test-agent/1.0" },
    );
    const commonsUrl = new URL(commonsRequest.url);
    assert.equal(commonsUrl.origin + commonsUrl.pathname, COMMONS_API_URL);
    assert.equal(commonsUrl.searchParams.get("action"), "query");
    assert.equal(commonsUrl.searchParams.get("prop"), "imageinfo");
    assert.equal(commonsUrl.searchParams.get("iiprop"), "url|size|mime|extmetadata");
    assert.equal(
      commonsUrl.searchParams.get("titles"),
      "File:En-uk-water.ogg|File:En-us-water.ogg",
    );
    assert.equal(commonsRequest.headers["User-Agent"], "test-agent/1.0");
  });
});

describe("structural extraction from observed Wiktionary fixtures", () => {
  test("extracts US and UK IPA while preserving exact regional labels without auto-classification", async () => {
    const { provider, calls } = providerFor({
      wikitext: THOROUGH_WIKITEXT,
      title: "thorough",
      revid: 123456789,
      commonsPages: [COMMONS_NE_THOROUGH],
    });

    const entries = await provider.lookup("thorough");
    assert.equal(calls.length, 2);
    assert.equal(calls[0].method, "GET");
    assert.ok(calls[0].headers["User-Agent"]?.includes("anki-fluent-spark/1.0"));
    assert.equal(new URL(calls[0].url).hostname, "en.wiktionary.org");
    assert.equal(new URL(calls[1].url).hostname, "commons.wikimedia.org");
    assert.equal(new URL(calls[1].url).searchParams.get("titles"), "File:En-us-ne-thorough.ogg");
    assert.equal(
      calls.some((call) => new URL(call.url).hostname === "upload.wikimedia.org"),
      false,
    );

    const ukRp = entries.find(
      (entry) => ipaOf(entry) === "/ˈθʌɹə/" && originalLabelOf(entry) === "RP",
    );
    const ukSsb = entries.find(
      (entry) => ipaOf(entry) === "/ˈθʌɹə/" && originalLabelOf(entry) === "SSB",
    );
    const usGa = entries.find(
      (entry) => ipaOf(entry) === "/ˈθʌɹoʊ/" && originalLabelOf(entry) === "GA",
    );
    const canada = entries.find(
      (entry) => ipaOf(entry) === "/ˈθɝoʊ/" && originalLabelOf(entry) === "Canada",
    );

    assert.ok(ukRp, "RP entry missing");
    assert.ok(ukSsb, "SSB entry missing");
    assert.ok(usGa, "US GA entry missing");
    assert.ok(canada, "Canadian label entry missing");
    assertUnclassifiedAccent(ukRp, "RP");
    assertUnclassifiedAccent(ukSsb, "SSB");
    assertUnclassifiedAccent(usGa, "GA");
    assertUnclassifiedAccent(canada, "Canada");
    assert.equal(
      entries.filter(
        (entry) =>
          entry.accent.classification.state === "available" &&
          entry.accent.classification.value.kind === "classified",
      ).length,
      0,
    );

    const audioFile = firstAudioFile(usGa);
    assert.ok(audioFile);
    assert.equal(new URL(audioFile.url).hostname, "upload.wikimedia.org");
    assert.deepEqual(audioFile.license.state, "available");
    if (audioFile.license.state === "available") {
      assert.equal(audioFile.license.value.id, "PUBLIC-DOMAIN");
      assert.equal(audioFile.license.value.shareAlike, false);
    }
    assert.equal(audioFile.attribution.state, "available");
    if (audioFile.attribution.state === "available") {
      assert.match(audioFile.attribution.value.text, /Tharthan/);
    }
    assert.equal(isExploitableAudioFile(audioFile), true);
    assert.equal(getExploitableAudioFiles(usGa).length, 1);
  });

  test("extracts multiple pronunciations and attaches nested audio only to its parent item", async () => {
    const { provider } = providerFor({
      wikitext: COMFORTABLE_WIKITEXT,
      title: "comfortable",
      commonsPages: [COMMONS_COMFORTABLE],
    });

    const entries = await provider.lookup("comfortable");
    assert.equal(entries.length, 6);
    assert.deepEqual(
      new Set(entries.map((entry) => ipaOf(entry))),
      new Set(["/ˈkʌm(p)f.tə.bəl/", "/ˈkʌm.fə.tə.bəl/", "/ˈkʌmf.tə.bəl/", "/ˈkʌm.fɚ.tə.bəl/"]),
    );

    const gaEntries = entries.filter((entry) => originalLabelOf(entry) === "GA");
    const rpEntries = entries.filter((entry) => originalLabelOf(entry) === "RP");
    const ssbEntries = entries.filter((entry) => originalLabelOf(entry) === "SSB");
    assert.equal(gaEntries.length, 2);
    assert.equal(rpEntries.length, 2);
    assert.equal(ssbEntries.length, 2);
    assert.ok(gaEntries.every((entry) => entry.audio.state === "available"));
    assert.ok(rpEntries.every((entry) => entry.audio.state === "absent"));
    assert.ok(ssbEntries.every((entry) => entry.audio.state === "absent"));

    for (const entry of gaEntries) {
      const audioFile = firstAudioFile(entry);
      assert.ok(audioFile);
      assert.equal(audioFile.license.state, "available");
      if (audioFile.license.state === "available") {
        assert.equal(audioFile.license.value.id, "CC-BY-SA-3.0");
        assert.equal(audioFile.license.value.shareAlike, true);
        assert.equal(audioFile.license.value.url.state, "available");
      }
      assert.equal(audioFile.attribution.state, "available");
      if (audioFile.attribution.state === "available") {
        assert.match(audioFile.attribution.value.text, /Dvortygirl/);
      }
      assert.equal(getExploitableAudioFiles(entry).length, 1);
    }
  });

  test("keeps phonemic and phonetic transcriptions distinct and preserves per-file audio licenses", async () => {
    const { provider } = providerFor({
      wikitext: WATER_WIKITEXT,
      title: "water",
      commonsPages: [COMMONS_UK_WATER, COMMONS_US_WATER],
    });

    const entries = await provider.lookup("water");
    const ukPhonemic = entries.find(
      (entry) => rawIpaOf(entry) === "/ˈwɔː.tə/" && originalLabelOf(entry) === "RP",
    );
    const ukPhonetic = entries.find(
      (entry) => rawIpaOf(entry) === "[ˈwo̞ː.tʰə]" && originalLabelOf(entry) === "RP",
    );
    assert.ok(ukPhonemic);
    assert.ok(ukPhonetic);
    assert.equal(ukPhonemic.transcription.state, "available");
    if (ukPhonemic.transcription.state === "available") {
      assert.deepEqual(ukPhonemic.transcription.value.type, available("phonemic"));
    }
    assert.equal(ukPhonetic.transcription.state, "available");
    if (ukPhonetic.transcription.state === "available") {
      assert.deepEqual(ukPhonetic.transcription.value.type, available("phonetic"));
    }

    const ukAudio = firstAudioFile(ukPhonemic);
    assert.ok(ukAudio);
    assert.equal(ukAudio.license.state, "available");
    if (ukAudio.license.state === "available") {
      assert.equal(ukAudio.license.value.id, "CC-BY-3.0-US");
      assert.equal(ukAudio.license.value.shareAlike, false);
    }
    assert.equal(ukAudio.attribution.state, "available");
    if (ukAudio.attribution.state === "available") {
      assert.match(ukAudio.attribution.value.text, /Shtooka/);
    }

    const usEntry = entries.find(
      (entry) => rawIpaOf(entry) === "[ˈwɑ.ɾɚ]" && originalLabelOf(entry) === "cot-caught",
    );
    assert.ok(usEntry);
    const usAudio = firstAudioFile(usEntry);
    assert.ok(usAudio);
    assert.equal(usAudio.license.state, "available");
    if (usAudio.license.state === "available") {
      assert.equal(usAudio.license.value.id, "CC-BY-SA-3.0");
      assert.equal(usAudio.license.value.shareAlike, true);
    }
    assert.equal(
      usAudio.license.state === "available" &&
        ukAudio.license.state === "available" &&
        usAudio.license.value.id === ukAudio.license.value.id,
      false,
    );
    assert.match(usAudio.url, /En-us-water\.ogg$/);
    assert.match(ukAudio.url, /En-uk-water\.ogg$/);
  });

  test("classifies accents only through supplied explicit rules while keeping the original label", async () => {
    const rules: AccentMappingRule[] = [
      { id: "documented-ga", sourceLabel: "GA", accent: "general_american" },
      { id: "documented-rp", sourceLabel: "RP", accent: "ssbe" },
      { id: "documented-ssb", sourceLabel: "SSB", accent: "ssbe" },
    ];
    const { provider } = providerFor(
      {
        wikitext: THOROUGH_WIKITEXT,
        title: "thorough",
        commonsPages: [COMMONS_NE_THOROUGH],
      },
      { accentRules: rules },
    );

    const entries = await provider.lookup("thorough");
    const rp = entries.find(
      (entry) => ipaOf(entry) === "/ˈθʌɹə/" && originalLabelOf(entry) === "RP",
    );
    const ssb = entries.find(
      (entry) => ipaOf(entry) === "/ˈθʌɹə/" && originalLabelOf(entry) === "SSB",
    );
    const ga = entries.find(
      (entry) => ipaOf(entry) === "/ˈθʌɹoʊ/" && originalLabelOf(entry) === "GA",
    );
    assert.ok(rp && ssb && ga);
    assert.deepEqual(rp.accent, {
      originalLabel: available("RP"),
      classification: available({
        kind: "classified",
        accent: "ssbe",
        ruleId: "documented-rp",
      }),
    });
    assert.deepEqual(
      ssb.accent.classification,
      available({
        kind: "classified",
        accent: "ssbe",
        ruleId: "documented-ssb",
      }),
    );
    assert.deepEqual(
      ga.accent.classification,
      available({
        kind: "classified",
        accent: "general_american",
        ruleId: "documented-ga",
      }),
    );
    assertUnclassifiedAccent(
      entries.find((entry) => originalLabelOf(entry) === "Canada")!,
      "Canada",
    );

    // Even explicitly classified candidate entries never project to verified legacy data.
    assert.equal(toVerifiedPronunciationIpa(ga, rp), null);
  });

  test("preserves homograph grammatical variants without choosing a pronunciation", async () => {
    const { provider } = providerFor({
      wikitext: RECORD_WIKITEXT,
      title: "record",
      commonsPages: [COMMONS_RECORD_NOUN, COMMONS_RECORD_VERB],
    });

    const entries = await provider.lookup("record");
    const variants = new Set(entries.map(variantOf));
    assert.ok(variants.has("noun"));
    assert.ok(variants.has("adjective"));
    assert.ok(variants.has("verb"));

    const nounRp = entries.find(
      (entry) =>
        variantOf(entry) === "noun" &&
        ipaOf(entry) === "/ˈɹɛk.ɔːd/" &&
        originalLabelOf(entry) === "RP",
    );
    const nounGa = entries.find(
      (entry) =>
        variantOf(entry) === "noun" &&
        ipaOf(entry) === "/ˈɹɛk.ɚd/" &&
        originalLabelOf(entry) === "GA",
    );
    const verbGa = entries.find(
      (entry) =>
        variantOf(entry) === "verb" &&
        ipaOf(entry) === "/ɹəˈkoɹd/" &&
        originalLabelOf(entry) === "GA",
    );
    assert.ok(nounRp, "record noun RP entry missing");
    assert.ok(nounGa, "record noun GA entry missing");
    assert.ok(verbGa, "record verb GA entry missing");

    const nounAudio = firstAudioFile(nounGa);
    assert.ok(nounAudio);
    assert.match(nounAudio.url, /en-us-record-noun\.ogg$/i);
    const verbAudio = firstAudioFile(verbGa);
    assert.ok(verbAudio);
    assert.match(verbAudio.url, /en-us-record-verb\.ogg$/i);

    const unconstrained = resolvePronunciationReference(entries, { word: "record" });
    assert.equal(unconstrained.status, "ambiguous");

    const verbResolution = resolvePronunciationReference(entries, {
      word: "record",
      grammaticalVariant: "verb",
    });
    assert.equal(verbResolution.status, "ambiguous");
    if (verbResolution.status === "ambiguous") {
      assert.ok(verbResolution.candidates.length > 0);
      assert.ok(verbResolution.candidates.every((entry) => variantOf(entry) === "verb"));
    }

    const nounResolution = resolvePronunciationReference(entries, {
      word: "record",
      grammaticalVariant: "noun",
    });
    assert.equal(nounResolution.status, "ambiguous");
    if (nounResolution.status === "ambiguous") {
      assert.ok(nounResolution.candidates.length > 0);
      assert.ok(nounResolution.candidates.every((entry) => variantOf(entry) === "noun"));
    }
  });

  test("derives grammatical variants from observed label groups", async () => {
    const { provider } = providerFor({
      wikitext: PRESENT_WIKITEXT,
      title: "present",
    });
    const entries = await provider.lookup("present");

    const adjective = entries.find(
      (entry) =>
        variantOf(entry) === "adjective" &&
        ipaOf(entry) === "/ˈpɹɛz.ənt/" &&
        originalLabelOf(entry) === "RP",
    );
    const noun = entries.find(
      (entry) =>
        variantOf(entry) === "noun" &&
        ipaOf(entry) === "/ˈpɹɛz.ənt/" &&
        originalLabelOf(entry) === "GA",
    );
    const verb = entries.find(
      (entry) =>
        variantOf(entry) === "verb" &&
        ipaOf(entry) === "/pɹɪˈzɛnt/" &&
        originalLabelOf(entry) === "GA",
    );
    assert.ok(adjective, "present adjective entry missing");
    assert.ok(noun, "present noun entry missing");
    assert.ok(verb, "present verb entry missing");
    assert.equal(
      entries.some((entry) => variantOf(entry) === null),
      false,
    );
  });

  test("parses every English section and ignores other language sections", async () => {
    const { provider, calls } = providerFor({
      // Constructed fixture for the multi-section requirement.
      wikitext: `==English==
===Pronunciation===
* {{IPA|en|/wʌn/|a=First label}}
==French==
===Pronunciation===
* {{IPA|fr|/œ̃/}}
==English==
===Pronunciation===
* {{IPA|en|/tuː/|a=Second label}}
`,
      title: "sample",
    });

    const entries = await provider.lookup("sample");
    assert.equal(calls.length, 1);
    assert.deepEqual(entries.map((entry) => [ipaOf(entry), originalLabelOf(entry)]).sort(), [
      ["/tuː/", "Second label"],
      ["/wʌn/", "First label"],
    ]);
    assert.equal(
      entries.some((entry) => ipaOf(entry).includes("œ̃")),
      false,
    );
  });

  test("skips incomplete templates without inventing pronunciations or audio", async () => {
    const { provider, calls } = providerFor({
      // Constructed fixture for incomplete template handling.
      wikitext: `==English==
===Pronunciation===
* {{IPA|en}}
* {{IPA|en|not-delimited}}
* {{IPA|en|/ˈvæl.ɪd/|a=GA}}
** {{audio|en|}}
`,
      title: "incomplete",
    });

    const entries = await provider.lookup("incomplete");
    assert.equal(calls.length, 1);
    assert.equal(entries.length, 1);
    assert.equal(ipaOf(entries[0]), "/ˈvæl.ɪd/");
    assert.equal(originalLabelOf(entries[0]), "GA");
    assert.equal(entries[0].audio.state, "absent");
    const issueText = entries[0].validation.issues.join(" ");
    assert.match(issueText, /incomplete IPA value/i);
    assert.match(issueText, /incomplete audio template/i);
    assert.match(issueText, /no valid transcription/i);
  });

  test("rejects unlicensed audio and missing attribution as non-exploitable", async () => {
    const unclearLicense = commonsPage("Unclear.ogg", {
      LicenseShortName: "Unknown",
      UsageTerms: "Unknown",
      Artist: "Someone",
      Credit: "Own work",
    });
    const noAttribution = commonsPage("No-author.ogg", {
      LicenseShortName: "CC BY-SA 3.0",
      UsageTerms: "Creative Commons Attribution-Share Alike 3.0",
      LicenseUrl: "http://creativecommons.org/licenses/by-sa/3.0/",
      Artist: "",
      Credit: "Own work",
    });
    const { provider } = providerFor({
      // Constructed license/attribution fields for rejection coverage.
      wikitext: `==English==
===Pronunciation===
* {{IPA|en|/tɛst/|a=GA}}
** {{audio|en|Unclear.ogg|a=US}}
** {{audio|en|No-author.ogg|a=US}}
`,
      title: "test",
      commonsPages: [unclearLicense, noAttribution],
    });

    const entries = await provider.lookup("test");
    assert.equal(entries.length, 1);
    const entry = entries[0];
    assert.equal(entry.audio.state, "available");
    if (entry.audio.state !== "available") return;
    assert.equal(entry.audio.value.length, 2);

    const unclearFile = entry.audio.value.find((file) => file.url.includes("Unclear.ogg"));
    const noAuthorFile = entry.audio.value.find((file) => file.url.includes("No-author.ogg"));
    assert.ok(unclearFile && noAuthorFile);
    assert.equal(unclearFile.license.state, "unknown");
    if (unclearFile.license.state === "unknown") {
      assert.equal(unclearFile.license.reason, "invalid_source_data");
    }
    assert.equal(noAuthorFile.license.state, "available");
    assert.equal(noAuthorFile.attribution.state, "unknown");
    if (noAuthorFile.attribution.state === "unknown") {
      assert.equal(noAuthorFile.attribution.reason, "invalid_source_data");
    }
    assert.equal(isExploitableAudioFile(unclearFile), false);
    assert.equal(isExploitableAudioFile(noAuthorFile), false);
    assert.deepEqual(getExploitableAudioFiles(entry), []);
    assert.equal(entry.source.license.state, "available");
    const issueText = entry.validation.issues.join(" ");
    assert.match(issueText, /no identifiable license/i);
    assert.match(issueText, /no usable attribution/i);
  });
});

describe("provider errors and safe failure boundaries", () => {
  test("rejects empty words without making a request", async () => {
    const { provider, calls } = providerFor({ title: "unused" });
    const error = await captureProviderError(provider.lookup("   "));
    assert.equal(error.code, "invalid_word");
    assert.equal(error.message, "Enter a word to look up.");
    assert.equal(calls.length, 0);
  });

  test("reports a missing Wiktionary page once without leaking API details", async () => {
    const { provider, calls } = providerFor({
      wikiPayload: {
        error: {
          code: "missingtitle",
          info: "RAW_INTERNAL_MISSING_PAGE_DETAIL",
        },
      },
    });
    const error = await captureProviderError(provider.lookup("not-a-real-word"));
    assert.equal(error.code, "page_not_found");
    assert.equal(error.message, "No Wiktionary page was found for this word.");
    assert.equal(error.message.includes("RAW_INTERNAL"), false);
    assert.equal(error.message.includes("missingtitle"), false);
    assert.equal(calls.length, 1);
  });

  test("distinguishes no pronunciation, unknown structure and ambiguous phonetic data", async () => {
    const noPronunciation = providerFor({
      wikitext: "==English==\n===Etymology===\nA word page with no pronunciation section.\n",
      title: "quiet",
    });
    const noPronunciationError = await captureProviderError(
      noPronunciation.provider.lookup("quiet"),
    );
    assert.equal(noPronunciationError.code, "no_pronunciation");
    assert.equal(noPronunciation.calls.length, 1);

    const unknownStructure = providerFor({
      wikitext: "==English==\n===Pronunciation===\n* {{pron|en|/bæd/}}\n",
      title: "unsupported",
    });
    const unknownStructureError = await captureProviderError(
      unknownStructure.provider.lookup("unsupported"),
    );
    assert.equal(unknownStructureError.code, "unknown_structure");
    assert.equal(unknownStructureError.message.includes("{{pron"), false);
    assert.equal(unknownStructure.calls.length, 1);

    const incompleteOnly = providerFor({
      wikitext: "==English==\n===Pronunciation===\n* {{IPA|en}}\n",
      title: "incomplete-only",
    });
    const incompleteError = await captureProviderError(
      incompleteOnly.provider.lookup("incomplete-only"),
    );
    assert.equal(incompleteError.code, "unknown_structure");

    const ambiguous = providerFor({
      wikitext: "==English==\n===Pronunciation===\n* {{IPA|en|/bæd/ [bæd]}}\n",
      title: "ambiguous",
    });
    const ambiguousError = await captureProviderError(ambiguous.provider.lookup("ambiguous"));
    assert.equal(ambiguousError.code, "ambiguous_phonetic_data");
    assert.equal(ambiguous.calls.length, 1);
  });

  test("caps invalid API responses, HTTP failures and network failures to safe messages", async () => {
    const invalidJson = providerFor({
      wikiResult: () =>
        new Response('{"parse": RAW_INVALID_JSON_SECRET', {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    });
    const invalidJsonError = await captureProviderError(invalidJson.provider.lookup("broken-json"));
    assert.equal(invalidJsonError.code, "invalid_api_response");
    assert.equal(invalidJsonError.message.includes("RAW_INVALID"), false);
    assert.equal(invalidJson.calls.length, 1);

    const invalidShape = providerFor({
      wikiPayload: { parse: { title: 42, wikitext: null } },
    });
    const invalidShapeError = await captureProviderError(invalidShape.provider.lookup("bad-shape"));
    assert.equal(invalidShapeError.code, "invalid_api_response");
    assert.equal(invalidShape.calls.length, 1);

    const httpFailure = providerFor({
      wikiResult: () => new Response("RAW_UPSTREAM_BODY", { status: 503 }),
    });
    const httpError = await captureProviderError(httpFailure.provider.lookup("http-error"));
    assert.equal(httpError.code, "http_error");
    assert.equal(httpError.message.includes("RAW_UPSTREAM"), false);
    assert.equal(httpError.message.includes("503"), false);
    assert.equal(httpFailure.calls.length, 1);

    const fetchImpl: WiktionaryFetch = async () => {
      throw new Error("ECONNREFUSED_RAW_INTERNAL");
    };
    const networkProvider = createWiktionaryPronunciationProvider({
      fetch: fetchImpl,
      now: FIXED_NOW,
      timeoutMs: 50,
    });
    const networkError = await captureProviderError(networkProvider.lookup("offline"));
    assert.equal(networkError.code, "network_error");
    assert.equal(networkError.message.includes("ECONNREFUSED_RAW_INTERNAL"), false);
  });

  test("times out a hanging request once and aborts its signal", async () => {
    const capturedSignals: AbortSignal[] = [];
    let requestCount = 0;
    const fetchImpl: WiktionaryFetch = (_input, init) => {
      requestCount += 1;
      capturedSignals.push(init.signal);
      return new Promise<Response>(() => {
        // Intentionally never resolves or rejects, even after abort.
      });
    };
    const provider = createWiktionaryPronunciationProvider({
      fetch: fetchImpl,
      now: FIXED_NOW,
      timeoutMs: 10,
    });

    const error = await captureProviderError(provider.lookup("slow-word"));
    assert.equal(error.code, "timeout");
    assert.equal(error.message, "The pronunciation request timed out. Please try again.");
    assert.equal(requestCount, 1);
    assert.equal(capturedSignals[0]?.aborted, true);
  });

  test("degrades safely when Commons metadata is unavailable", async () => {
    const calls: string[] = [];
    const fetchImpl: WiktionaryFetch = async (input) => {
      calls.push(input);
      const url = new URL(input);
      if (url.hostname === "en.wiktionary.org") {
        return jsonResponse({
          parse: {
            title: "audio",
            pageid: 1,
            revid: 7,
            wikitext: `==English==
===Pronunciation===
* {{IPA|en|/ˈɔː.di.oʊ/|a=GA}}
** {{audio|en|File.ogg|a=US}}
`,
          },
        });
      }
      if (url.hostname === "commons.wikimedia.org") {
        return new Response("RAW_COMMONS_BODY", { status: 502 });
      }
      throw new Error("Unexpected host");
    };
    const provider = createWiktionaryPronunciationProvider({
      fetch: fetchImpl,
      now: FIXED_NOW,
      timeoutMs: 200,
    });

    const entries = await provider.lookup("audio");
    assert.equal(entries.length, 1);
    assert.equal(calls.length, 2);
    assert.equal(entries[0].audio.state, "unknown");
    if (entries[0].audio.state === "unknown") {
      assert.equal(entries[0].audio.reason, "provider_unavailable");
    }
    assert.deepEqual(getExploitableAudioFiles(entries[0]), []);
    assert.match(entries[0].validation.issues.join(" "), /Audio metadata could not be retrieved/);
  });
});

describe("reference contract compatibility", () => {
  test("emits candidate-only contract entries and never projects them as verified", async () => {
    const { provider } = providerFor({
      wikitext: THOROUGH_WIKITEXT,
      title: "thorough",
      revid: 987654321,
      commonsPages: [COMMONS_NE_THOROUGH],
    });

    const entries = await provider.lookup("  THOROUGH  ");
    assert.ok(entries.length > 0);
    for (const entry of entries) {
      const parsed = parsePronunciationReference(entry);
      assert.deepEqual(parsed, entry);
      assert.equal(parsed.word, "thorough");
      assert.equal(parsed.validation.state, "candidate_reference");
      assert.equal(parsed.validation.method, "unvalidated_import");
      assert.deepEqual(parsed.validation.checkedAt, { state: "absent", reason: "not_applicable" });
      assert.deepEqual(parsed.validation.transformation, {
        state: "absent",
        reason: "not_applicable",
      });
      assert.equal(parsed.syllables.state, "absent");
      assert.equal(parsed.stress.state, "absent");
      assert.equal(parsed.sense.state, "absent");
      assert.equal(parsed.source.provider, "wiktionary");
      assert.equal(parsed.source.sourceUrl, "https://en.wiktionary.org/wiki/thorough");
      assert.deepEqual(parsed.source.revision, available("987654321"));
      assert.equal(parsed.source.retrievedAt, "2026-12-23T12:00:00.000Z");
      assert.deepEqual(parsed.source.license, available(WIKTIONARY_TEXT_LICENSE));
      assert.equal(parsed.source.attribution.state, "available");
      assert.ok(parsed.validation.issues.length > 0);
      assert.equal(toVerifiedPronunciationIpa(parsed, parsed), null);
    }

    const withAudio = entries.find((entry) => entry.audio.state === "available");
    assert.ok(withAudio);
    assert.equal(getExploitableAudioFiles(withAudio).length, 1);
  });
});
