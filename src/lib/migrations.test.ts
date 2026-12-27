import { describe, it as test } from "node:test";
import { strict as assert } from "node:assert";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../..", import.meta.url));

function read(relativePath: string): string {
  return readFileSync(`${root}/${relativePath}`, "utf8");
}

function stripSqlCommentsAndWhitespace(sql: string): string {
  return sql
    .replace(/--[^\n]*/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

interface JournalEntry {
  idx: number;
  tag: string;
  when: number;
}

describe("Migration pipeline coherence", () => {
  const journal = JSON.parse(read("drizzle/migrations/meta/_journal.json")) as {
    entries: JournalEntry[];
  };
  const drizzleFiles = readdirSync(`${root}/drizzle/migrations`).filter((file) =>
    file.endsWith(".sql"),
  );
  const supabaseFiles = readdirSync(`${root}/supabase/migrations`).filter((file) =>
    file.endsWith(".sql"),
  );

  test("drizzle journal is sequential and every entry has a matching SQL file", () => {
    assert.equal(journal.entries.length, drizzleFiles.length);
    journal.entries.forEach((entry, position) => {
      assert.equal(entry.idx, position, `idx for ${entry.tag}`);
      assert.ok(entry.tag.startsWith(String(position).padStart(4, "0")));
      assert.ok(
        drizzleFiles.includes(`${entry.tag}.sql`),
        `missing SQL file for journal tag ${entry.tag}`,
      );
      if (position > 0) {
        assert.ok(
          entry.when > journal.entries[position - 1].when,
          `journal timestamp must increase at ${entry.tag}`,
        );
      }
    });
  });

  test("mission 08 analysis migration remains in drizzle and chronologically after legacy items", () => {
    const mission08 = journal.entries.find(
      (entry) => entry.tag === "0008_custom_pronunciation_analysis",
    );
    assert.ok(mission08);
    assert.equal(mission08.idx, 8);
    assert.ok(drizzleFiles.includes("0008_custom_pronunciation_analysis.sql"));

    const supabaseAnalysis = supabaseFiles.filter((file) => file.includes("analysis"));
    assert.deepEqual(supabaseAnalysis, ["20260920040000_custom_pronunciation_analysis.sql"]);
    const legacyItems = "20260920030000_custom_pronunciation_items.sql";
    assert.ok(supabaseFiles.includes(legacyItems));
    assert.ok("20260920040000_custom_pronunciation_analysis.sql" > legacyItems);
  });

  test("mission 08 migration body is identical across both paths and additive/idempotent", () => {
    const drizzleSql = read("drizzle/migrations/0008_custom_pronunciation_analysis.sql");
    const supabaseSql = read(
      "supabase/migrations/20260920040000_custom_pronunciation_analysis.sql",
    );
    assert.equal(
      stripSqlCommentsAndWhitespace(drizzleSql),
      stripSqlCommentsAndWhitespace(supabaseSql),
    );
    assert.match(drizzleSql, /ADD COLUMN IF NOT EXISTS analysis jsonb/i);
    assert.doesNotMatch(drizzleSql, /\bDROP\b|\bDELETE\b|\bTRUNCATE\b/i);
  });

  test("drizzle snapshot chain is coherent for the mission 08 migration", () => {
    const snapshot7 = JSON.parse(read("drizzle/migrations/meta/0007_snapshot.json")) as {
      id: string;
    };
    const snapshot8 = JSON.parse(read("drizzle/migrations/meta/0008_snapshot.json")) as {
      id: string;
      prevId: string;
      version: string;
    };
    assert.equal(snapshot8.version, "7");
    assert.equal(snapshot8.prevId, snapshot7.id);
    assert.notEqual(snapshot8.id, snapshot8.prevId);
  });

  test("mission 10.11 pronunciation practice sessions migration is additive and owner-scoped", () => {
    const last = journal.entries.at(-1);
    assert.ok(last);
    assert.equal(last.idx, 9);
    assert.equal(last.tag, "0009_pronunciation_practice_sessions");
    const file = "0009_pronunciation_practice_sessions.sql";
    assert.ok(drizzleFiles.includes(file));
    const sql = read(`drizzle/migrations/${file}`);

    assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.pronunciation_practice_sessions/i);
    assert.match(sql, /user_id uuid NOT NULL REFERENCES auth\.users\(id\) ON DELETE CASCADE/i);
    assert.match(sql, /client_event_id text NOT NULL/i);
    assert.match(
      sql,
      /CREATE UNIQUE INDEX IF NOT EXISTS pronunciation_practice_sessions_user_event_idx\s+ON public\.pronunciation_practice_sessions \(user_id, client_event_id\)/i,
    );
    assert.match(
      sql,
      /lexical_outcome text NOT NULL\s+CHECK \([^;]*'recognized_correctly'[^;]*'recognized_differently'[^;]*'inconclusive'[^;]*'unavailable'/is,
    );
    assert.doesNotMatch(sql, /\bDROP\s+TABLE\b|\bDELETE\s+FROM\b|\bTRUNCATE\b/i);
    assert.doesNotMatch(sql, /\b(audio_blob|audio_url|recording_url|audio_data)\b/i);

    assert.match(
      sql,
      /GRANT SELECT, INSERT ON public\.pronunciation_practice_sessions TO authenticated/i,
    );
    assert.match(
      sql,
      /ALTER TABLE public\.pronunciation_practice_sessions ENABLE ROW LEVEL SECURITY/i,
    );
    assert.match(
      sql,
      /CREATE POLICY "Users read their own pronunciation practice sessions"\s+ON public\.pronunciation_practice_sessions FOR SELECT TO authenticated\s+USING \(auth\.uid\(\) = user_id\)/i,
    );
    assert.match(
      sql,
      /CREATE POLICY "Users insert their own pronunciation practice sessions"\s+ON public\.pronunciation_practice_sessions FOR INSERT TO authenticated\s+WITH CHECK \(auth\.uid\(\) = user_id\)/i,
    );
    assert.doesNotMatch(sql, /GRANT (UPDATE|DELETE)[^;]*TO authenticated/i);

    const snapshot9 = JSON.parse(read("drizzle/migrations/meta/0009_snapshot.json")) as {
      prevId: string;
      version: string;
    };
    const snapshot8 = JSON.parse(read("drizzle/migrations/meta/0008_snapshot.json")) as {
      id: string;
    };
    assert.equal(snapshot9.version, "7");
    assert.equal(snapshot9.prevId, snapshot8.id);
  });

  test("documents the authoritative drizzle pipeline and the known unique-index divergence", () => {
    const docs = read("docs/MIGRATIONS.md");
    assert.match(docs, /drizzle\/migrations.*authoritative/i);
    assert.match(docs, /LOVABLE_DB_MIGRATION_URL/);
    assert.match(docs, /supabase\/migrations.*frozen legacy reference/i);
    assert.match(docs, /\(user_id, word_or_phrase\)/);
    assert.match(docs, /lower\(word_or_phrase\)/);

    const drizzleCustom = read("drizzle/migrations/0000_create_custom_pronunciation_items.sql");
    assert.match(
      drizzleCustom,
      /CREATE UNIQUE INDEX custom_pronunciation_items_user_word_idx\s+ON public\.custom_pronunciation_items \(user_id, word_or_phrase\)/,
    );
    const supabaseCustom = read(
      "supabase/migrations/20260920030000_custom_pronunciation_items.sql",
    );
    assert.match(
      supabaseCustom,
      /CREATE UNIQUE INDEX IF NOT EXISTS custom_pronunciation_items_user_word_idx\s+ON public\.custom_pronunciation_items\(user_id, lower\(word_or_phrase\)\)/,
    );
  });
});
