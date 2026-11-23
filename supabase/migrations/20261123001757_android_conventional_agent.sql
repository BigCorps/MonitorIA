BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE public.agents ADD COLUMN android_conventional boolean NOT NULL DEFAULT false;
ALTER TABLE public.agents ADD CONSTRAINT agents_one_android_identity
  CHECK (NOT (android_private AND android_conventional));
ALTER TABLE public.agent_installation_keys DROP CONSTRAINT installation_android_policy;
ALTER TABLE public.agent_installation_keys ADD CONSTRAINT installation_android_policy CHECK (
  (installation_platform IN ('desktop', 'android-conventional') AND android_authorization_id IS NULL) OR
  (installation_platform = 'android' AND android_authorization_id IS NOT NULL)
);

CREATE FUNCTION private.guard_android_conventional_marker()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF OLD.android_conventional AND NOT NEW.android_conventional THEN
    RAISE EXCEPTION 'android identity cannot become legacy';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.guard_android_conventional_marker() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER guard_android_conventional_marker BEFORE UPDATE ON public.agents
  FOR EACH ROW EXECUTE FUNCTION private.guard_android_conventional_marker();

CREATE FUNCTION public.pair_android_conventional_agent(
  p_code_hash text, p_token_hash text, p_key_id text, p_public_key_pem text, p_architecture text
) RETURNS TABLE(agent_id uuid)
LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' SET lock_timeout = '3s' SET statement_timeout = '15s' AS $$
DECLARE
  code public.agent_pairing_codes%ROWTYPE;
  paired record;
  camera_ids uuid[];
BEGIN
  IF p_key_id !~ '^[a-f0-9]{64}$' OR length(p_public_key_pem) NOT BETWEEN 80 AND 1024 THEN
    RAISE EXCEPTION 'invalid android identity';
  END IF;

  SELECT pc.* INTO code FROM public.agent_pairing_codes pc WHERE pc.code_hash = p_code_hash FOR UPDATE;
  IF code.id IS NULL OR code.revoked_at IS NOT NULL THEN RAISE EXCEPTION 'pairing not authorized'; END IF;
  IF code.used_at IS NOT NULL THEN
    IF EXISTS (
      SELECT 1 FROM public.agents a JOIN public.agent_installation_keys k ON k.agent_id = a.id
      WHERE a.id = code.used_by_agent_id AND a.organization_id = code.organization_id AND a.site_id = code.site_id
        AND a.agent_token_hash = p_token_hash AND a.status <> 'disabled' AND a.android_conventional
        AND k.key_id = p_key_id AND k.public_key_pem = p_public_key_pem AND k.installation_platform = 'android-conventional'
    ) THEN
      RETURN QUERY SELECT code.used_by_agent_id;
      RETURN;
    END IF;
    RAISE EXCEPTION 'pairing already used';
  END IF;
  IF code.expires_at <= now() THEN RAISE EXCEPTION 'pairing expired'; END IF;

  -- The legacy pairing RPC replaces the site's active Agent. This channel
  -- only enrolls an unused site and shares the private pilot's lock order.
  LOCK TABLE public.agents IN SHARE ROW EXCLUSIVE MODE;
  IF NOT EXISTS (SELECT 1 FROM public.sites s WHERE s.id = code.site_id AND s.organization_id = code.organization_id)
    OR EXISTS (SELECT 1 FROM public.agents a
      WHERE a.organization_id = code.organization_id AND a.site_id = code.site_id AND a.status <> 'disabled')
    OR EXISTS (SELECT 1 FROM public.android_agent_project_authorizations a
      WHERE a.organization_id = code.organization_id AND a.site_id = code.site_id)
  THEN RAISE EXCEPTION 'site unavailable'; END IF;

  SELECT array_agg(c.id) INTO camera_ids FROM (
    SELECT camera.id FROM public.cameras camera
    WHERE camera.organization_id = code.organization_id AND camera.site_id = code.site_id
      AND (code.camera_id IS NULL OR camera.id = code.camera_id)
    ORDER BY camera.id LIMIT 3 FOR SHARE
  ) c;
  IF coalesce(cardinality(camera_ids), 0) NOT BETWEEN 1 AND 2 THEN
    RAISE EXCEPTION 'one or two authorized cameras are required';
  END IF;
  SELECT * INTO STRICT paired FROM public.consume_agent_pairing_code(
    p_code_hash, 'MonitorIA Android', p_token_hash, 'android', p_architecture, '0.3.0', '{}'::jsonb);
  UPDATE public.agents a SET android_conventional = true WHERE a.id = paired.agent_id;
  INSERT INTO public.agent_installation_keys (agent_id, key_id, public_key_pem, installation_platform)
    VALUES (paired.agent_id, p_key_id, p_public_key_pem, 'android-conventional');
  INSERT INTO public.agent_cameras (agent_id, camera_id, enabled)
    SELECT paired.agent_id, authorized_camera, true FROM unnest(camera_ids) AS authorized_camera
    ON CONFLICT ON CONSTRAINT agent_cameras_pkey DO NOTHING;
  RETURN QUERY SELECT paired.agent_id::uuid;
