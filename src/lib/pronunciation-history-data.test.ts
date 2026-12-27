import { describe, it as test } from "node:test";
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { KeyedSingleFlight } from "./single-flight";
import {
  PRONUNCIATION_HISTORY_MIGRATION_ERROR,
  loadPronunciationHistoryWithStore,
  savePronunciationPracticeSessionWithStore,
  type PronunciationHistoryStore,
  type PronunciationHistoryStoreError,
  type StoredPracticeSessionRow,
} from "./pronunciation-history-data";
import {
  buildCompletedPracticeSessionInput,
  buildPracticeContextSnapshot,
  buildPracticeSessionInsertRow,
  createPendingPracticeAttempt,
  markPracticeAttemptEvaluationFinal,
  markPracticeAttemptRecordingCompleted,
  markPracticeAttemptSaveFailed,
  markPracticeAttemptSaving,
  type PronunciationPracticeSessionInput,
  type PronunciationPracticeSessionInsertRow,
} from "./pronunciation-history";
import { evaluateTranscript } from "./pronunciation-evaluation";

function practiceInput(
  overrides: Partial<PronunciationPracticeSessionInput> = {},
): PronunciationPracticeSessionInput {
  return {
    clientEventId: "event-1",
    word: "thoroughly",
    activity: "spoken_attempt",
    lexicalOutcome: "recognized_correctly",
    selectedAccent: "general_american",
    grammaticalVariant: null,
    sense: null,
    referenceStatus: "verified_reference",
    referenceSource: "Wiktionary",
    aiSuggestionAvailable: true,
    aiSuggestionIpa: "/ˈθʌr.ə.li/",
    ...overrides,
  };
}

function insertRow(
  userId = "user-a",
  overrides: Partial<PronunciationPracticeSessionInput> = {},
): PronunciationPracticeSessionInsertRow {
  return buildPracticeSessionInsertRow(userId, practiceInput(overrides));
}

function storedRow(
  id: string,
  row: PronunciationPracticeSessionInsertRow,
  practicedAt = "2026-12-20T10:00:00.000Z",
): StoredPracticeSessionRow {
  return {
    ...row,
    id,
    practiced_at: practicedAt,
  };
}

interface FakeStoreOptions {
  initial?: StoredPracticeSessionRow[];
  listBehavior?: "filter" | "leaky";
  insertDelayMs?: number;
  insertFailure?: PronunciationHistoryStoreError | null;
  failInsertAfterPersist?: PronunciationHistoryStoreError | null;
}

function createFakeStore(options: FakeStoreOptions = {}) {
  const rows: StoredPracticeSessionRow[] = [...(options.initial ?? [])];
  const calls: string[] = [];
  let insertFailure = options.insertFailure ?? null;
  let insertDelayMs = options.insertDelayMs ?? 0;
  let failInsertAfterPersist = options.failInsertAfterPersist ?? null;
  let sequence = rows.length;

  const store: PronunciationHistoryStore = {
    async insertSession(row) {
      calls.push("insert");
      if (insertDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, insertDelayMs));
      }
      if (insertFailure) return { data: null, error: insertFailure };
      sequence += 1;
      const saved = storedRow(`session-${sequence}`, row);
      rows.push(saved);
      if (failInsertAfterPersist) {
        const error = failInsertAfterPersist;
        failInsertAfterPersist = null;
        return { data: null, error };
      }
      return { data: saved, error: null };
    },
    async findSessionByClientEventId(userId, clientEventId) {
      calls.push("find");
      const found =
        rows.find((row) => row.user_id === userId && row.client_event_id === clientEventId) ?? null;
      return { data: found, error: null };
    },
    async listSessions(userId) {
      calls.push("list");
      if (options.listBehavior === "leaky") {
        return { data: [...rows], error: null };
      }
      return { data: rows.filter((row) => row.user_id === userId), error: null };
    },
  };

  return {
    store,
    rows,
    calls,
    setInsertFailure(error: PronunciationHistoryStoreError | null) {
      insertFailure = error;
    },
    setInsertDelay(ms: number) {
      insertDelayMs = ms;
    },
  };
}

