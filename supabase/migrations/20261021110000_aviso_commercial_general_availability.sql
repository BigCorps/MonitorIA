-- Commercial GA: purchased credits, self-chosen rule daily limit and safety.
-- 0 daily_limit means the owner chose no daily cap. No global/tenant/monthly
-- volume quotas, no pilot allowlist. Paid sends still reserve real credits.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

ALTER TABLE public.aviso_rules DROP CONSTRAINT IF EXISTS aviso_paid_budget;
ALTER TABLE public.aviso_rules DROP CONSTRAINT IF EXISTS aviso_rules_daily_limit_check;
ALTER TABLE public.aviso_rules ADD CONSTRAINT aviso_rules_daily_limit_check
  CHECK (daily_limit >= 0);

-- Existing source, RLS, provider, consent, cooldown and uniqueness guards
-- remain unchanged. Rebuild ONLY the commercial-quota part of enqueue.
DO $migrate_enqueue$
DECLARE src text; begin_at int; end_at int;
BEGIN
  SELECT pg_get_functiondef('public.aviso_enqueue(uuid,uuid,uuid)'::regprocedure) INTO src;
  begin_at:=strpos(src,' day_start:=date_trunc(');
  end_at:=strpos(src,' insert into public.aviso_dispatches(');
  IF begin_at=0 OR end_at<=begin_at 
    OR strpos(src,'recipient_not_authorized')=0 OR strpos(src,'consent_missing')=0
    OR strpos(src,'evidence_unavailable')=0 THEN
    RAISE EXCEPTION 'aviso_enqueue_current_contract_unexpected';
  END IF;
  IF strpos(src,'private.aviso_is_internal_unmetered')>0 THEN
  src:=substr(src,1,begin_at-1) || $queue$
 day_start:=date_trunc('day',clock_timestamp() at time zone 'America/Sao_Paulo')
   at time zone 'America/Sao_Paulo';
 -- Per-rule user-chosen daily limit counts ALL channels, all recipients.
 -- Failed/cancelled before send do not consume a slot; unknown ACK does.
 select count(*) into ct from public.aviso_dispatches
 where rule_ref_id=r.id
  and (private.aviso_budget_time(id,created_at)>=day_start or status in ('pending','sending','manual_review'))
  and status in ('pending','sending','manual_review','accepted','delivered');
 if r.daily_limit>0 and ct>=r.daily_limit then
   raise exception 'rule_daily_limit';
 end if;
 -- Retain the duplicate/event cooldown; probable_child Push uses existing
 -- independent evidence-based suppression rather than temporal cooldown.
 if NOT (r.alert_code='probable_child' AND r.channel='push')
 and exists (
  select 1 from public.aviso_dispatches where rule_ref_id=r.id
   and created_at>clock_timestamp()-make_interval(mins=>r.cooldown_minutes)
   and status in ('pending','sending','manual_review','accepted','delivered')
 ) then raise exception 'cooldown_active'; end if;
$queue$ || substr(src,end_at);
  EXECUTE src;
  ELSE
    IF strpos(src,'if r.daily_limit>0 and ct>=r.daily_limit')=0
      OR strpos(src,'organization_daily_limit')>0
      OR strpos(src,'rule_monthly_limit')>0 THEN
      RAISE EXCEPTION 'enqueue_unrecognized_already_migrated_source';
    END IF;
  END IF;
END $migrate_enqueue$;

-- Dispatch recheck must use precisely the same per-rule gate. Financial
-- authorization remains in aviso_claim/reserve_assistant_interaction.
CREATE OR REPLACE FUNCTION private.aviso_budget_valid(p_dispatch uuid)
RETURNS boolean LANGUAGE plpgsql STABLE SET search_path=''
AS $budget$
DECLARE d public.aviso_dispatches%rowtype;
 r public.aviso_rules%rowtype; used_count bigint; day_start timestamptz;
