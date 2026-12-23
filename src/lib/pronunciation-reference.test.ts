import { describe, it as test } from "node:test";
import { strict as assert } from "node:assert";
import {
  PRONUNCIATION_REFERENCE_STATES,
  PronunciationReferenceError,
  absent,
  available,
  classifyAccent,
  getExploitableAudioFiles,
  isAbsent,
  isAvailable,
  isExploitableAudioFile,
  isIdentifiableLicense,
  isUnknown,
  normalizeReferenceWord,
  parsePronunciationReference,
  resolvePronunciationReference,
  toVerifiedPronunciationIpa,
  unknownData,
  type AccentMappingRule,
  type AttributionInfo,
  type LicenseInfo,
  type PronunciationReferenceEntry,
  type ReferenceAudioFile,
  type ReferenceValidation,
} from "./pronunciation-reference";
import {
  createAiSuggestedIpa,
  isAiSuggestedPronunciationIpa,
  isVerifiedPronunciationIpa,
  type PronunciationIpa,
} from "./pronunciation-challenges";
import {
  normalizePronunciationKey,
  parsePronunciationAnalysis,
  type PronunciationAnalysis,
} from "./pronunciation-analysis";

const RETRIEVED_AT = "2026-12-23T12:00:00.000Z";
const CHECKED_AT = "2026-12-23T12:05:00.000Z";

const CC_BY_SA_4: LicenseInfo = {
  id: "CC-BY-SA-4.0",
  name: "Creative Commons Attribution-ShareAlike 4.0 International",
  url: available("https://creativecommons.org/licenses/by-sa/4.0/"),
  shareAlike: true,
};

const CC_BY_SA_3: LicenseInfo = {
  id: "CC-BY-SA-3.0",
  name: "Creative Commons Attribution-ShareAlike 3.0 Unported",
  url: available("https://creativecommons.org/licenses/by-sa/3.0/"),
  shareAlike: true,
};

const PUBLIC_DOMAIN: LicenseInfo = {
  id: "PUBLIC-DOMAIN",
  name: "Public domain",
  url: absent("not_supported"),
  shareAlike: false,
};

function attribution(text = "Dvortygirl — own work"): AttributionInfo {
  return {
    text,
    author: available("Dvortygirl"),
    url: available("https://commons.wikimedia.org/wiki/User:Dvortygirl"),
  };
}

function audioFile(overrides: Partial<ReferenceAudioFile> = {}): ReferenceAudioFile {
  return {
    url: "https://upload.wikimedia.org/wikipedia/commons/example/En-us-thorough.ogg",
    mimeType: available("application/ogg"),
    sourcePageUrl: available("https://commons.wikimedia.org/wiki/File:En-us-thorough.ogg"),
    license: available(CC_BY_SA_3),
    attribution: available(attribution()),
    ...overrides,
  };
}

function baseEntry(
  overrides: Partial<PronunciationReferenceEntry> = {},
): PronunciationReferenceEntry {
  return {
    id: "wiktionary-thorough-ga",
    word: "thorough",
    grammaticalVariant: available("adjective"),
    sense: absent("not_in_source"),
    accent: {
      originalLabel: available("General American"),
      classification: available({
        kind: "classified",
        accent: "general_american",
        ruleId: "ga-explicit",
      }),
    },
    transcription: available({
      ipa: "/ˈθɝoʊ/",
      type: available("phonemic"),
      raw: "/ˈθɝoʊ/",
      normalizationVersion: available("ipa-normalization@1"),
    }),
    syllables: available(["thor", "ough"]),
    stress: available({ primarySyllable: 0, secondarySyllables: [] }),
    audio: available([audioFile()]),
    source: {
      provider: "wiktionary",
      sourceUrl: "https://en.wiktionary.org/wiki/thorough",
      revision: available("123456789"),
      retrievedAt: RETRIEVED_AT,
      license: available(CC_BY_SA_4),
      attribution: available(attribution("Wiktionary contributors — CC BY-SA 4.0")),
    },
    validation: {
      state: "verified_reference",
      method: "source_reviewed",
      checkedAt: available(CHECKED_AT),
      transformation: absent("not_applicable"),
      issues: [],
    },
    ...overrides,
  };
}

