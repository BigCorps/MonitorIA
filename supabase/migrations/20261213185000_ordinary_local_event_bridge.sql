-- The local bridge owns the existing ingestion and completes it through the
-- same durable checkpoint and canonical finalizer as other Agent events.
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';
ALTER TABLE public.event_ingestions
  ADD COLUMN ordinary_mode text CHECK (ordinary_mode IN ('shadow', 'live')),
  ADD COLUMN ordinary_lease uuid,
  ADD COLUMN ordinary_lease_until timestamptz,
  ADD COLUMN ordinary_not_before timestamptz,
  ADD COLUMN ordinary_canary_id uuid,
  ADD COLUMN ordinary_result jsonb;

ALTER TABLE public.event_ingestions DROP CONSTRAINT event_ingestions_status_check;
ALTER TABLE public.event_ingestions ADD CONSTRAINT event_ingestions_status_check CHECK (
  status IN ('receiving','queued','processing','completed','retry','failed_terminal','ordinary_pending')
);

CREATE INDEX ordinary_event_ingestions_pending_idx ON public.event_ingestions
  (organization_id, source_agent_id, camera_id, evidence_ready_at, id)
  WHERE ordinary_mode IS NOT NULL AND ordinary_result IS NULL;
CREATE UNIQUE INDEX ordinary_event_ingestions_one_canary_idx ON public.event_ingestions(camera_id, ordinary_canary_id)
  WHERE ordinary_canary_id IS NOT NULL;

-- Keep the current production claimant body and fence the new ownership state.
DO $$
DECLARE
  definition text := pg_get_functiondef('public.claim_monitoria_event_ingestion(uuid,integer)'::regprocedure);
  clause text := 'and e.status <> ''failed_terminal''';
BEGIN
  IF strpos(definition, clause) = 0 OR strpos(definition, 'ordinary_pending') > 0 THEN
    RAISE EXCEPTION 'ordinary_local_claim_definition_changed';
  END IF;
  EXECUTE replace(definition, clause, clause || ' and e.status <> ''ordinary_pending''');
END;
$$;

CREATE FUNCTION private.ordinary_event_scope(p_org uuid, p_agent uuid, p_camera uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.agents a
    JOIN public.agent_cameras ac ON ac.agent_id = a.id AND ac.enabled
    JOIN public.cameras c ON c.id = ac.camera_id AND c.site_id = a.site_id
      AND c.organization_id = a.organization_id
    JOIN public.camera_entitlements e ON e.camera_id = c.id AND e.organization_id = c.organization_id
    WHERE a.id = p_agent AND a.organization_id = p_org AND c.id = p_camera
      AND a.platform = 'linux' AND a.status <> 'disabled'
      AND c.status IN ('online', 'offline') AND e.monitoring_allowed
  );
$$;

CREATE FUNCTION public.ready_ordinary_event(p_ingestion uuid, p_mode text, p_canary uuid DEFAULT NULL)
RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE job public.event_ingestions%ROWTYPE; chosen text; captured_at timestamptz := statement_timestamp();
BEGIN
  SELECT * INTO job FROM public.event_ingestions WHERE id=p_ingestion FOR UPDATE;
  IF NOT FOUND OR p_mode IS NULL OR p_mode NOT IN ('shadow','live')
      OR NOT private.ordinary_event_scope(job.organization_id, job.source_agent_id, job.camera_id)
      OR job.analysis_context->>'ordinaryProfileRevision' IS NULL THEN RETURN NULL; END IF;
  IF job.evidence_ready_at IS NOT NULL THEN RETURN job.ordinary_mode; END IF;
  IF job.status <> 'receiving' OR job.expected_frame_count <>
      (SELECT count(*) FROM public.event_ingestion_frames WHERE ingestion_id=job.id) THEN RETURN NULL; END IF;
  chosen := p_mode;
  IF p_canary IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(job.camera_id::text || ':' || p_canary::text, 8850));
    chosen := CASE WHEN EXISTS (SELECT 1 FROM public.event_ingestions
      WHERE camera_id=job.camera_id AND ordinary_canary_id=p_canary) THEN 'shadow' ELSE 'live' END;
  END IF;
  UPDATE public.event_ingestions SET ordinary_mode=chosen,
    ordinary_canary_id=CASE WHEN chosen='live' THEN p_canary ELSE NULL END,
    analysis_context=jsonb_set(job.analysis_context,'{ordinaryMode}',to_jsonb(chosen)),
    status=CASE WHEN chosen='live' THEN 'ordinary_pending' ELSE 'queued' END,
    evidence_ready_at=captured_at,updated_at=captured_at WHERE id=job.id;
  RETURN chosen;
END;
$$;

