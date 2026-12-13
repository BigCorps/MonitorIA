-- Candidato para o piloto isolado. Aplicar junto com inference-luna-handoff.sql.
BEGIN;
CREATE SCHEMA inference_hybrid;
REVOKE ALL ON SCHEMA inference_hybrid FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA inference_hybrid TO service_role;

CREATE TABLE inference_hybrid.stations (
  installation_id text PRIMARY KEY,
  organization_id uuid NOT NULL,
  agent_id uuid NOT NULL,
  cameras uuid[] NOT NULL CHECK (cardinality(cameras) BETWEEN 1 AND 2),
  token_hash text UNIQUE NOT NULL CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  enabled boolean NOT NULL DEFAULT false,
  allow_luna boolean NOT NULL DEFAULT false,
  starts_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL CHECK (expires_at > starts_at),
  evidence_mode text NOT NULL DEFAULT 'shared_capture' CHECK (evidence_mode IN ('shared_capture','legacy_jpegs')),
  calibrations jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(calibrations)='object' AND pg_column_size(calibrations)<=32768),
  CHECK (installation_id ~ '^[A-Za-z0-9_-]{1,128}$')
);
CREATE TABLE inference_hybrid.jobs (
  ingestion_id uuid PRIMARY KEY REFERENCES public.event_ingestions(id) ON DELETE CASCADE,
  installation_id text NOT NULL REFERENCES inference_hybrid.stations(installation_id),
  admitted_at timestamptz NOT NULL,
  deadline_at timestamptz NOT NULL,
  approved_calibration jsonb,
  evidence_mode text NOT NULL CHECK (evidence_mode IN ('shared_capture','legacy_jpegs')),
  leased_until timestamptz,
  lease_token uuid,
  first_published_at timestamptz,
  terminal_at timestamptz
);
CREATE INDEX hybrid_jobs_ready ON inference_hybrid.jobs (installation_id, admitted_at) WHERE terminal_at IS NULL;
CREATE TABLE inference_hybrid.revisions (
  ingestion_id uuid NOT NULL REFERENCES inference_hybrid.jobs(ingestion_id) ON DELETE CASCADE,
  revision integer NOT NULL CHECK (revision IN (1,2)),
  engine text NOT NULL CHECK (engine IN ('inference','luna')),
  body jsonb NOT NULL CHECK (jsonb_typeof(body)='object' AND pg_column_size(body)<=262144),
  published_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY (ingestion_id,revision)
);
ALTER TABLE inference_hybrid.stations ENABLE ROW LEVEL SECURITY;
ALTER TABLE inference_hybrid.jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE inference_hybrid.revisions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ALL TABLES IN SCHEMA inference_hybrid FROM PUBLIC, anon, authenticated;
GRANT SELECT ON inference_hybrid.stations TO service_role;
GRANT SELECT,INSERT,UPDATE ON inference_hybrid.jobs TO service_role;
GRANT SELECT,INSERT ON inference_hybrid.revisions TO service_role;

ALTER TABLE public.event_ingestions DROP CONSTRAINT event_ingestions_status_check;
ALTER TABLE public.event_ingestions ADD CONSTRAINT event_ingestions_status_check CHECK (
  status IN ('receiving','queued','processing','completed','retry','failed_terminal','hybrid_queued','hybrid_complete')
);

-- Preserve the production claimant body except for the explicit isolation of pilot states.
DO $$
DECLARE
  definition text := pg_get_functiondef('public.claim_monitoria_event_ingestion(uuid,integer)'::regprocedure);
  condition text := 'and e.status <> ''completed''';
BEGIN
  IF strpos(definition, condition)=0 OR strpos(definition,'hybrid_queued')>0 THEN
    RAISE EXCEPTION 'inference_hybrid_legacy_claim_definition_changed';
  END IF;
  EXECUTE replace(definition, condition, 'and e.status NOT IN (''completed'',''hybrid_queued'',''hybrid_complete'')');
END;
$$;

