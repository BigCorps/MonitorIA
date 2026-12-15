-- Dreams Foods: only the two live ordinary cameras already authorized for recovery.
-- No fiscal tables, local successful results, leases or completed checkpoints are changed.
CREATE OR REPLACE FUNCTION public.save_ordinary_event(p_org uuid, p_agent uuid, p_camera uuid, p_ingestion uuid, p_lease uuid, p_result jsonb, p_event jsonb, p_checkpoint jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE job public.event_ingestions%ROWTYPE; captured_at timestamptz := statement_timestamp();
BEGIN
  IF NOT private.ordinary_event_scope(p_org,p_agent,p_camera) THEN RETURN NULL; END IF;
  SELECT * INTO job FROM public.event_ingestions
  WHERE id=p_ingestion AND organization_id=p_org AND source_agent_id=p_agent AND camera_id=p_camera
    AND ordinary_lease=p_lease AND ordinary_mode IS NOT NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF job.ordinary_result IS NOT NULL THEN
    IF job.ordinary_result <> p_result THEN RETURN NULL; END IF;
    RETURN jsonb_build_object('accepted',true,'duplicate',true,
      'finalize',job.ordinary_mode='live' AND job.prepared_analysis IS NOT NULL);
  END IF;
  IF job.ordinary_lease_until <= captured_at OR
     (job.ordinary_mode='live' AND job.status<>'ordinary_pending') THEN RETURN NULL; END IF;

  IF job.ordinary_mode='shadow' THEN
    UPDATE public.event_ingestions SET ordinary_result=p_result WHERE id=job.id;
  ELSIF p_event IS NOT NULL AND p_checkpoint IS NOT NULL THEN
    UPDATE public.event_ingestions SET ordinary_result=p_result,
      prepared_analysis=p_event,prepared_analysis_meta=p_checkpoint,ai_completed_at=captured_at,
      status='queued',updated_at=captured_at WHERE id=job.id;
  ELSIF job.organization_id='551ce365-83ed-40b4-9b28-574e0adb228f'::uuid AND job.camera_id IN ('0d161b00-3643-4908-a40b-e22f90f16c2e'::uuid,'04c0ecfd-b4e1-4a48-9cbb-fce7e5ac9734'::uuid)
    AND job.ordinary_mode='live' AND job.status='ordinary_pending'
    AND p_result->>'resolution'='inconclusive' AND p_event IS NULL AND p_checkpoint IS NULL
    AND job.prepared_analysis IS NULL AND job.ai_completed_at IS NULL
    AND job.analysis_context->>'ordinaryMode'='live' THEN
    -- Reuse the durable external analysis route, preserving the local diagnostic.
    -- The non-null result prevents a second local claim; legacy lease fences IA calls.
    UPDATE public.event_ingestions SET ordinary_result=p_result, ordinary_mode='shadow',
      analysis_context=jsonb_set(jsonb_set(job.analysis_context,'{ordinaryMode}','"shadow"'::jsonb),'{ordinaryFallbackReason}','"inconclusive"'::jsonb),
      status='queued',last_error=NULL,updated_at=captured_at WHERE id=job.id;
    RETURN jsonb_build_object('accepted',true,'duplicate',false,'finalize',true);
  ELSE
    UPDATE public.event_ingestions SET ordinary_result=p_result,status='failed_terminal',
      last_error='ordinary_evidence_inconclusive',updated_at=captured_at WHERE id=job.id;
    UPDATE public.analysis_jobs SET status='failed',last_error='ordinary_evidence_inconclusive',
      updated_at=captured_at WHERE id=job.analysis_job_id AND status='queued';
  END IF;
  RETURN jsonb_build_object('accepted',true,'duplicate',false,
    'finalize',job.ordinary_mode='live' AND p_event IS NOT NULL AND p_checkpoint IS NOT NULL);
END;
$function$;

CREATE OR REPLACE FUNCTION public.expire_ordinary_events()
 RETURNS integer
 LANGUAGE sql
 SET search_path TO ''
AS $function$
  WITH expired AS (
    SELECT id, (e.organization_id='551ce365-83ed-40b4-9b28-574e0adb228f'::uuid AND e.camera_id IN ('0d161b00-3643-4908-a40b-e22f90f16c2e'::uuid,'04c0ecfd-b4e1-4a48-9cbb-fce7e5ac9734'::uuid) AND e.ordinary_mode='live' AND e.status='ordinary_pending'
      AND e.prepared_analysis IS NULL AND e.ai_completed_at IS NULL AND e.analysis_context->>'ordinaryMode'='live'
      AND private.ordinary_event_scope(e.organization_id,e.source_agent_id,e.camera_id)) AS fallback
    FROM public.event_ingestions e
    WHERE ordinary_mode IS NOT NULL AND ordinary_result IS NULL
      AND evidence_ready_at <= statement_timestamp() - interval '10 minutes'
    ORDER BY evidence_ready_at,id LIMIT 100 FOR UPDATE SKIP LOCKED
  ), closed AS (
    UPDATE public.event_ingestions e
    SET ordinary_result='{"status":"inconclusive","reason":"deadline"}'::jsonb,
      ordinary_mode=CASE WHEN x.fallback THEN 'shadow' ELSE e.ordinary_mode END,
      analysis_context=CASE WHEN x.fallback THEN jsonb_set(jsonb_set(e.analysis_context,'{ordinaryMode}','"shadow"'::jsonb),'{ordinaryFallbackReason}','"deadline"'::jsonb) ELSE e.analysis_context END,
      status=CASE WHEN x.fallback THEN 'queued' WHEN e.status='ordinary_pending' THEN 'failed_terminal' ELSE e.status END,
      last_error=CASE WHEN x.fallback THEN NULL WHEN e.status='ordinary_pending' THEN 'ordinary_deadline' ELSE e.last_error END,
      updated_at=CASE WHEN e.status='ordinary_pending' THEN statement_timestamp() ELSE e.updated_at END
    FROM expired x WHERE e.id=x.id RETURNING e.analysis_job_id,e.ordinary_mode
  ), jobs AS (
    UPDATE public.analysis_jobs a
    SET status='failed',last_error='ordinary_deadline',updated_at=statement_timestamp()
    FROM closed c WHERE a.id=c.analysis_job_id AND c.ordinary_mode='live' AND a.status='queued'
  )
  SELECT count(*)::integer FROM closed;
$function$;

REVOKE ALL ON FUNCTION public.save_ordinary_event(uuid,uuid,uuid,uuid,uuid,jsonb,jsonb,jsonb),public.expire_ordinary_events() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.save_ordinary_event(uuid,uuid,uuid,uuid,uuid,jsonb,jsonb,jsonb),public.expire_ordinary_events() TO service_role;
