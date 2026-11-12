BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='45s';
-- Customer-visible floor survives PDV's rolling 10-day resync.
CREATE TABLE IF NOT EXISTS public.pdv_customer_visibility_floors(
  organization_id uuid PRIMARY KEY REFERENCES public.organizations(id) ON DELETE CASCADE,
  visible_from timestamptz NOT NULL,
  reason text NOT NULL CHECK(length(reason) BETWEEN 5 AND 200),
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.pdv_customer_visibility_floors ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pdv_customer_visibility_floors FROM public,anon,authenticated;
GRANT SELECT ON public.pdv_customer_visibility_floors TO service_role;
INSERT INTO public.pdv_customer_visibility_floors(organization_id,visible_from,reason)
VALUES('551ce365-83ed-40b4-9b28-574e0adb228f',
  '2026-11-12T15:00:00+00'::timestamptz,
  'Dreams Food: first verified receipt-linked video capture, 12/11/2026 noon BRT')
ON CONFLICT(organization_id) DO UPDATE
  SET visible_from=greatest(public.pdv_customer_visibility_floors.visible_from,EXCLUDED.visible_from),
      reason=EXCLUDED.reason;
-- Anonymous visual heuristics only, never certify SKU/quantity or touch fiscal amounts.
ALTER TABLE public.pdv_sale_clips
 ADD COLUMN IF NOT EXISTS analysis_probable_items integer
  CHECK(analysis_probable_items BETWEEN 0 AND 100),
 ADD COLUMN IF NOT EXISTS analysis_uncertain_tracks integer
  CHECK(analysis_uncertain_tracks BETWEEN 0 AND 100),
 ADD COLUMN IF NOT EXISTS analysis_count_limited boolean;
COMMIT;
