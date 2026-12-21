// Local-calendar day helpers.
//
// Streaks are a *user calendar* concept: a session finished at 01:30 local time
// belongs to that local day. Deriving day keys with `toISOString()` buckets by
// UTC instead, so users east/west of UTC saw "yesterday" while the same event
// was still "today" locally (e.g. UTC+3 before 03:00). Always derive day keys
// from local date parts.

/** `YYYY-MM-DD` for the given instant in the viewer's local timezone. */
export function toDayKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/**
 * Consecutive-day streak ending today (or yesterday, so the streak survives
 * until the end of the current day). Timestamps are bucketed by local day.
 */
export function computeDayStreak(
  timestamps: (string | null | undefined)[],
  now: Date = new Date(),
): number {
  const days = new Set<string>();
  for (const ts of timestamps) {
    if (!ts) continue;
    const d = new Date(ts);
    if (!Number.isNaN(d.getTime())) days.add(toDayKey(d));
  }
  if (days.size === 0) return 0;

  const cursor = new Date(now);
  if (!days.has(toDayKey(cursor))) cursor.setDate(cursor.getDate() - 1);

  let streak = 0;
  while (days.has(toDayKey(cursor))) {
    streak += 1;
    cursor.setDate(cursor.getDate() - 1);
  }
  return streak;
}
