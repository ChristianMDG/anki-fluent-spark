import {
  absent,
  available,
  normalizeReferenceWord,
  parsePronunciationReference,
  type AttributionInfo,
  type LexicalStress,
  type LicenseInfo,
  type Presence,
  type PronunciationReferenceEntry,
} from "./pronunciation-reference";

/**
 * Local CMUdict pronunciation adapter.
 *
 * The bundled file `public/data/cmudict/cmudict.dict` is the unmodified
 * CMUdict snapshot documented in `public/data/cmudict/SOURCE.json`:
 *
 * - repository: https://github.com/cmusphinx/cmudict
 * - commit: 74790861f652b15e4ac49015a90074ad62a27690 (2025-10-24)
 * - license: BSD-2-Clause (see `public/data/cmudict/LICENSE`)
 *
 * ARPAbet tokens, variant order and stress digits are preserved from the
 * dictionary. IPA is only ever emitted as a `derived_reference` produced by
 * the documented deterministic conversion below; it is never labelled as a
 * directly verified IPA transcription. CMUdict entries remain unclassified
 * for accent and can never become SSBE or `verified_reference` entries.
 */

export const CMUDICT_SOURCE_URL = "https://github.com/cmusphinx/cmudict";
export const CMUDICT_SOURCE_COMMIT = "74790861f652b15e4ac49015a90074ad62a27690";
export const CMUDICT_SOURCE_REVISION = "74790861f652";
export const CMUDICT_SOURCE_COMMIT_DATE = "2025-10-24T13:40:26-04:00";
export const CMUDICT_LOCAL_ASSET_URL = "/data/cmudict/cmudict.dict";
export const CMUDICT_LOCAL_LICENSE_URL = "/data/cmudict/LICENSE";
export const CMUDICT_DICTIONARY_SHA256 =
  "81917843c7f44ce2b094ac63873c2c7a4cf802040792c455ba3ca406891c3d22";

export const ARPABET_TO_IPA_TRANSFORMATION_ID = "arpabet-to-ipa";
export const ARPABET_TO_IPA_VERSION = "1.0.0";
export const ARPABET_TO_IPA_NORMALIZATION_VERSION = `arpabet-to-ipa@${ARPABET_TO_IPA_VERSION}`;

export const CMUDICT_SOURCE_LICENSE: LicenseInfo = {
  id: "BSD-2-Clause",
  name: "BSD 2-Clause",
  url: absent("not_in_source"),
  shareAlike: false,
};

export const CMUDICT_SOURCE_ATTRIBUTION: AttributionInfo = {
  text: "Carnegie Mellon University — CMUdict",
  author: available("Carnegie Mellon University"),
  url: absent("not_in_source"),
};

export const CMUDICT_PROVIDER_ERROR_CODES = [
  "invalid_word",
  "dictionary_unavailable",
  "invalid_dictionary",
  "invalid_clock",
] as const;

export type CmudictProviderErrorCode = (typeof CMUDICT_PROVIDER_ERROR_CODES)[number];

const SAFE_ERROR_MESSAGES: Record<CmudictProviderErrorCode, string> = {
  invalid_word: "Enter a word to look up.",
  dictionary_unavailable: "The local CMUdict dictionary is unavailable.",
  invalid_dictionary: "The local CMUdict dictionary could not be read.",
  invalid_clock: "The pronunciation reference timestamp is invalid.",
};

export class CmudictPronunciationProviderError extends Error {
  readonly code: CmudictProviderErrorCode;

  constructor(code: CmudictProviderErrorCode) {
    super(SAFE_ERROR_MESSAGES[code]);
    this.name = "CmudictPronunciationProviderError";
    this.code = code;
  }
}

export const ARPABET_VOWEL_BASES = [
  "AA",
  "AE",
  "AH",
  "AO",
  "AW",
  "AY",
  "EH",
  "ER",
  "EY",
  "IH",
  "IY",
  "OW",
  "OY",
  "UH",
  "UW",
] as const;

export const ARPABET_CONSONANT_BASES = [
  "B",
  "CH",
  "D",
  "DH",
  "F",
  "G",
  "HH",
  "JH",
  "K",
  "L",
  "M",
  "N",
  "NG",
  "P",
  "R",
  "S",
  "SH",
  "T",
  "TH",
  "V",
  "W",
  "Y",
  "Z",
  "ZH",
] as const;

