-- MonitorIA Avisos: tenant-isolated production pilot. Installs while ALL dispatch/billing are OFF.
-- Does not set a runtime gate, activate rules, or schedule/send any message.
CREATE TABLE IF NOT EXISTS private.aviso_pilot_allowlist (
 organization_id uuid PRIMARY KEY REFERENCES public.organizations(id) ON DELETE CASCADE,
 enabled boolean NOT NULL DEFAULT false,
 max_daily_messages integer NOT NULL DEFAULT 3 CHECK(max_daily_messages BETWEEN 1 AND 10),
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE private.aviso_pilot_allowlist ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.aviso_pilot_allowlist FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION private.aviso_pilot_dispatch_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET lock_timeout='2s' AS $pilot$
DECLARE quota integer; used integer;
BEGIN
 SELECT p.max_daily_messages INTO quota FROM private.aviso_pilot_allowlist p
 WHERE p.organization_id=NEW.organization_id AND p.enabled=true FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'aviso_pilot_organization_not_authorized' USING ERRCODE='23514'; END IF;
 SELECT count(*) INTO used FROM public.aviso_dispatches d
 WHERE d.organization_id=NEW.organization_id
 AND d.created_at>=date_trunc('day',clock_timestamp() AT TIME ZONE 'America/Sao_Paulo') AT TIME ZONE 'America/Sao_Paulo'
 AND d.status NOT IN ('failed','blocked','refunded');
 IF used>=quota THEN RAISE EXCEPTION 'aviso_pilot_daily_cap' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $pilot$;
REVOKE ALL ON FUNCTION private.aviso_pilot_dispatch_guard() FROM PUBLIC,anon,authenticated,service_role;
DROP TRIGGER IF EXISTS aviso_pilot_dispatch_guard ON public.aviso_dispatches;
CREATE TRIGGER aviso_pilot_dispatch_guard
BEFORE INSERT ON public.aviso_dispatches FOR EACH ROW
EXECUTE FUNCTION private.aviso_pilot_dispatch_guard();

-- Only prepare the single company where an authenticated customer has independently
-- verified both paid channels. Prepared != enabled. No cross-tenant startup.
DO $pilot_bootstrap$
DECLARE n integer;
BEGIN
 SELECT count(*) INTO n FROM (
  SELECT organization_id FROM public.aviso_recipient_consents
  WHERE revoked_at IS NULL AND phone_verified_at IS NOT NULL
  GROUP BY organization_id HAVING count(DISTINCT channel)=2
 ) q;
 IF n=1 THEN
  INSERT INTO private.aviso_pilot_allowlist(organization_id,enabled,max_daily_messages)
  SELECT organization_id,false,3 FROM public.aviso_recipient_consents
  WHERE revoked_at IS NULL AND phone_verified_at IS NOT NULL
  GROUP BY organization_id HAVING count(DISTINCT channel)=2
  ON CONFLICT(organization_id) DO NOTHING;
 END IF;
END $pilot_bootstrap$;

-- Do not allow a rule to become active outside an explicitly enabled pilot.
CREATE OR REPLACE FUNCTION private.aviso_pilot_rule_gate()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $rule$
BEGIN
 IF NEW.status='active' AND NOT EXISTS(
   SELECT 1 FROM private.aviso_pilot_allowlist p
   WHERE p.organization_id=NEW.organization_id AND p.enabled=true
 ) THEN RAISE EXCEPTION 'aviso_pilot_rule_not_authorized' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $rule$;
REVOKE ALL ON FUNCTION private.aviso_pilot_rule_gate() FROM PUBLIC,anon,authenticated,service_role;
DROP TRIGGER IF EXISTS aviso_pilot_rule_gate ON public.aviso_rules;
CREATE TRIGGER aviso_pilot_rule_gate
BEFORE INSERT OR UPDATE OF status ON public.aviso_rules
FOR EACH ROW EXECUTE FUNCTION private.aviso_pilot_rule_gate();

-- Service-only status: allows production worker to check private gates via
-- Supabase REST without exposing the private schema to PostgREST.
CREATE OR REPLACE FUNCTION public.aviso_pilot_worker_state()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET lock_timeout='2s' AS $state$
DECLARE d record; enabled_count integer;
BEGIN
 PERFORM private.require_monitoria_service_role();
 SELECT delivery_enabled,paid_enabled,global_daily_limit INTO d
 FROM private.aviso_runtime WHERE singleton=true;
 SELECT count(*) INTO enabled_count FROM private.aviso_pilot_allowlist WHERE enabled=true;
 RETURN jsonb_build_object('deliveryEnabled',coalesce(d.delivery_enabled,false),
  'paidEnabled',coalesce(d.paid_enabled,false),
  'globalDailyLimit',coalesce(d.global_daily_limit,0),
  'enabledPilotCount',enabled_count);
END $state$;
REVOKE ALL ON FUNCTION public.aviso_pilot_worker_state() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.aviso_pilot_worker_state() TO service_role;

-- Member-scoped, session/MFA-verified readiness for the rule editor only.
-- Read only. Never authorizes delivery or modifies a runtime gate.
CREATE OR REPLACE FUNCTION public.aviso_pilot_customer_ready(p_org uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET lock_timeout='2s' AS $customer$
BEGIN
 IF auth.uid() IS NULL OR NOT public.current_session_meets_mfa_policy() OR
  NOT EXISTS(SELECT 1 FROM public.organization_members m
    WHERE m.user_id=auth.uid() AND m.organization_id=p_org) OR
  NOT EXISTS(SELECT 1 FROM auth.sessions s WHERE s.user_id=auth.uid()
    AND s.id=(auth.jwt()->>'session_id')::uuid
    AND (s.not_after IS NULL OR s.not_after>clock_timestamp()))
 THEN RETURN false; END IF;
 RETURN EXISTS(
  SELECT 1 FROM private.aviso_pilot_allowlist p CROSS JOIN private.aviso_runtime r
  WHERE p.organization_id=p_org AND p.enabled=true AND r.singleton=true
   AND r.delivery_enabled=true AND r.global_daily_limit BETWEEN 1 AND 10
 );
END $customer$;
REVOKE ALL ON FUNCTION public.aviso_pilot_customer_ready(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.aviso_pilot_customer_ready(uuid) TO authenticated;