BEGIN
 SELECT * INTO d FROM public.aviso_dispatches WHERE id=p_dispatch;
 IF NOT FOUND THEN RETURN false; END IF;
 SELECT * INTO r FROM public.aviso_rules WHERE id=d.rule_ref_id
   AND organization_id=d.organization_id;
 IF NOT FOUND THEN RETURN false; END IF;
 IF r.daily_limit=0 THEN RETURN true; END IF;
 day_start:=date_trunc('day',clock_timestamp() at time zone 'America/Sao_Paulo')
   at time zone 'America/Sao_Paulo';
 SELECT count(*) INTO used_count FROM public.aviso_dispatches
 WHERE rule_ref_id=r.id
  AND (private.aviso_budget_time(id,created_at)>=day_start OR status IN ('pending','sending','manual_review'))
  AND status IN ('pending','sending','manual_review','accepted','delivered');
 RETURN used_count<=r.daily_limit;
END $budget$;

-- These two triggers were strictly PILOT enrollment gates, not fraud guards.
DROP TRIGGER IF EXISTS aviso_pilot_rule_gate ON public.aviso_rules;
DROP TRIGGER IF EXISTS aviso_pilot_dispatch_guard ON public.aviso_dispatches;

-- Keep existing MFA, session and membership checks. Drop only the pilot
-- allowlist/global-volume prerequisite for activating an ordinary rule.
CREATE OR REPLACE FUNCTION public.aviso_pilot_customer_ready(p_org uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER
 SET search_path='' SET lock_timeout='2s'
AS $ready$
BEGIN
 IF auth.uid() IS NULL OR NOT public.current_session_meets_mfa_policy() OR
  NOT EXISTS(SELECT 1 FROM public.organization_members m
    WHERE m.user_id=auth.uid() AND m.organization_id=p_org) OR
  NOT EXISTS(SELECT 1 FROM auth.sessions s WHERE s.user_id=auth.uid()
    AND s.id=(auth.jwt()->>'session_id')::uuid
    AND (s.not_after IS NULL OR s.not_after>clock_timestamp()))
 THEN RETURN false; END IF;
 RETURN coalesce((SELECT delivery_enabled FROM private.aviso_runtime
   WHERE singleton=true),false);
END $ready$;

-- Remove pilot authorization only from the established materializers.
-- The experimental visual fallback retains its independently scoped opt-in.
DO $open_events$
DECLARE src text; needle text;
BEGIN
  needle:=' JOIN private.aviso_pilot_allowlist pilot ON pilot.organization_id=s.organization_id AND pilot.enabled=true';
  SELECT pg_get_functiondef('private.aviso_materialize_openings(integer)'::regprocedure) INTO src;
  IF strpos(src,needle)>0 THEN
    EXECUTE replace(src,needle,'');
  ELSIF strpos(src,'JOIN private.aviso_pilot_allowlist pilot')>0 THEN
    RAISE EXCEPTION 'opening_pilot_gate_drift';
  END IF;
  SELECT pg_get_functiondef('private.aviso_materialize_closings(integer)'::regprocedure) INTO src;
  IF strpos(src,needle)>0 THEN
    EXECUTE replace(src,needle,'');
  ELSIF strpos(src,'JOIN private.aviso_pilot_allowlist pilot')>0 THEN
    RAISE EXCEPTION 'closing_pilot_gate_drift';
  END IF;
  SELECT pg_get_functiondef('private.aviso_materialize_probable_children(integer)'::regprocedure) INTO src;
  needle:=' JOIN private.aviso_pilot_allowlist pilot ON pilot.organization_id=e.organization_id AND pilot.enabled';
  IF strpos(src,needle)>0 THEN
    EXECUTE replace(src,needle,'');
  ELSIF strpos(src,'JOIN private.aviso_pilot_allowlist pilot')>0 THEN
    RAISE EXCEPTION 'child_pilot_gate_drift';
  END IF;
END $open_events$;

-- The global_daily_limit column and legacy organization limits are retained
-- for backwards compatibility, but are no longer enforced by enqueue.
-- No existing alerts, credits, recipients, rules or evidence are altered.
COMMIT;