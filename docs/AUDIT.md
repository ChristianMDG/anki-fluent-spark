# QA Audit — Vocab to Anki (`anki-fluent-spark`)

Date: 2026-12-16
Scope: static audit (`tsc`, ESLint, production build), schema/live-DB drift check, HTTP
smoke test of every route, and targeted fixes for confirmed defects.
Branch: `main` (audit fixes are uncommitted working-tree changes).

---

## 1. Severity summary

| Severity | Count | Fixed here | Needs decision / not fixed |
| -------- | ----: | ---------: | -------------------------: |
| Critical |     1 |          1 |                          0 |
| High     |     9 |          8 |                          1 |
| Medium   |    10 |          6 |                          4 |
| Low      |     9 |          1 |                          8 |
| **Total**| **29**|     **16** |                     **13** |

Gate status after the fixes:

| Gate | Before | After |
| --- | --- | --- |
| `tsc --noEmit` | clean | clean |
| `vite build` | clean | clean |
| `eslint .` | 1673 problems (1636 of them `prettier/prettier`) | 1673 → 1665 problems, still red (repo-wide formatting, see A18) |
| Every route returns 200 over HTTP | yes | yes |

---

## 2. Spec vs reality (per module)

| Module | Spec item | State | Evidence |
| --- | --- | --- | --- |
| Auth `/auth` | Sign in | Working | `src/routes/auth.tsx:32` |
| Auth `/auth` | Sign up ("Enlist Now") | Working | `src/routes/auth.tsx:22` (public sign-up is enabled — matters for A17) |
| Auth `/auth` | Password reset | **Missing** | no `resetPasswordForEmail` anywhere |
| Dashboard `/home` | Totals (cards, lessons, videos, weekly deltas) | Working | `home.tsx:14-76` |
| Dashboard `/home` | Due-cards counter | Working | `home.tsx:35-46` |
| Dashboard `/home` | Daily goal (editable target, progress) | Working | `DailyGoalCard.tsx:55-66` |
| Dashboard `/home` | Streak badge | Fixed (was off by one for UTC+3) | `home.tsx:52`, `lib/day-key.ts:21` |
| Dashboard `/home` | Activity heat-map + record streak | Working (counts *cards*, not sessions — A19) | `ContributionGrid.tsx:83-118` |
| Dashboard `/home` | Export queue button (`.tsv`) | Fixed (was capped at 1000 rows) | `AppShell.tsx:38-88` |
| Dashboard `/home` | Listen vs produce card | Working | `ListenVsProduceCard.tsx` |
| Dashboard `/home` | Error state when stats fail | **Partial** — failures render as `0` | `home.tsx:76` (`stats.data?.dueCards ?? 0`) |
| Library `/library` | AI card generation (word → 13 fields) | Working | `library.tsx:76-88`, `vocab.functions.ts` |
| Library `/library` | Library list | Fixed (was newest 100 only) | `library.tsx:63-86` |
| Library `/library` | Search / queued / exported / review filters / sort | Working — but only over loaded rows before the fix | `library.tsx:147-164` |
| Library `/library` | Group by CEFR level | Working | `library.tsx:191-203` |
| Library `/library` | Export selection to `.tsv` | Fixed (was zeroing the 4 speaking columns) | `library.tsx:167-190` |
| Library `/library` | Group by `card_type` (level + type) | **Missing** — column does not exist in the DB | checked live REST: `cards.card_type` → 400 |
| Library `/library` | Tag filter | **Missing** (tags are per-card only) | `VocabCard.tsx:119-124` |
| Library `/library` | Delete one / clear all | Working | `library.tsx:90-119` |
| Review `/review` | FSRS grading (Again/Hard/Good/Easy) with previews | Working | `fsrs-scheduler.ts`, `review.tsx:101` |
| Review `/review` | Persist grade to `cards` | Fixed (failure was `console.warn` only) | `review.tsx:160-171` |
| Review `/review` | Single-level undo | Working | `review.tsx:196-230` |
| Review `/review` | Due queue completeness | Fixed (was 50 due cards max) | `review.tsx:44-88` |
| Review `/review` | Load-error handling | Fixed (was an endless skeleton) | `review.tsx:299-320` |
| Review `/review` | Keyboard shortcuts (Space / 1-4) | **Missing** | no `keydown` listener in `review.tsx` |
| Shadowing `/shadowing` | YouTube source + persistent player | Working (Facebook has no transport controls by design) | `video-player-context.tsx:18-33` |
| Shadowing `/shadowing` | Upload source (private bucket, signed URLs) | Working | `shadowing.tsx:344-345`, `:371` |
| Shadowing `/shadowing` | Note capture → cards | Working | `shadowing.tsx` notes panel |
| Shadowing `/shadowing` | Retell-it recording + skip tracking | Working | `RetellItModal.tsx` |
| Shadowing `/shadowing` | Record & compare (A/B, rhythm, word alignment, pitch overlay, cleanup) | Working | `ShadowingComparePanel.tsx` |
| Shadowing `/shadowing` | Full video history | Fixed (was capped at 12, drawer count also wrong) | `shadowing.tsx:176-197` |
| History `/history` | List, play, delete one/all | Working | `history.tsx:23-80` |
| Fluency `/fluency` | CEFR profile + level-up suggestion | Working | `fluency.index.tsx:94-330` |
| Fluency `/fluency` | Session themes (AI) + length/mode | Working | `fluency.index.tsx:360-390` |
| Fluency `/fluency` | Exercises: dialogue, free talk, chunk repeat, listening | Working | `fluency.index.tsx:1388-2146` |
| Fluency `/fluency` | Recording → storage + ratings + AI feedback | Working | `fluency.index.tsx:1530-1560` |
| Fluency `/fluency` | Weak points panel | Working | `fluency.index.tsx:191` |
| Fluency `/fluency` | Streak | Fixed (UTC bucketing) | `fluency.index.tsx:2259` |
| Journal `/fluency/journal` | Browse: search, type filter, date range, pinned only, sessions first | Working | `fluency.journal.tsx:143-232` |
| Journal `/fluency/journal` | Playback + pin + delete recording | Working | `fluency.journal.tsx:415` |
| Journal `/fluency/journal` | Weekly trend | Working | `fluency.journal.tsx:232` |
| Grammar `/grammar` | Daily context, usage choice, error correction, transformation, free construction | Working | `grammar.tsx:1100-1700` |
| Grammar `/grammar` | Weak-point tracking ("top error patterns") | **Was broken** (table absent on live) — fixed by migration | `grammar.tsx:250-285`, `grammar.functions.ts:97` |
| Reading `/reading` | Gutendex browse/search/topics/authors | Working (network-dependent) | `reading.tsx:451-660` |
| Reading `/reading` | AI level estimate + cached preview | Working | `reading.functions.ts:430-575` |
| Reading `/reading` | Continue-reading shelf with progress | Working | `reading.tsx:484-520` |
| Reading `/reading` | Reader: chunks, TOC, bookmarks, font/spacing/theme, read-aloud | Working | `reading.tsx:1376-1400` |
| Reading `/reading` | Reader preferences persisted | Working | `reading.tsx:1440-1475` |
| Pronunciation `/pronunciation` | Challenge drill + speech recognition + pitch contour | Working (browser-dependent) | `pronunciation.tsx:128-150` |
| Pronunciation `/pronunciation` | Custom items from any word + "recently practiced" | Working | `pronunciation.tsx:50-80`, `:263` |
| Shell | Desktop sidebar + mobile bottom nav | Working; mobile nav overflow fixed | `AppShell.tsx:203` |
| Shell | Sign out | Working | `AppShell.tsx:69-74` |
| Data layer | Migrations reproducible from repo | **Broken for two items** (A01, A16); two competing pipelines (A15) | see §4 |

