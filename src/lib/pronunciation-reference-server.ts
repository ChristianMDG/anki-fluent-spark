import { z } from "zod";
import { getRequest } from "@tanstack/react-start/server";
import {
  CMUDICT_LOCAL_ASSET_URL,
  loadCmudictDictionaryFromLocalAsset,
  type CmudictDictionary,
  type CmudictFetch,
} from "./cmudict-pronunciation-provider";
import {
  createPronunciationReferenceService,
  type PronunciationReferenceService,
  type PronunciationReferenceServiceContext,
} from "./pronunciation-reference-service";
import {
  createPronunciationReferenceErrorResult,
  toPronunciationReferenceClientResult,
} from "./pronunciation-reference-response";
import { TARGET_ACCENTS, normalizeReferenceWord } from "./pronunciation-reference";
import type {
  PronunciationReferenceClientResult,
  PronunciationReferenceLookupRequest,
} from "./pronunciation-reference-view";

export const PRONUNCIATION_REFERENCE_MAX_WORD_LENGTH = 100;

const lookupRequestSchema = z
  .object({
    word: z.string().trim().min(1).max(PRONUNCIATION_REFERENCE_MAX_WORD_LENGTH),
    accent: z.enum(TARGET_ACCENTS).optional(),
    grammaticalVariant: z.string().trim().min(1).max(60).optional(),
    sense: z.string().trim().min(1).max(120).optional(),
  })
  .strict();

export function parsePronunciationReferenceLookupInput(
  input: unknown,
): PronunciationReferenceLookupRequest {
  const parsed = lookupRequestSchema.parse(input);
  const request: PronunciationReferenceLookupRequest = { word: parsed.word };
  if (parsed.accent !== undefined) request.accent = parsed.accent;
  if (parsed.grammaticalVariant !== undefined) {
    request.grammaticalVariant = parsed.grammaticalVariant;
  }
  if (parsed.sense !== undefined) request.sense = parsed.sense;
  return request;
}

export class PronunciationReferenceUnauthorizedError extends Error {
  constructor() {
    super("Unauthorized");
    this.name = "PronunciationReferenceUnauthorizedError";
  }
}

function contextFromRequest(
  request: PronunciationReferenceLookupRequest,
): PronunciationReferenceServiceContext {
  const context: PronunciationReferenceServiceContext = {};
  if (request.accent) context.accent = request.accent;
  if (request.grammaticalVariant) context.grammaticalVariant = request.grammaticalVariant;
  if (request.sense) context.sense = request.sense;
  return context;
}

export async function lookupPronunciationReferenceWithService(
  service: PronunciationReferenceService,
  request: PronunciationReferenceLookupRequest,
): Promise<PronunciationReferenceClientResult> {
  const normalizedRequest = parsePronunciationReferenceLookupInput(request);
  try {
    const result = await service.lookup(
      normalizedRequest.word,
      contextFromRequest(normalizedRequest),
    );
    return toPronunciationReferenceClientResult(result);
  } catch (error) {
    console.warn(
      "[pronunciation-reference] lookup failed",
      error instanceof Error ? error.name : "unknown",
    );
    return createPronunciationReferenceErrorResult(normalizeReferenceWord(normalizedRequest.word));
  }
}

export async function executeAuthenticatedPronunciationReferenceLookup(args: {
  userId: unknown;
  input: unknown;
  service: PronunciationReferenceService;
}): Promise<PronunciationReferenceClientResult> {
  if (typeof args.userId !== "string" || !args.userId.trim()) {
    throw new PronunciationReferenceUnauthorizedError();
  }
  const request = parsePronunciationReferenceLookupInput(args.input);
  return await lookupPronunciationReferenceWithService(args.service, request);
}

export interface ServerCmudictAssetContext {
  /** Incoming request URL used to resolve the local static asset path. */
  requestUrl?: string | null;
  /** Cloudflare ASSETS binding fetcher, when running on Cloudflare. */
  assetsFetch?: ((request: Request) => Promise<Response>) | null;
  /** Injectable fetch for tests or non-Cloudflare server runtimes. */
  fetchImpl?: typeof fetch;
}