-- Fence older Agent handlers that can retry an analysis_job directly.
CREATE FUNCTION inference_hybrid.keep_provider_ownership()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
  IF new.status='processing' AND EXISTS (
    SELECT 1 FROM public.event_ingestions e JOIN inference_hybrid.jobs j ON j.ingestion_id=e.id
    WHERE e.analysis_job_id=new.id
  ) THEN RAISE EXCEPTION 'inference_hybrid_owns_provider'; END IF;
  RETURN new;
END;
$$;
REVOKE ALL ON FUNCTION inference_hybrid.keep_provider_ownership() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION inference_hybrid.keep_provider_ownership() TO service_role;
CREATE TRIGGER inference_hybrid_provider_fence BEFORE UPDATE OF status ON public.analysis_jobs
FOR EACH ROW WHEN (NEW.status='processing') EXECUTE FUNCTION inference_hybrid.keep_provider_ownership();

CREATE FUNCTION public.inference_hybrid_admit(p_ingestion uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE e public.event_ingestions%ROWTYPE; station inference_hybrid.stations%ROWTYPE;
  at timestamptz:=statement_timestamp();
BEGIN
  SELECT * INTO e FROM public.event_ingestions
  WHERE id=p_ingestion AND status='receiving' AND evidence_ready_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT * INTO station FROM inference_hybrid.stations s
  WHERE s.enabled AND s.organization_id=e.organization_id AND s.agent_id=e.source_agent_id
    AND e.camera_id=ANY(s.cameras) AND e.started_at>=s.starts_at AND at<s.expires_at
  ORDER BY s.installation_id LIMIT 1;
  IF NOT FOUND THEN RETURN false; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.cameras c WHERE c.id=e.camera_id
      AND c.organization_id=e.organization_id AND c.status::text IN ('online','offline')) OR NOT EXISTS (
    SELECT 1 FROM public.agent_cameras a JOIN public.agents g ON g.id=a.agent_id
    WHERE a.agent_id=e.source_agent_id AND a.camera_id=e.camera_id AND a.enabled AND g.status::text<>'disabled'
  ) THEN RAISE EXCEPTION 'inference_hybrid_camera_paused'; END IF;
  PERFORM 1 FROM public.analysis_jobs a WHERE a.id=e.analysis_job_id
    AND a.ingestion_id=e.id AND a.organization_id=e.organization_id AND a.status='queued' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'inference_hybrid_job_already_owned'; END IF;
  IF e.expected_frame_count<>(SELECT count(*) FROM public.event_ingestion_frames f WHERE f.ingestion_id=e.id)
  THEN RAISE EXCEPTION 'inference_hybrid_manifest_incomplete'; END IF;
  INSERT INTO inference_hybrid.jobs(ingestion_id,installation_id,admitted_at,deadline_at,approved_calibration,evidence_mode)
  VALUES(e.id,station.installation_id,at,at+interval '5 minutes',station.calibrations->(e.camera_id::text),station.evidence_mode);
  IF station.evidence_mode='legacy_jpegs' AND EXISTS (SELECT 1 FROM public.event_ingestion_frames f WHERE f.ingestion_id=e.id
      AND (f.byte_size IS NULL OR f.byte_size<4 OR f.byte_size>1000000)) THEN
    UPDATE inference_hybrid.jobs SET terminal_at=at WHERE ingestion_id=e.id;
    INSERT INTO inference_hybrid.revisions(ingestion_id,revision,engine,body)
      VALUES(e.id,1,'inference',jsonb_build_object('status','inconclusive','reason','unsupported_frame_size'));
    UPDATE public.event_ingestions SET status='hybrid_complete',evidence_ready_at=at,updated_at=at WHERE id=e.id;
    UPDATE public.analysis_jobs SET status='failed',last_error='hybrid_frame_size',updated_at=at WHERE id=e.analysis_job_id;
  ELSE
    UPDATE public.event_ingestions SET status='hybrid_queued', evidence_ready_at=at,updated_at=at WHERE id=e.id;
  END IF;
  RETURN true;
END;
$$;