export type ArpabetVowelBase = (typeof ARPABET_VOWEL_BASES)[number];
export type ArpabetConsonantBase = (typeof ARPABET_CONSONANT_BASES)[number];
export type ArpabetPhonemeBase = ArpabetVowelBase | ArpabetConsonantBase;

/**
 * Explicit, documented ARPAbet-to-IPA correspondence. Stress is represented
 * separately so the original stressed token (for example `ER1`) can always be
 * retained in `transcription.raw`. Unstressed `AH0` and `ER0` use the two
 * documented overrides below instead of their stressed values.
 */
export const ARPABET_TO_IPA_PHONEMES: Readonly<Record<ArpabetPhonemeBase, string>> = {
  AA: "ɑ",
  AE: "æ",
  AH: "ʌ",
  AO: "ɔ",
  AW: "aʊ",
  AY: "aɪ",
  B: "b",
  CH: "tʃ",
  D: "d",
  DH: "ð",
  EH: "ɛ",
  ER: "ɝ",
  EY: "eɪ",
  F: "f",
  G: "ɡ",
  HH: "h",
  IH: "ɪ",
  IY: "i",
  JH: "dʒ",
  K: "k",
  L: "l",
  M: "m",
  N: "n",
  NG: "ŋ",
  OW: "oʊ",
  OY: "ɔɪ",
  P: "p",
  R: "ɹ",
  S: "s",
  SH: "ʃ",
  T: "t",
  TH: "θ",
  UH: "ʊ",
  UW: "u",
  V: "v",
  W: "w",
  Y: "j",
  Z: "z",
  ZH: "ʒ",
};

export const ARPABET_UNSTRESSED_VOWEL_OVERRIDES: Readonly<Record<string, string>> = {
  AH: "ə",
  ER: "ɚ",
};

const VOWEL_BASE_SET: ReadonlySet<string> = new Set(ARPABET_VOWEL_BASES);
const CONSONANT_BASE_SET: ReadonlySet<string> = new Set(ARPABET_CONSONANT_BASES);

/**
 * English onset clusters used only to place stress marks before the stressed
 * syllable onset. This is not presented as a syllabification of the word and
 * no syllable strings are generated from it.
 */
const VALID_ONSET_CLUSTERS: ReadonlySet<string> = new Set([
  "P R",
  "P L",
  "P W",
  "P Y",
  "B R",
  "B L",
  "B W",
  "B Y",
  "T R",
  "T W",
  "T Y",
  "D R",
  "D W",
  "D Y",
  "K R",
  "K L",
  "K W",
  "K Y",
  "G R",
  "G L",
  "G W",
  "G Y",
  "F R",
  "F L",
  "F W",
  "F Y",
  "V R",
  "V Y",
  "TH R",
  "TH W",
  "TH Y",
  "SH R",
  "SH W",
  "SH Y",
  "HH W",
  "HH Y",
  "M Y",
  "N Y",
  "L Y",
  "S P",
  "S T",
  "S K",
  "S F",
  "S M",
  "S N",
  "S L",
  "S R",
  "S W",
  "S Y",
  "S P R",
  "S P L",
  "S P Y",
  "S P W",
  "S T R",
  "S T Y",
  "S K R",
  "S K L",
  "S K W",
  "S K Y",
]);

type ArpabetStressDigit = "0" | "1" | "2";

interface ParsedArpabetPhoneme {
  base: ArpabetPhonemeBase;
  stress: ArpabetStressDigit | null;
  isVowel: boolean;
}

function parseArpabetPhoneme(token: string): ParsedArpabetPhoneme | null {
  const match = /^([A-Z]+)([012])?$/.exec(token);
  if (!match) return null;
  const base = match[1];
  const stress = (match[2] as ArpabetStressDigit | undefined) ?? null;
  if (VOWEL_BASE_SET.has(base)) {
    return {
      base: base as ArpabetVowelBase,
      stress,
      isVowel: true,
    };
  }
  if (CONSONANT_BASE_SET.has(base) && stress === null) {
    return {
      base: base as ArpabetConsonantBase,
      stress: null,
      isVowel: false,
    };
  }
  return null;
}

