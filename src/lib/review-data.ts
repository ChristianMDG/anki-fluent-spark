import { supabase } from "@/integrations/supabase/client";
import type { TablesInsert } from "@/integrations/supabase/types";
import { isMissingRelationError } from "./postgrest-errors";

/** Local-calendar start of today as an ISO timestamp. */
export function startOfLocalDayIso(now: Date = new Date()): string {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  return start.toISOString();
}

export async function fetchTodayNewIntroducedCount(now: Date = new Date()): Promise<number> {
  const { count, error } = await supabase
    .from("review_logs")
    .select("id", { count: "exact", head: true })
    .gte("reviewed_at", startOfLocalDayIso(now))
    .eq("is_new_card", true);
  if (error) {
    if (isMissingRelationError(error)) return 0;
    return 0;
  }
  return count ?? 0;
}

export async function fetchTodayReviewCount(now: Date = new Date()): Promise<number> {
  const { count, error } = await supabase
    .from("review_logs")
    .select("id", { count: "exact", head: true })
    .gte("reviewed_at", startOfLocalDayIso(now));
  if (error) return 0;
  return count ?? 0;
}

export type ReviewLogInsert = TablesInsert<"review_logs">;

/** Persist one recall evidence row; returns its id or null when unavailable. */
export async function insertReviewLog(input: ReviewLogInsert): Promise<string | null> {
  try {
    const { data, error } = await supabase.from("review_logs").insert(input).select("id").single();
    if (error) return null;
    return (data as { id: string } | null)?.id ?? null;
  } catch {
    return null;
  }
}

export async function deleteReviewLog(id: string): Promise<void> {
  try {
    await supabase.from("review_logs").delete().eq("id", id);
  } catch {
    // Undo must still restore the card even if history cleanup fails.
  }
}