CREATE FUNCTION public.inference_hybrid_claim(p_digest text)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE station inference_hybrid.stations%ROWTYPE; job inference_hybrid.jobs%ROWTYPE;
  at timestamptz:=statement_timestamp();
BEGIN
  SELECT * INTO station FROM inference_hybrid.stations
  WHERE token_hash=p_digest AND enabled AND at BETWEEN starts_at AND expires_at;
  IF NOT FOUND THEN RETURN NULL; END IF;
  -- Same station uses at most one live lease. A retry can resume with the same token.
  PERFORM pg_advisory_xact_lock(hashtextextended(station.installation_id,1407));

  SELECT j.* INTO job FROM inference_hybrid.jobs j
    JOIN public.event_ingestions e ON e.id=j.ingestion_id
    JOIN public.cameras c ON c.id=e.camera_id AND c.organization_id=e.organization_id
    JOIN public.agent_cameras a ON a.camera_id=e.camera_id AND a.agent_id=e.source_agent_id AND a.enabled
    JOIN public.agents g ON g.id=a.agent_id AND g.status::text<>'disabled'
  WHERE j.installation_id=station.installation_id AND j.terminal_at IS NULL AND j.deadline_at>at
    AND e.status='hybrid_queued' AND e.organization_id=station.organization_id
    AND e.source_agent_id=station.agent_id AND e.camera_id=ANY(station.cameras)
    AND c.status::text IN ('online','offline')
  ORDER BY (j.leased_until>at) DESC NULLS LAST,j.admitted_at,j.ingestion_id
  LIMIT 1 FOR UPDATE OF j;
  IF NOT FOUND THEN RETURN jsonb_build_object('empty',true); END IF;
  IF job.leased_until IS NULL OR job.leased_until<=at THEN
    UPDATE inference_hybrid.jobs SET lease_token=gen_random_uuid(),leased_until=least(at+interval '55 seconds',deadline_at)
    WHERE ingestion_id=job.ingestion_id RETURNING * INTO job;
  END IF;
  RETURN jsonb_build_object('ingestionId',job.ingestion_id,'lease',job.lease_token,'admittedAt',job.admitted_at,
    'deadlineAt',job.deadline_at,'organizationId',station.organization_id,'installationId',station.installation_id,
    'approvedCalibration',job.approved_calibration,'evidenceMode',job.evidence_mode);
END;
$$;

