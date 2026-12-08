-- Staging only. Run only on the dedicated mmbsduknxpryupaftssf lab.
BEGIN;
CREATE FUNCTION public.inference_homolog_temporal_read(p_ingestions uuid[])
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
  SELECT coalesce(jsonb_object_agg(r.ingestion_id::text,jsonb_build_object('temporal',r.body->'temporal','facts',r.body#>'{context,facts}')), '{}'::jsonb)
  FROM inference_hybrid.revisions r
  JOIN public.event_ingestions e ON e.id=r.ingestion_id
  JOIN inference_hybrid.homolog_scope h ON e.organization_id=h.organization_id
    AND e.source_agent_id=h.agent_id AND e.camera_id=ANY(h.camera_ids)
  WHERE cardinality(p_ingestions) BETWEEN 1 AND 100 AND r.ingestion_id=ANY(p_ingestions)
    AND r.revision=1 AND r.engine='inference'
    AND r.body->>'evidenceMode'='shared_capture' AND r.body->'temporal'->>'schemaVersion'='monitoria-hybrid-temporal/1';
$$;
REVOKE ALL ON FUNCTION public.inference_homolog_temporal_read(uuid[]) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.inference_homolog_temporal_read(uuid[]) TO service_role;
COMMIT;
