import { describe, expect, test } from "bun:test";
import { alignWords, isValidSegment, lastEightSeconds, recordingLimit, sameSegment, speechDuration, MAX_REFERENCE_BYTES } from "./shadowing-compare";

describe("Shadowing comparison rules", () => {
  test("segments are limited to 3–20 seconds", () => {
    expect(isValidSegment(1, 4)).toBe(true);
    expect(isValidSegment(1, 21)).toBe(true);
    expect(isValidSegment(1, 3.9)).toBe(false);
    expect(isValidSegment(1, 21.1)).toBe(false);
    expect(isValidSegment(null, 8)).toBe(false);
  });
  test("shortcut uses exactly the preceding 8 seconds", () => {
    expect(lastEightSeconds(12)).toEqual({ start: 4, end: 12 });
    expect(lastEightSeconds(7)).toBeNull();
  });
  test("Echo recording stops after length × 1.5 + 2", () => {
    expect(recordingLimit(8)).toBe(14);
    expect(recordingLimit(20)).toBe(32);
  });
  test("segment progress includes bounds within ±0.5 seconds", () => {
    expect(sameSegment(8, 8.5)).toBe(true);
    expect(sameSegment(8, 8.51)).toBe(false);
    expect(sameSegment(null, null)).toBe(true);
    expect(sameSegment(null, 0)).toBe(false);
  });
  test("full-reference fallback is bounded to 50 MB", () => {
    expect(MAX_REFERENCE_BYTES).toBe(50 * 1024 * 1024);
  });
  test("word alignment exposes one substituted word and normalizes punctuation", () => {
    const result = alignWords("The cat is sleeping.", "the dog is sleeping");
    expect(result.accuracy).toBe(75);
    expect(result.words.filter(w => w.kind === "missed").map(w => w.word)).toEqual(["cat"]);
    expect(result.words.filter(w => w.kind === "extra").map(w => w.word)).toEqual(["dog"]);
  });
  test("extra words reduce recognized word accuracy", () => {
    expect(alignWords("hello world", "hello lovely world").accuracy).toBe(67);
  });
  test("rhythm trims outer silence but preserves inner pauses", () => {
    const pcm = new Float32Array(400);
    pcm.fill(0.2, 100, 160); pcm.fill(0.2, 200, 300);
    expect(speechDuration(pcm, 100)).toBe(2);
    expect(speechDuration(new Float32Array(400), 100)).toBeNull();
  });
});