# Migration pipelines — decision and operating rules

> Decision date: 2026-12-23 (Mission 08.1)
> Scope: schema migrations for `anki-fluent-spark` / Lovable Cloud project
> `atkmjqpikzretaumbxvm`.

## 1. Decision: `drizzle/migrations` is authoritative

The **only authoritative migration pipeline is `drizzle/migrations/*`**, applied
through `drizzle.config.ts` and the Lovable Cloud migration runner using
`LOVABLE_DB_MIGRATION_URL`.

Reasons (verified in the repository, no remote migration was applied during
Mission 08.1):

1. `drizzle.config.ts` declares `dialect: "postgresql"`, `out:
   "./drizzle/migrations"` and reads `LOVABLE_DB_MIGRATION_URL`.
2. `package.json` has the Drizzle tooling (`drizzle-kit`, `drizzle-orm`,
   `postgres`) and **no** Supabase CLI dependency or migration npm script.
3. `supabase/config.toml` only contains `project_id`; there is no local
   Supabase migration workflow wired in this repository.
4. `docs/AUDIT.md` (finding A15) records that the live database follows
   `drizzle/migrations`: a table that existed only in `supabase/migrations`
   (`grammar_error_patterns` in `20260919200000_…sql`) was missing from the live
   database (`PGRST205`), which was fixed by `drizzle/migrations/0004_…sql`.
5. There is no `npm run migrate` script in either pipeline. Migration
   application is therefore a platform/deploy responsibility driven by
   `drizzle.config.ts`, not a developer shell command in this repository.

## 2. Role of `supabase/migrations`

`supabase/migrations/` is a **frozen legacy reference**, not an applied
pipeline. It contains the original Lovable/Supabase-generated history (23 SQL
files) plus the mirrored Mission 08 files (24 SQL files total). It must not be
used to introduce new schema changes and must not be replayed against a fresh
database expecting a complete schema:

- It does not contain the Drizzle-only schema evolution (0002, 0003, 0004,
  0005, 0006, 0007, 0008).
- Replaying it can recreate outdated/unsafe policies (for example the permissive
  `book_level_estimates` write policy that Drizzle `0003` removes).
- It is missing storage bucket rows that Drizzle `0004` creates.

Do **not** delete these files or rewrite their history. They remain useful to
understand the origin of legacy tables and policies.

### Synchronisation rule (temporary, until legacy files are archived)

- New schema changes are written **only** in `drizzle/migrations/` and added to
  `drizzle/migrations/meta/_journal.json` with the next sequential index.
- Mission 08 introduced `custom_pronunciation_analysis` in both directories.
  The Supabase copy is kept as a synchronized historical mirror only (clearly
  marked in its header). Do not add new Supabase-only migrations.
- If a future mirror copy is required for traceability, its SQL body must stay
  semantically identical to the Drizzle file; never let one pipeline become a
  source of new schema behaviour without an explicit decision recorded here.
- Every new migration must be additive and idempotent where possible
  (`IF NOT EXISTS`, no destructive rewrite of existing data), and must be tested
  locally against existing rows.

## 3. Known divergences between the two histories

The two directories are **not** equivalent histories in the same order.