function ipaForParsedPhoneme(phoneme: ParsedArpabetPhoneme): string {
  if (phoneme.isVowel && phoneme.stress === "0") {
    const override = ARPABET_UNSTRESSED_VOWEL_OVERRIDES[phoneme.base];
    if (override) return override;
  }
  return ARPABET_TO_IPA_PHONEMES[phoneme.base];
}

export interface ArpabetStressAnalysis {
  /** Number of vowel nuclei carrying a stress digit or bare vowel symbol. */
  vowelNuclei: number;
  /** Zero-based vowel-nuclei ordinals carrying primary stress (`1`). */
  primaryIndexes: readonly number[];
  /** Zero-based vowel-nuclei ordinals carrying secondary stress (`2`). */
  secondaryIndexes: readonly number[];
}

/**
 * Extract stress digits before any conversion removes them. Indexes are the
 * ordinal of the vowel nucleus in the phoneme sequence, not a claimed
 * orthographic syllabification.
 */
export function analyzeArpabetStress(phonemes: readonly string[]): ArpabetStressAnalysis | null {
  let vowelNuclei = 0;
  const primaryIndexes: number[] = [];
  const secondaryIndexes: number[] = [];

  for (const token of phonemes) {
    const parsed = parseArpabetPhoneme(token);
    if (!parsed) return null;
    if (!parsed.isVowel) continue;
    if (parsed.stress === "1") primaryIndexes.push(vowelNuclei);
    if (parsed.stress === "2") secondaryIndexes.push(vowelNuclei);
    vowelNuclei += 1;
  }

  return { vowelNuclei, primaryIndexes, secondaryIndexes };
}

export type ArpabetToIpaResult =
  | {
      status: "converted";
      /** Slash-delimited broad phonemic IPA, for example `/ˈθɝoʊ/`. */
      ipa: string;
      stress: Presence<LexicalStress>;
      issues: readonly string[];
    }
  | {
      status: "unsupported";
      reason: "empty_phonemes" | "invalid_phoneme";
      invalidSymbol: string | null;
    };

function isValidOnsetCluster(bases: readonly string[]): boolean {
  if (bases.length === 0 || bases.length > 3) return false;
  if (bases.length === 1) return bases[0] !== "NG";
  return VALID_ONSET_CLUSTERS.has(bases.join(" "));
}

function longestValidOnsetSuffixLength(cluster: readonly string[]): number {
  const maximum = Math.min(3, cluster.length);
  for (let length = maximum; length >= 1; length -= 1) {
    const suffix = cluster.slice(cluster.length - length);
    if (isValidOnsetCluster(suffix)) return length;
  }
  return 0;
}

/**
 * Deterministic ARPAbet-to-IPA conversion.
 *
 * - Primary stress `1` becomes `ˈ`, secondary stress `2` becomes `ˌ`, and
 *   unstressed `0` adds no IPA stress mark. All stress digits remain intact in
 *   the caller's original ARPAbet tokens.
 * - `AH0` maps to `ə`, `ER0` maps to `ɚ`; stressed `AH` maps to `ʌ` and
 *   stressed `ER` to `ɝ`.
 * - Stress marks are positioned before the onset consonants of the syllable
 *   containing the stressed vowel, using a bounded English onset table.
 * - Unsupported symbols return `unsupported` instead of an approximation.
 */