function derivedValidation(): ReferenceValidation {
  return {
    state: "derived_reference",
    method: "derived_conversion",
    checkedAt: absent("not_applicable"),
    transformation: available({ id: "arpabet-to-ipa", version: "1.0.0" }),
    issues: [],
  };
}

function candidateValidation(): ReferenceValidation {
  return {
    state: "candidate_reference",
    method: "unvalidated_import",
    checkedAt: absent("not_applicable"),
    transformation: absent("not_applicable"),
    issues: ["Imported automatically; no editorial review yet."],
  };
}

function derivedEntry(
  overrides: Partial<PronunciationReferenceEntry> = {},
): PronunciationReferenceEntry {
  return baseEntry({
    id: "cmudict-thorough-1",
    accent: {
      originalLabel: absent("not_in_source"),
      classification: absent("not_in_source"),
    },
    transcription: available({
      ipa: "/ˈθɝoʊ/",
      type: available("phonemic"),
      raw: "TH ER1 OW0",
      normalizationVersion: available("arpabet-to-ipa@1.0.0"),
    }),
    source: {
      provider: "cmudict",
      sourceUrl: "https://github.com/cmusphinx/cmudict",
      revision: available("74790861f652"),
      retrievedAt: RETRIEVED_AT,
      license: available({
        id: "BSD-2-Clause",
        name: "BSD 2-Clause",
        url: absent("not_in_source"),
        shareAlike: false,
      }),
      attribution: available({
        text: "Carnegie Mellon University — CMUdict",
        author: available("Carnegie Mellon University"),
        url: absent("not_in_source"),
      }),
    },
    validation: derivedValidation(),
    ...overrides,
  });
}

function candidateEntry(
  overrides: Partial<PronunciationReferenceEntry> = {},
): PronunciationReferenceEntry {
  return baseEntry({
    id: "wiktionary-candidate-1",
    validation: candidateValidation(),
    ...overrides,
  });
}

function homographEntry(
  word: string,
  variant: string,
  ipa: string,
  options: {
    accent?: "general_american" | "ssbe";
    sourceLabel?: string;
    sense?: string;
  } = {},
): PronunciationReferenceEntry {
  const accent = options.accent ?? "general_american";
  const originalLabel =
    options.sourceLabel ?? (accent === "general_american" ? "General American" : "SSB");
  const rules: AccentMappingRule[] = [
    {
      id: accent === "general_american" ? "ga-explicit" : "ssbe-explicit",
      sourceLabel: originalLabel,
      accent,
    },
  ];
  return baseEntry({
    id: `entry-${word}-${accent}-${variant}`,
    word,
    grammaticalVariant: available(variant),
    sense: options.sense ? available(options.sense) : absent("not_in_source"),
    accent: classifyAccent(available(originalLabel), rules),
    transcription: available({
      ipa,
      type: available("phonemic"),
      raw: ipa,
      normalizationVersion: available("ipa-normalization@1"),
    }),
    source: {
      ...baseEntry().source,
      sourceUrl: `https://en.wiktionary.org/wiki/${word}`,
    },
  });
}

