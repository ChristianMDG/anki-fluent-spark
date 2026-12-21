-- Audit fix (2026-12-16): two pieces of schema existed on the live project but
-- are not reproducible from this repo.
--
-- 1. `grammar_error_patterns` is referenced by src/lib/grammar.functions.ts and
--    src/routes/_authenticated/grammar.tsx, but the only definition lived in
--    supabase/migrations/20260919200000_grammar_error_patterns.sql, which is not
--    the applied path. The live database returned PGRST205 ("table not found"),
--    so Grammar weak-point tracking silently did nothing (the client query
--    swallows the error and the server insert/update never checks it).
-- 2. The `shadowing-videos` and `fluency-recordings` storage buckets were
--    created from the dashboard; only their policies are in migrations, so a
--    fresh environment could not upload audio or video.
--
-- Everything here is idempotent and safe to re-run.

-- 1. Grammar error patterns -------------------------------------------------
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
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'grammar_error_patterns'
      AND policyname = 'Users can view their own grammar error patterns'
  ) THEN
    CREATE POLICY "Users can view their own grammar error patterns"
      ON public.grammar_error_patterns FOR SELECT
      TO authenticated
      USING (auth.uid() = user_id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'grammar_error_patterns'
      AND policyname = 'Users can insert their own grammar error patterns'
  ) THEN
    CREATE POLICY "Users can insert their own grammar error patterns"
      ON public.grammar_error_patterns FOR INSERT
      TO authenticated
      WITH CHECK (auth.uid() = user_id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'grammar_error_patterns'
      AND policyname = 'Users can update their own grammar error patterns'
  ) THEN
    CREATE POLICY "Users can update their own grammar error patterns"
      ON public.grammar_error_patterns FOR UPDATE
      TO authenticated
      USING (auth.uid() = user_id)
      WITH CHECK (auth.uid() = user_id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'grammar_error_patterns'
      AND policyname = 'Users can delete their own grammar error patterns'
  ) THEN
    CREATE POLICY "Users can delete their own grammar error patterns"
      ON public.grammar_error_patterns FOR DELETE
      TO authenticated
      USING (auth.uid() = user_id);
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS grammar_error_patterns_user_open_idx
  ON public.grammar_error_patterns (user_id, resolved, occurrences DESC, last_seen_at DESC);

-- 2. Storage buckets used by uploads ----------------------------------------
INSERT INTO storage.buckets (id, name, public)
VALUES
  ('shadowing-videos', 'shadowing-videos', false),
  ('fluency-recordings', 'fluency-recordings', false)
ON CONFLICT (id) DO NOTHING;