export function convertArpabetToIpa(phonemes: readonly string[]): ArpabetToIpaResult {
  if (phonemes.length === 0) {
    return { status: "unsupported", reason: "empty_phonemes", invalidSymbol: null };
  }

  const parsedPhonemes: ParsedArpabetPhoneme[] = [];
  for (const token of phonemes) {
    const parsed = parseArpabetPhoneme(token);
    if (!parsed) {
      return { status: "unsupported", reason: "invalid_phoneme", invalidSymbol: token };
    }
    parsedPhonemes.push(parsed);
  }

  const stressAnalysis = analyzeArpabetStress(phonemes);
  if (!stressAnalysis) {
    return { status: "unsupported", reason: "invalid_phoneme", invalidSymbol: null };
  }

  const issues: string[] = [];
  let stress: Presence<LexicalStress>;
  if (stressAnalysis.primaryIndexes.length === 1) {
    stress = available({
      primarySyllable: stressAnalysis.primaryIndexes[0],
      secondarySyllables: [...stressAnalysis.secondaryIndexes],
    });
  } else if (stressAnalysis.primaryIndexes.length === 0) {
    stress = absent("not_in_source");
    issues.push("No primary stress marker in CMUdict entry; lexical stress remains unavailable.");
  } else {
    stress = absent("not_supported");
    issues.push(
      "Multiple primary stress markers cannot be represented as one primary stress; lexical stress remains unavailable.",
    );
  }

  const vowelIndexes: number[] = [];
  for (let index = 0; index < parsedPhonemes.length; index += 1) {
    if (parsedPhonemes[index].isVowel) vowelIndexes.push(index);
  }

  const stressMarksAt: Map<number, string> = new Map();
  for (let ordinal = 0; ordinal < vowelIndexes.length; ordinal += 1) {
    const vowelIndex = vowelIndexes[ordinal];
    let onsetStart = 0;
    if (ordinal > 0) {
      const previousVowelIndex = vowelIndexes[ordinal - 1];
      const consonantCluster = parsedPhonemes
        .slice(previousVowelIndex + 1, vowelIndex)
        .map((phoneme) => phoneme.base);
      onsetStart = vowelIndex - longestValidOnsetSuffixLength(consonantCluster);
    }

    const stressDigit = parsedPhonemes[vowelIndex].stress;
    if (stressDigit !== "1" && stressDigit !== "2") continue;
    const mark = stressDigit === "1" ? "ˈ" : "ˌ";
    stressMarksAt.set(onsetStart, `${stressMarksAt.get(onsetStart) ?? ""}${mark}`);
  }

  let converted = "";
  for (let index = 0; index < parsedPhonemes.length; index += 1) {
    const mark = stressMarksAt.get(index);
    if (mark) converted += mark;
    converted += ipaForParsedPhoneme(parsedPhonemes[index]);
  }

  return {
    status: "converted",
    ipa: `/${converted}/`,
    stress,
    issues,
  };
}

export const CMUDICT_PARSE_ISSUE_REASONS = [
  "invalid_format",
  "invalid_variant",
  "invalid_word",
  "invalid_phoneme",
  "duplicate_variant",
] as const;

export type CmudictParseIssueReason = (typeof CMUDICT_PARSE_ISSUE_REASONS)[number];

export interface CmudictParseIssue {
  lineNumber: number;
  reason: CmudictParseIssueReason;
}

export interface CmudictVariant {
  /** Exact dictionary headword token, including any `(2)` suffix. */
  sourceWord: string;
  /** Base word without the variant suffix. */
  word: string;
  /** Source variant order: unnumbered base is 1, `WORD(2)` is 2, etc. */
  order: number;
  lineNumber: number;
  /** Original ARPAbet tokens in source order, with stress digits intact. */
  arpabet: readonly string[];
  /** Original ARPAbet phonemes joined by a single space. */
  rawArpabet: string;
}

export interface CmudictDictionary {
  /** Lookup keyed by normalized word; variants are sorted by source order. */
  readonly entries: ReadonlyMap<string, readonly CmudictVariant[]>;
  readonly issues: readonly CmudictParseIssue[];
  readonly entryCount: number;
  readonly wordCount: number;
}

function stripCmudictComment(line: string): string {
  const inlineComment = /\s+#/.exec(line);
  return (inlineComment ? line.slice(0, inlineComment.index) : line).trim();
}

function parseCmudictHeadword(sourceWord: string): { word: string; order: number } | null {
  const variantMatch = /^(.*)\((\d+)\)$/.exec(sourceWord);
  if (!variantMatch) return { word: sourceWord, order: 1 };

  const word = variantMatch[1];
  const orderText = variantMatch[2];
  const order = Number(orderText);
  if (!word || !Number.isSafeInteger(order) || order < 1 || String(order) !== orderText) {
    return null;
  }
  return { word, order };
}

/**
 * Parse CMUdict text without interpreting comments as phonetic data.
 * Malformed entries are never indexed; they are reported by line number and
 * stable reason so a bad record cannot be converted into an approximation.
 */
