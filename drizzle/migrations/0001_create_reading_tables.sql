CREATE TABLE public.reading_preferences (
  user_id UUID PRIMARY KEY,
  font_size TEXT NOT NULL DEFAULT 'md',
  line_spacing TEXT NOT NULL DEFAULT 'comfortable',
  theme TEXT NOT NULL DEFAULT 'amber',
  read_aloud_rate DOUBLE PRECISION NOT NULL DEFAULT 1,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.reading_preferences TO authenticated;
GRANT ALL ON public.reading_preferences TO service_role;
ALTER TABLE public.reading_preferences ENABLE ROW LEVEL SECURITY;
CREATE POLICY reading_preferences_owner_all ON public.reading_preferences FOR ALL TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

CREATE TABLE public.reading_bookmarks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL,
  gutenberg_book_id INTEGER NOT NULL,
  chunk_index INTEGER NOT NULL,
  label TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.reading_bookmarks TO authenticated;
GRANT ALL ON public.reading_bookmarks TO service_role;
ALTER TABLE public.reading_bookmarks ENABLE ROW LEVEL SECURITY;
CREATE POLICY reading_bookmarks_owner_all ON public.reading_bookmarks FOR ALL TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);