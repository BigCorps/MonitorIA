-- Avisos: configuration-only schema. No delivery, subscription, outbox, payments or financial helpers.
-- SAFE SCOPE: drafts/paused rules + spending-limit preferences + session-validated active org.
-- Existing legacy migration 20261015163000 remains UNAPPLIED; reconcile history before future full engine installation.
SET lock_timeout TO '3s';
SET statement_timeout TO '45s';

CREATE TABLE IF NOT EXISTS public.aviso_rules (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
 created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
 name text NOT NULL CHECK (length(btrim(name)) BETWEEN 3 AND 100),
 source_kind text NOT NULL CHECK (source_kind IN ('intelligent','operational')),
 alert_code text NOT NULL CHECK (alert_code IN
 ('restricted_access','camera_low_quality','process_incomplete','session_long','object_removed','opening_late','queue_excessive',
  'camera_offline','agent_offline','storage_pressure','clip_failing','analysis_failing')),
 camera_id uuid REFERENCES public.cameras(id) ON DELETE SET NULL,
 camera_scope text NOT NULL DEFAULT 'all' CHECK (camera_scope IN ('all','camera')),
 channel text NOT NULL CHECK (channel IN ('push','sms','whatsapp')),
 status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','paused')),
 cooldown_minutes integer NOT NULL DEFAULT 30 CHECK (cooldown_minutes BETWEEN 5 AND 1440),
 daily_limit integer NOT NULL DEFAULT 3 CHECK (daily_limit BETWEEN 1 AND 30),
 monthly_credit_limit integer NOT NULL DEFAULT 0 CHECK (monthly_credit_limit BETWEEN 0 AND 10000),
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 CONSTRAINT aviso_camera_scope CHECK
   ((camera_scope='all' AND camera_id IS NULL) OR
    (camera_scope='camera' AND (camera_id IS NOT NULL OR status='paused'))),
 CONSTRAINT aviso_code_kind CHECK
   ((source_kind='intelligent' AND alert_code IN ('restricted_access','camera_low_quality','process_incomplete','session_long','object_removed','opening_late','queue_excessive')) OR
    (source_kind='operational' AND alert_code IN ('camera_offline','agent_offline','storage_pressure','clip_failing','analysis_failing'))),
 CONSTRAINT aviso_push_free CHECK (channel<>'push' OR monthly_credit_limit=0),
 CONSTRAINT aviso_paid_budget CHECK (channel='push' OR monthly_credit_limit>=1)
);
CREATE UNIQUE INDEX IF NOT EXISTS aviso_rules_org_id_uq ON public.aviso_rules(organization_id,id);
CREATE INDEX IF NOT EXISTS aviso_rules_org_idx ON public.aviso_rules(organization_id,created_at DESC);
CREATE INDEX IF NOT EXISTS aviso_rules_match_idx ON public.aviso_rules(organization_id,source_kind,alert_code,camera_id) WHERE status='draft';

CREATE OR REPLACE FUNCTION private.check_aviso_camera_ownership()
RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
 IF TG_OP='UPDATE' AND
    (NEW.organization_id IS DISTINCT FROM OLD.organization_id
     OR (NEW.created_by IS DISTINCT FROM OLD.created_by AND NEW.created_by IS NOT NULL))
 THEN RAISE EXCEPTION 'aviso_rule_owner_immutable' USING ERRCODE='23514'; END IF;
 IF TG_OP='UPDATE' AND OLD.camera_scope='camera' AND OLD.camera_id IS NOT NULL
    AND NEW.camera_id IS NULL AND NEW.camera_scope='camera'
 THEN NEW.status:='paused'; END IF;
 IF NEW.camera_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.cameras c WHERE c.id=NEW.camera_id AND c.organization_id=NEW.organization_id
 ) THEN RAISE EXCEPTION 'camera_outside_organization' USING ERRCODE='23514'; END IF;
 NEW.updated_at:=clock_timestamp();
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS check_aviso_camera_ownership ON public.aviso_rules;
CREATE TRIGGER check_aviso_camera_ownership BEFORE INSERT OR UPDATE ON public.aviso_rules
 FOR EACH ROW EXECUTE FUNCTION private.check_aviso_camera_ownership();
