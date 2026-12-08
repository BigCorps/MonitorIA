-- Dedicated isolated pilot only. Apply to mmbsduknxpryupaftssf, not production.
BEGIN;
CREATE OR REPLACE FUNCTION public.inference_homolog_reference_authority(p_digest text,p_ingestion uuid,p_revision integer)
RETURNS text LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT s.installation_id
 FROM inference_hybrid.stations s
 JOIN inference_hybrid.jobs j USING(installation_id)
 JOIN public.event_ingestions e ON e.id=j.ingestion_id AND e.organization_id=s.organization_id AND e.source_agent_id=s.agent_id AND e.camera_id=ANY(s.cameras)
 JOIN inference_hybrid.homolog_scope h ON h.organization_id=e.organization_id AND h.agent_id=e.source_agent_id AND e.camera_id=ANY(h.camera_ids) AND e.camera_id=ANY(h.capture_camera_ids)
 JOIN inference_hybrid.revisions r ON r.ingestion_id=e.id AND r.revision=1 AND r.engine='inference'
 JOIN public.cameras c ON c.id=e.camera_id AND c.organization_id=e.organization_id
 JOIN public.agent_cameras a ON a.camera_id=e.camera_id AND a.agent_id=e.source_agent_id AND a.enabled
 JOIN public.agents g ON g.id=a.agent_id AND g.status::text<>'disabled'
 WHERE s.organization_id='d0db7818-5220-4f6e-972e-c48ba913262e'::uuid AND s.installation_id='win-893c95ea25f649df9497252218aef179'
 AND s.token_hash=p_digest AND s.enabled AND s.allow_luna AND s.evidence_mode='shared_capture' AND j.evidence_mode='shared_capture'
 AND h.allow_capture AND statement_timestamp() BETWEEN s.starts_at AND least(s.expires_at,h.capture_expires_at)
 AND e.started_at>=s.starts_at AND e.ended_at<=h.capture_expires_at AND c.status::text IN ('online','offline')
 AND e.id=p_ingestion AND e.status='hybrid_complete' AND j.first_published_at>=statement_timestamp()-interval '15 minutes'
 AND r.body->>'eventRevision'=p_revision::text AND r.body->>'status'='observed' AND r.body->>'evidenceMode'='shared_capture';
