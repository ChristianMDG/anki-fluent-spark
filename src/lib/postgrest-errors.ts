/**
 * Detect PostgREST/Postgres errors caused by a column that has not been
 * migrated on the remote database yet (for example the optional provenance
 * columns on `cards`). Used to fall back to a schema-compatible query/insert
 * instead of failing the whole user action.
 */
export function isMissingColumnError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const { code, message } = error as { code?: string | null; message?: string | null };
  if (code === "42703" || code === "PGRST204") return true;
  return /column\b.*\bdoes not exist/i.test(message ?? "");
}