REVOKE ALL ON FUNCTION private.check_aviso_camera_ownership() FROM PUBLIC,anon,authenticated;

ALTER TABLE public.aviso_rules ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS aviso_rules_member_select ON public.aviso_rules;
CREATE POLICY aviso_rules_member_select ON public.aviso_rules FOR SELECT TO authenticated
 USING (private.is_org_member(organization_id) AND (SELECT public.current_session_meets_mfa_policy()));
DROP POLICY IF EXISTS aviso_rules_admin_insert ON public.aviso_rules;
CREATE POLICY aviso_rules_admin_insert ON public.aviso_rules FOR INSERT TO authenticated
 WITH CHECK (created_by=(SELECT auth.uid()) AND
  private.has_org_role(organization_id,ARRAY['owner'::public.organization_role,'admin'::public.organization_role])
  AND (SELECT public.current_session_meets_mfa_policy()));
DROP POLICY IF EXISTS aviso_rules_admin_update ON public.aviso_rules;
CREATE POLICY aviso_rules_admin_update ON public.aviso_rules FOR UPDATE TO authenticated
 USING (private.has_org_role(organization_id,ARRAY['owner'::public.organization_role,'admin'::public.organization_role])
  AND (SELECT public.current_session_meets_mfa_policy()))
 WITH CHECK (private.has_org_role(organization_id,ARRAY['owner'::public.organization_role,'admin'::public.organization_role])
  AND (SELECT public.current_session_meets_mfa_policy()));
DROP POLICY IF EXISTS aviso_rules_admin_delete ON public.aviso_rules;
CREATE POLICY aviso_rules_admin_delete ON public.aviso_rules FOR DELETE TO authenticated
 USING (private.has_org_role(organization_id,ARRAY['owner'::public.organization_role,'admin'::public.organization_role])
  AND (SELECT public.current_session_meets_mfa_policy()));
REVOKE ALL ON public.aviso_rules FROM PUBLIC,anon,authenticated;
GRANT SELECT,DELETE ON public.aviso_rules TO authenticated;
GRANT INSERT (organization_id,created_by,name,source_kind,alert_code,camera_id,camera_scope,
 channel,status,cooldown_minutes,daily_limit,monthly_credit_limit,updated_at) ON public.aviso_rules TO authenticated;
GRANT UPDATE (name,source_kind,alert_code,camera_id,camera_scope,channel,status,
 cooldown_minutes,daily_limit,monthly_credit_limit,updated_at) ON public.aviso_rules TO authenticated;

