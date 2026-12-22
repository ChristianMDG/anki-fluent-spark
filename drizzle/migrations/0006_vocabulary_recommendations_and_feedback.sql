-- Mission 02: explainable vocabulary recommendations + review feedback loop.
-- Additive, idempotent and non-destructive (safe to re-run).

-- 1. Learner interests / goals used as recommendation signals ---------------
ALTER TABLE public.learner_profile
  ADD COLUMN IF NOT EXISTS interests text[] NOT NULL DEFAULT '{}';
ALTER TABLE public.learner_profile
  ADD COLUMN IF NOT EXISTS learning_goals text[] NOT NULL DEFAULT '{}';

-- 2. Allow recommended words to keep their provenance on the created card ----
-- Ensure provenance columns exist even if migration 0005 was skipped (the
-- constraint below references cards.source_type). Idempotent and additive.
ALTER TABLE public.cards ADD COLUMN IF NOT EXISTS source_type text;
ALTER TABLE public.cards ADD COLUMN IF NOT EXISTS source_ref text;
ALTER TABLE public.cards ADD COLUMN IF NOT EXISTS source_context text;

ALTER TABLE public.cards DROP CONSTRAINT IF EXISTS cards_source_type_check;
ALTER TABLE public.cards
  ADD CONSTRAINT cards_source_type_check
  CHECK (
    source_type IS NULL
    OR source_type IN (
      'manual',
      'shadowing',
      'reading',
      'pronunciation',
      'grammar',
      'recommendation'
    )
  );

-- 3. Vocabulary recommendations ---------------------------------------------
CREATE TABLE IF NOT EXISTS public.vocabulary_recommendations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  word text NOT NULL,
  normalized_word text NOT NULL,
  kind text NOT NULL DEFAULT 'word'
    CHECK (kind IN ('word', 'expression', 'collocation', 'phrasal_verb', 'conversational_pattern')),
  level text CHECK (level IS NULL OR level IN ('A1', 'A2', 'B1', 'B2', 'C1', 'C2')),
  pos text,
  ipa text,
  definition text NOT NULL,
  french text,
  example text,
  example_translation text,
  utility smallint NOT NULL DEFAULT 50 CHECK (utility >= 0 AND utility <= 100),
  speaking_usefulness smallint NOT NULL DEFAULT 50
    CHECK (speaking_usefulness >= 0 AND speaking_usefulness <= 100),
  topics text[] NOT NULL DEFAULT '{}',
  tags text[] NOT NULL DEFAULT '{}',
  related_words text[] NOT NULL DEFAULT '{}',
  score numeric(5, 2) NOT NULL DEFAULT 0 CHECK (score >= 0 AND score <= 100),
  score_breakdown jsonb NOT NULL DEFAULT '{}'::jsonb,
  reason text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'new'
    CHECK (status IN ('new', 'saved', 'skipped', 'learning')),
  rank integer NOT NULL DEFAULT 0,
  card_id uuid REFERENCES public.cards(id) ON DELETE SET NULL,
  saved_at timestamptz,
  skipped_at timestamptz,
  learned_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT vocabulary_recommendations_user_word_key UNIQUE (user_id, normalized_word)
);

CREATE INDEX IF NOT EXISTS vocabulary_recommendations_user_status_rank_idx
  ON public.vocabulary_recommendations (user_id, status, rank, score DESC);

CREATE INDEX IF NOT EXISTS vocabulary_recommendations_user_created_at_idx
  ON public.vocabulary_recommendations (user_id, created_at DESC);

-- 4. Review history (recall evidence per FSRS grade) -------------------------
CREATE TABLE IF NOT EXISTS public.review_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  card_id uuid NOT NULL REFERENCES public.cards(id) ON DELETE CASCADE,
  grade text NOT NULL CHECK (grade IN ('again', 'hard', 'good', 'easy')),
  evidence_type text NOT NULL DEFAULT 'recall'
    CHECK (evidence_type IN ('recognition', 'recall', 'active_use')),
  is_new_card boolean NOT NULL DEFAULT false,
  previous_state text,
  state_after text,
  stability_after double precision,
  difficulty_after double precision,
  duration_ms integer CHECK (duration_ms IS NULL OR (duration_ms >= 0 AND duration_ms <= 3600000)),
  reviewed_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS review_logs_user_reviewed_at_idx
  ON public.review_logs (user_id, reviewed_at DESC);

CREATE INDEX IF NOT EXISTS review_logs_card_reviewed_at_idx
  ON public.review_logs (card_id, reviewed_at DESC);

CREATE INDEX IF NOT EXISTS review_logs_user_grade_reviewed_at_idx
  ON public.review_logs (user_id, grade, reviewed_at DESC);

-- 5. Active vocabulary use (speaking exercises) ------------------------------
CREATE TABLE IF NOT EXISTS public.vocabulary_usage_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  card_id uuid NOT NULL REFERENCES public.cards(id) ON DELETE CASCADE,
  source text NOT NULL DEFAULT 'fluency'
    CHECK (source IN ('fluency', 'pronunciation', 'shadowing', 'grammar')),
  context text,
  used_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS vocabulary_usage_events_user_used_at_idx
  ON public.vocabulary_usage_events (user_id, used_at DESC);

CREATE INDEX IF NOT EXISTS vocabulary_usage_events_card_used_at_idx
  ON public.vocabulary_usage_events (card_id, used_at DESC);

-- 6. Recommendation interaction log (save / skip / learn feedback loop) ------
CREATE TABLE IF NOT EXISTS public.vocabulary_recommendation_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  recommendation_id uuid NOT NULL
    REFERENCES public.vocabulary_recommendations(id) ON DELETE CASCADE,
  event_type text NOT NULL CHECK (event_type IN ('learn', 'save', 'unsave', 'skip', 'restore')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS vocabulary_recommendation_events_user_created_at_idx
  ON public.vocabulary_recommendation_events (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS vocabulary_recommendation_events_rec_created_at_idx
  ON public.vocabulary_recommendation_events (recommendation_id, created_at DESC);

-- 7. Grants + row level security --------------------------------------------
GRANT SELECT, INSERT, UPDATE, DELETE ON public.vocabulary_recommendations TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.review_logs TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.vocabulary_usage_events TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.vocabulary_recommendation_events TO authenticated;
GRANT ALL ON public.vocabulary_recommendations TO service_role;
GRANT ALL ON public.review_logs TO service_role;
GRANT ALL ON public.vocabulary_usage_events TO service_role;
GRANT ALL ON public.vocabulary_recommendation_events TO service_role;

ALTER TABLE public.vocabulary_recommendations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.review_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vocabulary_usage_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vocabulary_recommendation_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users manage their own vocabulary recommendations"
  ON public.vocabulary_recommendations;
CREATE POLICY "Users manage their own vocabulary recommendations"
  ON public.vocabulary_recommendations FOR ALL TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users manage their own review logs" ON public.review_logs;
CREATE POLICY "Users manage their own review logs"
  ON public.review_logs FOR ALL TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users manage their own vocabulary usage events"
  ON public.vocabulary_usage_events;
CREATE POLICY "Users manage their own vocabulary usage events"
  ON public.vocabulary_usage_events FOR ALL TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users manage their own recommendation events"
  ON public.vocabulary_recommendation_events;
CREATE POLICY "Users manage their own recommendation events"
  ON public.vocabulary_recommendation_events FOR ALL TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);
