-- Phase 1: card provenance + indexes used by the main queries.
-- Additive and idempotent (safe to re-run).

-- 1. Provenance columns on cards -------------------------------------------
ALTER TABLE public.cards ADD COLUMN IF NOT EXISTS source_type text;
ALTER TABLE public.cards ADD COLUMN IF NOT EXISTS source_ref text;
ALTER TABLE public.cards ADD COLUMN IF NOT EXISTS source_context text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'cards_source_type_check'
      AND conrelid = 'public.cards'::regclass
  ) THEN
    ALTER TABLE public.cards
      ADD CONSTRAINT cards_source_type_check
      CHECK (
        source_type IS NULL
        OR source_type IN ('manual', 'shadowing', 'reading', 'pronunciation', 'grammar')
      );
  END IF;
END
$$;

-- 2. Indexes for the main list / review / journal / shadowing queries -------
-- cards(user_id, created_at DESC): Library list and recent-card queries.
CREATE INDEX IF NOT EXISTS cards_user_created_at_idx
  ON public.cards (user_id, created_at DESC);

-- cards(user_id, due_at): Review due queue and due-count badge.
CREATE INDEX IF NOT EXISTS cards_user_due_at_idx
  ON public.cards (user_id, due_at);

-- fluency_recordings(user_id, created_at): Fluency Journal newest-first list.
CREATE INDEX IF NOT EXISTS fluency_recordings_user_created_at_idx
  ON public.fluency_recordings (user_id, created_at DESC);

-- shadowing_videos(user_id, last_watched_at): Shadowing last-video status
-- and the 7-day Retell skip summary.
CREATE INDEX IF NOT EXISTS shadowing_videos_user_last_watched_at_idx
  ON public.shadowing_videos (user_id, last_watched_at DESC);
