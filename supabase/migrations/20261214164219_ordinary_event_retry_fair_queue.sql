-- Requeue deferred evidence behind already eligible new receipts, without stealing active leases.
CREATE OR REPLACE FUNCTION public.claim_ordinary_event(p_org uuid, p_agent uuid, p_camera uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE job public.event_ingestions%ROWTYPE; captured_at timestamptz := statement_timestamp();
BEGIN
  IF NOT private.ordinary_event_scope(p_org,p_agent,p_camera) THEN RETURN NULL; END IF;
  SELECT * INTO job FROM public.event_ingestions
  WHERE organization_id=p_org AND source_agent_id=p_agent AND camera_id=p_camera
    AND ordinary_mode IS NOT NULL AND ordinary_result IS NULL
    AND (ordinary_mode='shadow' OR status='ordinary_pending')
    AND (ordinary_not_before IS NULL OR ordinary_not_before <= captured_at)
    AND evidence_ready_at > captured_at - interval '10 minutes'
  ORDER BY (ordinary_lease_until > captured_at) DESC NULLS LAST,
    coalesce(ordinary_not_before, evidence_ready_at), evidence_ready_at, id
  LIMIT 1 FOR UPDATE;
  IF NOT FOUND THEN RETURN '{}'::jsonb; END IF;
  IF job.ordinary_lease_until IS NULL OR job.ordinary_lease_until <= captured_at THEN
    UPDATE public.event_ingestions SET ordinary_lease = gen_random_uuid(),
      ordinary_lease_until = least(captured_at + interval '95 seconds', evidence_ready_at + interval '10 minutes')
    WHERE id=job.id RETURNING * INTO job;
  END IF;
  RETURN jsonb_build_object('ingestionId', job.id, 'lease', job.ordinary_lease, 'mode', job.ordinary_mode,
    'eventId', job.agent_event_id, 'sessionId', job.capture_session_id,
    'startedAt', job.started_at, 'endedAt', job.ended_at, 'admittedAt', job.evidence_ready_at,
    'deadlineAt', job.evidence_ready_at + interval '10 minutes', 'profileId', job.analysis_context->'profileId',
    'profileVersion', job.analysis_context->'profileVersion',
    'profileRevision', job.analysis_context->'ordinaryProfileRevision');
END;
$function$;
