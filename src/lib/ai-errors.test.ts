import { describe, it as test } from "node:test";
import { strict as assert } from "node:assert";
import {
  AI_CONFIG_ERROR_MESSAGE,
  AI_INVALID_RESPONSE_MESSAGE,
  AI_TIMEOUT_MESSAGE,
  aiErrorMessageForNetworkFailure,
  aiErrorMessageForStatus,
} from "./ai-errors";

const FORBIDDEN_PATTERNS = [
  /gateway/i,
  /lovable/i,
  /api[_ -]?key/i,
  /bearer/i,
  /authorization/i,
  /stack/i,
];

function assertSafe(message: string) {
  assert.ok(message.trim().length > 0);
  for (const pattern of FORBIDDEN_PATTERNS) {
    assert.doesNotMatch(message, pattern);
  }
}

describe("AI provider error messages", () => {
  test("maps provider HTTP statuses to readable messages without internals", () => {
    for (const status of [401, 403, 400, 404, 429, 500, 502, 503]) {
      assertSafe(aiErrorMessageForStatus(status));
    }
    assert.match(aiErrorMessageForStatus(429), /busy|wait/i);
    assert.match(aiErrorMessageForStatus(503), /temporarily unavailable/i);
    assert.match(aiErrorMessageForStatus(401), /not available|try again/i);
  });

  test("sanitizes network and timeout failures", () => {
    const abort = Object.assign(new Error("Request aborted with sensitive URL"), {
      name: "AbortError",
    });
    const timeoutMessage = aiErrorMessageForNetworkFailure(abort);
    assert.equal(timeoutMessage, AI_TIMEOUT_MESSAGE);
    assertSafe(timeoutMessage);

    const networkMessage = aiErrorMessageForNetworkFailure(new TypeError("fetch failed to host"));
    assert.match(networkMessage, /connection|reach/i);
    assertSafe(networkMessage);
  });

  test("uses safe static messages for missing configuration and invalid responses", () => {
    for (const message of [
      AI_CONFIG_ERROR_MESSAGE,
      AI_INVALID_RESPONSE_MESSAGE,
      AI_TIMEOUT_MESSAGE,
    ]) {
      assertSafe(message);
    }
  });
});