const FALLBACK_ASSET_ORIGIN = "https://pronunciation-reference.invalid";

function resolveLocalAssetUrl(assetUrl: string, requestUrl?: string | null): string {
  const base =
    requestUrl && /^https?:\/\//i.test(requestUrl) ? requestUrl : `${FALLBACK_ASSET_ORIGIN}/`;
  return new URL(assetUrl, base).toString();
}

/**
 * Build a fetch implementation for the local CMUdict static asset.
 *
 * Cloudflare Workers do not have a filesystem and a relative global fetch is
 * not a valid request URL. The Nitro Cloudflare runtime exposes the static
 * ASSETS binding on the incoming request, so try that binding first, then fall
 * back to a same-origin request URL when running on Node/Nitro or in tests.
 */
export function createServerCmudictAssetFetch(context: ServerCmudictAssetContext): CmudictFetch {
  return async (assetUrl, init) => {
    const absoluteUrl = resolveLocalAssetUrl(assetUrl, context.requestUrl);
    const method = init?.method ?? "GET";
    const headers = init?.headers ?? { Accept: "text/plain" };
    let lastError: unknown = null;

    if (context.assetsFetch) {
      try {
        const response = await context.assetsFetch(new Request(absoluteUrl, { method, headers }));
        if (response.ok) return response;
        lastError = new Error("CMUdict static asset was not available from ASSETS.");
      } catch (error) {
        lastError = error;
      }
    }

    if (context.requestUrl && /^https?:\/\//i.test(context.requestUrl)) {
      const fetchImpl = context.fetchImpl ?? globalThis.fetch;
      if (typeof fetchImpl === "function") {
        try {
          const response = await fetchImpl(absoluteUrl, { method, headers });
          if (response.ok) return response;
          lastError = new Error("CMUdict static asset was not available from the server.");
        } catch (error) {
          lastError = error;
        }
      }
    }

    if (lastError instanceof Error) throw lastError;
    throw new Error("CMUdict static asset source is unavailable.");
  };
}

export async function loadCmudictDictionaryFromServerAsset(
  context: ServerCmudictAssetContext = {},
): Promise<CmudictDictionary> {
  return await loadCmudictDictionaryFromLocalAsset({
    url: CMUDICT_LOCAL_ASSET_URL,
    fetch: createServerCmudictAssetFetch(context),
  });
}

/**
 * Process-level service singleton. Its cache is ephemeral and isolate-local;
 * a cold isolate simply refetches. The CMUdict loader reads the bundled static
 * asset from the server-side ASSETS binding (or same-origin server fallback).
 */
let serverReferenceService: PronunciationReferenceService | undefined;

export function createServerPronunciationReferenceService(): PronunciationReferenceService {
  return createPronunciationReferenceService({
    loadCmudictDictionary: () =>
      loadCmudictDictionaryFromServerAsset(getServerCmudictAssetContext()),
  });
}

type CloudflareRuntimeRequest = Request & {
  runtime?: {
    cloudflare?: {
      env?: {
        ASSETS?: {
          fetch?: (input: Request | string, init?: RequestInit) => Promise<Response>;
        };
      };
    };
  };
};

type GlobalWithCloudflareEnv = typeof globalThis & {
  __env__?: {
    ASSETS?: {
      fetch?: (input: Request | string, init?: RequestInit) => Promise<Response>;
    };
  };
};

function getServerCmudictAssetContext(): ServerCmudictAssetContext {
  try {
    const request = getRequest() as CloudflareRuntimeRequest;
    const assets =
      request.runtime?.cloudflare?.env?.ASSETS ??
      (globalThis as GlobalWithCloudflareEnv).__env__?.ASSETS;
    return {
      requestUrl: request.url,
      assetsFetch: assets?.fetch ? assets.fetch.bind(assets) : null,
    };
  } catch {
    return {};
  }
}

export function getServerPronunciationReferenceService(): PronunciationReferenceService {
  if (!serverReferenceService) {
    serverReferenceService = createServerPronunciationReferenceService();
  }
  return serverReferenceService;
}