export function parseCmudictDictionary(dictionaryText: string): CmudictDictionary {
  const grouped = new Map<string, CmudictVariant[]>();
  const seenVariants = new Set<string>();
  const issues: CmudictParseIssue[] = [];
  let entryCount = 0;

  const lines = dictionaryText.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const lineNumber = index + 1;
    const trimmed = lines[index].trim();
    if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith(";;;")) continue;

    const content = stripCmudictComment(trimmed);
    if (!content) continue;
    const parts = content.split(/\s+/);
    if (parts.length < 2) {
      issues.push({ lineNumber, reason: "invalid_format" });
      continue;
    }

    const sourceWord = parts[0];
    const parsedHeadword = parseCmudictHeadword(sourceWord);
    if (!parsedHeadword) {
      issues.push({ lineNumber, reason: "invalid_variant" });
      continue;
    }

    const normalizedWord = normalizeReferenceWord(parsedHeadword.word);
    if (!normalizedWord) {
      issues.push({ lineNumber, reason: "invalid_word" });
      continue;
    }

    const arpabet = parts.slice(1);
    if (arpabet.some((token) => parseArpabetPhoneme(token) === null)) {
      issues.push({ lineNumber, reason: "invalid_phoneme" });
      continue;
    }

    const variantKey = `${normalizedWord}\u0000${parsedHeadword.order}`;
    if (seenVariants.has(variantKey)) {
      issues.push({ lineNumber, reason: "duplicate_variant" });
      continue;
    }
    seenVariants.add(variantKey);

    const variant: CmudictVariant = {
      sourceWord,
      word: parsedHeadword.word,
      order: parsedHeadword.order,
      lineNumber,
      arpabet,
      rawArpabet: arpabet.join(" "),
    };
    const variants = grouped.get(normalizedWord);
    if (variants) variants.push(variant);
    else grouped.set(normalizedWord, [variant]);
    entryCount += 1;
  }

  const entries = new Map<string, readonly CmudictVariant[]>();
  for (const [word, variants] of grouped) {
    entries.set(
      word,
      [...variants].sort(
        (left, right) => left.order - right.order || left.lineNumber - right.lineNumber,
      ),
    );
  }

  return {
    entries,
    issues,
    entryCount,
    wordCount: entries.size,
  };
}

export type CmudictFetch = (
  input: string,
  init?: {
    method?: "GET";
    headers?: Record<string, string>;
  },
) => Promise<Response>;

export interface LoadCmudictDictionaryOptions {
  url?: string;
  fetch?: CmudictFetch;
}

/**
 * Load the local static CMUdict asset from the app's own public directory.
 * The caller may inject the local fetch implementation; no external host is
 * contacted. HTTP or network failures become a safe provider error.
 */
export async function loadCmudictDictionaryFromLocalAsset(
  options: LoadCmudictDictionaryOptions = {},
): Promise<CmudictDictionary> {
  const fetchImpl =
    options.fetch ??
    (typeof globalThis.fetch === "function"
      ? (globalThis.fetch.bind(globalThis) as CmudictFetch)
      : undefined);
  if (!fetchImpl) {
    throw new CmudictPronunciationProviderError("dictionary_unavailable");
  }

  let response: Response;
  try {
    response = await fetchImpl(options.url ?? CMUDICT_LOCAL_ASSET_URL, {
      method: "GET",
      headers: { Accept: "text/plain" },
    });
  } catch {
    throw new CmudictPronunciationProviderError("dictionary_unavailable");
  }
  if (!response.ok) {
    throw new CmudictPronunciationProviderError("dictionary_unavailable");
  }

  let text: string;
  try {
    text = await response.text();
  } catch {
    throw new CmudictPronunciationProviderError("dictionary_unavailable");
  }

  const dictionary = parseCmudictDictionary(text);
  if (dictionary.entryCount === 0) {
    throw new CmudictPronunciationProviderError("invalid_dictionary");
  }
  return dictionary;
}

export interface CmudictPronunciationProvider {
  lookup(word: string): Promise<readonly PronunciationReferenceEntry[]>;
}

