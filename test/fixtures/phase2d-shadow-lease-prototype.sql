-- Disposable PostgreSQL laboratory ONLY. Not a Supabase migration.
-- No customer data, real capabilities, Storage operations, or canonical write paths.
CREATE TABLE public.phase2d_lab_sources(
  id uuid PRIMARY KEY,
  scope jsonb NOT NULL CHECK (jsonb_typeof(scope) = 'object'),
  content_sha256 text NOT NULL CHECK (content_sha256 ~ '^[a-f0-9]{64}$'),
  byte_size integer NOT NULL CHECK (byte_size BETWEEN 10000 AND 104857600),
  gallery jsonb NOT NULL CHECK (jsonb_typeof(gallery) = 'object'),
  ready boolean NOT NULL,
  analyzed boolean NOT NULL,
  expires_at timestamptz NOT NULL
);
-- This is a deliberately abstract entitlement fixture; it does not emulate
-- production authorizeLocalPdvClip or all of its grant/binding/revision inputs.
CREATE TABLE public.phase2d_lab_authority(
  source_id uuid PRIMARY KEY REFERENCES public.phase2d_lab_sources(id),
  scope jsonb NOT NULL,
  allowed boolean NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE TABLE public.phase2d_lab_job(
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  id uuid NOT NULL UNIQUE,
  source_id uuid NOT NULL REFERENCES public.phase2d_lab_sources(id),
  scope jsonb NOT NULL,
  worker_fingerprint text NOT NULL CHECK (worker_fingerprint ~ '^[a-f0-9]{64}$'),
  expected_sha256 text NOT NULL CHECK (expected_sha256 ~ '^[a-f0-9]{64}$'),
  expected_bytes integer NOT NULL CHECK (expected_bytes BETWEEN 10000 AND 104857600),
  expected_gallery jsonb NOT NULL CHECK (jsonb_typeof(expected_gallery)='object' AND octet_length(expected_gallery::text)<=2048),
  expected_source_expiry timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','granted','delivered','verified','revoked')),
  claim_request_id uuid UNIQUE,
  lease_id uuid UNIQUE,
  lease_until timestamptz,
  delivered_at timestamptz,
  url_until timestamptz,
  result_request_id uuid UNIQUE,
  verified_at timestamptz,
  revoked_at timestamptz
);
ALTER TABLE public.phase2d_lab_sources ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.phase2d_lab_authority ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.phase2d_lab_job ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.phase2d_lab_sources,public.phase2d_lab_authority,public.phase2d_lab_job FROM PUBLIC,anon,authenticated;
-- PostgreSQL row locks require UPDATE privilege on at least one column.
-- Only the disposable primary-key columns are granted; no media fields.
GRANT SELECT, UPDATE(id) ON public.phase2d_lab_sources TO service_role;
GRANT SELECT, UPDATE(source_id) ON public.phase2d_lab_authority TO service_role;
GRANT SELECT, UPDATE ON public.phase2d_lab_job TO service_role;
CREATE FUNCTION public.phase2d_lab_transition(
 p_action text,p_id uuid,p_source uuid,p_scope jsonb,p_worker text,
 p_request uuid,p_lease uuid,p_manifest jsonb
) RETURNS TABLE(result_state text,granted_lease uuid,granted_until timestamptz)
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE
 j public.phase2d_lab_job%ROWTYPE;
 c public.phase2d_lab_sources%ROWTYPE;
 a public.phase2d_lab_authority%ROWTYPE;
 v_now timestamptz;
 v_deadline timestamptz;
 v_url_until timestamptz;
BEGIN
 -- All callers lock in this order; a busy row fails closed without waiting.
 SELECT * INTO j FROM public.phase2d_lab_job
 WHERE singleton AND id=p_id AND source_id=p_source AND scope=p_scope
 AND worker_fingerprint=p_worker FOR UPDATE NOWAIT;
 IF NOT FOUND THEN RETURN; END IF;
 IF p_action='revoke' THEN
   IF j.state NOT IN ('pending','granted','delivered') THEN RETURN; END IF;
   UPDATE public.phase2d_lab_job SET state='revoked',revoked_at=clock_timestamp() WHERE id=j.id;
   RETURN QUERY SELECT 'revoked'::text,NULL::uuid,NULL::timestamptz;
   RETURN;
 END IF;
 IF p_action NOT IN ('claim','seal','complete') OR p_action IS NULL OR p_request IS NULL OR p_lease IS NULL THEN RETURN; END IF;
 SELECT * INTO c FROM public.phase2d_lab_sources WHERE id=j.source_id FOR SHARE NOWAIT;
 IF NOT FOUND THEN RETURN; END IF;
 SELECT * INTO a FROM public.phase2d_lab_authority WHERE source_id=j.source_id FOR SHARE NOWAIT;
 IF NOT FOUND THEN RETURN; END IF;
 -- Revalidation happens after acquiring all locks. Rights and source are not
 -- trusted from an earlier snapshot. No lock is held during networking.
 v_now:=clock_timestamp();
 v_deadline:=least(j.expires_at,c.expires_at,a.expires_at);
 IF v_deadline<=v_now OR a.allowed IS NOT TRUE OR c.ready IS NOT TRUE OR c.analyzed IS NOT TRUE
    OR a.scope IS DISTINCT FROM j.scope OR c.scope IS DISTINCT FROM j.scope
    OR c.content_sha256 IS DISTINCT FROM j.expected_sha256
    OR c.byte_size IS DISTINCT FROM j.expected_bytes OR c.gallery IS DISTINCT FROM j.expected_gallery
    OR c.expires_at IS DISTINCT FROM j.expected_source_expiry
 THEN RETURN; END IF;
 IF p_action='claim' THEN
   IF j.state<>'pending' OR p_manifest IS NOT NULL OR v_deadline<=v_now+interval '1 minute' THEN RETURN; END IF;
   v_deadline:=least(v_deadline,v_now+interval '3 minutes');
   UPDATE public.phase2d_lab_job SET state='granted',claim_request_id=p_request,lease_id=p_lease,lease_until=v_deadline WHERE id=j.id;
   RETURN QUERY SELECT 'granted'::text,p_lease,v_deadline;
 ELSIF p_action='seal' THEN
   IF j.state<>'granted' OR j.lease_id IS DISTINCT FROM p_lease
      OR j.claim_request_id IS DISTINCT FROM p_request
      OR j.lease_until IS NULL OR j.lease_until<=v_now
      OR jsonb_typeof(p_manifest) IS DISTINCT FROM 'object'
      OR NOT (p_manifest ? 'urlUntil') OR (p_manifest - 'urlUntil')<>'{}'::jsonb
   THEN RETURN; END IF;
   v_url_until:=(p_manifest->>'urlUntil')::timestamptz;
   IF v_url_until IS NULL OR v_url_until<=v_now
      OR v_url_until>least(v_deadline,j.lease_until,v_now+interval '60 seconds')
   THEN RETURN; END IF;
   UPDATE public.phase2d_lab_job SET state='delivered',delivered_at=v_now,url_until=v_url_until WHERE id=j.id;
   RETURN QUERY SELECT 'delivered'::text,j.lease_id,j.lease_until;
 ELSE
   IF j.state<>'delivered' OR j.lease_id IS DISTINCT FROM p_lease OR j.lease_until IS NULL
      OR j.lease_until<=v_now OR p_request=j.claim_request_id
      OR p_manifest IS DISTINCT FROM j.expected_gallery THEN RETURN; END IF;
   UPDATE public.phase2d_lab_job SET state='verified',result_request_id=p_request,verified_at=v_now WHERE id=j.id;
   RETURN QUERY SELECT 'verified'::text,j.lease_id,j.lease_until;
 END IF;
EXCEPTION WHEN lock_not_available OR invalid_datetime_format OR datetime_field_overflow THEN
 -- The subtransaction rolls back and releases all locks acquired in this call.
 RETURN;
END;
$$;
REVOKE ALL ON FUNCTION public.phase2d_lab_transition(text,uuid,uuid,jsonb,text,uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.phase2d_lab_transition(text,uuid,uuid,jsonb,text,uuid,uuid,jsonb) TO service_role;
