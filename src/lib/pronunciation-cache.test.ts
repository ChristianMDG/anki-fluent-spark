import { describe, it as test } from "node:test";
import { strict as assert } from "node:assert";
import {
  normalizePronunciationKey,
  parsePronunciationAnalysis,
  type PronunciationAnalysis,
} from "./pronunciation-analysis";
import {
  buildPronunciationCacheUpdatePayload,
  getCachedPronunciationAnalysis,
  persistPronunciationAnalysis,
  type PronunciationCacheError,
  type PronunciationCacheInsertPayload,
  type PronunciationCacheKeyRow,
  type PronunciationCacheRecord,
  type PronunciationCacheStore,
  type PronunciationCacheUpdatePayload,
} from "./pronunciation-cache";

function sampleAnalysis(overrides: Partial<PronunciationAnalysis> = {}): PronunciationAnalysis {
  return {
    source: "ai_suggestion",
    generatedAt: null,
    analyzedWord: "thoroughly",
    challengeCategory: "th_sounds",
    ipaSuggestion: "/ˈθʌr.ə.li/",
    accent: "General American (AI suggestion)",
    syllables: ["thor", "ough", "ly"],
    stressSuggestion: "Stress the first syllable.",
    articulationExplanation: "Put the tongue tip between the teeth for /θ/.",
    placement: { tongue: "Between the teeth.", lips: null, jaw: null, airflow: null },
    frenchSpeakerDifficulties: ["Replacing /θ/ with /s/."],
    confusableAlternative: "sorely",
    contrastNote: "Useful contrast for testing the cache payload.",
    practiceSentence: "Check this thoroughly.",
    ambiguityNote: null,
    uncertaintyNote: null,
    ...overrides,
  };
}

class MemoryCacheStore implements PronunciationCacheStore {
  rows: PronunciationCacheRecord[] = [];
  calls: string[] = [];
  failNext: PronunciationCacheError | null = null;
  private nextId = 1;

  constructor(rows: PronunciationCacheRecord[] = []) {
    this.rows = rows.map((row) => ({ ...row }));
  }

  async findExact(userId: string, key: string) {
    this.calls.push(`findExact:${key}`);
    if (this.failNext) {
      const error = this.failNext;
      this.failNext = null;
      return { data: null, error };
    }
    return {
      data: this.rows.find((row) => row.user_id === userId && row.word_or_phrase === key) ?? null,
      error: null,
    };
  }

  async listUserKeys(userId: string): Promise<{
    data: PronunciationCacheKeyRow[] | null;
    error: PronunciationCacheError | null;
  }> {
    this.calls.push("listUserKeys");
    return {
      data: this.rows
        .filter((row) => row.user_id === userId)
        .map((row) => ({ id: row.id, word_or_phrase: row.word_or_phrase })),
      error: null,
    };
  }

  async getById(userId: string, id: string) {
    this.calls.push(`getById:${id}`);
    return {
      data: this.rows.find((row) => row.user_id === userId && row.id === id) ?? null,
      error: null,
    };
  }

  async insert(payload: PronunciationCacheInsertPayload) {
    this.calls.push(`insert:${payload.word_or_phrase}`);
    const normalized = normalizePronunciationKey(payload.word_or_phrase);
    const duplicate = this.rows.some(
      (row) =>
        row.user_id === payload.user_id &&
        normalizePronunciationKey(row.word_or_phrase) === normalized,
    );
    if (duplicate) {
      return { data: null, error: { code: "23505" } };
    }
    const row: PronunciationCacheRecord = {
      id: `row-${this.nextId++}`,
      user_id: payload.user_id,
      word_or_phrase: payload.word_or_phrase,
      ipa: payload.ipa,
      challenge_category: payload.challenge_category,
      articulation_tip: payload.articulation_tip,
      confusable_alternative: payload.confusable_alternative,
      stress_note: payload.stress_note,
      analysis: payload.analysis,
    };
    this.rows.push(row);
    return { data: { id: row.id }, error: null };
  }

