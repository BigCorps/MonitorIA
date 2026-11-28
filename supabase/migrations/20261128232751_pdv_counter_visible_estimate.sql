BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='30s';
-- Independent, indicative count; never used for automatic inconsistency alerts.
ALTER TABLE public.pdv_sale_clips ADD COLUMN IF NOT EXISTS analysis_counter_visible_items integer
 CHECK (analysis_counter_visible_items BETWEEN 1 AND 100);

COMMIT;