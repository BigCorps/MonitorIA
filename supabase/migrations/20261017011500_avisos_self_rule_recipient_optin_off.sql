-- Avisos: explicit, user-owned rule opt-in, with durable audit.
-- The existing rules remain draft/paused. No worker, cron, outbound messages or billing.
CREATE TABLE IF NOT EXISTS private.aviso_rule_recipient_audit (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 rule_id uuid NOT NULL,
 organization_id uuid NOT NULL,
 user_id uuid NOT NULL,
 action text NOT NULL CHECK(action IN ('authorized','revoked')),
 occurred_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE private.aviso_rule_recipient_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.aviso_rule_recipient_audit FROM PUBLIC,anon,authenticated,service_role;
CREATE INDEX IF NOT EXISTS aviso_rule_recipient_audit_lookup
 ON private.aviso_rule_recipient_audit(organization_id,user_id,occurred_at DESC);

-- Same-identity reauthorization after revocation can renew the consent time.
-- Identity and ordinary consent timestamps remain immutable.
CREATE OR REPLACE FUNCTION private.aviso_recipient_integrity()
RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.aviso_rules WHERE id=NEW.rule_id AND organization_id=NEW.organization_id)
 OR NOT EXISTS(SELECT 1 FROM public.organization_members WHERE organization_id=NEW.organization_id AND user_id=NEW.user_id)
 THEN RAISE EXCEPTION 'recipient_context_invalid'; END IF;
 IF TG_OP='UPDATE' AND
  (NEW.rule_id,NEW.organization_id,NEW.user_id) IS DISTINCT FROM
  (OLD.rule_id,OLD.organization_id,OLD.user_id)
 THEN RAISE EXCEPTION 'recipient_identity_immutable'; END IF;
 IF TG_OP='UPDATE' AND NEW.consented_at IS DISTINCT FROM OLD.consented_at
 AND NOT (OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS NULL AND NEW.consented_at > OLD.consented_at)
 THEN RAISE EXCEPTION 'recipient_consent_timestamp_immutable'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.aviso_recipient_integrity() FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION private.aviso_rule_recipient_audit_change()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF TG_OP='INSERT' THEN
  INSERT INTO private.aviso_rule_recipient_audit(rule_id,organization_id,user_id,action)
   VALUES(NEW.rule_id,NEW.organization_id,NEW.user_id,'authorized');
 ELSIF TG_OP='UPDATE' THEN
  IF NEW.revoked_at IS DISTINCT FROM OLD.revoked_at THEN
   INSERT INTO private.aviso_rule_recipient_audit(rule_id,organization_id,user_id,action)
   VALUES(NEW.rule_id,NEW.organization_id,NEW.user_id,
    CASE WHEN NEW.revoked_at IS NULL THEN 'authorized' ELSE 'revoked' END);
  END IF;
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.aviso_rule_recipient_audit_change() FROM PUBLIC,anon,authenticated;
DROP TRIGGER IF EXISTS aviso_rule_recipient_audit_change ON public.aviso_rule_recipients;
CREATE TRIGGER aviso_rule_recipient_audit_change
 AFTER INSERT OR UPDATE OF revoked_at,consented_at ON public.aviso_rule_recipients
 FOR EACH ROW EXECUTE FUNCTION private.aviso_rule_recipient_audit_change();

CREATE INDEX IF NOT EXISTS aviso_rule_recipients_self_active
 ON public.aviso_rule_recipients(organization_id,user_id,rule_id) WHERE revoked_at IS NULL;

-- A customer's consent does not silently follow an administrator's change of
-- event, camera or channel. A materially different rule needs a new opt-in.
CREATE OR REPLACE FUNCTION private.aviso_revoke_rule_recipients_on_change()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $aviso_body$
BEGIN
 IF (OLD.alert_code,OLD.source_kind,OLD.camera_id,OLD.camera_scope,OLD.channel)
 IS DISTINCT FROM
 (NEW.alert_code,NEW.source_kind,NEW.camera_id,NEW.camera_scope,NEW.channel) THEN
  UPDATE public.aviso_rule_recipients SET revoked_at=clock_timestamp()
   WHERE rule_id=NEW.id AND organization_id=NEW.organization_id AND revoked_at IS NULL;
 END IF;
 RETURN NEW;
