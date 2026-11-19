-- Private Android pilot. Pending: never applied automatically. No rows/authorization seeded.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';
CREATE TABLE IF NOT EXISTS public.android_agent_project_authorizations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  site_id uuid NOT NULL REFERENCES public.sites(id) ON DELETE RESTRICT,
  vip_project_id uuid REFERENCES public.vip_projects(id) ON DELETE RESTRICT,
  enabled boolean NOT NULL DEFAULT false,
  expires_at timestamptz NOT NULL,
  maximum_cameras smallint NOT NULL DEFAULT 1 CHECK (maximum_cameras BETWEEN 1 AND 2),
  camera_ids uuid[] NOT NULL CHECK (cardinality(camera_ids) BETWEEN 1 AND 2),
  second_camera_validated_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id,site_id),
  CHECK (cardinality(camera_ids) <= maximum_cameras),
  CHECK (maximum_cameras = 1 OR second_camera_validated_at IS NOT NULL),
  CHECK (expires_at > created_at)
);
ALTER TABLE public.android_agent_project_authorizations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.android_agent_project_authorizations FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.android_agent_project_authorizations TO service_role;
ALTER TABLE public.agents ADD COLUMN IF NOT EXISTS android_private boolean NOT NULL DEFAULT false;
ALTER TABLE public.agent_installation_keys
  ADD COLUMN IF NOT EXISTS installation_platform text NOT NULL DEFAULT 'desktop',
  ADD COLUMN IF NOT EXISTS android_authorization_id uuid REFERENCES public.android_agent_project_authorizations(id) ON DELETE RESTRICT;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.agent_installation_keys'::regclass AND conname='installation_android_policy') THEN
    ALTER TABLE public.agent_installation_keys ADD CONSTRAINT installation_android_policy CHECK (
      (installation_platform='desktop' AND android_authorization_id IS NULL) OR
      (installation_platform='android' AND android_authorization_id IS NOT NULL)
    );
  END IF;
END $$;
CREATE OR REPLACE FUNCTION private.guard_android_agent_marker()
RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
  IF OLD.android_private AND NOT NEW.android_private THEN RAISE EXCEPTION 'android identity cannot become legacy'; END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.guard_android_agent_marker() FROM PUBLIC,anon,authenticated;
DROP TRIGGER IF EXISTS guard_android_agent_marker ON public.agents;
CREATE TRIGGER guard_android_agent_marker BEFORE UPDATE ON public.agents FOR EACH ROW EXECUTE FUNCTION private.guard_android_agent_marker();
CREATE OR REPLACE FUNCTION private.guard_android_installation_policy()
RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
  IF NEW.installation_platform IS DISTINCT FROM OLD.installation_platform OR NEW.android_authorization_id IS DISTINCT FROM OLD.android_authorization_id THEN
    RAISE EXCEPTION 'installation platform binding immutable' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.guard_android_installation_policy() FROM PUBLIC,anon,authenticated;
DROP TRIGGER IF EXISTS guard_android_installation_policy ON public.agent_installation_keys;
CREATE TRIGGER guard_android_installation_policy BEFORE UPDATE ON public.agent_installation_keys FOR EACH ROW EXECUTE FUNCTION private.guard_android_installation_policy();

CREATE OR REPLACE FUNCTION public.pair_android_private_agent(
  p_code_hash text,p_token_hash text,p_key_id text,p_public_key_pem text,p_architecture text,p_version text
) RETURNS TABLE(agent_id uuid)
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' SET lock_timeout='3s' SET statement_timeout='15s' AS $$
DECLARE
  code public.agent_pairing_codes%rowtype;
  policy public.android_agent_project_authorizations%rowtype;
  paired record;
  camera uuid;
