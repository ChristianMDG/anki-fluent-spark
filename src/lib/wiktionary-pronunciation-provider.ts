import { z } from "zod";
import {
  absent,
  available,
  classifyAccent,
  isIdentifiableLicense,
  parsePronunciationReference,
  unknownData,
  type AccentMappingRule,
  type AttributionInfo,
  type LicenseInfo,
  type Presence,
  type PronunciationReferenceEntry,
  type ReferenceAudioFile,
} from "./pronunciation-reference";

/**
 * Wiktionary pronunciation adapter.
 *
 * This module only emits `candidate_reference` entries with
 * `unvalidated_import`: import provenance is not editorial validation. It
 * never promotes import data to a verified reference and never changes the
 * provider-independent contract in `pronunciation-reference.ts`.
 */

export const WIKTIONARY_API_URL = "https://en.wiktionary.org/w/api.php";
export const COMMONS_API_URL = "https://commons.wikimedia.org/w/api.php";
export const DEFAULT_WIKTIONARY_USER_AGENT =
  "anki-fluent-spark/1.0 (educational pronunciation reference lookup)";
export const DEFAULT_WIKTIONARY_TIMEOUT_MS = 10_000;
export const WIKTIONARY_IPA_NORMALIZATION_VERSION = "wiktionary-ipa@1";
export const COMMONS_MAX_TITLES_PER_REQUEST = 50;

export const WIKTIONARY_TEXT_LICENSE: LicenseInfo = {
  id: "CC-BY-SA-4.0",
  name: "Creative Commons Attribution-ShareAlike 4.0 International",
  url: available("https://creativecommons.org/licenses/by-sa/4.0/"),
  shareAlike: true,
};

export const WIKTIONARY_WIKITEXT_ATTRIBUTION: AttributionInfo = {
  text: "Wiktionary contributors — CC BY-SA 4.0",
  author: available("Wiktionary contributors"),
  url: available("https://en.wiktionary.org/"),
};

/**
 * Default accent rules are intentionally empty. Labels such as `RP`, `UK`,
 * `Southern England`, `GA` or `General American` remain unclassified unless a
 * consumer supplies explicit, reviewed `AccentMappingRule` entries.
 */
export const DEFAULT_WIKTIONARY_ACCENT_RULES: readonly AccentMappingRule[] = [];

export const WIKTIONARY_PROVIDER_ERROR_CODES = [
  "invalid_word",
  "page_not_found",
  "no_pronunciation",
  "invalid_api_response",
  "http_error",
  "timeout",
  "network_error",
  "unknown_structure",
  "ambiguous_phonetic_data",
] as const;

export type WiktionaryProviderErrorCode = (typeof WIKTIONARY_PROVIDER_ERROR_CODES)[number];

const SAFE_ERROR_MESSAGES: Record<WiktionaryProviderErrorCode, string> = {
  invalid_word: "Enter a word to look up.",
  page_not_found: "No Wiktionary page was found for this word.",
  no_pronunciation: "No English pronunciation was found for this word.",
  invalid_api_response: "The pronunciation service returned an unreadable response.",
  http_error: "The pronunciation service is temporarily unavailable.",
  timeout: "The pronunciation request timed out. Please try again.",
  network_error: "Could not reach the pronunciation service. Check your connection and try again.",
  unknown_structure:
    "The Wiktionary pronunciation format could not be interpreted safely and was not imported.",
  ambiguous_phonetic_data: "The Wiktionary pronunciation data is ambiguous and was not imported.",
};

/**
 * Public error with a stable code and a safe user-facing message. Raw provider
 * bodies, fetch errors and internal stack details are deliberately not stored.
 */
export class WiktionaryPronunciationProviderError extends Error {
  readonly code: WiktionaryProviderErrorCode;

  constructor(code: WiktionaryProviderErrorCode) {
    super(SAFE_ERROR_MESSAGES[code]);
    this.name = "WiktionaryPronunciationProviderError";
    this.code = code;
  }
}

export type WiktionaryFetch = (
  input: string,
  init: {
    method: "GET";
    headers: Record<string, string>;
    signal: AbortSignal;
  },
) => Promise<Response>;

export interface WiktionaryPronunciationProviderOptions {
  fetch?: WiktionaryFetch;
  now?: () => Date;
  timeoutMs?: number;
  accentRules?: readonly AccentMappingRule[];
  userAgent?: string;
  wiktionaryApiUrl?: string;
  commonsApiUrl?: string;
}

export interface WiktionaryPronunciationProvider {
  lookup(word: string): Promise<readonly PronunciationReferenceEntry[]>;
}

export interface BuiltMediaWikiRequest {
  url: string;
  method: "GET";
  headers: Record<string, string>;
}

class RequestTimeoutMarker extends Error {}

function isAbortError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const name = (error as { name?: unknown }).name;
  return name === "AbortError" || name === "TimeoutError";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeWordInput(word: string): string {
  return word.normalize("NFKC").replace(/\s+/g, " ").trim();
}

function cleanAudioFileName(fileName: string): string {
  return fileName
    .normalize("NFKC")
    .trim()
    .replace(/^(?:File|Image):/i, "")
    .trim();
}

