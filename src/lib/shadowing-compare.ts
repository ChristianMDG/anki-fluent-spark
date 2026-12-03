export const MIN_SEGMENT_SECONDS = 3;
export const MAX_SEGMENT_SECONDS = 20;
export const MAX_REFERENCE_BYTES = 50 * 1024 * 1024;

export function isValidSegment(start: number | null, end: number | null): boolean {
  return start !== null && end !== null && Number.isFinite(start) && Number.isFinite(end) &&
    start >= 0 && end - start >= MIN_SEGMENT_SECONDS && end - start <= MAX_SEGMENT_SECONDS;
}

export function lastEightSeconds(time: number): { start: number; end: number } | null {
  return Number.isFinite(time) && time >= 8 ? { start: time - 8, end: time } : null;
}

export function recordingLimit(segmentLength: number): number {
  return segmentLength * 1.5 + 2;
}

export function sameSegment(a: number | null, b: number | null): boolean {
  return a === null || b === null ? a === b : Math.abs(a - b) <= 0.5;
}

export function formatSegmentTime(seconds: number): string {
  const rounded = Math.floor(seconds);
  return `${Math.floor(rounded / 60)}:${String(rounded % 60).padStart(2, "0")}`;
}

export type AlignedWord = { word: string; kind: "matched" | "missed" | "extra" };
export function normalizeWords(text: string): string[] {
  return text.toLowerCase().replace(/[^\p{L}\p{N}\s']/gu, " ").split(/\s+/).filter(Boolean);
}

/** LCS alignment preserves word order and exposes insertions instead of hiding them in a score. */
export function alignWords(target: string, spoken: string): { words: AlignedWord[]; accuracy: number } {
  const expected = normalizeWords(target);
  const actual = normalizeWords(spoken);
  const table = Array.from({ length: expected.length + 1 }, () => new Uint32Array(actual.length + 1));
  for (let i = expected.length - 1; i >= 0; i--) {
    for (let j = actual.length - 1; j >= 0; j--) {
      table[i][j] = expected[i] === actual[j] ? 1 + table[i + 1][j + 1] : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }
  let i = 0, j = 0, matched = 0;
  const words: AlignedWord[] = [];
  while (i < expected.length || j < actual.length) {
    if (i < expected.length && j < actual.length && expected[i] === actual[j]) {
      words.push({ word: expected[i++], kind: "matched" }); j++; matched++;
    } else if (i < expected.length && (j === actual.length || table[i + 1][j] >= table[i][j + 1])) {
      words.push({ word: expected[i++], kind: "missed" });
    } else {
      words.push({ word: actual[j++], kind: "extra" });
    }
  }
  return { words, accuracy: expected.length ? Math.round(100 * matched / Math.max(expected.length, actual.length)) : 0 };
}

/** Trim only leading/trailing silence; preserve pauses inside the repetition. */
export function speechDuration(pcm: Float32Array, sampleRate: number): number | null {
  const frame = Math.max(1, Math.round(sampleRate * 0.02));
  const energies: number[] = [];
  for (let i = 0; i < pcm.length; i += frame) {
    let energy = 0;
    const end = Math.min(i + frame, pcm.length);
    for (let j = i; j < end; j++) energy += pcm[j] * pcm[j];
    energies.push(Math.sqrt(energy / (end - i)));
  }
  const peak = energies.reduce((max, value) => Math.max(max, value), 0);
  if (peak < 0.008) return null;
  const threshold = Math.max(0.008, peak * 0.08);
  const first = energies.findIndex((value) => value >= threshold);
  let last = energies.length - 1;
  while (last >= 0 && energies[last] < threshold) last--;
  return first >= 0 ? Math.min(pcm.length - first * frame, (last - first + 1) * frame) / sampleRate : null;
}

export function rhythmDescription(ratio: number): string {
  const percentage = Math.round(Math.abs(ratio - 1) * 100 / 5) * 5;
  return percentage < 5 ? "Your repetition was about the same length as the original." :
    `Your repetition was about ${percentage}% ${ratio > 1 ? "longer" : "shorter"} than the original.`;
}

/** Small mono WAV for a bounded decoded reference segment. */
export function segmentWav(buffer: AudioBuffer, start: number, end: number): Blob {
  const from = Math.floor(start * buffer.sampleRate);
  const to = Math.min(buffer.length, Math.floor(end * buffer.sampleRate));
  const size = Math.max(0, to - from);
  const data = new ArrayBuffer(44 + size * 2);
  const view = new DataView(data);
  const text = (offset: number, value: string) => { for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i)); };
  text(0, "RIFF"); view.setUint32(4, 36 + size * 2, true); text(8, "WAVE"); text(12, "fmt ");
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, buffer.sampleRate, true); view.setUint32(28, buffer.sampleRate * 2, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true); text(36, "data"); view.setUint32(40, size * 2, true);
  for (let i = 0; i < size; i++) {
    let sample = 0;
    for (let channel = 0; channel < buffer.numberOfChannels; channel++) sample += buffer.getChannelData(channel)[from + i] / buffer.numberOfChannels;
    view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, sample)) * 32767, true);
  }
  return new Blob([data], { type: "audio/wav" });
}