BEGIN
  IF p_version NOT IN ('0.2.0-private','0.2.1-private') OR p_key_id !~ '^[a-f0-9]{64}$' OR length(p_public_key_pem) NOT BETWEEN 80 AND 1024 THEN
    RAISE EXCEPTION 'invalid android identity';
  END IF;
  -- Pairing is rare. Coordinate with unchanged legacy UPDATE/INSERT statements,
  -- including a second code for the same empty site. Short timeout; no network/AI in transaction.
  SELECT pc.* INTO code FROM public.agent_pairing_codes pc WHERE pc.code_hash=p_code_hash FOR UPDATE;
  LOCK TABLE public.agents IN SHARE ROW EXCLUSIVE MODE;
  IF code.id IS NULL OR code.revoked_at IS NOT NULL THEN RAISE EXCEPTION 'pairing not authorized'; END IF;
  SELECT a.* INTO policy FROM public.android_agent_project_authorizations a
    WHERE a.organization_id=code.organization_id AND a.site_id=code.site_id FOR UPDATE;
  IF policy.id IS NULL OR NOT policy.enabled OR policy.expires_at<=now() THEN RAISE EXCEPTION 'android project not authorized'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.sites s WHERE s.id=policy.site_id AND s.organization_id=policy.organization_id) THEN RAISE EXCEPTION 'site organization mismatch'; END IF;
  IF policy.vip_project_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.vip_projects v WHERE v.id=policy.vip_project_id AND v.organization_id=policy.organization_id) THEN RAISE EXCEPTION 'project organization mismatch'; END IF;
  IF (SELECT count(DISTINCT id) FROM unnest(policy.camera_ids) AS id) <> cardinality(policy.camera_ids) THEN RAISE EXCEPTION 'duplicate camera'; END IF;
  FOREACH camera IN ARRAY policy.camera_ids LOOP
    IF NOT EXISTS(SELECT 1 FROM public.cameras c WHERE c.id=camera AND c.organization_id=policy.organization_id AND c.site_id=policy.site_id) THEN RAISE EXCEPTION 'camera organization mismatch'; END IF;
  END LOOP;
  IF code.camera_id IS NOT NULL AND NOT code.camera_id=ANY(policy.camera_ids) THEN RAISE EXCEPTION 'camera not authorized'; END IF;
  -- Lost response: device persisted the same bearer and key BEFORE sending the first request.
  -- No token replacement, new grant or reactivation, even if the old code has since expired.
  IF code.used_at IS NOT NULL THEN
    IF EXISTS(SELECT 1 FROM public.agents a JOIN public.agent_installation_keys k ON k.agent_id=a.id
      WHERE a.id=code.used_by_agent_id AND a.agent_token_hash=p_token_hash AND a.status<>'disabled'
        AND k.key_id=p_key_id AND k.public_key_pem=p_public_key_pem AND k.installation_platform='android' AND k.android_authorization_id=policy.id) THEN
      RETURN QUERY SELECT code.used_by_agent_id; RETURN;
    END IF;
    RAISE EXCEPTION 'pairing already used';
  END IF;
  IF code.expires_at<=now() THEN RAISE EXCEPTION 'pairing expired'; END IF;
  -- Do not silently replace a desktop installation or its cameras in a private Android pilot.
  IF EXISTS(SELECT 1 FROM public.agents a WHERE a.organization_id=policy.organization_id AND a.site_id=policy.site_id AND a.status<>'disabled') THEN
    RAISE EXCEPTION 'site already has active installation';
  END IF;
  SELECT * INTO paired FROM public.consume_agent_pairing_code(p_code_hash,'MonitorIA Android privado',p_token_hash,'android',p_architecture,p_version,'{}'::jsonb);
  UPDATE public.agents a SET android_private=true WHERE a.id=paired.agent_id;
  INSERT INTO public.agent_installation_keys(agent_id,key_id,public_key_pem,installation_platform,android_authorization_id)
    VALUES(paired.agent_id,p_key_id,p_public_key_pem,'android',policy.id);
  FOREACH camera IN ARRAY policy.camera_ids LOOP
    INSERT INTO public.agent_cameras(agent_id,camera_id,enabled) VALUES(paired.agent_id,camera,true)
      ON CONFLICT ON CONSTRAINT agent_cameras_pkey DO UPDATE SET enabled=true;
  END LOOP;
  RETURN QUERY SELECT paired.agent_id::uuid;
END $$;
REVOKE ALL ON FUNCTION public.pair_android_private_agent(text,text,text,text,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.pair_android_private_agent(text,text,text,text,text,text) TO service_role;
COMMENT ON TABLE public.android_agent_project_authorizations IS 'Private Android project/site authorization; empty and OFF. Operator-reviewed provisioning only; second camera needs physical PDV validation.';
COMMIT;
