-- Mission 03: vocabulary mastery practice evidence.
-- Additive, idempotent and non-destructive (safe to re-run).
--
-- This table stores evidence from Library mastery activities only:
--   recognition       -> recognition in context
--   comprehension     -> contextual understanding
--   active_recall     -> active recall before seeing the answer
--   sentence_production -> written sentence + feedback (meaning/grammar/naturalness/appropriateness)
--
-- FSRS memory state remains on public.cards; recall evidence from FSRS reviews
-- remains in public.review_logs; spontaneous speaking use remains in
-- public.vocabulary_usage_events. Nothing here changes FSRS scheduling.

CREATE TABLE IF NOT EXISTS public.vocabulary_practice_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  card_id uuid NOT NULL REFERENCES public.cards(id) ON DELETE CASCADE,
  activity text NOT NULL
    CHECK (activity IN ('recognition', 'comprehension', 'active_recall', 'sentence_production')),
  direction text
    CHECK (direction IS NULL OR direction IN ('word_to_meaning', 'meaning_to_word')),
  outcome text NOT NULL
    CHECK (outcome IN ('correct', 'partial', 'incorrect')),
  difficulty smallint NOT NULL DEFAULT 2
    CHECK (difficulty >= 1 AND difficulty <= 3),
  prompt text,
  response text,
  feedback jsonb NOT NULL DEFAULT '{}'::jsonb,
  evaluator text NOT NULL DEFAULT 'self'
    CHECK (evaluator IN ('self', 'rules', 'ai')),
  duration_ms integer
    CHECK (duration_ms IS NULL OR (duration_ms >= 0 AND duration_ms <= 3600000)),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT vocabulary_practice_events_recall_direction_check
    CHECK (
      activity <> 'active_recall'
      OR direction IS NOT NULL
    ),
  CONSTRAINT vocabulary_practice_events_production_feedback_check
    CHECK (
      activity <> 'sentence_production'
      OR jsonb_typeof(feedback) = 'object'
    )
);

CREATE INDEX IF NOT EXISTS vocabulary_practice_events_user_created_at_idx
  ON public.vocabulary_practice_events (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS vocabulary_practice_events_card_created_at_idx
  ON public.vocabulary_practice_events (card_id, created_at DESC);

CREATE INDEX IF NOT EXISTS vocabulary_practice_events_user_card_activity_idx
  ON public.vocabulary_practice_events (user_id, card_id, activity, created_at DESC);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.vocabulary_practice_events TO authenticated;
GRANT ALL ON public.vocabulary_practice_events TO service_role;

ALTER TABLE public.vocabulary_practice_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users manage their own vocabulary practice events"
  ON public.vocabulary_practice_events;
CREATE POLICY "Users manage their own vocabulary practice events"
  ON public.vocabulary_practice_events FOR ALL TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);
