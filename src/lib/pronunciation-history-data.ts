import { supabase } from "@/integrations/supabase/client";
import type { Tables } from "@/integrations/supabase/types";
import { isMissingRelationError } from "./postgrest-errors";
import { KeyedSingleFlight } from "./single-flight";
import {
  aggregatePronunciationHistory,
  buildPracticeSessionInsertRow,
  parsePracticeSessionRow,
  type PronunciationHistory,
  type PronunciationPracticeSessionInput,
  type PronunciationPracticeSessionInsertRow,
} from "./pronunciation-history";

export const PRONUNCIATION_HISTORY_QUERY_KEY = ["pronunciation", "practice-history"] as const;
export const PRONUNCIATION_HISTORY_MIGRATION_ERROR =
  "Pronunciation history needs migration 0009_pronunciation_practice_sessions.sql to be applied first.";

export interface PronunciationHistoryStoreError {
  code?: string | null;
  message?: string | null;
}

export type StoredPracticeSessionRow = PronunciationPracticeSessionInsertRow & {
  id: string;
  practiced_at: string;
};

export interface PronunciationHistoryStore {
  insertSession(row: PronunciationPracticeSessionInsertRow): Promise<{
    data: StoredPracticeSessionRow | null;
    error: PronunciationHistoryStoreError | null;
  }>;
  findSessionByClientEventId(
    userId: string,
    clientEventId: string,
  ): Promise<{
    data: StoredPracticeSessionRow | null;
    error: PronunciationHistoryStoreError | null;
  }>;
  listSessions(userId: string): Promise<{
    data: StoredPracticeSessionRow[] | null;
    error: PronunciationHistoryStoreError | null;
  }>;
}

export interface PronunciationPracticeSaveOutcome {
  session: StoredPracticeSessionRow;
  alreadyExists: boolean;
  shared: boolean;
}

const TABLE = "pronunciation_practice_sessions" as const;
const PAGE_SIZE = 500;
const MAX_PAGES = 10;

const supabaseHistoryStore: PronunciationHistoryStore = {
  async insertSession(row) {
    const { data, error } = await supabase
      .from(TABLE)
      .insert(row as never)
      .select("*")
      .single();
    return {
      data: data ? (data as unknown as StoredPracticeSessionRow) : null,
      error: error as PronunciationHistoryStoreError | null,
    };
  },
  async findSessionByClientEventId(userId, clientEventId) {
    const { data, error } = await supabase
      .from(TABLE)
      .select("*")
      .eq("user_id", userId)
      .eq("client_event_id", clientEventId)
      .maybeSingle();
    return {
      data: data ? (data as unknown as StoredPracticeSessionRow) : null,
      error: error as PronunciationHistoryStoreError | null,
    };
  },
  async listSessions(userId) {
    const rows: StoredPracticeSessionRow[] = [];
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const from = page * PAGE_SIZE;
      const to = from + PAGE_SIZE - 1;
      const { data, error } = await supabase
        .from(TABLE)
        .select("*")
        .eq("user_id", userId)
        .order("practiced_at", { ascending: false })
        .range(from, to);
      if (error) return { data: page === 0 ? null : rows, error };
      const batch = (data ?? []) as unknown as StoredPracticeSessionRow[];
      rows.push(...batch);
      if (batch.length < PAGE_SIZE) break;
    }
    return { data: rows, error: null };
  },
};

function isUniqueViolation(error: PronunciationHistoryStoreError | null): boolean {
  if (!error) return false;
  return error.code === "23505" || /duplicate key|unique constraint/i.test(error.message ?? "");
}

function toStoreError(error: PronunciationHistoryStoreError | null, fallback: string): Error {
  if (error && isMissingRelationError(error)) {
    return new Error(PRONUNCIATION_HISTORY_MIGRATION_ERROR);
  }
  const message = error?.message?.trim();
  return new Error(message || fallback);
}

const defaultCoordinator = new KeyedSingleFlight();