END $$;
REVOKE ALL ON FUNCTION public.pair_android_conventional_agent(text,text,text,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pair_android_conventional_agent(text,text,text,text,text) TO service_role;

CREATE FUNCTION public.claim_android_monitoria_clip_request(
  p_agent_id uuid, p_organization_id uuid, p_site_id uuid, p_camera_ids uuid[]
) RETURNS TABLE(
  request_id uuid, asset_id uuid, event_id uuid, camera_id uuid, agent_event_id uuid, storage_path text,
  clip_starts_at timestamptz, clip_ends_at timestamptz, duration_seconds integer, attempt_count integer, claim_token uuid
)
LANGUAGE sql SECURITY INVOKER SET search_path = '' AS $$
  WITH next_request AS (
    SELECT req.id FROM public.clip_generation_requests req
    JOIN public.agent_cameras link ON link.agent_id = req.agent_id AND link.camera_id = req.camera_id AND link.enabled
    JOIN public.cameras camera ON camera.id = req.camera_id AND camera.organization_id = p_organization_id AND camera.site_id = p_site_id
    JOIN public.camera_entitlements rights ON rights.camera_id = req.camera_id AND rights.organization_id = p_organization_id
    WHERE req.agent_id = p_agent_id AND req.organization_id = p_organization_id
      AND (p_camera_ids IS NULL OR req.camera_id = ANY(p_camera_ids))
      AND rights.monitoring_allowed AND rights.clip_enabled
      AND ((req.status = 'pending' AND coalesce(req.next_attempt_at, req.created_at) <= now())
        OR (req.status = 'uploading' AND req.claim_expires_at <= now()))
    ORDER BY coalesce(req.next_attempt_at, req.created_at), req.created_at, req.id
    LIMIT 1
    FOR UPDATE OF req SKIP LOCKED
  )
  UPDATE public.clip_generation_requests req
  SET status = 'uploading', claim_token = gen_random_uuid(), claimed_at = now(),
      claim_expires_at = now() + interval '15 minutes', upload_expires_at = NULL,
      attempt_count = req.attempt_count + 1, error_code = NULL, error_message = NULL, next_attempt_at = NULL, updated_at = now()
  FROM next_request
  WHERE req.id = next_request.id
  RETURNING req.id, req.storage_asset_id, req.event_id, req.camera_id, req.agent_event_id, req.storage_path,
    req.clip_starts_at, req.clip_ends_at, req.duration_seconds, req.attempt_count, req.claim_token
$$;
REVOKE ALL ON FUNCTION public.claim_android_monitoria_clip_request(uuid,uuid,uuid,uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_android_monitoria_clip_request(uuid,uuid,uuid,uuid[]) TO service_role;
COMMIT;