CREATE TABLE IF NOT EXISTS public.aviso_organization_limits (
 organization_id uuid PRIMARY KEY REFERENCES public.organizations(id) ON DELETE CASCADE,
 monthly_credit_cap integer NOT NULL DEFAULT 0 CHECK(monthly_credit_cap BETWEEN 0 AND 10000),
 daily_paid_message_cap integer NOT NULL DEFAULT 0 CHECK(daily_paid_message_cap BETWEEN 0 AND 100),
 updated_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE OR REPLACE FUNCTION private.aviso_limits_immutable_org()
RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
 IF NEW.organization_id IS DISTINCT FROM OLD.organization_id
 THEN RAISE EXCEPTION 'aviso_budget_owner_immutable' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS aviso_limits_immutable_org ON public.aviso_organization_limits;
CREATE TRIGGER aviso_limits_immutable_org BEFORE UPDATE ON public.aviso_organization_limits
 FOR EACH ROW EXECUTE FUNCTION private.aviso_limits_immutable_org();
REVOKE ALL ON FUNCTION private.aviso_limits_immutable_org() FROM PUBLIC,anon,authenticated;
ALTER TABLE public.aviso_organization_limits ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS aviso_limits_member_select ON public.aviso_organization_limits;
CREATE POLICY aviso_limits_member_select ON public.aviso_organization_limits FOR SELECT TO authenticated
 USING (private.is_org_member(organization_id) AND (SELECT public.current_session_meets_mfa_policy()));
DROP POLICY IF EXISTS aviso_limits_admin_insert ON public.aviso_organization_limits;
CREATE POLICY aviso_limits_admin_insert ON public.aviso_organization_limits FOR INSERT TO authenticated
 WITH CHECK (updated_by=(SELECT auth.uid()) AND
  private.has_org_role(organization_id,ARRAY['owner'::public.organization_role,'admin'::public.organization_role])
  AND (SELECT public.current_session_meets_mfa_policy()));
DROP POLICY IF EXISTS aviso_limits_admin_update ON public.aviso_organization_limits;
CREATE POLICY aviso_limits_admin_update ON public.aviso_organization_limits FOR UPDATE TO authenticated
 USING (private.has_org_role(organization_id,ARRAY['owner'::public.organization_role,'admin'::public.organization_role])
  AND (SELECT public.current_session_meets_mfa_policy()))
 WITH CHECK (updated_by=(SELECT auth.uid()) AND
  private.has_org_role(organization_id,ARRAY['owner'::public.organization_role,'admin'::public.organization_role])
  AND (SELECT public.current_session_meets_mfa_policy()));
REVOKE ALL ON public.aviso_organization_limits FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.aviso_organization_limits TO authenticated;
GRANT INSERT (organization_id,monthly_credit_cap,daily_paid_message_cap,updated_by,updated_at)
 ON public.aviso_organization_limits TO authenticated;
GRANT UPDATE (monthly_credit_cap,daily_paid_message_cap,updated_by,updated_at)
 ON public.aviso_organization_limits TO authenticated;

-- Securely retain an explicit selection for members of multiple organizations.
CREATE TABLE IF NOT EXISTS private.aviso_active_context (
 session_id uuid PRIMARY KEY REFERENCES auth.sessions(id) ON DELETE CASCADE,
 user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
 organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE
);
ALTER TABLE private.aviso_active_context ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.aviso_active_context FROM PUBLIC,anon,authenticated,service_role;
CREATE OR REPLACE FUNCTION public.aviso_select_organization(p_organization uuid DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET lock_timeout='2s' AS $$
DECLARE uid uuid:=auth.uid(); sid uuid:=(auth.jwt()->>'session_id')::uuid; org uuid;
BEGIN
 IF uid IS NULL OR sid IS NULL OR NOT public.current_session_meets_mfa_policy() OR
    NOT EXISTS(SELECT 1 FROM auth.sessions WHERE id=sid AND user_id=uid AND
      (not_after IS NULL OR not_after>clock_timestamp()))
 THEN RAISE EXCEPTION 'authentication_required'; END IF;
 IF p_organization IS NOT NULL THEN
   IF NOT EXISTS(SELECT 1 FROM public.organization_members
      WHERE organization_id=p_organization AND user_id=uid)
   THEN RAISE EXCEPTION 'organization_not_authorized'; END IF;
   INSERT INTO private.aviso_active_context(session_id,user_id,organization_id)
   VALUES(sid,uid,p_organization)
   ON CONFLICT(session_id) DO UPDATE SET organization_id=excluded.organization_id;
 END IF;
 SELECT c.organization_id INTO org FROM private.aviso_active_context c
 WHERE c.session_id=sid AND c.user_id=uid AND
 EXISTS(SELECT 1 FROM public.organization_members m
    WHERE m.organization_id=c.organization_id AND m.user_id=uid);
 RETURN org;
END $$;
REVOKE ALL ON FUNCTION public.aviso_select_organization(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.aviso_select_organization(uuid) TO authenticated;

-- Important: no functions on assistant_* are replaced here.
-- Neither an 'active' status nor any SMS/WhatsApp/Push dispatch schema is created here.