CREATE FUNCTION public.claim_ordinary_event(p_org uuid, p_agent uuid, p_camera uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE job public.event_ingestions%ROWTYPE; captured_at timestamptz := statement_timestamp();
BEGIN
  IF NOT private.ordinary_event_scope(p_org,p_agent,p_camera) THEN RETURN NULL; END IF;
  SELECT * INTO job FROM public.event_ingestions
  WHERE organization_id=p_org AND source_agent_id=p_agent AND camera_id=p_camera
    AND ordinary_mode IS NOT NULL AND ordinary_result IS NULL
    AND (ordinary_mode='shadow' OR status='ordinary_pending')
    AND (ordinary_not_before IS NULL OR ordinary_not_before <= captured_at)
    AND evidence_ready_at > captured_at - interval '10 minutes'
  ORDER BY (ordinary_lease_until > captured_at) DESC NULLS LAST, evidence_ready_at, id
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
$$;

CREATE FUNCTION public.defer_ordinary_event(
  p_org uuid, p_agent uuid, p_camera uuid, p_ingestion uuid, p_lease uuid
)
RETURNS boolean LANGUAGE sql SECURITY INVOKER SET search_path = '' AS $$
  WITH released AS (
    UPDATE public.event_ingestions SET ordinary_lease=NULL,ordinary_lease_until=NULL,
      ordinary_not_before=statement_timestamp()+interval '12 seconds'
    WHERE id=p_ingestion AND organization_id=p_org AND source_agent_id=p_agent AND camera_id=p_camera
      AND ordinary_mode IS NOT NULL AND ordinary_result IS NULL AND ordinary_lease=p_lease
      AND ordinary_lease_until>statement_timestamp()
      AND private.ordinary_event_scope(p_org,p_agent,p_camera)
    RETURNING id
  ) SELECT EXISTS (SELECT 1 FROM released);
$$;

CREATE FUNCTION public.save_ordinary_event(
  p_org uuid, p_agent uuid, p_camera uuid, p_ingestion uuid, p_lease uuid,
  p_result jsonb, p_event jsonb, p_checkpoint jsonb
)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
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
  ELSE
    UPDATE public.event_ingestions SET ordinary_result=p_result,status='failed_terminal',
      last_error='ordinary_evidence_inconclusive',updated_at=captured_at WHERE id=job.id;
    UPDATE public.analysis_jobs SET status='failed',last_error='ordinary_evidence_inconclusive',
      updated_at=captured_at WHERE id=job.analysis_job_id AND status='queued';
  END IF;
  RETURN jsonb_build_object('accepted',true,'duplicate',false,
    'finalize',job.ordinary_mode='live' AND p_event IS NOT NULL AND p_checkpoint IS NOT NULL);
END;
$$;

CREATE FUNCTION public.expire_ordinary_events()
RETURNS integer LANGUAGE sql SECURITY INVOKER SET search_path = '' AS $$
  WITH expired AS (
    SELECT id FROM public.event_ingestions
    WHERE ordinary_mode IS NOT NULL AND ordinary_result IS NULL
      AND evidence_ready_at <= statement_timestamp() - interval '10 minutes'
    ORDER BY evidence_ready_at,id LIMIT 100 FOR UPDATE SKIP LOCKED
  ), closed AS (
    UPDATE public.event_ingestions e
    SET ordinary_result='{"status":"inconclusive","reason":"deadline"}'::jsonb,
      status=CASE WHEN e.status='ordinary_pending' THEN 'failed_terminal' ELSE e.status END,
      last_error=CASE WHEN e.status='ordinary_pending' THEN 'ordinary_deadline' ELSE e.last_error END,
      updated_at=CASE WHEN e.status='ordinary_pending' THEN statement_timestamp() ELSE e.updated_at END
    FROM expired x WHERE e.id=x.id RETURNING e.analysis_job_id,e.ordinary_mode
  ), jobs AS (
    UPDATE public.analysis_jobs a
    SET status='failed',last_error='ordinary_deadline',updated_at=statement_timestamp()
    FROM closed c WHERE a.id=c.analysis_job_id AND c.ordinary_mode='live' AND a.status='queued'
  )
  SELECT count(*)::integer FROM closed;
$$;

REVOKE ALL ON FUNCTION private.ordinary_event_scope(uuid,uuid,uuid),
  public.ready_ordinary_event(uuid,text,uuid),
  public.claim_ordinary_event(uuid,uuid,uuid),
  public.defer_ordinary_event(uuid,uuid,uuid,uuid,uuid),
  public.save_ordinary_event(uuid,uuid,uuid,uuid,uuid,jsonb,jsonb,jsonb),
  public.expire_ordinary_events() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.ordinary_event_scope(uuid,uuid,uuid),
  public.ready_ordinary_event(uuid,text,uuid),
  public.claim_ordinary_event(uuid,uuid,uuid),
  public.defer_ordinary_event(uuid,uuid,uuid,uuid,uuid),
  public.save_ordinary_event(uuid,uuid,uuid,uuid,uuid,jsonb,jsonb,jsonb),
  public.expire_ordinary_events() TO service_role;