function collapseWhitespace(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function buildWiktionaryParseRequest(
  word: string,
  options: { apiUrl?: string; userAgent?: string } = {},
): BuiltMediaWikiRequest {
  const params = new URLSearchParams({
    action: "parse",
    page: word,
    prop: "wikitext|revid",
    format: "json",
    formatversion: "2",
    redirects: "1",
  });
  return {
    url: `${options.apiUrl ?? WIKTIONARY_API_URL}?${params.toString()}`,
    method: "GET",
    headers: {
      "User-Agent": options.userAgent ?? DEFAULT_WIKTIONARY_USER_AGENT,
      Accept: "application/json",
    },
  };
}

function buildCommonsImageInfoRequest(
  fileNames: readonly string[],
  options: { apiUrl?: string; userAgent?: string } = {},
): BuiltMediaWikiRequest {
  const titles = Array.from(
    new Set(
      fileNames
        .map(cleanAudioFileName)
        .filter(Boolean)
        .map((fileName) => `File:${fileName}`),
    ),
  );
  const params = new URLSearchParams({
    action: "query",
    format: "json",
    formatversion: "2",
    prop: "imageinfo",
    iiprop: "url|size|mime|extmetadata",
    titles: titles.join("|"),
    redirects: "1",
  });
  return {
    url: `${options.apiUrl ?? COMMONS_API_URL}?${params.toString()}`,
    method: "GET",
    headers: {
      "User-Agent": options.userAgent ?? DEFAULT_WIKTIONARY_USER_AGENT,
      Accept: "application/json",
    },
  };
}

export { buildCommonsImageInfoRequest, buildWiktionaryParseRequest };

async function fetchJsonWithTimeout(
  fetchImpl: WiktionaryFetch,
  request: BuiltMediaWikiRequest,
  timeoutMs: number,
): Promise<unknown> {
  const controller = new AbortController();
  let rejectTimeout: ((error: RequestTimeoutMarker) => void) | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    rejectTimeout = reject;
  });

  const timer = setTimeout(() => {
    controller.abort();
    rejectTimeout?.(new RequestTimeoutMarker());
  }, timeoutMs);

  try {
    let response: Response;
    try {
      response = await Promise.race([
        fetchImpl(request.url, {
          method: request.method,
          headers: request.headers,
          signal: controller.signal,
        }),
        timeoutPromise,
      ]);
    } catch (error) {
      if (error instanceof RequestTimeoutMarker || isAbortError(error)) {
        throw new WiktionaryPronunciationProviderError("timeout");
      }
      throw new WiktionaryPronunciationProviderError("network_error");
    }

    if (!response.ok) {
      throw new WiktionaryPronunciationProviderError("http_error");
    }

    try {
      return await Promise.race([response.json(), timeoutPromise]);
    } catch (error) {
      if (error instanceof RequestTimeoutMarker || isAbortError(error)) {
        throw new WiktionaryPronunciationProviderError("timeout");
      }
      throw new WiktionaryPronunciationProviderError("invalid_api_response");
    }
  } finally {
    clearTimeout(timer);
  }
}

const mediaWikiErrorSchema = z
  .object({
    code: z.string(),
    info: z.string().optional(),
  })
  .passthrough();

const wiktionaryParsePayloadSchema = z
  .object({
    parse: z
      .object({
        title: z.string().min(1),
        pageid: z.number().int().optional(),
        revid: z.number().int().optional(),
        wikitext: z.string(),
      })
      .passthrough()
      .optional(),
    error: mediaWikiErrorSchema.optional(),
  })
  .passthrough();

interface ParsedWiktionaryPage {
  title: string;
  revid: number | null;
  wikitext: string;
}

function parseWiktionaryApiPayload(payload: unknown): ParsedWiktionaryPage {
  const parsed = wiktionaryParsePayloadSchema.safeParse(payload);
  if (!parsed.success) {
    throw new WiktionaryPronunciationProviderError("invalid_api_response");
  }
  if (parsed.data.error) {
    if (parsed.data.error.code === "missingtitle") {
      throw new WiktionaryPronunciationProviderError("page_not_found");
    }
    throw new WiktionaryPronunciationProviderError("invalid_api_response");
  }
  if (!parsed.data.parse) {
    throw new WiktionaryPronunciationProviderError("invalid_api_response");
  }
  return {
    title: parsed.data.parse.title,
    revid: parsed.data.parse.revid ?? null,
    wikitext: parsed.data.parse.wikitext,
  };
}

const commonsImageInfoSchema = z
  .object({
    query: z
      .object({
        pages: z.array(
          z
            .object({
              title: z.string(),
              missing: z.union([z.boolean(), z.string()]).optional(),
              imageinfo: z
                .array(
                  z
                    .object({
                      url: z.string().optional(),
                      mime: z.string().optional(),
                      extmetadata: z.record(z.unknown()).optional(),
                    })
                    .passthrough(),
                )
                .optional(),
            })
            .passthrough(),
        ),
        normalized: z
          .array(z.object({ from: z.string(), to: z.string() }).passthrough())
          .optional(),
        redirects: z.array(z.object({ from: z.string(), to: z.string() }).passthrough()).optional(),
      })
      .passthrough()
      .optional(),
    error: mediaWikiErrorSchema.optional(),
  })
  .passthrough();

interface CommonsAudioMetadata {
  title: string;
  url: string | null;
  mime: string | null;
  licenseShortName: string | null;
  usageTerms: string | null;
  licenseUrl: string | null;
  artist: string | null;
  credit: string | null;
  attribution: string | null;
}

interface CommonsAudioLookup {
  metadataByKey: Map<string, CommonsAudioMetadata>;
  aliasByKey: Map<string, string>;
}

function canonicalCommonsTitleKey(title: string): string {
  return cleanAudioFileName(title).replace(/_/g, " ").replace(/\s+/g, " ").trim().toLowerCase();
}

function decodeHtmlEntities(value: string): string {
  return value
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : "";
    })
    .replace(/&#(\d+);/g, (_, decimal: string) => {
      const code = Number.parseInt(decimal, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : "";
    });
}

function cleanMetadataText(value: unknown): string {
  if (typeof value !== "string") return "";
  const withoutTags = value.replace(/<[^>]*>/g, " ");
  return collapseWhitespace(decodeHtmlEntities(withoutTags));
}

function readMetadataField(extmetadata: Record<string, unknown> | undefined, key: string): string {
  if (!extmetadata) return "";
  const field = extmetadata[key];
  if (isRecord(field) && "value" in field) {
    return cleanMetadataText(field.value);
  }
  return cleanMetadataText(field);
}