---

## 3. Findings

Status values: **Fixed** (code change in this working tree), **Migration** (needs the SQL in
§4 applied), **Open** (needs a decision or a separate change), **Accepted** (documented risk).

| ID | Sev | Module | Symptom | Root cause | File:line | Status | Fix |
| --- | --- | --- | --- | --- | --- | --- | --- |
| A01 | Critical | Grammar / DB | "Top error patterns" panel is always empty and nothing is ever recorded; the live API answers `PGRST205 table not found` | `grammar_error_patterns` is only defined in `supabase/migrations/20260919200000_…sql`, which is **not** the applied migration path; the only applied path is `drizzle/migrations/*` | `supabase/migrations/20260919200000_grammar_error_patterns.sql:2`, `grammar.functions.ts:97`, `grammar.tsx:273` | **Migration** | Idempotent `CREATE TABLE IF NOT EXISTS` + grants + RLS policies + index in `drizzle/migrations/0004_…sql` |
| A02 | High | Export (library) | "Export selection" downloads rows whose `SpeakingQ1/A1/Q2/A2` columns are empty even though the card has them | Fields hardcoded to `""` | `library.tsx:179-182` | Fixed | Pass `c.speaking_* ?? ""` |
| A03 | High | Export (shell) | Exporting a queue larger than 1000 cards silently drops the rest | Unbounded `select()` is capped by PostgREST `max-rows` | `AppShell.tsx:38-58` | Fixed | Page with `.range()` until a short page |
| A04 | High | Export (shell) | If clearing the queue fails, the file is already downloaded and the cards stay queued (duplicate exports on the next run) | `.update({exported:true})` error ignored | `AppShell.tsx:75-82` | Fixed | Check the error and tell the user the queue was not cleared |
| A05 | High | Review | Grading "works" visually but the schedule is never persisted; the card keeps coming back | Update error only `console.warn` | `review.tsx:160-171` | Fixed | Throw, show the message, keep the card in the queue, clear the undo snapshot |
| A06 | High | Review | "All caught up" appears while more cards are still due | `.limit(50)` and the session queue is only seeded once | `review.tsx:44-88` | Fixed | Page through every due card |
| A07 | High | Review | Infinite skeleton when the queue request fails | No `isError` branch; `queue` stays `null` | `review.tsx:299` | Fixed | Error panel + "Try again" |
| A08 | High | Library | Library claims N cards but only the newest 100 exist client-side; search/filter silently miss older cards | `.limit(100)` with client-side filtering | `library.tsx:63-72` | Fixed | Paginate; plus an error banner instead of an empty library |
| A09 | High | Dashboard, Fluency | Streak is one day short for a third of the day (user is UTC+3) | Day keys derived with `toISOString()` (UTC) while the heat-map used local days | `home.tsx:52-61`, `fluency.index.tsx:2258-2271` | Fixed | `lib/day-key.ts` (`toDayKey`/`computeDayStreak`) used by both |
| A10 | Medium | Shadowing | Only the 12 newest videos are reachable; the drawer says "12 saved videos" | `.limit(12)`, no pagination | `shadowing.tsx:176-190` | Fixed | Page through the full list |
| A11 | Medium | Shell (mobile) | Bottom nav is ~520 px wide inside a 390 px viewport → clipped items / horizontal page scroll | 8 labels, fixed `px-2.5`, `justify-around`, no scroll container | `AppShell.tsx:203` | Fixed | `overflow-x-auto` + `shrink-0` + `whitespace-nowrap` |
| A12 | Medium | Library cards | Exported / Flag / Tag badges stay stale after bulk actions until a full reload | Local `useState` copies of props never re-synced | `VocabCard.tsx:82-90` | Fixed | Sync effect keyed on the incoming props |
| A13 | Medium | Lesson modal | "Flag for review" can fail silently; "Mark as reviewed" flips the UI before the write | Update errors unchecked / no rollback | `FullLessonModal.tsx:41-58` | Fixed | Check error, revert local state, toast |
| A14 | Medium | Grammar | "Marked error pattern as resolved!" shows even when the write failed | `supabase` returns `{error}` and never throws, so the `catch` never ran | `grammar.tsx:300-322` | Fixed | Throw on `error`, invalidate the query |
| A15 | High (process) | DB | `supabase/migrations/*` is dead weight: 24 files that the pipeline never applies, which is exactly how A01 shipped | Two migration systems; only `drizzle.config.ts` is wired to `LOVABLE_DB_MIGRATION_URL` | `drizzle.config.ts:3`, `supabase/migrations/` | **Open** | Decide the single source of truth, then archive/remove `supabase/migrations` (see §5.1) |
| A16 | Medium | DB / storage | A fresh environment cannot upload audio or video | `storage.buckets` rows were created from the dashboard; only the policies are in migrations | `drizzle/migrations/0004_…sql:80-86` | Migration | `INSERT … ON CONFLICT (id) DO NOTHING` for `shadowing-videos`, `fluency-recordings` |
| A17 | Medium | DB / security | Any signed-up visitor can poison or delete the shared AI book-level cache for everybody | `book_level_estimates` has `FOR ALL … USING (true) WITH CHECK (true)` for `authenticated` while public sign-up is enabled | `supabase/migrations/20260920020000_add_book_level_estimates.sql:20-23`, `drizzle/migrations/0003_…sql` | **Open** (verify live) | Run the check in §4.3; if the old policy is still present, apply `drizzle/migrations/0003_…sql` |
| A18 | Medium | Tooling | `npm run lint` is red: 1636 `prettier/prettier` errors + 13 fast-refresh warnings + 12 hook-deps warnings + 1 `any` | Code was never formatted with the committed Prettier config (it is also not formatted at width 80 — 89/107 files differ) | repo-wide | **Open** | Separate `chore: npm run format` commit (see §5.2) so the audit diff stays reviewable |
| A18b | Medium | Tooling | `npm ci` cannot install: `package-lock.json` predates the Drizzle tooling (`drizzle-kit`, `drizzle-orm`, `postgres`) and the pinned TanStack/router versions | The lockfile was never regenerated after `package.json` changed | `package-lock.json` | Fixed | `npm install` regenerated the lock (large but mechanical diff) |
| A19 | Medium | Dashboard | Two different "streak" numbers on one screen | Home badge counts **fluency sessions**, the heat-map counts **cards created**; both are labelled "streak" | `home.tsx:52`, `ContributionGrid.tsx:83` | **Open** | Pick one meaning (see §5.3) |
| A20 | Low | SEO | Duplicate `description` / `og:description`; the first `og:description` contradicted the page copy | Copy-paste in the root head | `__root.tsx:73-89` | Fixed | Single description per key |
| A21 | Low | Journal | Only the 500 newest recordings are browsable | `.limit(500)` with no paging | `fluency.journal.tsx:211` | Accepted | Fine at current volume; page it if the journal grows |
| A22 | Low | Fluency | Streaks longer than 365 days are truncated | `.limit(365)` | `fluency.index.tsx:2257` | Accepted | — |
| A23 | Low | Dashboard | Daily goal / count keep yesterday's date if the tab stays open past midnight | `useMemo(today, [])` | `DailyGoalCard.tsx:17` | Accepted | Refetch on focus already covers most cases |
| A24 | Low | Library cards | `french` is injected as raw HTML | New rows are escaped at write time (`formatFrench`), legacy rows are not | `VocabCard.tsx:336` | Accepted | Low impact (AI-generated field); escape legacy values if rows are ever imported |
| A25 | Low | Grammar (server) | Pattern upsert failures are invisible | Insert/update result not checked | `grammar.functions.ts:96-126` | Accepted | Switch to `.upsert(..., { onConflict: "user_id,pattern_tag" })` and log errors |
| A26 | Low | Docs | `roadmap.md` still shows "Record & compare" as pending although it shipped | Stale doc | `roadmap.md:3` | **Open** | Tick the shipped items |
| A27 | Low | Nav | `/history` and `/fluency/journal` are not in the main nav | — | `AppShell.tsx:10-19` | Accepted | Both are linked in-page (`shadowing.tsx:764`, `fluency.index.tsx:636`) |
| A28 | Low | Auth | No password reset | Feature gap | `auth.tsx` | **Open** | See §5.4 |

