-- Apply only to the dedicated mmbsduknxpryupaftssf environment, after the lab schemas.
BEGIN;
CREATE TABLE inference_hybrid.homolog_scope (
  organization_id uuid PRIMARY KEY REFERENCES public.organizations(id),
  site_id uuid NOT NULL REFERENCES public.sites(id),
  agent_id uuid UNIQUE NOT NULL REFERENCES public.agents(id),
  camera_ids uuid[] NOT NULL CHECK (cardinality(camera_ids)=2),
  pairing_digest text UNIQUE NOT NULL CHECK (pairing_digest ~ '^[a-f0-9]{64}$'),
  pair_expires_at timestamptz NOT NULL,
  paired_at timestamptz,
  allow_capture boolean NOT NULL DEFAULT false
);
ALTER TABLE inference_hybrid.homolog_scope ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE inference_hybrid.homolog_scope FROM PUBLIC,anon,authenticated;
GRANT SELECT,UPDATE(paired_at) ON TABLE inference_hybrid.homolog_scope TO service_role;

CREATE FUNCTION inference_hybrid.keep_homolog_cameras_paused()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
  IF EXISTS(SELECT 1 FROM inference_hybrid.homolog_scope s
      WHERE s.organization_id=NEW.organization_id AND NEW.id=ANY(s.camera_ids) AND NOT s.allow_capture)
  THEN NEW.status:='disabled'; END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION inference_hybrid.keep_homolog_cameras_paused() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION inference_hybrid.keep_homolog_cameras_paused() TO service_role;
CREATE TRIGGER inference_homolog_pause BEFORE UPDATE OF status ON public.cameras
FOR EACH ROW WHEN (NEW.status<>'disabled') EXECUTE FUNCTION inference_hybrid.keep_homolog_cameras_paused();

CREATE FUNCTION public.inference_homolog_pair(p_code_hash text,p_token_hash text,p_platform text,p_version text)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE binding inference_hybrid.homolog_scope%ROWTYPE;
BEGIN
  IF p_token_hash !~ '^[a-f0-9]{64}$' OR p_version<>'1.0.9' OR lower(p_platform) NOT IN ('win32','windows') THEN RETURN NULL; END IF;
  SELECT * INTO binding FROM inference_hybrid.homolog_scope
    WHERE pairing_digest=p_code_hash AND paired_at IS NULL AND pair_expires_at>statement_timestamp() FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  UPDATE public.agents SET agent_token_hash=p_token_hash,version=p_version,platform=p_platform,updated_at=statement_timestamp()
    WHERE id=binding.agent_id AND organization_id=binding.organization_id AND site_id=binding.site_id
      AND status<>'disabled' AND agent_token_hash IS NULL;
  IF NOT FOUND THEN RETURN NULL; END IF;
  UPDATE inference_hybrid.homolog_scope SET paired_at=statement_timestamp() WHERE organization_id=binding.organization_id;
  INSERT INTO public.agent_installation_enrollment_grants(agent_id,expires_at)
    VALUES (binding.agent_id,statement_timestamp()+interval '30 minutes');
  RETURN jsonb_build_object('agent_id',binding.agent_id,'organization_id',binding.organization_id,'site_id',binding.site_id);
END;
$$;

CREATE TABLE inference_ops.homolog_credentials (
  token_digest text PRIMARY KEY CHECK (token_digest ~ '^[a-f0-9]{64}$'),
  organization_id text NOT NULL,
  installation_id text NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  expires_at timestamptz NOT NULL,
  rate_minute timestamptz,
  attempts integer NOT NULL DEFAULT 0,
  FOREIGN KEY(organization_id,installation_id) REFERENCES inference_ops.installations ON DELETE CASCADE
);
ALTER TABLE inference_ops.homolog_credentials ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE inference_ops.homolog_credentials FROM PUBLIC,anon,authenticated;
GRANT SELECT,UPDATE(rate_minute,attempts) ON TABLE inference_ops.homolog_credentials TO service_role;

CREATE FUNCTION public.inference_homolog_telemetry(p_digest text,p_sample jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE station inference_ops.installations%ROWTYPE;
  rate timestamptz:=date_trunc('minute',statement_timestamp()); count_now integer;
BEGIN
  SELECT i.* INTO station FROM inference_ops.homolog_credentials k JOIN inference_ops.installations i
    USING(organization_id,installation_id)
  WHERE k.token_digest=p_digest AND k.enabled AND k.expires_at>statement_timestamp() AND i.enabled;
  IF NOT FOUND OR (station.organization_id,station.installation_id,station.host_id,station.vm_id)
    IS DISTINCT FROM (p_sample->>'organizationId',p_sample->>'installationId',p_sample->>'hostId',p_sample->>'vmId')
  THEN RETURN NULL; END IF;
  UPDATE inference_ops.homolog_credentials SET attempts=CASE WHEN rate_minute=rate THEN attempts+1 ELSE 1 END,rate_minute=rate
    WHERE token_digest=p_digest AND enabled AND expires_at>statement_timestamp()
      AND (rate_minute IS DISTINCT FROM rate OR attempts<12) RETURNING attempts INTO count_now;
  IF NOT FOUND THEN RETURN jsonb_build_object('limited',true); END IF;
  RETURN public.inference_ops_ingest(p_sample);
END;
$$;

CREATE FUNCTION public.inference_homolog_ready()
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
  SELECT EXISTS(SELECT 1 FROM inference_hybrid.homolog_scope s WHERE cardinality(s.camera_ids)=2);
$$;
REVOKE ALL ON FUNCTION public.inference_homolog_pair(text,text,text,text),
  public.inference_homolog_telemetry(text,jsonb),public.inference_homolog_ready() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.inference_homolog_pair(text,text,text,text),
  public.inference_homolog_telemetry(text,jsonb),public.inference_homolog_ready() TO service_role;
COMMIT;