export interface CmudictPronunciationProviderOptions {
  /** Pre-parsed local dictionary. Takes precedence over `dictionaryText`. */
  dictionary?: CmudictDictionary;
  /** Raw local CMUdict text; parsed once when the provider is created. */
  dictionaryText?: string;
  /** Injectable clock for `source.retrievedAt`; defaults to current time. */
  now?: () => Date;
  /** Override provenance revision only when deliberately using another snapshot. */
  sourceRevision?: string;
}

function slugifyCmudictWord(word: string): string {
  const slug = word
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "word";
}

function buildRetrievedAt(now: () => Date): string {
  const date = now();
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
    throw new CmudictPronunciationProviderError("invalid_clock");
  }
  return date.toISOString();
}

export function createCmudictPronunciationProvider(
  options: CmudictPronunciationProviderOptions = {},
): CmudictPronunciationProvider {
  const dictionary =
    options.dictionary ??
    (options.dictionaryText !== undefined
      ? parseCmudictDictionary(options.dictionaryText)
      : undefined);
  if (!dictionary) {
    throw new CmudictPronunciationProviderError("dictionary_unavailable");
  }

  return {
    async lookup(word: string): Promise<readonly PronunciationReferenceEntry[]> {
      const normalizedWord = normalizeReferenceWord(word);
      if (!normalizedWord) {
        throw new CmudictPronunciationProviderError("invalid_word");
      }

      const variants = dictionary.entries.get(normalizedWord);
      if (!variants || variants.length === 0) return [];

      const retrievedAt = buildRetrievedAt(options.now ?? (() => new Date()));
      const sourceRevision = options.sourceRevision ?? CMUDICT_SOURCE_REVISION;
      const slug = slugifyCmudictWord(normalizedWord);
      const entries: PronunciationReferenceEntry[] = [];

      for (const variant of variants) {
        const conversion = convertArpabetToIpa(variant.arpabet);
        if (conversion.status !== "converted") continue;

        const entry: PronunciationReferenceEntry = {
          id: `cmudict-${slug}-${variant.order}`,
          word: variant.word,
          grammaticalVariant: absent("not_in_source"),
          sense: absent("not_in_source"),
          accent: {
            originalLabel: absent("not_in_source"),
            classification: absent("not_in_source"),
          },
          transcription: available({
            ipa: conversion.ipa,
            type: available("phonemic"),
            raw: variant.rawArpabet,
            normalizationVersion: available(ARPABET_TO_IPA_NORMALIZATION_VERSION),
          }),
          syllables: absent("not_supported"),
          stress: conversion.stress,
          audio: absent("not_in_source"),
          source: {
            provider: "cmudict",
            sourceUrl: CMUDICT_SOURCE_URL,
            revision: available(sourceRevision),
            retrievedAt,
            license: available({ ...CMUDICT_SOURCE_LICENSE }),
            attribution: available({ ...CMUDICT_SOURCE_ATTRIBUTION }),
          },
          validation: {
            state: "derived_reference",
            method: "derived_conversion",
            checkedAt: absent("not_applicable"),
            transformation: available({
              id: ARPABET_TO_IPA_TRANSFORMATION_ID,
              version: ARPABET_TO_IPA_VERSION,
            }),
            issues: [...conversion.issues],
          },
        };

        entries.push(parsePronunciationReference(entry));
      }

      return entries;
    },
  };
}

export interface CmudictLookupOptions
  extends CmudictPronunciationProviderOptions, LoadCmudictDictionaryOptions {}

export async function createCmudictPronunciationProviderFromLocalAsset(
  options: CmudictLookupOptions = {},
): Promise<CmudictPronunciationProvider> {
  if (options.dictionary || options.dictionaryText !== undefined) {
    return createCmudictPronunciationProvider(options);
  }
  const dictionary = await loadCmudictDictionaryFromLocalAsset({
    url: options.url,
    fetch: options.fetch,
  });
  return createCmudictPronunciationProvider({ ...options, dictionary });
}

export async function lookupCmudictPronunciation(
  word: string,
  options: CmudictLookupOptions = {},
): Promise<readonly PronunciationReferenceEntry[]> {
  const provider = await createCmudictPronunciationProviderFromLocalAsset(options);
  return provider.lookup(word);
}