---

## 4. What must be applied to the live database

### 4.1 Required (fixes A01 + A16)

`drizzle/migrations/0004_grammar_error_patterns_and_storage_buckets.sql` is already in the
repo and is idempotent. Equivalent SQL, ready to paste in the SQL editor:

```sql
-- 1. Grammar weak points (table was missing on the live project)
CREATE TABLE IF NOT EXISTS public.grammar_error_patterns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  pattern_tag text NOT NULL,
  occurrences integer NOT NULL DEFAULT 1,
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  resolved boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT grammar_error_patterns_user_tag_unique UNIQUE (user_id, pattern_tag)
);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.grammar_error_patterns TO authenticated;
GRANT ALL ON public.grammar_error_patterns TO service_role;
ALTER TABLE public.grammar_error_patterns ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public'
    AND tablename='grammar_error_patterns' AND policyname='Users can view their own grammar error patterns') THEN
    CREATE POLICY "Users can view their own grammar error patterns"
      ON public.grammar_error_patterns FOR SELECT TO authenticated USING (auth.uid() = user_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public'
    AND tablename='grammar_error_patterns' AND policyname='Users can insert their own grammar error patterns') THEN
    CREATE POLICY "Users can insert their own grammar error patterns"
      ON public.grammar_error_patterns FOR INSERT TO authenticated WITH CHECK (auth.uid() = user_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public'
    AND tablename='grammar_error_patterns' AND policyname='Users can update their own grammar error patterns') THEN
    CREATE POLICY "Users can update their own grammar error patterns"
      ON public.grammar_error_patterns FOR UPDATE TO authenticated
      USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public'
    AND tablename='grammar_error_patterns' AND policyname='Users can delete their own grammar error patterns') THEN
    CREATE POLICY "Users can delete their own grammar error patterns"
      ON public.grammar_error_patterns FOR DELETE TO authenticated USING (auth.uid() = user_id);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS grammar_error_patterns_user_open_idx
  ON public.grammar_error_patterns (user_id, resolved, occurrences DESC, last_seen_at DESC);

-- 2. Buckets the upload paths need (policies already exist in earlier migrations)
INSERT INTO storage.buckets (id, name, public) VALUES
  ('shadowing-videos', 'shadowing-videos', false),
  ('fluency-recordings', 'fluency-recordings', false)
ON CONFLICT (id) DO NOTHING;
```