  async updateById(userId: string, id: string, payload: PronunciationCacheUpdatePayload) {
    this.calls.push(`updateById:${id}`);
    const row = this.rows.find((candidate) => candidate.user_id === userId && candidate.id === id);
    if (!row) return { error: { code: "not_found" } };
    Object.assign(row, payload);
    return { error: null };
  }
}

function legacyRow(overrides: Partial<PronunciationCacheRecord> = {}): PronunciationCacheRecord {
  return {
    id: "legacy-1",
    user_id: "user-1",
    word_or_phrase: "  Thoroughly ",
    ipa: "/legacy/",
    challenge_category: "th_sounds",
    articulation_tip: "Legacy tip.",
    confusable_alternative: null,
    stress_note: null,
    analysis: null,
    ...overrides,
  };
}

describe("Pronunciation cache lookup", () => {
  test("uses exact equality on the normalized key instead of ILIKE wildcards", async () => {
    const store = new MemoryCacheStore([
      legacyRow({
        word_or_phrase: "thoroughly",
        analysis: sampleAnalysis(),
      }),
    ]);

    const literalPercent = await getCachedPronunciationAnalysis(
      store,
      "user-1",
      "thorough%",
      "thorough%",
    );
    assert.equal(literalPercent.analysis, null);
    assert.deepEqual(store.calls, ["findExact:thorough%", "listUserKeys"]);

    const literalUnderscore = await getCachedPronunciationAnalysis(
      store,
      "user-1",
      "t_oroughly",
      "t_oroughly",
    );
    assert.equal(literalUnderscore.analysis, null);

    store.calls = [];
    const exact = await getCachedPronunciationAnalysis(
      store,
      "user-1",
      "  THOROUGHLY ",
      "thoroughly",
    );
    assert.equal(exact.analysis?.source, "ai_suggestion");
    assert.equal(exact.analysis?.ipaSuggestion, "/ˈθʌr.ə.li/");
    assert.equal(exact.rowId, "legacy-1");
    assert.deepEqual(store.calls, ["findExact:thoroughly"]);
  });

  test("falls back to literal JS comparison for legacy mixed-case rows", async () => {
    const store = new MemoryCacheStore([legacyRow()]);

    const result = await getCachedPronunciationAnalysis(
      store,
      "user-1",
      "thoroughly",
      "thoroughly",
    );

    assert.equal(result.rowId, "legacy-1");
    assert.equal(result.analysis?.source, "ai_suggestion");
    assert.equal(result.analysis?.ipaSuggestion, "/legacy/");
    assert.match(result.analysis?.uncertaintyNote ?? "", /legacy cached AI note/i);
    assert.deepEqual(store.calls, ["findExact:thoroughly", "listUserKeys", "getById:legacy-1"]);
  });

  test("returns cache read errors without throwing", async () => {
    const store = new MemoryCacheStore();
    store.failNext = { code: "PGRST000" };
    const result = await getCachedPronunciationAnalysis(store, "user-1", "think", "think");
    assert.equal(result.analysis, null);
    assert.deepEqual(result.error, { code: "PGRST000" });
  });
});

