-- Candidato para homologação isolada. Valide o proprietário da fila antes
-- de converter em migration. Este arquivo não é aplicado pela instalação.
BEGIN;
CREATE SCHEMA IF NOT EXISTS inference_luna;
REVOKE ALL ON SCHEMA inference_luna FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA inference_luna TO service_role;

CREATE TABLE inference_luna.attempts (
  attempt_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  camera_id uuid NOT NULL,
  event_id uuid NOT NULL,
  analysis_job_id uuid NOT NULL REFERENCES public.analysis_jobs(id) ON DELETE CASCADE,
  revision integer NOT NULL CHECK (revision > 0),
  idempotency_key text NOT NULL CHECK (idempotency_key ~ '^[a-f0-9]{64}$'),
  reason text NOT NULL CHECK (reason IN ('category_unqualified','unavailable','overload','capacity_insufficient','timeout','invalid_response')),
  classification text NOT NULL CHECK (
    (reason IN ('category_unqualified','invalid_response') AND classification='semantic')
    OR (reason IN ('overload','capacity_insufficient','timeout') AND classification='capacity')
    OR (reason='unavailable' AND classification='unavailability')
  ),
  installation_id text NOT NULL CHECK (installation_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  host_id text NOT NULL CHECK (host_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  vm_id text CHECK (vm_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  state text NOT NULL DEFAULT 'reserved' CHECK (state IN ('reserved','completed','inconclusive','ambiguous','aborted')),
  created_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  response_id text CHECK (response_id ~ '^[A-Za-z0-9_.-]{1,128}$'),
  usage jsonb,
  estimated_pricing jsonb,
  latency_ms integer CHECK (latency_ms >= 0),
  result jsonb,
  UNIQUE (organization_id,camera_id,event_id),
  UNIQUE (idempotency_key)
);
ALTER TABLE inference_luna.attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE inference_luna.attempts FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE inference_luna.attempts TO service_role;

CREATE OR REPLACE FUNCTION public.inference_luna_reserve(
  p_organization uuid,p_camera uuid,p_event uuid,p_job uuid,p_revision integer,p_idempotency_key text,
  p_reason text,p_classification text,p_installation text,p_host text,p_vm text
) RETURNS uuid LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE v_attempt uuid;
BEGIN
  PERFORM 1 FROM public.analysis_jobs j
   WHERE j.id=p_job AND j.organization_id=p_organization AND j.camera_id=p_camera
     AND j.agent_event_id=p_event AND j.ingestion_id IS NOT NULL
   FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'inference_luna_job_scope'; END IF;
  IF EXISTS (
    SELECT 1 FROM public.usage_events u
    WHERE u.organization_id=p_organization AND u.analysis_job_id=p_job
      AND u.provider IN ('openai','deepinfra')
  ) THEN RETURN NULL; END IF;

  -- One active provider reservation per installation. Capacity is deferred
  -- until the existing receipt settles. This is not a daily call quota.
  PERFORM pg_advisory_xact_lock(hashtextextended(p_installation,1439));
  IF EXISTS (SELECT 1 FROM inference_luna.attempts a
      WHERE a.installation_id=p_installation AND a.state='reserved') THEN RETURN NULL; END IF;

  INSERT INTO inference_luna.attempts (
    organization_id,camera_id,event_id,analysis_job_id,revision,idempotency_key,
    reason,classification,installation_id,host_id,vm_id
  ) VALUES (p_organization,p_camera,p_event,p_job,p_revision,p_idempotency_key,
    p_reason,p_classification,p_installation,p_host,p_vm)
  ON CONFLICT DO NOTHING RETURNING attempt_id INTO v_attempt;
  RETURN v_attempt;
END;
$$;

CREATE OR REPLACE FUNCTION public.inference_luna_finish(
  p_attempt uuid,p_state text,p_response text,p_usage jsonb,p_pricing jsonb,p_latency_ms integer,p_result jsonb
) RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
  IF p_state NOT IN ('completed','inconclusive','ambiguous','aborted')
     OR (p_state='completed' AND (p_response IS NULL OR jsonb_typeof(p_result) IS DISTINCT FROM 'object'))
     OR (p_state='inconclusive' AND p_response IS NULL)
     OR (p_state<>'completed' AND p_result IS NOT NULL)
     OR (p_state IN ('ambiguous','aborted') AND (p_response IS NOT NULL OR p_usage IS NOT NULL OR p_pricing IS NOT NULL))
     OR coalesce(pg_column_size(p_result),0)>262144
     OR coalesce(pg_column_size(p_usage),0)>4096 OR coalesce(pg_column_size(p_pricing),0)>4096
  THEN RAISE EXCEPTION 'inference_luna_invalid_receipt'; END IF;

  UPDATE inference_luna.attempts SET state=p_state,response_id=p_response,usage=p_usage,
    estimated_pricing=p_pricing,latency_ms=p_latency_ms,result=p_result,resolved_at=now()
  WHERE attempt_id=p_attempt AND state='reserved';
  RETURN FOUND OR EXISTS (
    SELECT 1 FROM inference_luna.attempts a WHERE a.attempt_id=p_attempt AND a.state=p_state
      AND a.response_id IS NOT DISTINCT FROM p_response AND a.usage IS NOT DISTINCT FROM p_usage
      AND a.estimated_pricing IS NOT DISTINCT FROM p_pricing AND a.latency_ms IS NOT DISTINCT FROM p_latency_ms
      AND a.result IS NOT DISTINCT FROM p_result
  );
END;
$$;
REVOKE ALL ON FUNCTION public.inference_luna_reserve(uuid,uuid,uuid,uuid,integer,text,text,text,text,text,text)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.inference_luna_finish(uuid,text,text,jsonb,jsonb,integer,jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.inference_luna_reserve(uuid,uuid,uuid,uuid,integer,text,text,text,text,text,text),
  public.inference_luna_finish(uuid,text,text,jsonb,jsonb,integer,jsonb) TO service_role;
COMMIT;