Verify afterwards:

```sql
select count(*) from public.grammar_error_patterns;                 -- 0, table exists
select id, public from storage.buckets where id like '%video%' or id like '%record%';
```

### 4.2 Already applied on the live project, keep in mind for fresh restores

Verified against the live REST API: all 17 tables and all 161 columns declared in
`src/integrations/supabase/types.ts` exist. The Shadowing-compare columns
(`accuracy`, `rhythm_ratio`, `segment_start`, `segment_end`, `target_text`,
`source_video_id`, `comprehension_score`) are covered by
`drizzle/migrations/0002_shadowing_compare_attempts.sql`;
`reading_preferences`, `reading_bookmarks`, `custom_pronunciation_items` by
`0000`/`0001`.

### 4.3 Security check (A17)

```sql
select policyname, cmd, roles, qual, with_check
from pg_policies
where schemaname = 'public' and tablename = 'book_level_estimates';
```

If you still see a policy named `Allow authenticated write on book_level_estimates`,
apply `drizzle/migrations/0003_restrict_book_estimate_cache_writes.sql` (writes already go
through `supabaseAdmin` in `src/lib/reading.functions.ts:537`, so nothing breaks).

---

## 5. Missing features and decisions, by value

| # | Item | Effort | Why it matters |
| --- | --- | --- | --- |
| 5.1 | **One migration pipeline.** Keep `drizzle/migrations` (it is the one wired to `LOVABLE_DB_MIGRATION_URL`) and archive `supabase/migrations` with a README pointer, or wire the Supabase CLI and delete drizzle. | M | A01 shipped precisely because of this; the next schema change will fail the same way. |
| 5.2 | **Format the repo once** (`npm run format`) as its own commit, then keep `npm run lint` green in CI. | S | 1636 formatting errors hide real lint findings. |
| 5.3 | **One definition of "streak".** Either rename the Home badge to "fluency streak" / the heat-map to "card streak", or make both count the same activity. | S | Two contradictory numbers on the dashboard erode trust in all stats. |
| 5.4 | **Password reset** (`resetPasswordForEmail` + `/reset-password` route). | S | Users locked out today must create a new account. |
| 5.5 | **Keyboard grading in Review** (Space = Good, 1–4 = Again/Hard/Good/Easy, Z = undo). | S | Review is the highest-frequency screen; the app already advertises `Enter` hints elsewhere. |
| 5.6 | **Error state on the Dashboard** (currently any failed count renders as `0`). | S | Silent zeros look like data loss. |
| 5.7 | **Tag filter in the Library** (tags exist per card but cannot be filtered). | M | The data is already there; it is the cheapest power-user win. |
| 5.8 | **`card_type` grouping in the Library** ("level + type", e.g. expression vs collocation). | M | Requires a migration + backfill decision; today the column does not exist. |
| 5.9 | **Reading: explicit "AI estimate failed" state** (falls back to a default level silently). | S | Users cannot tell an estimate from a guess. |
| 5.10 | **Journal: paging beyond 500 recordings.** | S | Low today, certain later. |
| 5.11 | **Refresh `roadmap.md`.** | S | The shipped Record & compare work still reads as pending. |

