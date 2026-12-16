DROP POLICY IF EXISTS "Allow authenticated write on book_level_estimates" ON public.book_level_estimates;

ALTER POLICY "Allow authenticated read on book_level_estimates"
  ON public.book_level_estimates
  USING (gutenberg_book_id > 0);

REVOKE INSERT, UPDATE, DELETE ON public.book_level_estimates FROM authenticated;
GRANT SELECT ON public.book_level_estimates TO authenticated;
GRANT ALL ON public.book_level_estimates TO service_role;