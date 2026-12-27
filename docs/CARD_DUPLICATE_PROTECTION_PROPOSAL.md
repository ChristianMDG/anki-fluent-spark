# Proposal — database protection against duplicate Library cards

Status: **proposed only, not applied** (Mission 10.10).

## Current state

- `public.cards` has RLS and indexes on `(user_id, created_at)` and `(user_id, due_at)`,
  but no unique constraint or unique index on the word/expression for a user.
- Existing client checks (`findExistingCardByWord`, Library, Quick Add, Recommendations)
  and the new Pronunciation server check use the shared canonical comparison in
  `src/lib/card-dedup.ts`:
  - Unicode NFKC, zero-width characters removed, typographic apostrophes normalized,
    whitespace collapsed, trimmed, lowercased;
  - ILIKE is only a candidate filter, never the source of truth;
  - the server Pronunciation save repeats the check and coalesces concurrent
    requests inside one server process (`CardSaveCoordinator`).
- Remaining gap: two different server processes can still pass the check at the
  same time and insert two cards for the same canonical word.

## Non-destructive proposal

Do **not** auto-delete existing rows. First audit existing duplicates, resolve any
manual decision with the user, then add a canonical key and a unique index.

1. Audit duplicates using the same normalization rules as the application
   (`normalizeCardWordKey`) with a read-only script. Report `(user_id, key, count, ids)`;
   do not delete automatically.
2. Add an additive nullable column, e.g. `cards.word_key text`, and have every card
   creation/word-edit path write its canonical key (`normalizeCardWordKey`).
   Backfill rows in batches and review any empty/unmatched keys.
3. Only after the audit and backfill are clean:

```sql
-- Illustrative; review before applying. Not part of this mission.
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS cards_user_word_key_uidx
  ON public.cards (user_id, word_key)
  WHERE word_key IS NOT NULL;
```

4. Keep the application checks and handle unique violation `23505` in
   `generateVocabCard` by returning the existing card.

Why this is not applied here:

- the unique index changes card rules for every creation source, not only
  Pronunciation;
- existing rows may already contain duplicates, so creating the index directly could
  fail or invite destructive cleanup;
- adding `word_key` requires application write-path changes and a backfill migration,
  which should be reviewed and applied separately from this mission.