---

## 6. Runtime verification (and its limits)

Performed:

- Started the dev server (`vite dev`, port 5199) and requested every route:
  `/`, `/auth`, `/home`, `/review`, `/library`, `/shadowing`, `/fluency`,
  `/fluency/journal`, `/grammar`, `/reading`, `/pronunciation`, `/history`
  → **all HTTP 200, no SSR exceptions**, no `Internal Server Error` payloads.
- Production build (`vite build`) → success, Cloudflare/Nitro output generated.
- Live-schema probe with the publishable key (the same key the browser uses):
  - 17/17 tables present, 161/161 typed columns present.
  - `grammar_error_patterns` → `PGRST205` (A01 confirmed).
  - `increment_journey_cell_session` RPC → 404, but it is **not called anywhere** in `src/`
    (only listed in generated types), so it is dead, not broken.
  - `ensure_learner_profile` / `ensure_journey_cells` exist (they answer `forbidden` for a
    synthetic UUID, which is their expected guard).
  - Anonymously inserting into `book_level_estimates` is rejected (42501) — RLS is on; the
    *authenticated* write policy still needs the §4.3 check.
- Storage: all playback uses `createSignedUrl` on private buckets, and every upload path is
  `${user.id}/…`, which matches the existing storage policies.

Not performed (be explicit about the gap):

