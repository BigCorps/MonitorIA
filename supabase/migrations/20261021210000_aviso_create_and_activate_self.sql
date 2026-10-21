-- Create + self-authorize + activate an Aviso in ONE database transaction.
-- Existing SMS/WhatsApp verification and native Push enrollment are never bypassed.
-- Any failed activation rolls back the rule and consent together.
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='45s';

CREATE OR REPLACE FUNCTION public.aviso_create_and_activate_self(
 p_org uuid,p_name text,p_code text,p_source text,p_camera uuid,
 p_scope text,p_channel text,p_cooldown integer,p_daily integer
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' SET lock_timeout TO '2s'
AS $body$
DECLARE
 v_uid uuid;
 v_ready boolean;
 v_channel_ready boolean;
 v_id uuid;
 v_status text;
BEGIN
 v_uid:=private.aviso_self_rule_actor(p_org);
 IF NOT EXISTS (
  SELECT 1 FROM public.organization_members m
  WHERE m.organization_id=p_org AND m.user_id=v_uid AND m.role IN ('owner','admin')
 ) THEN RAISE EXCEPTION 'aviso_rule_editor_required'; END IF;

 IF p_name IS NULL OR length(trim(p_name)) NOT BETWEEN 3 AND 100
  OR p_channel NOT IN ('push','sms','whatsapp')
  OR p_scope NOT IN ('all','camera')
  OR (p_scope='all' AND p_camera IS NOT NULL)
  OR (p_scope='camera' AND p_camera IS NULL)
  OR p_cooldown IS NULL OR p_cooldown NOT BETWEEN 0 AND 1440
  OR p_daily IS NULL OR p_daily NOT BETWEEN 0 AND 1000000
  OR NOT (
    (p_source='intelligent' AND p_code=ANY(ARRAY[
      'restricted_access','camera_low_quality','process_incomplete','session_long',
      'object_removed','opening_late','queue_excessive','establishment_opened',
      'establishment_closed','probable_child']))
    OR (p_source='operational' AND p_code=ANY(ARRAY[
      'camera_offline','agent_offline','storage_pressure','clip_failing','analysis_failing']))
  ) OR (p_code='probable_child' AND p_channel<>'push')
 THEN RAISE EXCEPTION 'aviso_rule_invalid'; END IF;

 IF p_camera IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM public.cameras c WHERE c.id=p_camera AND c.organization_id=p_org
 ) THEN RAISE EXCEPTION 'aviso_camera_invalid'; END IF;

 -- Preconditions are checked server-side: a configured delivery gate is
 -- distinct from channel consent. Never represent a draft as active.
 v_ready:=public.aviso_pilot_customer_ready(p_org);
 IF p_channel='push' THEN
  v_channel_ready:=EXISTS (
   SELECT 1 FROM public.aviso_push_bindings b
   JOIN private.aviso_push_devices pd ON pd.origin=b.origin AND pd.device_id=b.device_id
   JOIN auth.sessions s ON s.id=pd.session_id AND s.user_id=v_uid
   WHERE b.organization_id=p_org AND b.user_id=v_uid
     AND b.revoked_at IS NULL AND b.expires_at>clock_timestamp()
     AND pd.user_id=v_uid AND pd.organization_id=p_org
     AND pd.app_id=b.app_id AND pd.generation=b.generation
     AND pd.revoked_at IS NULL AND pd.expires_at>clock_timestamp()
     AND (s.not_after IS NULL OR s.not_after>clock_timestamp())
     AND (NOT private.user_effective_mfa_required(v_uid) OR s.aal='aal2')
  );
 ELSE
  v_channel_ready:=EXISTS (
   SELECT 1 FROM public.aviso_recipient_consents c
   WHERE c.organization_id=p_org AND c.user_id=v_uid AND c.channel=p_channel
    AND c.revoked_at IS NULL AND c.phone_verified_at IS NOT NULL
  );
 END IF;
 v_status:=CASE WHEN v_ready AND v_channel_ready THEN 'active' ELSE 'draft' END;

 -- Insert a safe draft first, then opt in only this authenticated user.
 -- Status becomes active only after authorization succeeds, atomically.
 INSERT INTO public.aviso_rules(
  organization_id,created_by,name,source_kind,alert_code,camera_id,
  camera_scope,channel,status,cooldown_minutes,daily_limit,monthly_credit_limit
 ) VALUES (
  p_org,v_uid,trim(p_name),p_source,p_code,p_camera,
  p_scope,p_channel,'draft',p_cooldown,p_daily,0
 ) RETURNING id INTO v_id;

 IF v_status='active' THEN
  IF public.aviso_set_self_rule_recipient(v_id,p_org,true) IS DISTINCT FROM true THEN
   RAISE EXCEPTION 'aviso_recipient_authorization_failed';
  END IF;
  UPDATE public.aviso_rules SET status='active' WHERE id=v_id AND organization_id=p_org;
 END IF;
 RETURN jsonb_build_object(
  'id',v_id,'status',v_status,
  'needsDeviceOrPhone',NOT v_channel_ready,'serviceReady',v_ready
 );
END $body$;

REVOKE ALL ON FUNCTION public.aviso_create_and_activate_self(
 uuid,text,text,text,uuid,text,text,integer,integer
) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.aviso_create_and_activate_self(
 uuid,text,text,text,uuid,text,text,integer,integer
) TO authenticated;
COMMIT;
