/**
 * User-facing messages for AI provider failures.
 *
 * Raw provider responses and configuration details must never reach the UI.
 */
export const AI_CONFIG_ERROR_MESSAGE =
  "AI analysis is currently unavailable. Please try again later.";
export const AI_INVALID_RESPONSE_MESSAGE =
  "The AI returned an unreadable response. Please try again.";
export const AI_TIMEOUT_MESSAGE = "The AI analysis timed out. Please try again.";

export function aiErrorMessageForStatus(status: number): string {
  if (status === 401 || status === 403) {
    return "AI analysis is not available right now. Please try again later.";
  }
  if (status === 429) {
    return "The AI service is busy right now. Please wait a moment and try again.";
  }
  if (status >= 500) {
    return "The AI service is temporarily unavailable. Please try again.";
  }
  return "The AI request failed. Please try again.";
}

export function isAbortError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const name = (error as { name?: unknown }).name;
  return name === "AbortError";
}

/**
 * Map network/abort/timeout failures to a readable message without leaking
 * fetch internals, stack traces or provider response bodies.
 */
export function aiErrorMessageForNetworkFailure(error: unknown): string {
  if (isAbortError(error)) return AI_TIMEOUT_MESSAGE;
  return "Could not reach the AI service. Check your connection and try again.";
}