| Area | `drizzle/migrations` (applied) | `supabase/migrations` (legacy) |
| --- | --- | --- |
| Baseline tables (`cards`, `lessons`, `shadowing_*`, `daily_goals`, `fluency_*`, journey, profile, reading progress, etc.) | Not defined (assumed pre-existing live schema) | Defined across `20260705…`–`20260910…` |
| `custom_pronunciation_items` unique index | `0000`: unique index on `(user_id, word_or_phrase)` (exact columns) | `20260920030000`: unique expression index on `(user_id, lower(word_or_phrase))` |
| Shadowing compare columns | `0002`: adds `source_video_id`, segment bounds, `target_text`, `accuracy`, `rhythm_ratio` + index | Only `20260920010000` adds `comprehension_score`; compare columns are not defined |
| `book_level_estimates` security | `0003`: removes permissive write policy, leaves read-only authenticated + service role writes | `20260920020000`: creates `FOR ALL USING (true) WITH CHECK (true)` write policy |
| `grammar_error_patterns` | `0004`: creates table, grants, RLS, indexes (live fix) | `20260919200000`: earlier table + grants + policies, no index |
| Storage buckets | `0004`: inserts `shadowing-videos`, `fluency-recordings` | Not present (bucket policies only) |
| Card provenance columns/check | `0005`, `0006`: `source_type`, `source_ref`, `source_context`, check constraint | Not present |
| Recommendations / review logs / usage events / mastery evidence | `0006`, `0007`: created | Not present |
| `pronunciation_progress` | Not present | `20260920000000`: created (currently unused by the app) |
| `pronunciation_practice_sessions` | `0009`: created (Mission 10.11 practice sessions only) | Not present (new Drizzle-only table) |
| `reading_preferences`, `reading_bookmarks` | `0001` creates them | `20260919220000` also creates them |
| Mission 08 structured cache | `0008`: adds `analysis jsonb` | `20260920040000`: mirrored identical migration |

Consequences for application code:

- The pronunciation cache code must stay defensive about the unique index shape
  (update by primary key, insert then handle `23505`, no `ON CONFLICT
  (user_id, word_or_phrase)` assumption, no `ILIKE` wildcard matching). This is
  implemented in `src/lib/pronunciation-cache.ts`.
- The exact-index divergence is not changed by Mission 08.1: normalising keys
  before writes makes new rows canonical, and legacy rows are located by exact
  key or JS-normalised key comparison before updating by id.
- Do not "fix" the divergence by replaying `supabase/migrations`; the applied
  Drizzle history is the reference for the live database.

## 4. Chronology of the Mission 08 migration

- Drizzle: `0007_vocabulary_mastery_evidence` is idx 7; the Mission 08 migration
  is `0008_custom_pronunciation_analysis` at idx 8 with a later `when` value
  (`1798047559274` vs `1797405482180`).
- Supabase legacy mirror: `20260920040000_custom_pronunciation_analysis.sql`
  sorts after `20260920030000_custom_pronunciation_items.sql`.
- Both copies contain the same additive statement:
  `ALTER TABLE public.custom_pronunciation_items ADD COLUMN IF NOT EXISTS
  analysis jsonb;` plus a column comment.
- The migration must be applied **before** deploying application code that
  selects `analysis` (cache read and Pronunciation recent-items query).
  Existing rows gain a `NULL` column; no data is rewritten or deleted.

### Mission 10.11 pronunciation history

- Drizzle migration `0009_pronunciation_practice_sessions` adds the authoritative
  `public.pronunciation_practice_sessions` table (one row per completed recorded
  take), unique `(user_id, client_event_id)` for idempotent retries, indexes, and
  owner-only RLS SELECT/INSERT policies.
- The legacy `pronunciation_progress` table from `supabase/migrations` is still
  not part of the applied Drizzle history and is not reused: its category-level
  counters cannot represent per-word session history and would require an
  unverified legacy table. Do not apply the Supabase history to create it.
- Apply `0009` before deploying code that saves or loads pronunciation history.
  The UI reports a migration error until the table exists; existing Library and
  Pronunciation analysis/practice screens keep working.

## 5. Checklist for the next schema change

1. Add `drizzle/migrations/000N_<tag>.sql` and the journal entry (sequential
   idx, increasing `when`, matching tag) and snapshot if snapshots are
   maintained for that index.
2. Verify locally on PostgreSQL 17 against representative existing rows,
   including re-running the SQL to confirm idempotence.
3. Update `src/integrations/supabase/types.ts` for columns the app reads/writes.
4. Keep client code tolerant of missing optional columns (`isMissingColumnError`)
   and of the legacy expression index while the legacy pipeline exists.
5. Document the deployment ordering (migration before app deploy) in the change
   report. Never apply migrations to a remote database during an audit task.