/**
 * Persist one pronunciation practice session idempotently.
 *
 * - The client event id is stable across retries, and `(user_id,
 *   client_event_id)` is unique in the database.
 * - Concurrent saves of the same event are coalesced in-process; a unique
 *   violation from another process resolves to the already stored session.
 * - Any failure propagates so the UI never reports an unsaved session as saved.
 */
export async function savePronunciationPracticeSessionWithStore(
  store: PronunciationHistoryStore,
  row: PronunciationPracticeSessionInsertRow,
  coordinator: KeyedSingleFlight = defaultCoordinator,
): Promise<PronunciationPracticeSaveOutcome> {
  const key = `${row.user_id}:${row.client_event_id}`;

  const { value, shared } = await coordinator.run(
    key,
    async (): Promise<Omit<PronunciationPracticeSaveOutcome, "shared">> => {
      const existing = await store.findSessionByClientEventId(row.user_id, row.client_event_id);
      if (existing.error) {
        throw toStoreError(existing.error, "Could not check pronunciation practice history.");
      }
      if (existing.data) return { session: existing.data, alreadyExists: true };

      const inserted = await store.insertSession(row);
      if (!inserted.error && inserted.data) {
        return { session: inserted.data, alreadyExists: false };
      }

      if (inserted.error && isUniqueViolation(inserted.error)) {
        const raced = await store.findSessionByClientEventId(row.user_id, row.client_event_id);
        if (raced.error) {
          throw toStoreError(raced.error, "Could not read the saved pronunciation session.");
        }
        if (raced.data) return { session: raced.data, alreadyExists: true };
      }

      throw toStoreError(inserted.error, "Could not save the pronunciation practice session.");
    },
  );

  return {
    session: value.session,
    alreadyExists: shared || value.alreadyExists,
    shared,
  };
}

export interface SavePronunciationPracticeSessionArgs {
  input: PronunciationPracticeSessionInput;
  userId?: string;
  store?: PronunciationHistoryStore;
  coordinator?: KeyedSingleFlight;
}

/** Save one completed practice session (client wrapper, authenticated user). */
export async function savePronunciationPracticeSession(
  input: PronunciationPracticeSessionInput,
  options: Omit<SavePronunciationPracticeSessionArgs, "input"> = {},
): Promise<PronunciationPracticeSaveOutcome> {
  let userId = options.userId;
  if (!userId) {
    const {
      data: { user },
      error,
    } = await supabase.auth.getUser();
    if (error) throw toStoreError(error, "Could not verify your account.");
    if (!user) throw new Error("You need to be signed in to save pronunciation history.");
    userId = user.id;
  }

  const row = buildPracticeSessionInsertRow(userId, input);
  return await savePronunciationPracticeSessionWithStore(
    options.store ?? supabaseHistoryStore,
    row,
    options.coordinator,
  );
}

/**
 * Load and aggregate history for one user. Queries are explicitly filtered by
 * `user_id` and parsed defensively so a misbehaving store or leaked row for
 * another user is still discarded client-side; RLS enforces this in the DB.
 */
export async function loadPronunciationHistoryWithStore(
  store: PronunciationHistoryStore,
  userId: string,
  now: Date = new Date(),
): Promise<PronunciationHistory> {
  const cleanUserId = userId.trim();
  if (!cleanUserId) throw new Error("An authenticated user is required.");

  const { data, error } = await store.listSessions(cleanUserId);
  if (error) {
    throw toStoreError(error, "Could not load pronunciation practice history.");
  }

  const sessions = (data ?? [])
    .map((row) => parsePracticeSessionRow(row as unknown as Record<string, unknown>, cleanUserId))
    .filter((session): session is NonNullable<typeof session> => session !== null);

  return aggregatePronunciationHistory(sessions, now);
}

export async function fetchPronunciationHistory(
  now: Date = new Date(),
): Promise<PronunciationHistory> {
  const {
    data: { user },
    error,
  } = await supabase.auth.getUser();
  if (error) throw toStoreError(error, "Could not verify your account.");
  if (!user) throw new Error("You need to be signed in to view pronunciation history.");

  return await loadPronunciationHistoryWithStore(supabaseHistoryStore, user.id, now);
}

export type PronunciationHistoryRow = Tables<"pronunciation_practice_sessions">;
