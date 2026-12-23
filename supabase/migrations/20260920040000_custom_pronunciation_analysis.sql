-- LEGACY MIRROR — not the applied pipeline (see docs/MIGRATIONS.md).
-- Authoritative source: drizzle/migrations/0008_custom_pronunciation_analysis.sql
--
-- Mission 08: add structured AI pronunciation analysis cache.
-- Additive and idempotent: existing rows keep all columns and analysis stays
-- NULL until they are read or re-analysed by the application.
ALTER TABLE public.custom_pronunciation_items
  ADD COLUMN IF NOT EXISTS analysis jsonb;

COMMENT ON COLUMN public.custom_pronunciation_items.analysis IS
  'Structured AI-generated pronunciation analysis payload (pedagogical suggestion, not a verified reference). NULL for legacy rows.';