describe("explicit presence states", () => {
  test("distinguishes available, absent and unknown data", () => {
    const value = available("General American");
    const missing = absent<string>("not_in_source");
    const failed = unknownData<string>("lookup_failed");

    assert.deepEqual(value, { state: "available", value: "General American" });
    assert.deepEqual(missing, { state: "absent", reason: "not_in_source" });
    assert.deepEqual(failed, { state: "unknown", reason: "lookup_failed" });
    assert.equal(isAvailable(value), true);
    assert.equal(isAvailable(missing), false);
    assert.equal(isAvailable(failed), false);
    assert.equal(isAbsent(missing), true);
    assert.equal(isAbsent(failed), false);
    assert.equal(isUnknown(failed), true);
    assert.equal(isUnknown(value), false);
  });

  test("rejects empty arrays used as available syllables or audio", () => {
    const emptySyllables = baseEntry({ syllables: available([]) });
    const emptyAudio = baseEntry({ audio: available([]) });

    for (const payload of [emptySyllables, emptyAudio]) {
      assert.throws(() => parsePronunciationReference(payload), {
        name: "PronunciationReferenceError",
        code: "invalid_schema",
      });
    }
  });

  test("keeps unavailable syllables, stress, audio and sense distinct from failed lookup", () => {
    const missing = parsePronunciationReference(
      baseEntry({
        sense: absent("not_in_source"),
        syllables: absent("not_supported"),
        stress: absent("not_supported"),
        audio: unknownData("parse_failed"),
        transcription: unknownData("lookup_failed"),
      }),
    );

    assert.equal(missing.sense.state, "absent");
    assert.equal(missing.syllables.state, "absent");
    assert.equal(missing.stress.state, "absent");
    assert.equal(missing.audio.state, "unknown");
    assert.equal(missing.transcription.state, "unknown");
    assert.equal("value" in missing.syllables, false);
    assert.equal("value" in missing.transcription, false);
  });
});

describe("validation states and methods", () => {
  test("supports exactly the three reference states", () => {
    assert.deepEqual(
      [...PRONUNCIATION_REFERENCE_STATES],
      ["verified_reference", "derived_reference", "candidate_reference"],
    );

    const verified = parsePronunciationReference(baseEntry());
    const derived = parsePronunciationReference(derivedEntry());
    const candidate = parsePronunciationReference(candidateEntry());

    assert.equal(verified.validation.state, "verified_reference");
    assert.equal(derived.validation.state, "derived_reference");
    assert.equal(candidate.validation.state, "candidate_reference");
    assert.equal(candidate.validation.method, "unvalidated_import");
  });

  test("external provenance alone never promotes a candidate reference", () => {
    const candidate = parsePronunciationReference(
      candidateEntry({
        source: {
          ...baseEntry().source,
          provider: "wiktionary",
          sourceUrl: "https://en.wiktionary.org/wiki/read",
        },
      }),
    );

    assert.equal(candidate.validation.state, "candidate_reference");
    assert.equal(candidate.validation.method, "unvalidated_import");
    assert.equal((candidate.validation.state as string) === "verified_reference", false);
  });

  test("rejects incompatible state and validation method combinations", () => {
    const invalidPayloads = [
      baseEntry({
        validation: {
          ...baseEntry().validation,
          method: "derived_conversion",
        },
      }),
      baseEntry({
        validation: {
          ...baseEntry().validation,
          state: "candidate_reference",
          method: "source_reviewed",
        },
      }),
      baseEntry({
        validation: {
          ...derivedValidation(),
          method: "unvalidated_import",
        },
      }),
    ];

    for (const payload of invalidPayloads) {
      assert.throws(() => parsePronunciationReference(payload), {
        name: "PronunciationReferenceError",
        code: "invalid_schema",
      });
    }
  });

  test("requires a reviewed timestamp for verified references and transformation for derived", () => {
    assert.throws(
      () =>
        parsePronunciationReference(
          baseEntry({
            validation: {
              ...baseEntry().validation,
              checkedAt: unknownData("lookup_failed"),
            },
          }),
        ),
      { code: "invalid_schema" },
    );

    assert.throws(
      () =>
        parsePronunciationReference(
          derivedEntry({
            validation: {
              ...derivedValidation(),
              transformation: absent("not_in_source"),
            },
          }),
        ),
      { code: "invalid_schema" },
    );
  });
});