function parseCommonsAudioLookup(payload: unknown): CommonsAudioLookup {
  const parsed = commonsImageInfoSchema.safeParse(payload);
  if (!parsed.success) {
    throw new WiktionaryPronunciationProviderError("invalid_api_response");
  }
  if (parsed.data.error) {
    throw new WiktionaryPronunciationProviderError("invalid_api_response");
  }
  const query = parsed.data.query;
  if (!query) {
    throw new WiktionaryPronunciationProviderError("invalid_api_response");
  }

  const metadataByKey = new Map<string, CommonsAudioMetadata>();
  for (const page of query.pages) {
    if (page.missing === true || page.missing === "") continue;
    const imageinfo = page.imageinfo?.[0];
    if (!imageinfo) continue;
    const extmetadata = imageinfo.extmetadata;
    const metadata: CommonsAudioMetadata = {
      title: page.title,
      url: cleanMetadataText(imageinfo.url) || null,
      mime: cleanMetadataText(imageinfo.mime) || null,
      licenseShortName: readMetadataField(extmetadata, "LicenseShortName") || null,
      usageTerms: readMetadataField(extmetadata, "UsageTerms") || null,
      licenseUrl: readMetadataField(extmetadata, "LicenseUrl") || null,
      artist: readMetadataField(extmetadata, "Artist") || null,
      credit: readMetadataField(extmetadata, "Credit") || null,
      attribution: readMetadataField(extmetadata, "Attribution") || null,
    };
    metadataByKey.set(canonicalCommonsTitleKey(page.title), metadata);
  }

  const aliasByKey = new Map<string, string>();
  for (const entry of [...(query.normalized ?? []), ...(query.redirects ?? [])]) {
    aliasByKey.set(canonicalCommonsTitleKey(entry.from), entry.to);
  }

  return { metadataByKey, aliasByKey };
}

function findCommonsMetadata(
  lookup: CommonsAudioLookup,
  fileName: string,
): CommonsAudioMetadata | null {
  let key = canonicalCommonsTitleKey(fileName);
  const seen = new Set<string>();
  for (let hop = 0; hop < 5; hop += 1) {
    if (seen.has(key)) break;
    seen.add(key);
    const metadata = lookup.metadataByKey.get(key);
    if (metadata) return metadata;
    const alias = lookup.aliasByKey.get(key);
    if (!alias) break;
    key = canonicalCommonsTitleKey(alias);
  }
  return null;
}

async function fetchCommonsAudioLookup(
  fileNames: readonly string[],
  runtime: Required<Pick<WiktionaryPronunciationProviderOptions, "fetch" | "timeoutMs">> &
    Pick<WiktionaryPronunciationProviderOptions, "userAgent" | "commonsApiUrl">,
): Promise<CommonsAudioLookup> {
  const metadataByKey = new Map<string, CommonsAudioMetadata>();
  const aliasByKey = new Map<string, string>();
  const uniqueNames = Array.from(new Set(fileNames.map(cleanAudioFileName).filter(Boolean)));

  for (let index = 0; index < uniqueNames.length; index += COMMONS_MAX_TITLES_PER_REQUEST) {
    const batch = uniqueNames.slice(index, index + COMMONS_MAX_TITLES_PER_REQUEST);
    const request = buildCommonsImageInfoRequest(batch, {
      apiUrl: runtime.commonsApiUrl,
      userAgent: runtime.userAgent,
    });
    const payload = await fetchJsonWithTimeout(runtime.fetch, request, runtime.timeoutMs);
    const batchLookup = parseCommonsAudioLookup(payload);
    for (const [key, value] of batchLookup.metadataByKey) {
      metadataByKey.set(key, value);
    }
    for (const [key, value] of batchLookup.aliasByKey) {
      aliasByKey.set(key, value);
    }
  }

  return { metadataByKey, aliasByKey };
}

function normalizeCommonsLicenseName(value: string): string {
  return collapseWhitespace(value.normalize("NFKC"));
}

const UNIDENTIFIABLE_COMMONS_LICENSE_PATTERN =
  /^(?:unknown|unidentified|none|n\/?a|n\/a|not available|not specified|-|—|all rights reserved|copyright(?:ed)?|non-free|fair use|proprietary)$/i;

function commonsLicenseId(shortName: string): string {
  const normalized = normalizeCommonsLicenseName(shortName);
  if (/^public domain$/i.test(normalized)) return "PUBLIC-DOMAIN";
  if (/^cc0(?:[\s-]*1\.0)?$/i.test(normalized)) return "CC0-1.0";
  if (/^cc\b/i.test(normalized)) {
    return normalized
      .toUpperCase()
      .replace(/[^A-Z0-9.]+/g, "-")
      .replace(/-+/g, "-")
      .replace(/^-|-$/g, "");
  }
  const token = normalized
    .replace(/\s+/g, "-")
    .replace(/[^\p{L}\p{N}.-]+/gu, "")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return token || normalized;
}

function isShareAlikeLicense(shortName: string, usageTerms: string, url: string): boolean {
  const haystack = `${shortName} ${usageTerms} ${url}`.toLowerCase();
  return /by-sa|share[\s-]?alike|sharealike|\bgfdl\b/.test(haystack);
}

function extractCommonsLicense(metadata: CommonsAudioMetadata): {
  license: Presence<LicenseInfo>;
  issue: string | null;
} {
  const rawShortName = normalizeCommonsLicenseName(metadata.licenseShortName ?? "");
  const rawUsageTerms = normalizeCommonsLicenseName(metadata.usageTerms ?? "");
  const rawName = rawShortName || rawUsageTerms;
  if (!rawName || UNIDENTIFIABLE_COMMONS_LICENSE_PATTERN.test(rawName)) {
    return {
      license: unknownData("invalid_source_data"),
      issue: "Audio file has no identifiable license.",
    };
  }

  const id = commonsLicenseId(rawShortName || rawUsageTerms);
  const name = rawUsageTerms || rawShortName;
  const licenseUrl = metadata.licenseUrl?.trim() ?? "";
  let urlPresence: Presence<string> = absent("not_in_source");
  if (licenseUrl) {
    try {
      const parsedUrl = new URL(licenseUrl);
      if (parsedUrl.protocol === "http:" || parsedUrl.protocol === "https:") {
        urlPresence = available(parsedUrl.toString());
      }
    } catch {
      urlPresence = unknownData("invalid_source_data");
    }
  }

  const license: LicenseInfo = {
    id,
    name,
    url: urlPresence,
    shareAlike: isShareAlikeLicense(rawShortName, rawUsageTerms, licenseUrl),
  };
  if (
    !isIdentifiableLicense(license) ||
    UNIDENTIFIABLE_COMMONS_LICENSE_PATTERN.test(license.id) ||
    UNIDENTIFIABLE_COMMONS_LICENSE_PATTERN.test(license.name)
  ) {
    return {
      license: unknownData("invalid_source_data"),
      issue: "Audio file has no identifiable license.",
    };
  }
  return { license: available(license), issue: null };
}

