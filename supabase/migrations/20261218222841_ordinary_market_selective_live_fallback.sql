-- Explicit market camera activation only. Preserve unrelated ordinary and fiscal flows.
CREATE OR REPLACE FUNCTION private.ordinary_market_opt_in(p_org uuid, p_camera uuid, p_context jsonb)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path TO ''
AS $$
  SELECT COALESCE(
    p_context#>>'{cameraProfile,cameraId}' = p_camera::text
    AND (
      (p_org='551ce365-83ed-40b4-9b28-574e0adb228f'::uuid AND p_camera='95e7288a-575b-4921-872e-8300837b93bf'::uuid)
      OR (
        p_context#>'{cameraProfile,monitoringGoals}' @> '["Prevenção de perdas — trajetória de clientes"]'::jsonb
        AND jsonb_path_exists(p_context#>'{cameraProfile,zones}', '$[*] ? (@.type == "entry" || @.type == "exit")')
        AND jsonb_path_exists(p_context#>'{cameraProfile,zones}', '$[*] ? (@.type == "general" && (@.personRoleHint == "customer" || @.personRoleHint == "shared"))')
      )
    ), false);
$$;

-- Only server-qualified prevention evidence may replace conventional publication.
-- A normal or uncertain local observation is not a loss-prevention alert.
CREATE OR REPLACE FUNCTION private.ordinary_market_publishable(p_org uuid, p_camera uuid, p_result jsonb, p_event jsonb, p_checkpoint jsonb)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path TO ''
AS $$
  SELECT COALESCE(
    p_checkpoint IS NOT NULL AND p_event IS NOT NULL
    AND p_result#>'{metrics,coverage,gaps}' = '[]'::jsonb
    AND p_event->'tags' ? 'market_local_evidence'
    AND (
      (p_result->>'resolution'='qwen' AND p_result#>>'{metrics,qwen}'='completed'
        AND p_result#>>'{metrics,qwenCalls}'='1' AND p_event->'tags' ? 'market_concealment_review')
      OR (
        -- Ideal Life's glass/exterior is not a verified doorway in this profile.
        NOT (p_org='551ce365-83ed-40b4-9b28-574e0adb228f'::uuid AND p_camera='95e7288a-575b-4921-872e-8300837b93bf'::uuid)
        AND p_result->>'resolution' IN ('local','qwen')
        AND p_event->'tags' ?| ARRAY['market_access_entry_observed','market_access_exit_observed','market_access_roundtrip_observed']
      )
    ), false);
$$;

REVOKE ALL ON FUNCTION private.ordinary_market_opt_in(uuid,uuid,jsonb),
  private.ordinary_market_publishable(uuid,uuid,jsonb,jsonb,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION private.ordinary_market_opt_in(uuid,uuid,jsonb),
  private.ordinary_market_publishable(uuid,uuid,jsonb,jsonb,jsonb) TO service_role;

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
  ELSIF job.ordinary_mode='live' AND job.status='ordinary_pending'
    AND job.prepared_analysis IS NULL AND job.ai_completed_at IS NULL
    AND job.analysis_context->>'ordinaryMode'='live'
    AND private.ordinary_market_opt_in(job.organization_id,job.camera_id,job.analysis_context)
    AND NOT private.ordinary_market_publishable(job.organization_id,job.camera_id,p_result,p_event,p_checkpoint) THEN
    -- Preserve the local receipt, then reuse the existing durable conventional route.
    UPDATE public.event_ingestions SET ordinary_result=p_result,ordinary_mode='shadow',
      analysis_context=jsonb_set(jsonb_set(job.analysis_context,'{ordinaryMode}','"shadow"'::jsonb),'{ordinaryFallbackReason}','"market_selective"'::jsonb),
      status='queued',last_error=NULL,updated_at=captured_at WHERE id=job.id;
    RETURN jsonb_build_object('accepted',true,'duplicate',false,'finalize',true);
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
    SELECT id, (((e.organization_id='551ce365-83ed-40b4-9b28-574e0adb228f'::uuid AND e.camera_id IN ('0d161b00-3643-4908-a40b-e22f90f16c2e'::uuid,'04c0ecfd-b4e1-4a48-9cbb-fce7e5ac9734'::uuid)) OR private.ordinary_market_opt_in(e.organization_id,e.camera_id,e.analysis_context)) AND e.ordinary_mode='live' AND e.status='ordinary_pending'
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


-- Fail closed if explicit profile/qualification guards are not as intended.
DO $verify$
DECLARE
  o uuid := '551ce365-83ed-40b4-9b28-574e0adb228f';
  c uuid := '95e7288a-575b-4921-872e-8300837b93bf';
  other_c uuid := '11111111-1111-4111-8111-111111111111';
  legacy jsonb := jsonb_build_object('cameraProfile',jsonb_build_object('cameraId',c));
  explicit_profile jsonb := jsonb_build_object('cameraProfile',jsonb_build_object(
    'cameraId',other_c,'monitoringGoals',jsonb_build_array('Prevenção de perdas — trajetória de clientes'),
    'zones','[{"type":"entry"},{"type":"general","personRoleHint":"customer"}]'::jsonb));
  qwen_result jsonb := '{"resolution":"qwen","metrics":{"qwen":"completed","qwenCalls":1,"coverage":{"gaps":[]}}}'::jsonb;
  verified_tags jsonb := '{"tags":["market_local_evidence","market_concealment_review"]}'::jsonb;
BEGIN
  IF NOT private.ordinary_market_opt_in(o,c,legacy)
    OR private.ordinary_market_opt_in(o,other_c,legacy)
    OR NOT private.ordinary_market_opt_in(o,other_c,explicit_profile)
    OR private.ordinary_market_opt_in(o,other_c,'{}'::jsonb)
    OR NOT private.ordinary_market_publishable(o,c,qwen_result,verified_tags,'{}'::jsonb)
    OR private.ordinary_market_publishable(o,c,qwen_result,'{"tags":["market_local_evidence"]}'::jsonb,'{}'::jsonb)
    OR private.ordinary_market_publishable(o,c,qwen_result,'{"tags":["market_local_evidence","market_access_entry_observed"]}'::jsonb,'{}'::jsonb)
    OR private.ordinary_market_publishable(o,c,qwen_result,NULL,NULL)
    OR private.ordinary_market_publishable(o,c,jsonb_set(qwen_result,'{metrics,coverage,gaps}','["capture_gap"]'::jsonb),verified_tags,'{}'::jsonb)
  THEN RAISE EXCEPTION 'ordinary_market_selective_self_check_failed'; END IF;
END
$verify$;
