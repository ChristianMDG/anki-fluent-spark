ALTER TABLE public.fluency_recordings
  ADD COLUMN IF NOT EXISTS source_video_id uuid REFERENCES public.shadowing_videos(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS segment_start numeric,
  ADD COLUMN IF NOT EXISTS segment_end numeric,
  ADD COLUMN IF NOT EXISTS target_text text,
  ADD COLUMN IF NOT EXISTS accuracy numeric,
  ADD COLUMN IF NOT EXISTS rhythm_ratio numeric;
CREATE INDEX IF NOT EXISTS fluency_recordings_shadow_segment_idx ON public.fluency_recordings (source_video_id, segment_start, segment_end, created_at DESC) WHERE exercise_type = 'shadow';