function extractCommonsAttribution(
  metadata: CommonsAudioMetadata,
  sourcePageUrl: string,
): { attribution: Presence<AttributionInfo>; issue: string | null } {
  const credit = metadata.credit?.trim() ?? "";
  const genericCreditOnly =
    !metadata.artist && !metadata.attribution && /^(own work|self[- ]made)$/i.test(credit);
  const author =
    metadata.artist?.trim() ||
    metadata.attribution?.trim() ||
    (credit && !genericCreditOnly ? credit : "");

  if (!author) {
    return {
      attribution: unknownData("invalid_source_data"),
      issue: "Audio file has no usable attribution.",
    };
  }

  const authorKey = author.toLowerCase();
  const includeCredit =
    credit && credit.toLowerCase() !== authorKey && !/^(own work|self[- ]made)$/i.test(credit);
  const text = includeCredit ? `${author} — ${credit}` : author;
  return {
    attribution: available({
      text,
      author: available(author),
      url: available(sourcePageUrl),
    }),
    issue: null,
  };
}

function buildCommonsPageUrl(fileName: string): string {
  const underscored = cleanAudioFileName(fileName).replace(/ /g, "_");
  return `https://commons.wikimedia.org/wiki/File:${encodeURIComponent(underscored)}`;
}

function buildReferenceAudioFile(
  fileName: string,
  metadata: CommonsAudioMetadata | null,
  issues: string[],
): ReferenceAudioFile | null {
  if (!metadata?.url) {
    issues.push(`Audio file "${fileName}" has no usable Commons metadata.`);
    return null;
  }
  let audioUrl: URL;
  try {
    audioUrl = new URL(metadata.url);
  } catch {
    issues.push(`Audio file "${fileName}" has no usable Commons URL.`);
    return null;
  }
  if (audioUrl.protocol !== "http:" && audioUrl.protocol !== "https:") {
    issues.push(`Audio file "${fileName}" has no usable Commons URL.`);
    return null;
  }

  const sourcePageUrl = buildCommonsPageUrl(metadata.title || fileName);
  const { license, issue: licenseIssue } = extractCommonsLicense(metadata);
  if (licenseIssue) issues.push(`${licenseIssue} (${fileName})`);

  const { attribution, issue: attributionIssue } = extractCommonsAttribution(
    metadata,
    sourcePageUrl,
  );
  if (attributionIssue) issues.push(`${attributionIssue} (${fileName})`);

  return {
    url: audioUrl.toString(),
    mimeType: metadata.mime ? available(metadata.mime) : absent("not_in_source"),
    sourcePageUrl: available(sourcePageUrl),
    license,
    attribution,
  };
}

interface ParsedTemplate {
  name: string;
  args: string[];
}

function findTemplateEnd(line: string, start: number): number {
  let depth = 0;
  let index = start;
  while (index < line.length) {
    if (line.startsWith("{{", index)) {
      depth += 1;
      index += 2;
      continue;
    }
    if (line.startsWith("}}", index)) {
      depth -= 1;
      index += 2;
      if (depth === 0) return index;
      continue;
    }
    index += 1;
  }
  return -1;
}

function splitTemplateArguments(content: string): string[] {
  const args: string[] = [];
  let current = "";
  let curlyDepth = 0;
  let bracketDepth = 0;
  for (let index = 0; index < content.length; index += 1) {
    const pair = content.slice(index, index + 2);
    if (pair === "{{") {
      curlyDepth += 1;
      current += pair;
      index += 1;
      continue;
    }
    if (pair === "}}" && curlyDepth > 0) {
      curlyDepth -= 1;
      current += pair;
      index += 1;
      continue;
    }
    if (pair === "[[") {
      bracketDepth += 1;
      current += pair;
      index += 1;
      continue;
    }
    if (pair === "]]" && bracketDepth > 0) {
      bracketDepth -= 1;
      current += pair;
      index += 1;
      continue;
    }
    if (content[index] === "|" && curlyDepth === 0 && bracketDepth === 0) {
      args.push(current.trim());
      current = "";
      continue;
    }
    current += content[index];
  }
  args.push(current.trim());
  return args;
}

function parseTemplateContent(content: string): ParsedTemplate {
  const args = splitTemplateArguments(content);
  const name = (args[0] ?? "").trim().toLowerCase();
  return { name, args: args.slice(1) };
}

function extractLineTemplates(line: string): { templates: ParsedTemplate[]; hasUnclosed: boolean } {
  const templates: ParsedTemplate[] = [];
  let index = 0;
  let hasUnclosed = false;
  while (index < line.length) {
    const start = line.indexOf("{{", index);
    if (start === -1) break;
    const end = findTemplateEnd(line, start);
    if (end === -1) {
      hasUnclosed = true;
      break;
    }
    const content = line.slice(start + 2, end - 2);
    templates.push(parseTemplateContent(content));
    index = end;
  }
  return { templates, hasUnclosed };
}

function findNamedArgument(args: readonly string[], name: string): string | null {
  const prefix = `${name.toLowerCase()}=`;
  for (const arg of args) {
    const trimmed = arg.trim();
    const lower = trimmed.toLowerCase();
    if (lower.startsWith(prefix)) {
      return trimmed.slice(prefix.length).trim();
    }
  }
  return null;
}

function isNamedArgument(arg: string): boolean {
  let curlyDepth = 0;
  let bracketDepth = 0;
  for (let index = 0; index < arg.length; index += 1) {
    const pair = arg.slice(index, index + 2);
    if (pair === "{{") {
      curlyDepth += 1;
      index += 1;
      continue;
    }
    if (pair === "}}" && curlyDepth > 0) {
      curlyDepth -= 1;
      index += 1;
      continue;
    }
    if (pair === "[[") {
      bracketDepth += 1;
      index += 1;
      continue;
    }
    if (pair === "]]" && bracketDepth > 0) {
      bracketDepth -= 1;
      index += 1;
      continue;
    }
    if (arg[index] === "=" && curlyDepth === 0 && bracketDepth === 0) return true;
  }
  return false;
}

