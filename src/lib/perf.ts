// Dev-only performance instrumentation.
//
// Everything here is a no-op in production builds. In development it records
// `performance.mark` / `performance.measure` entries and prints a console table
// so route transitions and first-render timings can be compared before/after
// optimisations without adding any runtime cost to shipped bundles.

const enabled =
  typeof import.meta !== "undefined" &&
  Boolean(import.meta.env) &&
  import.meta.env.DEV &&
  typeof performance !== "undefined";

interface PerfEntry {
  name: string;
  durationMs: number;
  detail?: string;
}

const entries: PerfEntry[] = [];

export function perfMark(name: string): void {
  if (!enabled) return;
  try {
    performance.mark(name);
  } catch {
    /* ignore duplicate/invalid marks */
  }
}

export function perfMeasure(name: string, startMark: string, detail?: string): number | null {
  if (!enabled) return null;
  try {
    performance.mark(`${name}:end`);
    const measure = performance.measure(name, startMark, `${name}:end`);
    const durationMs = measure.duration;
    entries.push({ name, durationMs, detail });
    // Keep the table small and readable while iterating locally.
    if (entries.length > 40) entries.shift();
    // eslint-disable-next-line no-console
    console.table(
      entries.map((e) => ({
        measure: e.name,
        ms: Number(e.durationMs.toFixed(1)),
        detail: e.detail ?? "",
      })),
    );
    return durationMs;
  } catch {
    return null;
  }
}

/** Record an externally-timed duration (e.g. a payload/render benchmark). */
export function perfRecord(name: string, durationMs: number, detail?: string): void {
  if (!enabled) return;
  entries.push({ name, durationMs, detail });
  if (entries.length > 40) entries.shift();
  // eslint-disable-next-line no-console
  console.table(
    entries.map((e) => ({
      measure: e.name,
      ms: Number(e.durationMs.toFixed(1)),
      detail: e.detail ?? "",
    })),
  );
}

export function perfEntries(): PerfEntry[] {
  return [...entries];
}

/** Run a callback after the browser has painted the next frame. */
export function afterPaint(fn: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  let cancelled = false;
  const raf1 = window.requestAnimationFrame(() => {
    const raf2 = window.requestAnimationFrame(() => {
      if (!cancelled) fn();
    });
    cleanup.raf2 = raf2;
  });
  const cleanup = { raf2: 0 };
  return () => {
    cancelled = true;
    window.cancelAnimationFrame(raf1);
    if (cleanup.raf2) window.cancelAnimationFrame(cleanup.raf2);
  };
}