describe("Pronunciation cache persistence", () => {
  test("inserts with the normalized key and structured JSON payload", async () => {
    const store = new MemoryCacheStore();
    const analysis = sampleAnalysis();

    const error = await persistPronunciationAnalysis(store, "user-1", "  THOROUGHLY ", analysis);

    assert.equal(error, null);
    assert.deepEqual(store.calls, ["insert:thoroughly"]);
    assert.equal(store.rows.length, 1);
    assert.equal(store.rows[0].word_or_phrase, "thoroughly");
    assert.equal(store.rows[0].ipa, "/ˈθʌr.ə.li/");
    assert.equal(store.rows[0].challenge_category, "th_sounds");
    assert.equal(store.rows[0].articulation_tip, analysis.articulationExplanation);
    assert.equal(store.rows[0].confusable_alternative, analysis.confusableAlternative);
    assert.equal(store.rows[0].stress_note, analysis.stressSuggestion);
    const storedAnalysis = store.rows[0].analysis as {
      source?: string;
      generatedAt?: string;
      syllables?: unknown;
    };
    assert.equal(storedAnalysis.source, "ai_suggestion");
    assert.ok(
      typeof storedAnalysis.generatedAt === "string" && storedAnalysis.generatedAt.length > 0,
    );
    assert.deepEqual(storedAnalysis.syllables, ["thor", "ough", "ly"]);
  });

  test("stores an empty legacy ipa value when no AI transcription is suggested", async () => {
    const store = new MemoryCacheStore();
    await persistPronunciationAnalysis(
      store,
      "user-1",
      "phrase",
      sampleAnalysis({ ipaSuggestion: null, analyzedWord: "phrase" }),
    );
    assert.equal(store.rows[0].ipa, "");
    assert.equal((store.rows[0].analysis as { ipaSuggestion?: unknown }).ipaSuggestion, null);
  });

  test("updates an existing row by id without changing its stored key", async () => {
    const store = new MemoryCacheStore([
      legacyRow({ id: "legacy-1", word_or_phrase: "  Thoroughly " }),
    ]);
    const analysis = sampleAnalysis();

    const error = await persistPronunciationAnalysis(
      store,
      "user-1",
      "thoroughly",
      analysis,
      "legacy-1",
    );

    assert.equal(error, null);
    assert.deepEqual(store.calls, ["updateById:legacy-1"]);
    assert.equal(store.rows[0].word_or_phrase, "  Thoroughly ");
    assert.equal(store.rows[0].ipa, analysis.ipaSuggestion);
    assert.ok(store.rows[0].analysis);
  });

  test("handles a unique conflict by locating the normalized row and updating it", async () => {
    const store = new MemoryCacheStore([legacyRow({ id: "legacy-1" })]);

    const error = await persistPronunciationAnalysis(
      store,
      "user-1",
      "thoroughly",
      sampleAnalysis(),
    );

    assert.equal(error, null);
    assert.deepEqual(store.calls, ["insert:thoroughly", "listUserKeys", "updateById:legacy-1"]);
    assert.equal(store.rows.length, 1);
    assert.equal(store.rows[0].word_or_phrase, "  Thoroughly ");
    assert.equal(store.rows[0].ipa, "/ˈθʌr.ə.li/");
  });

  test("returns non-conflict persistence errors and keeps word keys out of updates", async () => {
    const store = new MemoryCacheStore();
    store.insert = async () => ({ data: null, error: { code: "42501" } });

    const error = await persistPronunciationAnalysis(
      store,
      "user-1",
      "think",
      sampleAnalysis({ analyzedWord: "think" }),
    );
    assert.deepEqual(error, { code: "42501" });

    const updatePayload = buildPronunciationCacheUpdatePayload(sampleAnalysis());
    assert.equal("word_or_phrase" in updatePayload, false);
    assert.equal("user_id" in updatePayload, false);
  });
});

describe("Parsing an AI response before caching", () => {
  test("parsed analysis keeps AI provenance and no US/UK duplication", () => {
    const raw = JSON.stringify({
      analyzedWord: "live",
      challengeCategory: "vowels",
      ipaSuggestion: "/lɪv/",
      accent: null,
      syllables: ["live"],
      stressSuggestion: null,
      articulationExplanation: "Use the short relaxed /ɪ/ for the verb.",
      placement: { tongue: null, lips: null, jaw: null },
      frenchSpeakerDifficulties: ["May use /iː/ as in 'leave'."],
      confusableAlternative: "leave",
      contrastNote: "Short /ɪ/ versus long /iː/.",
      practiceSentence: "I live near the station.",
      ambiguityNote: "Assumed the verb 'live'; adjective 'live' is /laɪv/.",
      uncertaintyNote: "Isolated spelling is ambiguous without sentence context.",
    });
    const analysis = parsePronunciationAnalysis(raw, "live");

    assert.equal(analysis.source, "ai_suggestion");
    assert.equal(analysis.ipaSuggestion, "/lɪv/");
    assert.equal(analysis.accent, null);
    assert.equal(analysis.syllables.length, 1);
    assert.match(analysis.ambiguityNote ?? "", /verb 'live'/);
    assert.equal("us" in analysis, false);
    assert.equal("uk" in analysis, false);
  });
});