$$;
CREATE OR REPLACE FUNCTION public.inference_homolog_reference_path(p_digest text,p_ingestion uuid,p_revision integer,p_asset uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $
 SELECT jsonb_build_object('path',a.storage_path,'expiresAt',a.expires_at,'bytes',a.byte_size) FROM public.event_ingestions e
 JOIN public.event_ingestion_frames f ON f.ingestion_id=e.id AND f.storage_asset_id=p_asset
 JOIN public.storage_assets a ON a.id=f.storage_asset_id AND a.organization_id=e.organization_id AND a.camera_id=e.camera_id AND a.analysis_job_id=e.analysis_job_id
 JOIN storage.objects o ON o.bucket_id=a.bucket AND o.name=a.storage_path
 WHERE e.id=p_ingestion AND public.inference_homolog_reference_authority(p_digest,p_ingestion,p_revision) IS NOT NULL
 AND f.frame_label IN ('start','peak','end') AND f.captured_at BETWEEN e.started_at AND e.ended_at
 AND a.captured_at=f.captured_at AND a.content_sha256=f.content_sha256 AND a.bucket='event-keyframes'
 AND a.mime_type='image/jpeg' AND a.status='ready' AND a.deleted_at IS NULL AND a.expires_at>statement_timestamp()
 AND a.byte_size BETWEEN 4 AND 1000000 AND a.storage_path LIKE e.organization_id::text||'/'||e.camera_id::text||'/%'
 LIMIT 1;
$$;
CREATE OR REPLACE FUNCTION public.inference_homolog_reference_reserve(p_digest text,p_ingestion uuid,p_revision integer,p_key text)
RETURNS uuid LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE station text; e public.event_ingestions%ROWTYPE;
BEGIN
 station:=public.inference_homolog_reference_authority(p_digest,p_ingestion,p_revision);
 IF station IS NULL OR p_key IS NULL OR p_key !~ '^[0-9a-f]{64}
 PERFORM 1 FROM inference_hybrid.stations s WHERE s.installation_id=station FOR UPDATE;
 IF public.inference_homolog_reference_authority(p_digest,p_ingestion,p_revision) IS DISTINCT FROM station THEN RETURN NULL; END IF;
 -- Deliberately bounded initial experiment, not a production quota. Count all attempts, including ambiguous.
 IF (SELECT count(*) FROM inference_luna.attempts a WHERE a.installation_id=station)>=10 THEN RETURN NULL; END IF;
 SELECT * INTO e FROM public.event_ingestions WHERE id=p_ingestion;
 RETURN public.inference_luna_reserve(e.organization_id,e.camera_id,e.agent_event_id,e.analysis_job_id,p_revision,p_key,
 'category_unqualified','semantic',station,station,NULL);
END;
$$;
CREATE OR REPLACE FUNCTION public.inference_homolog_reference_read(p_ingestions uuid[])
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT coalesce(jsonb_object_agg(e.id::text,jsonb_build_object('state',a.state,'usage',a.usage,'pricing',a.estimated_pricing,'result',a.result,'latencyMs',a.latency_ms,'mode','agent_reference_frames')),'{}'::jsonb)
 FROM public.event_ingestions e JOIN inference_hybrid.homolog_scope h ON h.organization_id=e.organization_id AND h.agent_id=e.source_agent_id AND e.camera_id=ANY(h.camera_ids)
 JOIN inference_hybrid.jobs j ON j.ingestion_id=e.id AND j.evidence_mode='shared_capture'
 JOIN inference_luna.attempts a ON a.analysis_job_id=e.analysis_job_id AND a.organization_id=e.organization_id AND a.camera_id=e.camera_id AND a.event_id=e.agent_event_id AND a.installation_id=j.installation_id
 WHERE e.organization_id='d0db7818-5220-4f6e-972e-c48ba913262e'::uuid AND j.installation_id='win-893c95ea25f649df9497252218aef179'
 AND cardinality(p_ingestions) BETWEEN 1 AND 100 AND e.id=ANY(p_ingestions);
$$;
REVOKE ALL ON FUNCTION public.inference_homolog_reference_authority(text,uuid,integer),public.inference_homolog_reference_path(text,uuid,integer,uuid),public.inference_homolog_reference_reserve(text,uuid,integer,text),public.inference_homolog_reference_read(uuid[]) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.inference_homolog_reference_authority(text,uuid,integer),public.inference_homolog_reference_path(text,uuid,integer,uuid),public.inference_homolog_reference_reserve(text,uuid,integer,text),public.inference_homolog_reference_read(uuid[]) TO service_role;
COMMIT;
 THEN RETURN NULL; END IF;
 PERFORM 1 FROM inference_hybrid.stations s WHERE s.installation_id=station FOR UPDATE;
 IF public.inference_homolog_reference_authority(p_digest,p_ingestion,p_revision) IS DISTINCT FROM station THEN RETURN NULL; END IF;
 -- Deliberately bounded initial experiment, not a production quota. Count all attempts, including ambiguous.
 IF (SELECT count(*) FROM inference_luna.attempts a WHERE a.installation_id=station)>=10 THEN RETURN NULL; END IF;
 SELECT * INTO e FROM public.event_ingestions WHERE id=p_ingestion;
 RETURN public.inference_luna_reserve(e.organization_id,e.camera_id,e.agent_event_id,e.analysis_job_id,p_revision,p_key,
 'category_unqualified','semantic',station,station,NULL);
END;
$$;
CREATE OR REPLACE FUNCTION public.inference_homolog_reference_read(p_ingestions uuid[])
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT coalesce(jsonb_object_agg(e.id::text,jsonb_build_object('state',a.state,'usage',a.usage,'pricing',a.estimated_pricing,'result',a.result,'latencyMs',a.latency_ms,'mode','agent_reference_frames')),'{}'::jsonb)
 FROM public.event_ingestions e JOIN inference_hybrid.homolog_scope h ON h.organization_id=e.organization_id AND h.agent_id=e.source_agent_id AND e.camera_id=ANY(h.camera_ids)
 JOIN inference_hybrid.jobs j ON j.ingestion_id=e.id AND j.evidence_mode='shared_capture'
 JOIN inference_luna.attempts a ON a.analysis_job_id=e.analysis_job_id AND a.organization_id=e.organization_id AND a.camera_id=e.camera_id AND a.event_id=e.agent_event_id AND a.installation_id=j.installation_id
 WHERE e.organization_id='d0db7818-5220-4f6e-972e-c48ba913262e'::uuid AND j.installation_id='win-893c95ea25f649df9497252218aef179'
 AND cardinality(p_ingestions) BETWEEN 1 AND 100 AND e.id=ANY(p_ingestions);
$$;
REVOKE ALL ON FUNCTION public.inference_homolog_reference_authority(text,uuid,integer),public.inference_homolog_reference_path(text,uuid,integer,uuid),public.inference_homolog_reference_reserve(text,uuid,integer,text),public.inference_homolog_reference_read(uuid[]) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.inference_homolog_reference_authority(text,uuid,integer),public.inference_homolog_reference_path(text,uuid,integer,uuid),public.inference_homolog_reference_reserve(text,uuid,integer,text),public.inference_homolog_reference_read(uuid[]) TO service_role;
COMMIT;
