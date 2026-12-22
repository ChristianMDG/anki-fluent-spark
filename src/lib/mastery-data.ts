import { supabase } from "@/integrations/supabase/client";
import type { Tables, TablesInsert } from "@/integrations/supabase/types";
import { isMissingRelationError } from "./postgrest-errors";
import type {
  PracticeActivity,
  PracticeEventInput,
  ProductionFeedback,
  RecallDirection,
  RecallLogInput,
  UsageEventInput,
} from "./mastery";

export type PracticeEventRow = Tables<"vocabulary_practice_events">;

export const VOCABULARY_EVIDENCE_QUERY_KEY = ["vocabulary", "evidence"] as const;
export const VOCABULARY_EVIDENCE_FRESHNESS = 15_000;

export interface VocabularyEvidenceSnapshot {
  practiceEvents: PracticeEventInput[];
  reviewLogs: RecallLogInput[];
  usageEvents: UsageEventInput[];
  /** False when the 0007 migration has not been applied yet. */
  practiceAvailable: boolean;
}

export const EMPTY_VOCABULARY_EVIDENCE: VocabularyEvidenceSnapshot = {
  practiceEvents: [],
  reviewLogs: [],
  usageEvents: [],
  practiceAvailable: false,
};

const PAGE_SIZE = 1000;
const MAX_PAGES = 10;

async function fetchPagedRows<T>(
  table: "vocabulary_practice_events" | "review_logs" | "vocabulary_usage_events",
  columns: string,
  orderColumn: "created_at" | "reviewed_at" | "used_at",
): Promise<{ rows: T[]; missingRelation: boolean; error: unknown }> {
  const rows: T[] = [];
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const from = page * PAGE_SIZE;
    const to = from + PAGE_SIZE - 1;
    const { data, error } = await supabase
      .from(table)
      .select(columns)
      .order(orderColumn, { ascending: false })
      .range(from, to);
    if (error) {
      return {
        rows: page === 0 ? [] : rows,
        missingRelation: page === 0 && isMissingRelationError(error),
        error,
      };
    }
    const batch = (data ?? []) as unknown as T[];
    rows.push(...batch);
    if (batch.length < PAGE_SIZE) break;
  }
  return { rows, missingRelation: false, error: null };
}

function normalizePracticeRow(row: Record<string, unknown>): PracticeEventInput {
  return {
    id: typeof row.id === "string" ? row.id : undefined,
    card_id: String(row.card_id ?? ""),
    activity: String(row.activity ?? "recognition") as PracticeActivity,
    direction: (row.direction as RecallDirection | null | undefined) ?? null,
    outcome: String(row.outcome ?? "incorrect"),
    difficulty: typeof row.difficulty === "number" ? row.difficulty : null,
    prompt: typeof row.prompt === "string" ? row.prompt : null,
    response: typeof row.response === "string" ? row.response : null,
    feedback:
      row.feedback && typeof row.feedback === "object"
        ? (row.feedback as Record<string, unknown>)
        : null,
    evaluator: typeof row.evaluator === "string" ? row.evaluator : null,
    duration_ms: typeof row.duration_ms === "number" ? row.duration_ms : null,
    created_at: typeof row.created_at === "string" ? row.created_at : null,
  };
}

/**
 * Fetch all mastery evidence in bounded pages. Missing optional tables (for
 * example before migration 0007 is applied) degrade gracefully to empty data so
 * Library stays usable.
 */
export async function fetchVocabularyEvidence(): Promise<VocabularyEvidenceSnapshot> {
  const [practiceRes, logsRes, usageRes] = await Promise.all([
    fetchPagedRows<Record<string, unknown>>("vocabulary_practice_events", "*", "created_at"),
    fetchPagedRows<Record<string, unknown>>(
      "review_logs",
      "card_id, grade, evidence_type, reviewed_at",
      "reviewed_at",
    ),
    fetchPagedRows<Record<string, unknown>>(
      "vocabulary_usage_events",
      "card_id, source, context, used_at",
      "used_at",
    ),
  ]);

  const practiceAvailable =
    !practiceRes.missingRelation &&
    !(practiceRes.error && isMissingRelationError(practiceRes.error));

  const practiceEvents = practiceAvailable ? practiceRes.rows.map(normalizePracticeRow) : [];
  const reviewLogs: RecallLogInput[] = logsRes.missingRelation
    ? []
    : logsRes.rows
        .filter((row) => typeof row.card_id === "string")
        .map((row) => ({
          card_id: String(row.card_id),
          grade: String(row.grade ?? "again"),
          evidence_type: typeof row.evidence_type === "string" ? row.evidence_type : "recall",
          reviewed_at: typeof row.reviewed_at === "string" ? row.reviewed_at : null,
        }));
  const usageEvents: UsageEventInput[] = usageRes.missingRelation
    ? []
    : usageRes.rows
        .filter((row) => typeof row.card_id === "string")
        .map((row) => ({
          card_id: String(row.card_id),
          source: typeof row.source === "string" ? row.source : null,
          context: typeof row.context === "string" ? row.context : null,
          used_at: typeof row.used_at === "string" ? row.used_at : null,
        }));

  return {
    practiceEvents,
    reviewLogs,
    usageEvents,
    practiceAvailable,
  };
}

export interface RecordPracticeEventInput {
  cardId: string;
  activity: PracticeActivity;
  direction?: RecallDirection | null;
  outcome: "correct" | "partial" | "incorrect";
  difficulty: 1 | 2 | 3;
  prompt?: string | null;
  response?: string | null;
  feedback?: ProductionFeedback | null;
  evaluator?: "self" | "rules" | "ai";
  durationMs?: number | null;
}

/** Persist one mastery practice evidence row. */
export async function recordPracticeEvent(
  input: RecordPracticeEventInput,
): Promise<PracticeEventRow> {
  const {
    data: { user },
    error: userError,
  } = await supabase.auth.getUser();
  if (userError) throw userError;
  if (!user) throw new Error("You need to be signed in to save mastery evidence.");

  const row: TablesInsert<"vocabulary_practice_events"> = {
    user_id: user.id,
    card_id: input.cardId,
    activity: input.activity,
    direction: input.direction ?? null,
    outcome: input.outcome,
    difficulty: input.difficulty,
    prompt: input.prompt ? input.prompt.slice(0, 600) : null,
    response: input.response ? input.response.slice(0, 1200) : null,
    feedback: (input.feedback ?? {}) as TablesInsert<"vocabulary_practice_events">["feedback"],
    evaluator: input.evaluator ?? "self",
    duration_ms:
      typeof input.durationMs === "number" && Number.isFinite(input.durationMs)
        ? Math.max(0, Math.min(3_600_000, Math.round(input.durationMs)))
        : null,
  };

  const { data, error } = await supabase
    .from("vocabulary_practice_events")
    .insert(row)
    .select("*")
    .single();
  if (error) {
    if (isMissingRelationError(error)) {
      throw new Error(
        "Mastery practice needs migration 0007_vocabulary_mastery_evidence.sql to be applied first.",
      );
    }
    throw new Error(error.message || "Could not save mastery evidence.");
  }
  return data as PracticeEventRow;
}