describe("accents and original regional labels", () => {
  const rules: AccentMappingRule[] = [
    { id: "ga-explicit", sourceLabel: "General American", accent: "general_american" },
    { id: "ssbe-explicit", sourceLabel: "SSB", accent: "ssbe" },
  ];

  test("retains the original label and classifies only through an explicit rule", () => {
    const accent = classifyAccent(available("General American"), rules);

    assert.deepEqual(accent, {
      originalLabel: available("General American"),
      classification: available({
        kind: "classified",
        accent: "general_american",
        ruleId: "ga-explicit",
      }),
    });

    const rpWithExplicitRule = classifyAccent(available("RP"), [
      { id: "rp-explicit-rule", sourceLabel: "RP", accent: "ssbe" },
    ]);
    assert.deepEqual(rpWithExplicitRule.originalLabel, available("RP"));
    assert.deepEqual(
      rpWithExplicitRule.classification,
      available({
        kind: "classified",
        accent: "ssbe",
        ruleId: "rp-explicit-rule",
      }),
    );
  });

  test("leaves RP, UK, Southern England and General American unclassified without rules", () => {
    for (const label of ["RP", "UK", "Southern England", "General American", "GA"]) {
      const accent = classifyAccent(available(label));
      assert.deepEqual(
        accent,
        {
          originalLabel: available(label),
          classification: available({
            kind: "unclassified",
            reason: "unrecognized_label",
          }),
        },
        label,
      );
    }
  });

  test("marks conflicting explicit mappings as unclassified instead of guessing", () => {
    const accent = classifyAccent(available("UK"), [
      { id: "uk-ga", sourceLabel: "UK", accent: "general_american" },
      { id: "uk-ssbe", sourceLabel: "UK", accent: "ssbe" },
    ]);

    assert.deepEqual(accent, {
      originalLabel: available("UK"),
      classification: available({ kind: "unclassified", reason: "ambiguous_label" }),
    });
  });

  test("propagates absent and unknown accent lookups", () => {
    assert.deepEqual(classifyAccent(absent("not_in_source"), rules), {
      originalLabel: absent("not_in_source"),
      classification: absent("not_in_source"),
    });
    assert.deepEqual(classifyAccent(unknownData("lookup_failed"), rules), {
      originalLabel: unknownData("lookup_failed"),
      classification: unknownData("lookup_failed"),
    });
  });

  test("an unclassified accent cannot satisfy a target accent lookup", () => {
    const entry = baseEntry({
      accent: classifyAccent(available("RP")),
    });
    const parsed = parsePronunciationReference(entry);

    assert.equal(
      resolvePronunciationReference([parsed], {
        word: "thorough",
        accent: "ssbe",
      }).status,
      "not_found",
    );
  });
});

describe("per-file audio licenses and attribution", () => {
  test("keeps each audio file's license and attribution independent", () => {
    const ccFile = audioFile({
      url: "https://upload.wikimedia.org/example/cc.ogg",
      license: available(CC_BY_SA_3),
      attribution: available(attribution("Dvortygirl — CC BY-SA 3.0")),
    });
    const publicDomainFile = audioFile({
      url: "https://upload.wikimedia.org/example/pd.ogg",
      license: available(PUBLIC_DOMAIN),
      attribution: available(attribution("Baryonic Being — public domain")),
    });
    const entry = parsePronunciationReference(
      baseEntry({ audio: available([ccFile, publicDomainFile]) }),
    );

    assert.equal(entry.audio.state, "available");
    if (entry.audio.state !== "available") return;
    assert.equal(entry.audio.value.length, 2);
    assert.notDeepEqual(entry.audio.value[0].license, entry.audio.value[1].license);
    assert.notDeepEqual(entry.audio.value[0].attribution, entry.audio.value[1].attribution);
    assert.deepEqual(getExploitableAudioFiles(entry), [ccFile, publicDomainFile]);
  });

  test("excludes audio with missing, unknown or unidentifiable license from usable references", () => {
    const licensed = audioFile({ url: "https://upload.wikimedia.org/example/ok.ogg" });
    const missingLicense = audioFile({
      url: "https://upload.wikimedia.org/example/missing.ogg",
      license: absent("not_in_source"),
      attribution: absent("not_in_source"),
    });
    const unknownLicense = audioFile({
      url: "https://upload.wikimedia.org/example/unknown.ogg",
      license: unknownData("parse_failed"),
      attribution: available(attribution()),
    });
    const unidentifiedLicense = audioFile({
      url: "https://upload.wikimedia.org/example/unidentified.ogg",
      license: available({
        id: "unknown",
        name: "Unknown",
        url: absent("not_in_source"),
        shareAlike: false,
      }),
      attribution: available(attribution()),
    });
    const missingAttribution = audioFile({
      url: "https://upload.wikimedia.org/example/no-attribution.ogg",
      license: available(CC_BY_SA_3),
      attribution: absent("not_in_source"),
    });

    const entry = parsePronunciationReference(
      baseEntry({
        audio: available([
          licensed,
          missingLicense,
          unknownLicense,
          unidentifiedLicense,
          missingAttribution,
        ]),
      }),
    );

    assert.deepEqual(
      getExploitableAudioFiles(entry).map((file) => file.url),
      [licensed.url],
    );
    assert.equal(isExploitableAudioFile(licensed), true);
    assert.equal(isExploitableAudioFile(missingLicense), false);
    assert.equal(isExploitableAudioFile(unknownLicense), false);
    assert.equal(isExploitableAudioFile(unidentifiedLicense), false);
    assert.equal(isExploitableAudioFile(missingAttribution), false);
    assert.equal(isIdentifiableLicense(CC_BY_SA_3), true);
    assert.equal(
      isIdentifiableLicense({
        id: "N/A",
        name: "Not specified",
        url: absent("not_in_source"),
        shareAlike: false,
      }),
      false,
    );
  });
});

