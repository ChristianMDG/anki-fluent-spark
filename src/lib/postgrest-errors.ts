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

/**
 * Detect a table that has not been migrated on the remote database yet.
 * Optional Mission 02 features (recommendations, review logs, usage events)
 * degrade gracefully until `0006_vocabulary_recommendations_and_feedback.sql`
 * is applied.
 */
export function isMissingRelationError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const { code, message } = error as { code?: string | null; message?: string | null };
  if (code === "42P01" || code === "PGRST205") return true;
  return /relation\b.*\bdoes not exist|could not find the table/i.test(message ?? "");
}
