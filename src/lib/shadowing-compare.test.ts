import { describe, it as test } from "node:test";
import { strict as assert } from "node:assert";
import { alignWords, isValidSegment, lastEightSeconds, recordingLimit, sameSegment, speechDuration, MAX_REFERENCE_BYTES } from "./shadowing-compare";

describe("Shadowing comparison rules", () => {
  test("segments are limited to 3–20 seconds", () => {
    assert.equal(isValidSegment(1, 4), true);
    assert.equal(isValidSegment(1, 21), true);
    assert.equal(isValidSegment(1, 3.9), false);
    assert.equal(isValidSegment(1, 21.1), false);
    assert.equal(isValidSegment(null, 8), false);
  });
  test("shortcut uses exactly the preceding 8 seconds", () => {
    assert.deepEqual(lastEightSeconds(12), { start: 4, end: 12 });
    assert.equal(lastEightSeconds(7), null);
  });
  test("Echo recording stops after length × 1.5 + 2", () => {
    assert.equal(recordingLimit(8), 14);
    assert.equal(recordingLimit(20), 32);
  });
  test("segment progress includes bounds within ±0.5 seconds", () => {
    assert.equal(sameSegment(8, 8.5), true);
    assert.equal(sameSegment(8, 8.51), false);
    assert.equal(sameSegment(null, null), true);
    assert.equal(sameSegment(null, 0), false);
  });
  test("full-reference fallback is bounded to 50 MB", () => {
    assert.equal(MAX_REFERENCE_BYTES, 50 * 1024 * 1024);
  });
  test("word alignment exposes one substituted word and normalizes punctuation", () => {
    const result = alignWords("The cat is sleeping.", "the dog is sleeping");
    assert.equal(result.accuracy, 75);
    assert.deepEqual(result.words.filter(w => w.kind === "missed").map(w => w.word), ["cat"]);
    assert.deepEqual(result.words.filter(w => w.kind === "extra").map(w => w.word), ["dog"]);
  });
  test("extra words reduce recognized word accuracy", () => {
    assert.equal(alignWords("hello world", "hello lovely world").accuracy, 67);
  });
  test("rhythm trims outer silence but preserves inner pauses", () => {
    const pcm = new Float32Array(400);
    pcm.fill(0.2, 100, 160); pcm.fill(0.2, 200, 300);
    assert.equal(speechDuration(pcm, 100), 2);
    assert.equal(speechDuration(new Float32Array(400), 100), null);
  });
});