- **No logged-in click-through.** This environment has no browser or Playwright/Chromium, and
  I did not create accounts on the live project. The auth-gated screens were therefore
  exercised statically and through their data contracts, not by clicking.
- Recommended manual pass (15 min, 390 / 820 / 1440 px): sign in → `/home` (streak, goal,
  export) → `/library` (generate, search, export selection, verify the 4 speaking columns in
  the file) → `/review` (grade 5 cards, undo 1, confirm they leave the queue) → `/shadowing`
  (YouTube URL, upload, notes, retell, compare, history drawer) → `/fluency` (one session of
  each exercise type) → `/fluency/journal` (filters, playback) → `/grammar` (one drill, then
  check that a pattern appears) → `/reading` (open a book, TOC, bookmark, font size,
  read-aloud) → `/pronunciation` → `/history` (delete one).
- Microphone, speech-recognition and TTS paths (`getUserMedia`, `SpeechRecognition`,
  `speechSynthesis`) are browser-only and were reviewed by code, not executed.

---

## 7. Change log in this audit

| Fix group | Files | Commit message |
| --- | --- | --- |
| Schema drift (A01, A16) | `drizzle/migrations/0004_grammar_error_patterns_and_storage_buckets.sql`, `drizzle/migrations/meta/_journal.json`, `drizzle/migrations/meta/0004_snapshot.json` | `fix(db): add grammar_error_patterns table and storage buckets` |
| Export integrity (A02, A03, A04) | `src/routes/_authenticated/library.tsx`, `src/components/AppShell.tsx` | `fix(export): restore speaking columns and page the whole export queue` |
| Review reliability (A05, A06, A07) | `src/routes/_authenticated/review.tsx` | `fix(review): persist FSRS grades, page the due queue, handle load errors` |
| Library completeness (A08) | `src/routes/_authenticated/library.tsx` | `fix(library): load and search every card instead of the newest 100` |
| Local-day streaks (A09) | `src/lib/day-key.ts`, `src/routes/_authenticated/home.tsx`, `src/routes/_authenticated/fluency.index.tsx` | `fix(streaks): bucket activity by the learner's local day` |
| Shadowing history (A10) | `src/routes/_authenticated/shadowing.tsx` | `fix(shadowing): load the full video history` |
| UI truthfulness (A11, A12, A13, A14, A20) | `src/components/AppShell.tsx`, `src/components/VocabCard.tsx`, `src/components/FullLessonModal.tsx`, `src/routes/_authenticated/grammar.tsx`, `src/routes/__root.tsx` | `fix(ui): sync card badges, check review-flag writes, fix mobile nav overflow and duplicate meta` |
| Lockfile resync (A18b) | `package-lock.json` | `chore(deps): resync package-lock with package.json` |

Verification after every group: `./node_modules/.bin/tsc --noEmit` → clean; final
`vite build` → success; `eslint` on every touched file → no new findings beyond the
pre-existing formatting ones.

Constraints respected: no `.tsv` column changes (13 fields, same order), no refactors, no
new features, Fluency Journal browsing controls and its queries/playback untouched,
`supabase/migrations` left in place (only documented), and no history rewriting.