describe("Pronunciation practice session persistence", () => {
  test("1. saves a valid completed practice session", async () => {
    const fake = createFakeStore();
    const row = insertRow();

    const outcome = await savePronunciationPracticeSessionWithStore(
      fake.store,
      row,
      new KeyedSingleFlight(),
    );

    assert.equal(outcome.alreadyExists, false);
    assert.equal(outcome.session.word, "thoroughly");
    assert.equal(outcome.session.user_id, "user-a");
    assert.equal(outcome.session.lexical_outcome, "recognized_correctly");
    assert.equal(outcome.session.reference_status, "verified_reference");
    assert.equal(outcome.session.ai_suggestion_available, true);
    assert.equal(fake.rows.length, 1);
    assert.deepEqual(fake.calls, ["find", "insert"]);
  });

  test("2. does not save when no real recorded take happened", async () => {
    const fake = createFakeStore();
    const attempt = createPendingPracticeAttempt({
      attemptId: 1,
      clientEventId: "event-consultation",
      word: "thoroughly",
      snapshot: buildPracticeContextSnapshot({
        analysis: {
          source: "ai_suggestion",
          generatedAt: "2026-12-27T12:00:00.000Z",
          analyzedWord: "thoroughly",
          challengeCategory: "th_sounds",
          ipaSuggestion: "/ˈθʌr.ə.li/",
          accent: "General American",
          syllables: [],
          stressSuggestion: null,
          articulationExplanation: "Tip",
          placement: { tongue: null, lips: null, jaw: null, airflow: null },
          frenchSpeakerDifficulties: [],
          confusableAlternative: null,
          contrastNote: null,
          practiceSentence: null,
          ambiguityNote: null,
          uncertaintyNote: null,
        },
      }),
      recognitionAvailable: true,
    });

    assert.equal(buildCompletedPracticeSessionInput(attempt), null);
    assert.equal(fake.calls.length, 0);
    assert.equal(fake.rows.length, 0);
  });

  test("3. saves a session without SpeechRecognition as unavailable", async () => {
    const fake = createFakeStore();
    let attempt = createPendingPracticeAttempt({
      attemptId: 1,
      clientEventId: "event-no-recognition",
      word: "thoroughly",
      snapshot: buildPracticeContextSnapshot({
        context: { accent: "ssbe" },
        analysis: {
          source: "ai_suggestion",
          generatedAt: "2026-12-27T12:00:00.000Z",
          analyzedWord: "thoroughly",
          challengeCategory: "th_sounds",
          ipaSuggestion: null,
          accent: null,
          syllables: [],
          stressSuggestion: null,
          articulationExplanation: "Tip",
          placement: { tongue: null, lips: null, jaw: null, airflow: null },
          frenchSpeakerDifficulties: [],
          confusableAlternative: null,
          contrastNote: null,
          practiceSentence: null,
          ambiguityNote: null,
          uncertaintyNote: null,
        },
      }),
      recognitionAvailable: false,
    });
    attempt = markPracticeAttemptRecordingCompleted(attempt);
    const input = buildCompletedPracticeSessionInput(attempt);
    assert.ok(input);
    assert.equal(input.lexicalOutcome, "unavailable");
    assert.equal(input.selectedAccent, "ssbe");
    assert.equal(input.aiSuggestionAvailable, true);
    assert.equal(input.aiSuggestionIpa, null);

    const outcome = await savePronunciationPracticeSessionWithStore(
      fake.store,
      buildPracticeSessionInsertRow("user-a", input),
      new KeyedSingleFlight(),
    );
    assert.equal(outcome.session.lexical_outcome, "unavailable");
  });

  test("4. saves an inconclusive recognition result explicitly", async () => {
    const fake = createFakeStore();
    let attempt = createPendingPracticeAttempt({
      attemptId: 1,
      clientEventId: "event-inconclusive",
      word: "thoroughly",
      snapshot: buildPracticeContextSnapshot({}),
      recognitionAvailable: true,
    });
    attempt = markPracticeAttemptRecordingCompleted(attempt);
    attempt = markPracticeAttemptEvaluationFinal(attempt, evaluateTranscript("", "thoroughly"));
    const input = buildCompletedPracticeSessionInput(attempt);
    assert.ok(input);
    assert.equal(input.lexicalOutcome, "inconclusive");

    const outcome = await savePronunciationPracticeSessionWithStore(
      fake.store,
      buildPracticeSessionInsertRow("user-a", input),
      new KeyedSingleFlight(),
    );
    assert.equal(outcome.session.lexical_outcome, "inconclusive");
  });

  test("5. saves a session without reference metadata", async () => {
    const fake = createFakeStore();
    const row = insertRow("user-a", {
      referenceStatus: null,
      referenceSource: null,
    });
    const outcome = await savePronunciationPracticeSessionWithStore(
      fake.store,
      row,
      new KeyedSingleFlight(),
    );
    assert.equal(outcome.session.reference_status, null);
    assert.equal(outcome.session.reference_source, null);
  });

  test("6. persists accent and selected context fields", async () => {
    const fake = createFakeStore();
    const row = insertRow("user-a", {
      selectedAccent: "ssbe",
      grammaticalVariant: "verb",
      sense: "to examine",
    });
    const outcome = await savePronunciationPracticeSessionWithStore(
      fake.store,
      row,
      new KeyedSingleFlight(),
    );
    assert.equal(outcome.session.selected_accent, "ssbe");
    assert.equal(outcome.session.grammatical_variant, "verb");
    assert.equal(outcome.session.sense, "to examine");
  });

  test("7/8. loads history and computes counts, first/last practice per user", async () => {
    const fake = createFakeStore({
      initial: [
        storedRow("s1", insertRow("user-a"), "2026-12-01T10:00:00.000Z"),
        storedRow(
          "s2",
          insertRow("user-a", { clientEventId: "event-2" }),
          "2026-12-10T10:00:00.000Z",
        ),
        storedRow(
          "s3",
          insertRow("user-a", { clientEventId: "event-3" }),
          "2026-12-26T10:00:00.000Z",
        ),
      ],
    });

    const history = await loadPronunciationHistoryWithStore(
      fake.store,
      "user-a",
      new Date("2026-12-27T10:00:00.000Z"),
    );
    assert.equal(history.summary.totalSessions, 3);
    assert.equal(history.summary.wordsPracticed, 1);
    assert.equal(history.summary.sessionsLast7Days, 1);
    assert.equal(history.words[0].sessionCount, 3);
    assert.equal(history.words[0].firstPracticedAt, "2026-12-01T10:00:00.000Z");
    assert.equal(history.words[0].lastPracticedAt, "2026-12-26T10:00:00.000Z");
  });

  test("9. a retried save reuses the same client event without duplication", async () => {
    const fake = createFakeStore();
    const row = insertRow();
    const coordinator = new KeyedSingleFlight();

    const first = await savePronunciationPracticeSessionWithStore(fake.store, row, coordinator);
    const retried = await savePronunciationPracticeSessionWithStore(fake.store, row, coordinator);

    assert.equal(first.alreadyExists, false);
    assert.equal(retried.alreadyExists, true);
    assert.equal(retried.session.id, first.session.id);
    assert.equal(fake.rows.length, 1);
    assert.equal(fake.calls.filter((call) => call === "insert").length, 1);
  });

  test("9b. ambiguous network failure after server insert is resolved on retry", async () => {
    const fake = createFakeStore({
      failInsertAfterPersist: { message: "network timeout" },
    });
    const row = insertRow();
    const coordinator = new KeyedSingleFlight();

    await assert.rejects(
      savePronunciationPracticeSessionWithStore(fake.store, row, coordinator),
      /network timeout/,
    );
    assert.equal(fake.rows.length, 1);

    const retried = await savePronunciationPracticeSessionWithStore(fake.store, row, coordinator);
    assert.equal(retried.alreadyExists, true);
    assert.equal(fake.rows.length, 1);
    assert.equal(retried.session.id, fake.rows[0].id);
  });

  test("10. coalesces two concurrent saves of the same event and allows distinct events", async () => {
    const fake = createFakeStore();
    const coordinator = new KeyedSingleFlight();
    fake.setInsertDelay(15);

    const row = insertRow();
    const [first, second] = await Promise.all([
      savePronunciationPracticeSessionWithStore(fake.store, row, coordinator),
      savePronunciationPracticeSessionWithStore(fake.store, row, coordinator),
    ]);

    assert.equal(fake.rows.length, 1);
    assert.equal(fake.calls.filter((call) => call === "insert").length, 1);
    assert.equal(first.session.id, second.session.id);
    assert.equal([first.alreadyExists, second.alreadyExists].sort().join(","), "false,true");
    assert.equal([first.shared, second.shared].sort().join(","), "false,true");

    const [third, fourth] = await Promise.all([
      savePronunciationPracticeSessionWithStore(
        fake.store,
        insertRow("user-a", { clientEventId: "event-new-1" }),
        coordinator,
      ),
      savePronunciationPracticeSessionWithStore(
        fake.store,
        insertRow("user-a", { clientEventId: "event-new-2" }),
        coordinator,
      ),
    ]);
    assert.equal(fake.rows.length, 3);
    assert.notEqual(third.session.id, fourth.session.id);
    assert.equal(fake.calls.filter((call) => call === "insert").length, 3);
  });

  test("10b. a database unique violation resolves to the existing session", async () => {
    const row = insertRow();
    const existing = storedRow("existing-1", row);
    let insertCalls = 0;
    let findCalls = 0;
    const store: PronunciationHistoryStore = {
      async insertSession() {
        insertCalls += 1;
        return {
          data: null,
          error: { code: "23505", message: "duplicate key value violates unique constraint" },
        };
      },
      async findSessionByClientEventId(userId, clientEventId) {
        // First lookup misses, the post-conflict lookup finds the concurrent row.
        assert.equal(userId, row.user_id);
        assert.equal(clientEventId, row.client_event_id);
        findCalls += 1;
        return { data: findCalls === 1 ? null : existing, error: null };
      },
      async listSessions() {
        return { data: [existing], error: null };
      },
    };

    const outcome = await savePronunciationPracticeSessionWithStore(
      store,
      row,
      new KeyedSingleFlight(),
    );
    assert.equal(outcome.alreadyExists, true);
    assert.equal(outcome.session.id, "existing-1");
    assert.equal(insertCalls, 1);
  });

  test("11. server/network error rejects and never reports a saved outcome; retry works", async () => {
    const fake = createFakeStore({
      insertFailure: { message: "network unavailable" },
    });
    const row = insertRow();
    const coordinator = new KeyedSingleFlight();

    await assert.rejects(
      savePronunciationPracticeSessionWithStore(fake.store, row, coordinator),
      /network unavailable/,
    );
    assert.equal(fake.rows.length, 0);

    fake.setInsertFailure(null);
    const retried = await savePronunciationPracticeSessionWithStore(fake.store, row, coordinator);
    assert.equal(retried.alreadyExists, false);
    assert.equal(fake.rows.length, 1);
  });

  test("11b. missing migration is surfaced as an explicit error", async () => {
    const fake = createFakeStore({
      insertFailure: {
        code: "PGRST205",
        message: "Could not find the table 'public.pronunciation_practice_sessions'",
      },
    });
    await assert.rejects(
      savePronunciationPracticeSessionWithStore(fake.store, insertRow(), new KeyedSingleFlight()),
      (error: unknown) =>
        error instanceof Error && error.message === PRONUNCIATION_HISTORY_MIGRATION_ERROR,
    );
  });

  test("12. isolates history and idempotency keys between users", async () => {
    const fake = createFakeStore({
      listBehavior: "leaky",
      initial: [
        storedRow("s-a", insertRow("user-a", { word: "thoroughly" })),
        storedRow("s-b", insertRow("user-b", { word: "particularly" })),
      ],
    });

    const historyA = await loadPronunciationHistoryWithStore(
      fake.store,
      "user-a",
      new Date("2026-12-27T10:00:00.000Z"),
    );
    assert.equal(historyA.summary.totalSessions, 1);
    assert.equal(historyA.words[0].word, "thoroughly");
    assert.equal(
      historyA.sessions.every((session) => !session.word.includes("particularly")),
      true,
    );

    // Same client event id under another user is a separate row (unique key is
    // per user), and each user only sees their own row.
    const coordinator = new KeyedSingleFlight();
    await savePronunciationPracticeSessionWithStore(
      fake.store,
      insertRow("user-a", { clientEventId: "shared-event" }),
      coordinator,
    );
    await savePronunciationPracticeSessionWithStore(
      fake.store,
      insertRow("user-b", { clientEventId: "shared-event" }),
      coordinator,
    );
    assert.equal(fake.rows.filter((row) => row.client_event_id === "shared-event").length, 2);
  });

  test("13. empty history loads with zero indicators", async () => {
    const fake = createFakeStore();
    const history = await loadPronunciationHistoryWithStore(
      fake.store,
      "user-empty",
      new Date("2026-12-27T10:00:00.000Z"),
    );
    assert.equal(history.summary.totalSessions, 0);
    assert.equal(history.summary.wordsPracticed, 0);
    assert.deepEqual(history.words, []);
  });

  test("14. loading a practiced word keeps it available to reopen from history", async () => {
    const fake = createFakeStore({
      initial: [storedRow("s1", insertRow("user-a", { word: "Thoroughly" }))],
    });
    const history = await loadPronunciationHistoryWithStore(
      fake.store,
      "user-a",
      new Date("2026-12-27T10:00:00.000Z"),
    );
    assert.equal(history.words[0].word, "Thoroughly");
    assert.equal(history.words[0].sessionCount, 1);
  });

  test("15. history consultation only reads sessions and touches no Library/FSRS store", async () => {
    const fake = createFakeStore({
      initial: [storedRow("s1", insertRow("user-a"))],
    });
    const before = JSON.stringify(fake.rows);

    await loadPronunciationHistoryWithStore(
      fake.store,
      "user-a",
      new Date("2026-12-27T10:00:00.000Z"),
    );

    assert.deepEqual(fake.calls, ["list"]);
    assert.equal(JSON.stringify(fake.rows), before);

    const dataSource = readFileSync(
      fileURLToPath(new URL("./pronunciation-history-data.ts", import.meta.url)),
      "utf8",
    );
    assert.doesNotMatch(
      dataSource,
      /ts-fsrs|vocabulary_practice_events|from ["'][^"']*queries["']|from ["'][^"']*vocab\.functions["']/,
    );
  });

  test("a failed save remains unsaved and retries with the same client event id", () => {
    let attempt = createPendingPracticeAttempt({
      attemptId: 7,
      clientEventId: "event-retry-same-id",
      word: "thoroughly",
      snapshot: buildPracticeContextSnapshot({}),
      recognitionAvailable: false,
    });
    attempt = markPracticeAttemptRecordingCompleted(attempt);
    attempt = markPracticeAttemptSaving(attempt);
    attempt = markPracticeAttemptSaveFailed(attempt);

    assert.equal(attempt.saving, false);
    assert.equal(attempt.saved, false);
    const input = buildCompletedPracticeSessionInput(attempt);
    assert.ok(input);
    assert.equal(input.clientEventId, "event-retry-same-id");
  });
});
