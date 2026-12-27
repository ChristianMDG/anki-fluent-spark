-- Mission 10.11: pronunciation practice session history.
-- Additive, idempotent and non-destructive (safe to re-run).
--
-- One row represents one completed recorded pronunciation take. Analysis
-- generation, reference lookups, TTS playback and browsing history do not
-- create rows. Raw audio is never stored here.
--
-- Per-word progress and outcome counts are derived from these rows by the
-- application; no separate counter table is maintained. Lexical recognition
-- outcomes are observations of the browser recognizer, not phonetic mastery.

CREATE TABLE IF NOT EXISTS public.pronunciation_practice_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  client_event_id text NOT NULL
    CHECK (char_length(client_event_id) BETWEEN 1 AND 100),
  word text NOT NULL
    CHECK (char_length(btrim(word)) BETWEEN 1 AND 200),
  activity text NOT NULL DEFAULT 'spoken_attempt'
    CHECK (activity IN ('spoken_attempt')),
  practiced_at timestamptz NOT NULL DEFAULT now(),
  selected_accent text
    CHECK (selected_accent IS NULL OR selected_accent IN ('general_american', 'ssbe')),
  grammatical_variant text,
  sense text,
  reference_status text
    CHECK (
      reference_status IS NULL
      OR reference_status IN ('verified_reference', 'derived_reference', 'candidate_reference')
    ),
  reference_source text,
  ai_suggestion_available boolean NOT NULL DEFAULT false,
  ai_suggestion_ipa text,
  lexical_outcome text NOT NULL
    CHECK (
      lexical_outcome IN (
        'recognized_correctly',
        'recognized_differently',
        'inconclusive',
        'unavailable'
      )
    )
);

-- Idempotency: a retried save for the same client event returns the same row.
CREATE UNIQUE INDEX IF NOT EXISTS pronunciation_practice_sessions_user_event_idx
  ON public.pronunciation_practice_sessions (user_id, client_event_id);

CREATE INDEX IF NOT EXISTS pronunciation_practice_sessions_user_practiced_at_idx
  ON public.pronunciation_practice_sessions (user_id, practiced_at DESC);

CREATE INDEX IF NOT EXISTS pronunciation_practice_sessions_user_word_idx
  ON public.pronunciation_practice_sessions (user_id, lower(word), practiced_at DESC);

GRANT SELECT, INSERT ON public.pronunciation_practice_sessions TO authenticated;
GRANT ALL ON public.pronunciation_practice_sessions TO service_role;

ALTER TABLE public.pronunciation_practice_sessions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users read their own pronunciation practice sessions"
  ON public.pronunciation_practice_sessions;
CREATE POLICY "Users read their own pronunciation practice sessions"
  ON public.pronunciation_practice_sessions FOR SELECT TO authenticated
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users insert their own pronunciation practice sessions"
  ON public.pronunciation_practice_sessions;
CREATE POLICY "Users insert their own pronunciation practice sessions"
  ON public.pronunciation_practice_sessions FOR INSERT TO authenticated
  WITH CHECK (auth.uid() = user_id);