describe("homographs and context-based resolution", () => {
  const entries = [
    homographEntry("record", "noun", "/ˈɹɛkɚd/"),
    homographEntry("record", "verb", "/ɹəˈkɔɹd/"),
    homographEntry("present", "noun", "/ˈpɹɛzənt/"),
    homographEntry("present", "adjective", "/ˈpɹɛzənt/"),
    homographEntry("present", "verb", "/pɹɪˈzɛnt/"),
    homographEntry("read", "present", "/ɹid/"),
    homographEntry("read", "past", "/ɹɛd/"),
    homographEntry("live", "verb", "/ˈlɪv/"),
    homographEntry("live", "adjective", "/ˈlaɪv/"),
  ].map((entry) => parsePronunciationReference(entry));

  test("returns ambiguous without context rather than choosing one pronunciation", () => {
    for (const word of ["record", "present", "read", "live"]) {
      const result = resolvePronunciationReference(entries, { word });
      assert.equal(result.status, "ambiguous", word);
      if (result.status === "ambiguous") {
        assert.ok(result.candidates.length >= 2, word);
      }
    }
  });

  test("resolves a homograph only when its grammatical variant is selected", () => {
    const recordNoun = resolvePronunciationReference(entries, {
      word: "  RECORD ",
      grammaticalVariant: " noun ",
    });
    assert.equal(recordNoun.status, "resolved");
    if (recordNoun.status === "resolved") {
      assert.equal(recordNoun.entry.transcription.state, "available");
      if (recordNoun.entry.transcription.state === "available") {
        assert.equal(recordNoun.entry.transcription.value.ipa, "/ˈɹɛkɚd/");
      }
    }

    const recordVerb = resolvePronunciationReference(entries, {
      word: "record",
      grammaticalVariant: "verb",
    });
    assert.equal(recordVerb.status, "resolved");
    if (recordVerb.status === "resolved") {
      assert.equal(recordVerb.entry.transcription.state, "available");
      if (recordVerb.entry.transcription.state === "available") {
        assert.equal(recordVerb.entry.transcription.value.ipa, "/ɹəˈkɔɹd/");
      }
    }

    const readPast = resolvePronunciationReference(entries, {
      word: "read",
      grammaticalVariant: "past",
    });
    assert.equal(readPast.status, "resolved");
    if (readPast.status === "resolved") {
      assert.equal(readPast.entry.id, "entry-read-general_american-past");
    }

    const liveAdjective = resolvePronunciationReference(entries, {
      word: "live",
      grammaticalVariant: "adjective",
    });
    assert.equal(liveAdjective.status, "resolved");
    if (liveAdjective.status === "resolved") {
      assert.equal(liveAdjective.entry.id, "entry-live-general_american-adjective");
    }
  });

  test("does not select a variant when the requested grammatical context does not match", () => {
    const result = resolvePronunciationReference(entries, {
      word: "record",
      grammaticalVariant: "adjective",
    });
    assert.deepEqual(result, { status: "not_found", word: "record" });
  });
});

