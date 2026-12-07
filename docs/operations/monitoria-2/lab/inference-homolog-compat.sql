-- Aplicar somente no projeto isolado mmbsduknxpryupaftssf.
-- Requer os schemas inference_hybrid e inference_ops e a estrutura de isolamento.
BEGIN;
GRANT SELECT ON public.agents, public.agent_cameras, public.cameras, public.camera_profiles, public.camera_zones,
  public.sites, public.retention_policies, public.capture_sessions, public.analysis_jobs, public.storage_assets, public.events TO service_role;
GRANT UPDATE ON public.agents, public.cameras, public.capture_sessions, public.analysis_jobs TO service_role;
GRANT INSERT ON public.capture_sessions, public.analysis_jobs, public.storage_assets, public.agent_health TO service_role;
GRANT DELETE ON public.analysis_jobs, public.storage_assets TO service_role;
GRANT USAGE ON SEQUENCE public.agent_health_id_seq TO service_role;
COMMIT;

BEGIN;
ALTER TABLE public.cameras
  ADD COLUMN IF NOT EXISTS visual_state_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS short_memory_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS short_memory_window_minutes integer NOT NULL DEFAULT 15,
  ADD COLUMN IF NOT EXISTS continuity_min_similarity numeric(4,3) NOT NULL DEFAULT 0.720,
  ADD COLUMN IF NOT EXISTS intelligence_mode text NOT NULL DEFAULT 'auto',
  ADD COLUMN IF NOT EXISTS scene_density text NOT NULL DEFAULT 'normal',
  ADD COLUMN IF NOT EXISTS multi_entity_enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS vehicle_memory_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS complexity_routing_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS verification_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS complexity_strong_threshold integer NOT NULL DEFAULT 65,
  ADD COLUMN IF NOT EXISTS verification_threshold integer NOT NULL DEFAULT 78,
  ADD COLUMN IF NOT EXISTS vehicle_memory_window_minutes integer NOT NULL DEFAULT 60,
  ADD COLUMN IF NOT EXISTS vehicle_similarity_threshold numeric(4,3) NOT NULL DEFAULT 0.760;
COMMIT;

BEGIN;
ALTER TABLE public.analysis_jobs ADD COLUMN IF NOT EXISTS prompt_hash text;
GRANT UPDATE ON public.storage_assets TO service_role;
ALTER TABLE inference_hybrid.homolog_scope ADD COLUMN capture_camera_ids uuid[] NOT NULL DEFAULT '{}'
  CHECK (capture_camera_ids <@ camera_ids);
ALTER TABLE inference_hybrid.homolog_scope ADD COLUMN capture_expires_at timestamptz;
CREATE FUNCTION inference_hybrid.camera_authorized(p_camera uuid, p_organization uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT EXISTS(SELECT 1 FROM inference_hybrid.homolog_scope s
    WHERE s.organization_id=p_organization AND s.allow_capture AND p_camera=ANY(s.capture_camera_ids)
      AND s.capture_expires_at>statement_timestamp()
      AND EXISTS(SELECT 1 FROM inference_hybrid.stations t WHERE t.organization_id=p_organization
        AND t.agent_id=s.agent_id AND t.enabled AND NOT t.allow_luna AND t.evidence_mode='shared_capture'
        AND p_camera=ANY(t.cameras) AND statement_timestamp()>=t.starts_at AND statement_timestamp()<t.expires_at));
$$;
REVOKE ALL ON FUNCTION inference_hybrid.camera_authorized(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION inference_hybrid.camera_authorized(uuid,uuid) TO service_role;
CREATE OR REPLACE FUNCTION inference_hybrid.keep_homolog_cameras_paused()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF EXISTS(SELECT 1 FROM inference_hybrid.homolog_scope s
      WHERE s.organization_id=NEW.organization_id AND NEW.id=ANY(s.camera_ids))
    AND NOT inference_hybrid.camera_authorized(NEW.id,NEW.organization_id)
  THEN NEW.status:='disabled'; END IF;
  RETURN NEW;
END;
$$;
DO $migration$
DECLARE definition text:=pg_get_functiondef('public.resolve_camera_entitlement(uuid)'::regprocedure);
  anchor text:='  if not v_enforcement then';
BEGIN
  IF strpos(definition,anchor)=0 OR strpos(definition,'pilot_authorized_window')>0
  THEN RAISE EXCEPTION 'homolog_entitlement_definition_changed'; END IF;
  EXECUTE replace(definition,anchor,$branch$
  if coalesce((select auth.role()), '')='service_role' AND v_camera.status<>'disabled'
      AND inference_hybrid.camera_authorized(p_camera_id,v_camera.organization_id) then
    v_source:='legacy';
    v_monitoring:=true;
    v_plan_code:=coalesce(v_camera.analysis_plan_code,'basic');
    v_reason:='pilot_authorized_window';
  elsif not v_enforcement then$branch$);
END;
$migration$;
COMMIT;