function positionalArguments(args: readonly string[]): string[] {
  return args.filter((arg) => !isNamedArgument(arg)).map((arg) => arg.trim());
}

function stripWikiMarkup(value: string): string {
  let result = value.replace(/<[^>]*>/g, " ");
  result = result.replace(/\[\[(?:[^|\]]*\|)?([^\]]*)\]\]/g, "$1");
  result = result.replace(/'''?/g, "");
  return collapseWhitespace(decodeHtmlEntities(result));
}

function splitLabelTokens(rawTokens: readonly string[]): string[] {
  const labels: string[] = [];
  const seen = new Set<string>();
  for (const rawToken of rawTokens) {
    const cleaned = stripWikiMarkup(rawToken);
    if (!cleaned) continue;
    for (const piece of cleaned.split(",")) {
      const label = collapseWhitespace(piece);
      if (!label) continue;
      const key = label.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      labels.push(label);
    }
  }
  return labels;
}

const GRAMMATICAL_HEADINGS = new Map<string, string>([
  ["noun", "noun"],
  ["verb", "verb"],
  ["adjective", "adjective"],
  ["adverb", "adverb"],
  ["pronoun", "pronoun"],
  ["preposition", "preposition"],
  ["conjunction", "conjunction"],
  ["interjection", "interjection"],
  ["determiner", "determiner"],
  ["article", "article"],
  ["particle", "particle"],
  ["numeral", "numeral"],
  ["proper noun", "proper noun"],
  ["auxiliary verb", "auxiliary verb"],
  ["modal verb", "modal verb"],
  ["contraction", "contraction"],
  ["symbol", "symbol"],
]);

function normalizeGrammaticalLabel(value: string): string | null {
  const cleaned = collapseWhitespace(stripWikiMarkup(value)).toLowerCase();
  const direct = GRAMMATICAL_HEADINGS.get(cleaned);
  if (direct) return direct;
  if (/^(?:past|present|future) (?:of|tense|participle)\b/.test(cleaned)) return cleaned;
  if (/^(?:past|present) participle$|^gerund$|^plural$/.test(cleaned)) return cleaned;
  return null;
}

function uniqueStrings(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    const trimmed = value.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(trimmed);
  }
  return result;
}

function normalizeIpa(raw: string): string {
  return collapseWhitespace(raw.normalize("NFKC"));
}

interface ParsedIpaValue {
  raw: string;
  ipa: string;
  type: "phonemic" | "phonetic";
}

interface ParsedIpaTemplate {
  english: boolean;
  values: ParsedIpaValue[];
  accentLabels: string[];
  grammaticalLabels: string[];
  ambiguous: boolean;
  issues: string[];
}

function parseIpaValue(value: string): {
  parsed: ParsedIpaValue | null;
  ambiguous: boolean;
  incomplete: boolean;
} {
  const raw = value.trim();
  if (!raw) return { parsed: null, ambiguous: false, incomplete: true };

  const startsPhonemic = raw.startsWith("/");
  const endsPhonemic = raw.endsWith("/");
  const startsPhonetic = raw.startsWith("[");
  const endsPhonetic = raw.endsWith("]");
  const hasMixedDelimiters = (startsPhonemic || endsPhonemic) && (startsPhonetic || endsPhonetic);

  if (hasMixedDelimiters) {
    return { parsed: null, ambiguous: true, incomplete: false };
  }

  if (startsPhonemic && endsPhonemic) {
    const inner = raw.slice(1, -1);
    if (!inner.trim()) return { parsed: null, ambiguous: false, incomplete: true };
    if (inner.includes("/") || inner.includes("[") || inner.includes("]")) {
      return { parsed: null, ambiguous: true, incomplete: false };
    }
    const normalized = normalizeIpa(raw);
    return {
      parsed: { raw, ipa: normalized, type: "phonemic" },
      ambiguous: false,
      incomplete: false,
    };
  }

  if (startsPhonetic && endsPhonetic) {
    const inner = raw.slice(1, -1);
    if (!inner.trim()) return { parsed: null, ambiguous: false, incomplete: true };
    if (inner.includes("[") || inner.includes("]") || inner.includes("/")) {
      return { parsed: null, ambiguous: true, incomplete: false };
    }
    const normalized = normalizeIpa(raw);
    return {
      parsed: { raw, ipa: normalized, type: "phonetic" },
      ambiguous: false,
      incomplete: false,
    };
  }

  return { parsed: null, ambiguous: false, incomplete: true };
}

function parseIpaTemplate(template: ParsedTemplate): ParsedIpaTemplate {
  const positional = positionalArguments(template.args);
  const language = (positional[0] ?? "").trim().toLowerCase();
  if (language !== "en") {
    return {
      english: false,
      values: [],
      accentLabels: [],
      grammaticalLabels: [],
      ambiguous: false,
      issues: [],
    };
  }

  const values: ParsedIpaValue[] = [];
  const accentLabels: string[] = [];
  const grammaticalLabels: string[] = [];
  const issues: string[] = [];
  let ambiguous = false;

  const accentRaw = findNamedArgument(template.args, "a");
  if (accentRaw) {
    for (const label of splitLabelTokens([accentRaw])) {
      const grammar = normalizeGrammaticalLabel(label);
      if (grammar) grammaticalLabels.push(grammar);
      else accentLabels.push(label);
    }
  }

  const valueArgs = positional.slice(1);
  if (valueArgs.length === 0) {
    issues.push("Skipped an IPA template with no transcription.");
  }
  for (const value of valueArgs) {
    const outcome = parseIpaValue(value);
    if (outcome.ambiguous) {
      ambiguous = true;
    } else if (outcome.parsed) {
      values.push(outcome.parsed);
    } else if (outcome.incomplete) {
      issues.push("Skipped an incomplete IPA value.");
    }
  }

  if (values.length === 0 && valueArgs.length > 0 && !ambiguous) {
    issues.push("Skipped an IPA template with no valid transcription.");
  }

  return {
    english: true,
    values,
    accentLabels: uniqueStrings(accentLabels),
    grammaticalLabels: uniqueStrings(grammaticalLabels),
    ambiguous,
    issues,
  };
}

function parseLabelTemplate(template: ParsedTemplate): {
  english: boolean;
  accentLabels: string[];
  grammaticalLabels: string[];
} {
  const positional = positionalArguments(template.args);
  const language = (positional[0] ?? "").trim().toLowerCase();
  if (language !== "en") {
    return { english: false, accentLabels: [], grammaticalLabels: [] };
  }
  const accentLabels: string[] = [];
  const grammaticalLabels: string[] = [];
  const labelTokens = splitLabelTokens(positional.slice(1));
  for (const label of labelTokens) {
    const grammar = normalizeGrammaticalLabel(label);
    if (grammar) grammaticalLabels.push(grammar);
    else accentLabels.push(label);
  }
  return {
    english: true,
    accentLabels: uniqueStrings(accentLabels),
    grammaticalLabels: uniqueStrings(grammaticalLabels),
  };
}

function parseAudioTemplate(template: ParsedTemplate): {
  english: boolean;
  fileName: string | null;
  incomplete: boolean;
} {
  const positional = positionalArguments(template.args);
  const language = (positional[0] ?? "").trim().toLowerCase();
  if (language !== "en") {
    return { english: false, fileName: null, incomplete: false };
  }
  const fileName = cleanAudioFileName(positional[1] ?? "");
  if (!fileName) {
    return { english: true, fileName: null, incomplete: true };
  }
  return { english: true, fileName, incomplete: false };
}

function parseEnprAccentLabels(template: ParsedTemplate): string[] {
  const accentRaw = findNamedArgument(template.args, "a");
  return accentRaw ? splitLabelTokens([accentRaw]) : [];
}

interface SectionNode {
  level: number;
  title: string;
  parent: SectionNode | null;
  lines: string[];
  children: SectionNode[];
}

const HEADING_PATTERN = /^(={2,6})\s*(.+?)\s*\1\s*$/;

function parseHeadingLine(line: string): { level: number; title: string } | null {
  const trimmed = line.trim();
  const match = HEADING_PATTERN.exec(trimmed);
  if (!match) return null;
  const title = stripWikiMarkup(match[2]);
  if (!title) return null;
  return { level: match[1].length, title };
}

function buildSectionTree(wikitext: string): SectionNode {
  const root: SectionNode = {
    level: 0,
    title: "",
    parent: null,
    lines: [],
    children: [],
  };
  const stack: SectionNode[] = [root];
  for (const line of wikitext.split(/\r?\n/)) {
    const heading = parseHeadingLine(line);
    if (heading) {
      while (stack.length > 1 && stack[stack.length - 1].level >= heading.level) {
        stack.pop();
      }
      const parent = stack[stack.length - 1];
      const node: SectionNode = {
        level: heading.level,
        title: heading.title,
        parent,
        lines: [],
        children: [],
      };
      parent.children.push(node);
      stack.push(node);
    } else {
      stack[stack.length - 1].lines.push(line);
    }
  }
  return root;
}

function collectPronunciationNodes(node: SectionNode): SectionNode[] {
  const result: SectionNode[] = [];
  for (const child of node.children) {
    if (child.title.toLowerCase() === "pronunciation") {
      result.push(child);
    }
    result.push(...collectPronunciationNodes(child));
  }
  return result;
}

function deriveSectionVariants(pronunciationNode: SectionNode, englishNode: SectionNode): string[] {
  let ancestor = pronunciationNode.parent;
  while (ancestor && ancestor !== englishNode && ancestor.level > englishNode.level) {
    const grammatical = normalizeGrammaticalLabel(ancestor.title);
    if (grammatical) return [grammatical];
    ancestor = ancestor.parent;
  }

  const parent = pronunciationNode.parent;
  if (
    parent &&
    parent !== englishNode &&
    /^etymology\b/i.test(parent.title) &&
    parent.level > englishNode.level
  ) {
    const pronIndex = parent.children.indexOf(pronunciationNode);
    const variants: string[] = [];
    for (const sibling of parent.children.slice(pronIndex + 1)) {
      const grammatical = normalizeGrammaticalLabel(sibling.title);
      if (grammatical) variants.push(grammatical);
    }
    return uniqueStrings(variants);
  }

  return [];
}

interface PronunciationDraft {
  grammaticalVariant: string | null;
  accentLabel: string | null;
  rawIpa: string;
  ipa: string;
  transcriptionType: "phonemic" | "phonetic";
  audioFileNames: string[];
}

interface ListedLine {
  depth: number;
  content: string;
}

function parseListedLine(line: string): ListedLine | null {
  const trimmed = line.trimStart();
  if (trimmed.startsWith("*")) {
    const match = /^(\*+)\s*(.*)$/.exec(trimmed);
    if (!match) return null;
    return { depth: match[1].length, content: match[2].trim() };
  }
  if (trimmed.startsWith("{{")) {
    return { depth: 1, content: trimmed };
  }
  return null;
}

interface ListContextNode {
  depth: number;
  accentLabels: string[];
  grammaticalLabels: string[];
  entries: PronunciationDraft[];
}

const TOLERATED_IGNORED_TEMPLATES = new Set([
  "enpr",
  "rhymes",
  "rhyme",
  "hyphenation",
  "homophones",
  "hmp",
  "q",
  "qual",
  "qualifier",
  "lb",
  "lbl",
  "label",
  "gloss",
  "n-g",
  "non-gloss",
  "m",
  "l",
  "mention",
  "link",
  "w",
  "s",
  "sense",
  "defdate",
  "a",
  "accent",
  "ipa",
  "audio",
]);

function stripCommentsAndRefs(wikitext: string): string {
  let cleaned = wikitext.replace(/<!--[\s\S]*?-->/g, "");
  cleaned = cleaned.replace(/<ref\b[^>]*\/>/gi, "");
  cleaned = cleaned.replace(/<ref\b[^>]*>[\s\S]*?<\/ref\s*>/gi, "");
  return cleaned;
}

interface WiktionaryExtraction {
  drafts: PronunciationDraft[];
  issues: string[];
}

function extractPronunciations(wikitext: string): WiktionaryExtraction {
  const cleaned = stripCommentsAndRefs(wikitext);
  const root = buildSectionTree(cleaned);
  const englishSections = root.children.filter(
    (child) => child.level === 2 && child.title.toLowerCase() === "english",
  );

  const drafts: PronunciationDraft[] = [];
  const issues: string[] = [];
  let sawPronunciationSection = false;
  let sawRecognizedIpaTemplate = false;
  let sawUnsupportedStructure = false;

  for (const englishSection of englishSections) {
    const pronunciationNodes = collectPronunciationNodes(englishSection);
    for (const pronunciationNode of pronunciationNodes) {
      sawPronunciationSection = true;
      const sectionVariants = deriveSectionVariants(pronunciationNode, englishSection);
      const rootListNode: ListContextNode = {
        depth: 0,
        accentLabels: [],
        grammaticalLabels: [],
        entries: [],
      };
      const stack: ListContextNode[] = [rootListNode];

      for (const rawLine of pronunciationNode.lines) {
        const listed = parseListedLine(rawLine);
        if (!listed) {
          if (rawLine.trim().startsWith("{{")) sawUnsupportedStructure = true;
          continue;
        }

        while (stack.length > 1 && stack[stack.length - 1].depth >= listed.depth) {
          stack.pop();
        }
        const parent = stack[stack.length - 1];
        const lineNode: ListContextNode = {
          depth: listed.depth,
          accentLabels: [...parent.accentLabels],
          grammaticalLabels: [...parent.grammaticalLabels],
          entries: [],
        };
        stack.push(lineNode);

        const { templates, hasUnclosed } = extractLineTemplates(listed.content);
        if (hasUnclosed) {
          issues.push("Skipped an unclosed template in a pronunciation section.");
          sawUnsupportedStructure = true;
          continue;
        }
        if (templates.length === 0) continue;

        let lineAccentLabels = [...parent.accentLabels];
        let lineGrammaticalLabels = [...parent.grammaticalLabels];
        const labelTemplates: ParsedTemplate[] = [];
        const ipaTemplates: ParsedTemplate[] = [];
        const audioTemplates: ParsedTemplate[] = [];
        const enprTemplates: ParsedTemplate[] = [];

        for (const template of templates) {
          if (template.name === "a" || template.name === "accent") {
            labelTemplates.push(template);
          } else if (template.name === "ipa") {
            ipaTemplates.push(template);
          } else if (template.name === "audio") {
            audioTemplates.push(template);
          } else if (template.name === "enpr") {
            enprTemplates.push(template);
          } else if (!TOLERATED_IGNORED_TEMPLATES.has(template.name)) {
            sawUnsupportedStructure = true;
          }
        }

        for (const template of labelTemplates) {
          const labels = parseLabelTemplate(template);
          if (!labels.english) continue;
          lineAccentLabels = uniqueStrings([...lineAccentLabels, ...labels.accentLabels]);
          lineGrammaticalLabels = uniqueStrings([
            ...lineGrammaticalLabels,
            ...labels.grammaticalLabels,
          ]);
        }
        lineNode.accentLabels = lineAccentLabels;
        lineNode.grammaticalLabels = lineGrammaticalLabels;

        const enprAccentLabels = uniqueStrings(
          enprTemplates.flatMap((template) => parseEnprAccentLabels(template)),
        );

        const lineEntries: PronunciationDraft[] = [];
        for (const template of ipaTemplates) {
          const parsedIpa = parseIpaTemplate(template);
          if (!parsedIpa.english) continue;
          sawRecognizedIpaTemplate = true;
          if (parsedIpa.ambiguous) {
            throw new WiktionaryPronunciationProviderError("ambiguous_phonetic_data");
          }
          issues.push(...parsedIpa.issues);

          if (parsedIpa.values.length === 0) continue;

          const inheritedOrOwnAccent = parsedIpa.accentLabels.length
            ? parsedIpa.accentLabels
            : enprAccentLabels;
          const accentLabels = uniqueStrings([...lineAccentLabels, ...inheritedOrOwnAccent]);
          const grammaticalLabels = uniqueStrings([
            ...lineGrammaticalLabels,
            ...parsedIpa.grammaticalLabels,
          ]);
          const variants = grammaticalLabels.length > 0 ? grammaticalLabels : sectionVariants;
          const accentOptions: Array<string | null> =
            accentLabels.length > 0 ? accentLabels : [null];
          const variantOptions: Array<string | null> = variants.length > 0 ? variants : [null];

          for (const value of parsedIpa.values) {
            for (const accentLabel of accentOptions) {
              for (const grammaticalVariant of variantOptions) {
                const draft: PronunciationDraft = {
                  grammaticalVariant,
                  accentLabel,
                  rawIpa: value.raw,
                  ipa: value.ipa,
                  transcriptionType: value.type,
                  audioFileNames: [],
                };
                lineEntries.push(draft);
                drafts.push(draft);
                for (const ancestor of stack) {
                  ancestor.entries.push(draft);
                }
              }
            }
          }
        }

        const audioFileNames: string[] = [];
        for (const template of audioTemplates) {
          const parsedAudio = parseAudioTemplate(template);
          if (!parsedAudio.english) continue;
          if (parsedAudio.incomplete || !parsedAudio.fileName) {
            issues.push("Skipped an incomplete audio template.");
            continue;
          }
          audioFileNames.push(parsedAudio.fileName);
        }

        if (audioFileNames.length > 0) {
          const targets = lineEntries.length > 0 ? lineEntries : parent.entries;
          if (targets.length === 0) {
            issues.push("Skipped an audio template with no pronunciation to attach to.");
          } else {
            for (const target of targets) {
              target.audioFileNames = uniqueStrings([...target.audioFileNames, ...audioFileNames]);
            }
          }
        }
      }
    }
  }

  if (drafts.length === 0) {
    if (englishSections.length === 0) {
      return { drafts, issues };
    }
    if (!sawPronunciationSection) {
      return { drafts, issues };
    }
    if (sawRecognizedIpaTemplate) {
      throw new WiktionaryPronunciationProviderError("unknown_structure");
    }
    if (sawUnsupportedStructure) {
      throw new WiktionaryPronunciationProviderError("unknown_structure");
    }
    throw new WiktionaryPronunciationProviderError("no_pronunciation");
  }

  return { drafts: drafts, issues };
}

function buildWiktionaryPageUrl(title: string): string {
  return `https://en.wiktionary.org/wiki/${encodeURIComponent(title.trim().replace(/ /g, "_"))}`;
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

function validateRetrievedAt(now: () => Date): string {
  const value = now();
  const iso = value instanceof Date ? value.toISOString() : new Date(value).toISOString();
  if (!iso) throw new WiktionaryPronunciationProviderError("invalid_api_response");
  return iso;
}

export function createWiktionaryPronunciationProvider(
  options: WiktionaryPronunciationProviderOptions = {},
): WiktionaryPronunciationProvider {
  const fetchImpl: WiktionaryFetch =
    options.fetch ??
    ((input, init) => {
      return fetch(input, init);
    });
  const now = options.now ?? (() => new Date());
  const timeoutMs =
    typeof options.timeoutMs === "number" && Number.isFinite(options.timeoutMs)
      ? Math.max(1, options.timeoutMs)
      : DEFAULT_WIKTIONARY_TIMEOUT_MS;
  const accentRules = options.accentRules ?? DEFAULT_WIKTIONARY_ACCENT_RULES;
  const userAgent = options.userAgent ?? DEFAULT_WIKTIONARY_USER_AGENT;
  const wiktionaryApiUrl = options.wiktionaryApiUrl ?? WIKTIONARY_API_URL;
  const commonsApiUrl = options.commonsApiUrl ?? COMMONS_API_URL;

  return {
    async lookup(word: string): Promise<readonly PronunciationReferenceEntry[]> {
      if (typeof word !== "string") {
        throw new WiktionaryPronunciationProviderError("invalid_word");
      }
      const requestedWord = normalizeWordInput(word);
      if (!requestedWord) {
        throw new WiktionaryPronunciationProviderError("invalid_word");
      }

      const parseRequest = buildWiktionaryParseRequest(requestedWord, {
        apiUrl: wiktionaryApiUrl,
        userAgent,
      });
      const parsePayload = await fetchJsonWithTimeout(fetchImpl, parseRequest, timeoutMs);
      const page = parseWiktionaryApiPayload(parsePayload);
      const extraction = extractPronunciations(page.wikitext);
      if (extraction.drafts.length === 0) {
        throw new WiktionaryPronunciationProviderError("no_pronunciation");
      }

      const uniqueAudioNames = Array.from(
        new Set(
          extraction.drafts
            .flatMap((draft) => draft.audioFileNames)
            .map(cleanAudioFileName)
            .filter(Boolean),
        ),
      );

      let commonsLookup: CommonsAudioLookup | null = null;
      let commonsFailureReason: "provider_unavailable" | "invalid_source_data" | null = null;
      const audioIssues: string[] = [];

      if (uniqueAudioNames.length > 0) {
        try {
          commonsLookup = await fetchCommonsAudioLookup(uniqueAudioNames, {
            fetch: fetchImpl,
            timeoutMs,
            userAgent,
            commonsApiUrl,
          });
        } catch (error) {
          if (error instanceof WiktionaryPronunciationProviderError) {
            commonsFailureReason =
              error.code === "invalid_api_response"
                ? "invalid_source_data"
                : "provider_unavailable";
            audioIssues.push("Audio metadata could not be retrieved from Wikimedia Commons.");
          } else {
            throw error;
          }
        }
      }

      const audioByFileName = new Map<string, ReferenceAudioFile | null>();
      if (commonsLookup) {
        for (const fileName of uniqueAudioNames) {
          const metadata = findCommonsMetadata(commonsLookup, fileName);
          audioByFileName.set(fileName, buildReferenceAudioFile(fileName, metadata, audioIssues));
        }
      }

      const retrievedAt = validateRetrievedAt(now);
      const sourceUrl = buildWiktionaryPageUrl(page.title);
      const baseIssues = [
        "Imported automatically from Wiktionary; no editorial review yet.",
        ...extraction.issues,
      ];

      const entries: PronunciationReferenceEntry[] = [];
      extraction.drafts.forEach((draft, index) => {
        let audio: Presence<readonly ReferenceAudioFile[]>;
        if (draft.audioFileNames.length === 0) {
          audio = absent("not_in_source");
        } else if (!commonsLookup) {
          audio = unknownData(commonsFailureReason ?? "provider_unavailable");
        } else {
          const files = uniqueStrings(draft.audioFileNames)
            .map((fileName) => audioByFileName.get(fileName) ?? null)
            .filter((file): file is ReferenceAudioFile => file !== null);
          audio = files.length > 0 ? available(files) : unknownData("invalid_source_data");
        }

        const entryIssues = collectUniqueIssues([
          ...baseIssues,
          ...(draft.audioFileNames.length > 0 ? audioIssues : []),
        ]);

        const accentLabelPresence: Presence<string> = draft.accentLabel
          ? available(draft.accentLabel)
          : absent("not_in_source");

        const candidate: PronunciationReferenceEntry = {
          id: `wiktionary-${requestedWord.toLowerCase().replace(/\s+/g, "-")}-${index + 1}`,
          word: page.title,
          grammaticalVariant: draft.grammaticalVariant
            ? available(draft.grammaticalVariant)
            : absent("not_in_source"),
          sense: absent("not_in_source"),
          accent: classifyAccent(accentLabelPresence, accentRules),
          transcription: available({
            ipa: draft.ipa,
            type: available(draft.transcriptionType),
            raw: draft.rawIpa,
            normalizationVersion: available(WIKTIONARY_IPA_NORMALIZATION_VERSION),
          }),
          syllables: absent("not_supported"),
          stress: absent("not_supported"),
          audio,
          source: {
            provider: "wiktionary",
            sourceUrl,
            revision: page.revid !== null ? available(String(page.revid)) : absent("not_in_source"),
            retrievedAt,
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
            issues: entryIssues,
          },
        };

        entries.push(parsePronunciationReference(candidate));
      });

      return entries;
    },
  };
}

export async function lookupWiktionaryPronunciation(
  word: string,
  options: WiktionaryPronunciationProviderOptions = {},
): Promise<readonly PronunciationReferenceEntry[]> {
  return createWiktionaryPronunciationProvider(options).lookup(word);
}