describe("AI suggestion separation and existing-type compatibility", () => {
  const analysis: PronunciationAnalysis = parsePronunciationAnalysis(
    JSON.stringify({
      analyzedWord: "read",
      challengeCategory: "vowels",
      ipaSuggestion: "/riːd/",
      accent: "General American",
      syllables: ["read"],
      stressSuggestion: "One syllable.",
      articulationExplanation: "Keep the vowel long and tense.",
      placement: { tongue: null, lips: null, jaw: null },
      frenchSpeakerDifficulties: ["Confusing present and past forms."],
      confusableAlternative: "red",
      contrastNote: "Different vowel.",
      practiceSentence: "I read every day.",
      ambiguityNote: "Present tense assumed.",
      uncertaintyNote: "Homograph.",
    }),
    "read",
  );

  test("refuses an AI suggestion payload as any pronunciation reference", () => {
    assert.equal(analysis.source, "ai_suggestion");
    assert.throws(
      () => parsePronunciationReference(analysis),
      (error: unknown) => {
        assert.ok(error instanceof PronunciationReferenceError);
        assert.equal(error.code, "ai_suggestion_not_reference");
        return true;
      },
    );

    const aiStateInsideValidation = {
      ...baseEntry(),
      validation: { ...baseEntry().validation, state: "ai_suggestion" },
    };
    assert.throws(
      () => parsePronunciationReference(aiStateInsideValidation),
      (error: unknown) => {
        assert.ok(error instanceof PronunciationReferenceError);
        assert.equal(error.code, "ai_suggestion_not_reference");
        return true;
      },
    );
  });

  test("keeps the existing PronunciationIpa AI suggestion contract separate", () => {
    const suggestion: PronunciationIpa = createAiSuggestedIpa(analysis);
    assert.equal(isAiSuggestedPronunciationIpa(suggestion), true);
    assert.equal(isVerifiedPronunciationIpa(suggestion), false);
    assert.equal("validation" in suggestion, false);
  });

  test("projects only two verified entries with identifiable licenses to VerifiedPronunciationIpa", () => {
    const us = parsePronunciationReference(homographEntry("thorough", "adjective", "/ˈθɝoʊ/"));
    const uk = parsePronunciationReference(
      homographEntry("thorough", "adjective", "/ˈθʌɹə/", {
        accent: "ssbe",
        sourceLabel: "SSB",
      }),
    );

    const legacy = toVerifiedPronunciationIpa(us, uk);
    assert.deepEqual(legacy, {
      source: "verified_reference",
      us: "/ˈθɝoʊ/",
      uk: "/ˈθʌɹə/",
    });
    assert.ok(legacy);
    assert.equal(isVerifiedPronunciationIpa(legacy), true);
  });

  test("never projects derived or candidate references to verified_reference", () => {
    const us = parsePronunciationReference(homographEntry("thorough", "adjective", "/ˈθɝoʊ/"));
    const uk = parsePronunciationReference(
      homographEntry("thorough", "adjective", "/ˈθʌɹə/", {
        accent: "ssbe",
        sourceLabel: "SSB",
      }),
    );
    const derived = parsePronunciationReference(derivedEntry());
    const candidate = parsePronunciationReference(candidateEntry());
    const unlicensed = parsePronunciationReference(
      baseEntry({
        source: {
          ...baseEntry().source,
          license: absent("not_in_source"),
        },
      }),
    );

    assert.equal(toVerifiedPronunciationIpa(derived, uk), null);
    assert.equal(toVerifiedPronunciationIpa(us, candidate), null);
    assert.equal(toVerifiedPronunciationIpa(unlicensed, uk), null);
    assert.equal(toVerifiedPronunciationIpa(us, derived), null);
  });

  test("normalizes reference keys with the existing pronunciation normalization", () => {
    for (const word of ["  Thorough  ", "50%_OFF", "Would   you\u00A0like"]) {
      assert.equal(normalizeReferenceWord(word), normalizePronunciationKey(word));
    }
  });
});
