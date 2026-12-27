import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  executeAuthenticatedPronunciationReferenceLookup,
  getServerPronunciationReferenceService,
  parsePronunciationReferenceLookupInput,
} from "./pronunciation-reference-server";
import type { PronunciationReferenceLookupRequest } from "./pronunciation-reference-view";

/**
 * Authenticated server lookup for documentary pronunciation references.
 *
 * The browser only receives sanitized, validated entries (IPA, explicit
 * accent classification, provenance, validation state and exploitable audio).
 * Provider adapters, dictionary assets, cache internals and raw errors stay on
 * the server. Existing Gemini pronunciation analysis remains a separate RPC
 * and a separate, clearly labelled suggestion system.
 */
export const lookupPronunciationReference = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: PronunciationReferenceLookupRequest) =>
    parsePronunciationReferenceLookupInput(data),
  )
  .handler(async ({ data, context }) => {
    return await executeAuthenticatedPronunciationReferenceLookup({
      userId: context.userId,
      input: data,
      service: getServerPronunciationReferenceService(),
    });
  });