CREATE FUNCTION public.inference_hybrid_publish(p_digest text,p_ingestion uuid,p_lease uuid,p_body jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE station inference_hybrid.stations%ROWTYPE; job inference_hybrid.jobs%ROWTYPE;
  existing jsonb; at timestamptz:=statement_timestamp(); e public.event_ingestions%ROWTYPE;
BEGIN
  SELECT * INTO station FROM inference_hybrid.stations
  WHERE token_hash=p_digest AND enabled AND at BETWEEN starts_at AND expires_at;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO job FROM inference_hybrid.jobs
  WHERE ingestion_id=p_ingestion AND installation_id=station.installation_id FOR UPDATE;
  IF NOT FOUND OR job.lease_token IS DISTINCT FROM p_lease THEN RETURN NULL; END IF;
  SELECT body INTO existing FROM inference_hybrid.revisions WHERE ingestion_id=p_ingestion AND revision=1;
  IF FOUND THEN
    RETURN CASE WHEN existing=p_body THEN jsonb_build_object('accepted',true,'duplicate',true)
           ELSE NULL END;
  END IF;
  IF job.terminal_at IS NOT NULL OR job.leased_until<=at OR job.deadline_at<=at THEN RETURN NULL; END IF;
  SELECT * INTO e FROM public.event_ingestions WHERE id=p_ingestion AND status='hybrid_queued'
    AND organization_id=station.organization_id AND source_agent_id=station.agent_id AND camera_id=ANY(station.cameras)
  FOR UPDATE;
  IF NOT FOUND OR NOT EXISTS (SELECT 1 FROM public.agent_cameras a
    JOIN public.cameras c ON c.id=a.camera_id AND c.organization_id=e.organization_id
    JOIN public.agents g ON g.id=a.agent_id AND g.status::text<>'disabled'
    WHERE a.agent_id=e.source_agent_id AND a.camera_id=e.camera_id AND a.enabled
      AND c.status::text IN ('online','offline')) THEN RETURN NULL; END IF;
  IF COALESCE(p_body->>'evidenceMode','legacy_jpegs')<>job.evidence_mode
     OR p_body->>'organizationId' IS DISTINCT FROM e.organization_id::text
     OR p_body->>'cameraId' IS DISTINCT FROM e.camera_id::text
     OR p_body->>'eventId' IS DISTINCT FROM e.agent_event_id::text THEN RETURN NULL; END IF;
  INSERT INTO inference_hybrid.revisions(ingestion_id,revision,engine,body) VALUES(p_ingestion,1,'inference',p_body);
  UPDATE inference_hybrid.jobs SET first_published_at=at,terminal_at=at WHERE ingestion_id=p_ingestion;
  UPDATE public.event_ingestions SET status='hybrid_complete',updated_at=at WHERE id=p_ingestion;
  UPDATE public.analysis_jobs SET status='completed',updated_at=at WHERE id=e.analysis_job_id AND status='queued';
  RETURN jsonb_build_object('accepted',true,'duplicate',false);
END;
$$;

-- The provider receipt is the only input for revision 2. Reconciliation is safe after a restart.
CREATE FUNCTION public.inference_hybrid_reconcile(p_ingestion uuid)
RETURNS boolean LANGUAGE sql SECURITY INVOKER SET search_path='' AS $$
  WITH inserted AS (
    INSERT INTO inference_hybrid.revisions(ingestion_id,revision,engine,body)
    SELECT e.id,2,'luna',jsonb_build_object('status',a.state,'result',a.result,'localRevision',a.revision)
    FROM public.event_ingestions e JOIN inference_hybrid.revisions r ON r.ingestion_id=e.id AND r.revision=1
    JOIN inference_luna.attempts a ON a.analysis_job_id=e.analysis_job_id AND a.organization_id=e.organization_id
      AND a.camera_id=e.camera_id AND a.event_id=e.agent_event_id
    WHERE e.id=p_ingestion AND e.status='hybrid_complete' AND a.state IN ('completed','inconclusive','ambiguous','aborted')
    ON CONFLICT DO NOTHING RETURNING 1
  ) SELECT EXISTS (SELECT 1 FROM inserted);
$$;
CREATE FUNCTION public.inference_hybrid_sweep()
RETURNS integer LANGUAGE sql SECURITY INVOKER SET search_path='' AS $$
  WITH ready AS (
    SELECT ingestion_id FROM inference_hybrid.jobs WHERE terminal_at IS NULL AND deadline_at<=statement_timestamp()
      ORDER BY deadline_at LIMIT 100 FOR UPDATE SKIP LOCKED
  ), expired AS (
    UPDATE inference_hybrid.jobs j SET terminal_at=statement_timestamp()
    FROM ready x WHERE j.ingestion_id=x.ingestion_id RETURNING j.ingestion_id
  ), terminal AS (
    UPDATE public.event_ingestions e SET status='hybrid_complete',updated_at=statement_timestamp()
    FROM expired x WHERE e.id=x.ingestion_id AND e.status='hybrid_queued'
    RETURNING e.id,e.analysis_job_id
  ), closed AS (
    UPDATE public.analysis_jobs a SET status='failed',last_error='hybrid_deadline',updated_at=statement_timestamp()
    FROM terminal t WHERE a.id=t.analysis_job_id AND a.status='queued' RETURNING a.id
  ), abandoned_attempts AS (
    UPDATE inference_luna.attempts a SET state='ambiguous',resolved_at=statement_timestamp()
    FROM public.event_ingestions e JOIN inference_hybrid.jobs j ON j.ingestion_id=e.id
    WHERE e.analysis_job_id=a.analysis_job_id AND a.state='reserved'
      AND a.created_at<=statement_timestamp()-interval '10 minutes'
    RETURNING a.attempt_id
  ), revision AS (
    INSERT INTO inference_hybrid.revisions(ingestion_id,revision,engine,body)
    SELECT id,1,'inference',jsonb_build_object('status','inconclusive','reason','deadline',
      'receivedAt',statement_timestamp()) FROM terminal ON CONFLICT DO NOTHING RETURNING ingestion_id
  ) SELECT count(*)::integer FROM revision;
$$;
REVOKE ALL ON FUNCTION public.inference_hybrid_sweep() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.inference_hybrid_sweep() TO service_role;

CREATE FUNCTION public.inference_hybrid_station_scope(p_digest text)
RETURNS uuid LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
  SELECT organization_id FROM inference_hybrid.stations WHERE token_hash=p_digest
    AND enabled AND statement_timestamp() BETWEEN starts_at AND expires_at;
$$;

CREATE FUNCTION public.inference_hybrid_luna_authority(p_digest text,p_ingestion uuid,p_revision integer)
RETURNS text LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
  SELECT s.installation_id FROM inference_hybrid.stations s
  JOIN inference_hybrid.jobs j USING (installation_id)
  JOIN public.event_ingestions e ON e.id=j.ingestion_id AND e.organization_id=s.organization_id
    AND e.source_agent_id=s.agent_id AND e.camera_id=ANY(s.cameras)
  JOIN inference_hybrid.revisions r ON r.ingestion_id=e.id AND r.revision=1
  JOIN public.cameras c ON c.id=e.camera_id AND c.organization_id=e.organization_id
  JOIN public.agent_cameras a ON a.camera_id=e.camera_id AND a.agent_id=e.source_agent_id AND a.enabled
    JOIN public.agents g ON g.id=a.agent_id AND g.status::text<>'disabled'
  WHERE s.token_hash=p_digest AND s.enabled AND s.allow_luna
    AND statement_timestamp() BETWEEN s.starts_at AND s.expires_at
    AND c.status::text IN ('online','offline') AND e.id=p_ingestion AND e.status='hybrid_complete'
    AND j.first_published_at IS NOT NULL AND j.evidence_mode='legacy_jpegs'
    AND r.body->>'eventRevision'=p_revision::text
    AND r.body->>'fallbackReason' IS NOT NULL;
$$;

CREATE FUNCTION public.inference_hybrid_recovery(p_digest text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
  SELECT jsonb_build_object('ingestionId',e.id,'lease',j.lease_token,'view',r.body)
  FROM inference_hybrid.stations s JOIN inference_hybrid.jobs j USING(installation_id)
  JOIN public.event_ingestions e ON e.id=j.ingestion_id
  JOIN inference_hybrid.revisions r ON r.ingestion_id=e.id AND r.revision=1
  LEFT JOIN inference_hybrid.revisions done ON done.ingestion_id=e.id AND done.revision=2
  LEFT JOIN inference_luna.attempts attempt ON attempt.analysis_job_id=e.analysis_job_id
  WHERE s.token_hash=p_digest AND done.ingestion_id IS NULL AND j.first_published_at>=statement_timestamp()-interval '1 hour'
    AND public.inference_hybrid_luna_authority(p_digest,e.id,(r.body->>'eventRevision')::integer) IS NOT NULL
    AND (attempt.attempt_id IS NULL OR attempt.state<>'reserved')
  ORDER BY j.first_published_at LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.inference_hybrid_station_scope(text),public.inference_hybrid_luna_authority(text,uuid,integer),
  public.inference_hybrid_recovery(text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.inference_hybrid_station_scope(text),public.inference_hybrid_luna_authority(text,uuid,integer),
  public.inference_hybrid_recovery(text) TO service_role;
REVOKE ALL ON FUNCTION public.inference_hybrid_admit(uuid),public.inference_hybrid_claim(text),
  public.inference_hybrid_publish(text,uuid,uuid,jsonb),public.inference_hybrid_reconcile(uuid)
  FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.inference_hybrid_admit(uuid),public.inference_hybrid_claim(text),
  public.inference_hybrid_publish(text,uuid,uuid,jsonb),public.inference_hybrid_reconcile(uuid) TO service_role;
COMMIT;