END $aviso_body$;
REVOKE ALL ON FUNCTION private.aviso_revoke_rule_recipients_on_change() FROM PUBLIC,anon,authenticated;
DROP TRIGGER IF EXISTS aviso_revoke_rule_recipients_on_change ON public.aviso_rules;
CREATE TRIGGER aviso_revoke_rule_recipients_on_change
 AFTER UPDATE OF alert_code,source_kind,camera_id,camera_scope,channel
 ON public.aviso_rules FOR EACH ROW
 EXECUTE FUNCTION private.aviso_revoke_rule_recipients_on_change();

CREATE OR REPLACE FUNCTION private.aviso_self_rule_actor(p_org uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET lock_timeout='2s' AS $$
DECLARE v_user uuid:=auth.uid();v_session text:=auth.jwt()->>'session_id';
BEGIN
 IF v_user IS NULL OR p_org IS NULL OR v_session IS NULL OR
    v_session !~ '^[0-9a-fA-F-]{36}$' OR
    NOT public.current_session_meets_mfa_policy() OR
    NOT EXISTS(SELECT 1 FROM auth.sessions WHERE id=v_session::uuid AND user_id=v_user
     AND (not_after IS NULL OR not_after>clock_timestamp())) OR
    NOT EXISTS(SELECT 1 FROM public.organization_members WHERE organization_id=p_org AND user_id=v_user)
 THEN RAISE EXCEPTION 'aviso_recipient_authorization_required'; END IF;
 RETURN v_user;
END $$;
REVOKE ALL ON FUNCTION private.aviso_self_rule_actor(uuid) FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.aviso_self_rule_recipients(p_org uuid)
RETURNS uuid[] LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET lock_timeout='2s' AS $$
DECLARE v_user uuid; v_ids uuid[];
BEGIN
 v_user:=private.aviso_self_rule_actor(p_org);
 SELECT coalesce(array_agg(rr.rule_id ORDER BY rr.rule_id),ARRAY[]::uuid[])
 INTO v_ids FROM public.aviso_rule_recipients rr
 JOIN public.aviso_rules rule ON rule.id=rr.rule_id AND rule.organization_id=p_org
 WHERE rr.organization_id=p_org AND rr.user_id=v_user AND rr.revoked_at IS NULL;
 RETURN v_ids;
END $$;
REVOKE ALL ON FUNCTION public.aviso_self_rule_recipients(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.aviso_self_rule_recipients(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.aviso_set_self_rule_recipient(p_rule uuid,p_org uuid,p_enable boolean)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET lock_timeout='2s' AS $$
DECLARE v_user uuid; v_channel text;
BEGIN
 v_user:=private.aviso_self_rule_actor(p_org);
 IF p_rule IS NULL OR p_enable IS NULL THEN RAISE EXCEPTION 'aviso_rule_invalid'; END IF;
 SELECT channel INTO v_channel FROM public.aviso_rules
 WHERE id=p_rule AND organization_id=p_org FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'aviso_rule_not_found'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('aviso-rule-recipient:'||p_rule::text||':'||v_user::text,0));
 IF p_enable THEN
  IF v_channel IN ('sms','whatsapp') AND NOT EXISTS(
   SELECT 1 FROM public.aviso_recipient_consents c
   WHERE c.organization_id=p_org AND c.user_id=v_user AND c.channel=v_channel
    AND c.revoked_at IS NULL AND c.phone_verified_at IS NOT NULL
  ) THEN RAISE EXCEPTION 'aviso_phone_channel_not_authorized'; END IF;
  INSERT INTO public.aviso_rule_recipients(rule_id,organization_id,user_id,consented_at,revoked_at)
   VALUES(p_rule,p_org,v_user,clock_timestamp(),NULL)
   ON CONFLICT(rule_id,user_id) DO UPDATE SET
    revoked_at=NULL,
    consented_at=CASE WHEN public.aviso_rule_recipients.revoked_at IS NOT NULL
      THEN clock_timestamp() ELSE public.aviso_rule_recipients.consented_at END
   WHERE public.aviso_rule_recipients.revoked_at IS NOT NULL;
 ELSE
  UPDATE public.aviso_rule_recipients SET revoked_at=clock_timestamp()
   WHERE rule_id=p_rule AND organization_id=p_org AND user_id=v_user AND revoked_at IS NULL;
 END IF;
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.aviso_set_self_rule_recipient(uuid,uuid,boolean) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.aviso_set_self_rule_recipient(uuid,uuid,boolean) TO authenticated;
