-- Push is free and has no daily quota. Paid SMS/WhatsApp retain their existing
-- global, pilot, organization and rule limits. No balance, gate or consent changes.
-- Per-event idempotency, cooldown, device validation and welcome-once stay intact.
DROP INDEX private.aviso_admin_push_test_once_daily;

CREATE OR REPLACE FUNCTION private.aviso_pilot_dispatch_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET lock_timeout='2s' AS $$
DECLARE quota integer; used integer;
BEGIN
 SELECT p.max_daily_messages INTO quota FROM private.aviso_pilot_allowlist p
 WHERE p.organization_id=NEW.organization_id AND p.enabled=true FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'aviso_pilot_organization_not_authorized' USING ERRCODE='23514'; END IF;
 -- All channels remain pilot-only; only paid channels consume the daily cap.
 IF NEW.channel='push' THEN RETURN NEW; END IF;
 SELECT count(*) INTO used FROM public.aviso_dispatches d
 WHERE d.organization_id=NEW.organization_id AND d.channel IN ('sms','whatsapp')
 AND d.created_at>=date_trunc('day',clock_timestamp() AT TIME ZONE 'America/Sao_Paulo') AT TIME ZONE 'America/Sao_Paulo'
 AND d.status NOT IN ('failed','blocked','refunded');
 IF used>=least(quota,3) THEN RAISE EXCEPTION 'aviso_pilot_daily_cap' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.aviso_enqueue(p_rule uuid, p_source uuid, p_recipient uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET lock_timeout TO '2s'
AS $function$
declare r public.aviso_rules%rowtype; s record; b public.aviso_push_bindings%rowtype;
 c public.aviso_recipient_consents%rowtype; lim public.aviso_organization_limits%rowtype;
 d uuid:=gen_random_uuid(); existing uuid; ct integer; day_start timestamptz; month_start timestamptz;
begin
 perform private.require_monitoria_service_role(); perform private.aviso_lock_budget();
 if not coalesce((select delivery_enabled from private.aviso_runtime where singleton),false) then raise exception 'delivery_off'; end if;
 select * into r from public.aviso_rules where id=p_rule for update;
 if not found or r.status<>'active' then raise exception 'rule_not_active'; end if;
 select id into existing from public.aviso_dispatches where rule_ref_id=p_rule and source_kind=r.source_kind and source_id=p_source and recipient_ref_id=p_recipient;
 if found then return existing; end if;
 select * into s from private.aviso_source(r.source_kind,p_source,r.organization_id);
 if not found or not s.live or s.alert_code<>r.alert_code or (r.camera_scope='camera' and (r.camera_id is null or r.camera_id is distinct from s.camera_id))
 or (s.camera_id is not null and not exists(select 1 from public.cameras where id=s.camera_id and organization_id=r.organization_id))
 then raise exception 'source_invalid'; end if;
 if not private.aviso_evidence_valid(r.source_kind,p_source,r.organization_id,s.camera_id) then raise exception 'evidence_unavailable'; end if;
 if (r.source_kind='intelligent' and not exists(select 1 from public.intelligent_alerts a where a.id=p_source and a.organization_id=r.organization_id and a.created_at>=coalesce(r.activated_at,r.created_at))) or (r.source_kind='operational' and not exists(select 1 from public.operational_alerts a where a.id=p_source and a.organization_id=r.organization_id and a.created_at>=coalesce(r.activated_at,r.created_at))) or s.observed_at<greatest(r.created_at,coalesce(r.activated_at,r.created_at)) or s.observed_at<clock_timestamp()-interval '15 minutes' or s.observed_at>clock_timestamp()+interval '1 minute' then raise exception 'source_stale'; end if;
 if not exists(select 1 from public.organization_members where organization_id=r.organization_id and user_id=p_recipient)
 or not exists(select 1 from public.aviso_rule_recipients where rule_id=r.id and organization_id=r.organization_id and user_id=p_recipient and revoked_at is null)
 then raise exception 'recipient_not_authorized'; end if;
 if r.channel='push' then
  select pb.* into b from public.aviso_push_bindings pb join private.aviso_push_devices pd on pd.origin=pb.origin and pd.device_id=pb.device_id
  where pb.organization_id=r.organization_id and pb.origin=private.aviso_expected_push_origin(r.organization_id) and pb.user_id=p_recipient and pb.revoked_at is null and pb.expires_at>clock_timestamp()
  and exists(select 1 from auth.sessions ss where ss.id=pd.session_id and ss.user_id=pd.user_id and (ss.not_after is null or ss.not_after>clock_timestamp()) and (not private.user_effective_mfa_required(ss.user_id) or ss.aal='aal2'))
  and pd.revoked_at is null and pd.user_id=pb.user_id and pd.organization_id=pb.organization_id and pd.generation=pb.generation
  order by pb.last_validated_at desc,pb.id limit 1;
  if not found then raise exception 'device_not_verified'; end if;
 else
  if not coalesce((select paid_enabled from private.aviso_runtime where singleton),false) then raise exception 'paid_off'; end if;
  if not private.assistant_commercial_enforcement_enabled(r.organization_id) then raise exception 'commercial_off'; end if;
  select * into c from public.aviso_recipient_consents where organization_id=r.organization_id and user_id=p_recipient and channel=r.channel
  and revoked_at is null and phone_verified_at is not null order by consented_at desc,id limit 1;
  if not found then raise exception 'consent_missing'; end if;
 end if;
 day_start:=date_trunc('day',clock_timestamp() at time zone 'America/Sao_Paulo') at time zone 'America/Sao_Paulo';
 month_start:=date_trunc('month',clock_timestamp() at time zone 'America/Sao_Paulo') at time zone 'America/Sao_Paulo';
 -- Failed/cancelled pre-send work frees a slot; ACK-unknown work always occupies it.
 select count(*) into ct from public.aviso_dispatches where rule_ref_id=r.id and channel<>'push' and (private.aviso_budget_time(id,created_at)>=day_start or status in ('pending','sending','manual_review')) and status in ('pending','sending','manual_review','accepted','delivered');
 if r.channel<>'push' and ct>=r.daily_limit then raise exception 'rule_daily_limit'; end if;
 if exists(select 1 from public.aviso_dispatches where rule_ref_id=r.id and created_at>clock_timestamp()-make_interval(mins=>r.cooldown_minutes) and status in ('pending','sending','manual_review','accepted','delivered')) then raise exception 'cooldown_active'; end if;
 select count(*) into ct from public.aviso_dispatches where channel<>'push' and (private.aviso_budget_time(id,created_at)>=day_start or status in ('pending','sending','manual_review')) and status in ('pending','sending','manual_review','accepted','delivered');
 if r.channel<>'push' and ct>=coalesce((select global_daily_limit from private.aviso_runtime where singleton),0) then raise exception 'global_daily_limit'; end if;
 if r.channel<>'push' then
  select * into lim from public.aviso_organization_limits where organization_id=r.organization_id;
  if not found then raise exception 'organization_limits_missing'; end if;
  select count(*) into ct from public.aviso_dispatches where organization_id=r.organization_id and channel<>'push' and (private.aviso_budget_time(id,created_at)>=day_start or status in ('pending','sending','manual_review')) and status in ('pending','sending','manual_review','accepted','delivered');
  if ct>=lim.daily_paid_message_cap then raise exception 'organization_daily_limit'; end if;
  select count(*) into ct from public.aviso_dispatches where organization_id=r.organization_id and channel<>'push' and (private.aviso_budget_time(id,created_at)>=month_start or status in ('pending','sending','manual_review')) and status in ('pending','sending','manual_review','accepted','delivered');
  if ct>=lim.monthly_credit_cap then raise exception 'organization_monthly_limit'; end if;
  select count(*) into ct from public.aviso_dispatches where rule_ref_id=r.id and channel<>'push' and (private.aviso_budget_time(id,created_at)>=month_start or status in ('pending','sending','manual_review')) and status in ('pending','sending','manual_review','accepted','delivered');
  if ct>=r.monthly_credit_limit then raise exception 'rule_monthly_limit'; end if;
 end if;
 insert into public.aviso_dispatches(id,organization_id,rule_id,rule_ref_id,source_kind,source_id,channel,status,recipient_user_id)
 values(d,r.organization_id,r.id,r.id,r.source_kind,p_source,r.channel,'pending',p_recipient);
 insert into private.aviso_outbox(dispatch_id,rule_revision,source_revision,evidence_ids,binding_id,binding_generation,consent_id,expires_at)
 values(d,r.updated_at,s.revision,case when r.source_kind='intelligent' then (select evidence_event_ids from public.intelligent_alerts where id=p_source and organization_id=r.organization_id) else '{}'::uuid[] end,b.id,b.generation,c.id,least(s.observed_at+interval '15 minutes',clock_timestamp()+interval '15 minutes'));
 return d;
end $function$;

create or replace function private.aviso_budget_valid(p_dispatch uuid) returns boolean
language plpgsql stable set search_path='' as $$
declare d public.aviso_dispatches%rowtype; r public.aviso_rules%rowtype; lim public.aviso_organization_limits%rowtype;
 day_start timestamptz;month_start timestamptz;ct integer;
begin
 select * into d from public.aviso_dispatches where id=p_dispatch;
 if not found then return false; end if;
 if d.channel='push' then return true; end if;
 select * into r from public.aviso_rules where id=d.rule_id;
 day_start:=date_trunc('day',now() at time zone 'America/Sao_Paulo') at time zone 'America/Sao_Paulo';
 month_start:=date_trunc('month',now() at time zone 'America/Sao_Paulo') at time zone 'America/Sao_Paulo';
 select count(*) into ct from public.aviso_dispatches where rule_ref_id=r.id and channel<>'push' and (private.aviso_budget_time(id,created_at)>=day_start or status in ('pending','sending','manual_review')) and status in ('pending','sending','manual_review','accepted','delivered');
 if ct>r.daily_limit then return false; end if;
 select count(*) into ct from public.aviso_dispatches where channel<>'push' and (private.aviso_budget_time(id,created_at)>=day_start or status in ('pending','sending','manual_review')) and status in ('pending','sending','manual_review','accepted','delivered');
 if ct>coalesce((select global_daily_limit from private.aviso_runtime where singleton),0) then return false; end if;
 select * into lim from public.aviso_organization_limits where organization_id=d.organization_id;
 if not found then return false; end if;
 select count(*) into ct from public.aviso_dispatches where organization_id=d.organization_id and channel<>'push' and (private.aviso_budget_time(id,created_at)>=day_start or status in ('pending','sending','manual_review')) and status in ('pending','sending','manual_review','accepted','delivered');
 if ct>lim.daily_paid_message_cap then return false; end if;
 select count(*) into ct from public.aviso_dispatches where organization_id=d.organization_id and channel<>'push' and (private.aviso_budget_time(id,created_at)>=month_start or status in ('pending','sending','manual_review')) and status in ('pending','sending','manual_review','accepted','delivered');
 if ct>lim.monthly_credit_cap then return false; end if;
 select count(*) into ct from public.aviso_dispatches where rule_ref_id=r.id and channel<>'push' and (private.aviso_budget_time(id,created_at)>=month_start or status in ('pending','sending','manual_review')) and status in ('pending','sending','manual_review','accepted','delivered');
 return ct<=r.monthly_credit_limit;
end $$;

CREATE OR REPLACE FUNCTION public.aviso_admin_push_test_claim() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET lock_timeout='2s' AS $$
DECLARE r private.aviso_admin_push_tests; bindings jsonb;
BEGIN
 PERFORM private.require_monitoria_service_role();
 SELECT t.* INTO r FROM private.aviso_admin_push_tests t
 JOIN private.aviso_pilot_allowlist p ON p.organization_id=t.organization_id AND p.enabled
 JOIN public.organization_members m ON m.organization_id=t.organization_id AND m.user_id=t.user_id
 JOIN auth.users u ON u.id=t.user_id AND lower(u.email)='ith.almeida@gmail.com'
 WHERE t.status='pending' AND t.expires_at>clock_timestamp()
 AND EXISTS(SELECT 1 FROM private.aviso_runtime s WHERE s.singleton AND s.delivery_enabled)
 ORDER BY t.requested_at LIMIT 1 FOR UPDATE OF t SKIP LOCKED;
 IF NOT FOUND THEN RETURN NULL; END IF;
 UPDATE private.aviso_admin_push_tests SET status='processing' WHERE id=r.id;
 SELECT coalesce(jsonb_agg(to_jsonb(b)),'[]'::jsonb) INTO bindings FROM (
  SELECT b.app_id,b.origin,b.subscription_id,b.external_alias FROM public.aviso_push_bindings b
  JOIN private.aviso_push_devices d ON d.origin=b.origin AND d.device_id=b.device_id
  JOIN auth.sessions s ON s.id=d.session_id AND s.user_id=d.user_id
  WHERE b.user_id=r.user_id AND b.organization_id=r.organization_id
   AND (r.welcome_subscription_id IS NULL OR (b.subscription_id=r.welcome_subscription_id AND b.app_id=r.welcome_app_id))
   AND b.revoked_at IS NULL AND b.expires_at>clock_timestamp()
   AND d.revoked_at IS NULL AND d.expires_at>clock_timestamp() AND d.user_id=b.user_id
   AND d.organization_id=b.organization_id AND d.generation=b.generation
   AND (s.not_after IS NULL OR s.not_after>clock_timestamp())
   AND (NOT private.user_effective_mfa_required(s.user_id) OR s.aal='aal2')
  ORDER BY b.created_at DESC LIMIT 4
 ) b;
 RETURN jsonb_build_object('id',r.id,'bindings',bindings,'kind',CASE WHEN r.welcome_subscription_id IS NULL THEN 'admin_test' ELSE 'welcome' END);
END $$;

CREATE OR REPLACE FUNCTION public.aviso_admin_push_test_reserve(p_request uuid,p_count integer,p_subscriptions uuid[]) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET lock_timeout='2s' AS $$
DECLARE r private.aviso_admin_push_tests;
BEGIN
 PERFORM private.require_monitoria_service_role();
 IF p_count IS NULL OR p_count NOT BETWEEN 1 AND 3 THEN RAISE EXCEPTION 'invalid_test_count'; END IF;
 SELECT * INTO r FROM private.aviso_admin_push_tests WHERE id=p_request AND status='processing' AND expires_at>clock_timestamp() FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.organization_members m JOIN auth.users u ON u.id=m.user_id
  WHERE m.organization_id=r.organization_id AND m.user_id=r.user_id AND lower(u.email)='ith.almeida@gmail.com')
 THEN RETURN false; END IF;
 IF (r.welcome_subscription_id IS NOT NULL AND (p_count<>1 OR NOT r.welcome_subscription_id=ANY(p_subscriptions)))
 OR cardinality(p_subscriptions) IS DISTINCT FROM p_count OR
  (SELECT count(DISTINCT b.subscription_id) FROM public.aviso_push_bindings b
   JOIN private.aviso_push_devices d ON d.origin=b.origin AND d.device_id=b.device_id
   JOIN auth.sessions s ON s.id=d.session_id AND s.user_id=d.user_id
   WHERE (r.welcome_app_id IS NULL OR b.app_id=r.welcome_app_id) AND b.subscription_id=ANY(p_subscriptions) AND b.user_id=r.user_id AND b.organization_id=r.organization_id
    AND b.revoked_at IS NULL AND b.expires_at>clock_timestamp()
    AND d.revoked_at IS NULL AND d.expires_at>clock_timestamp() AND d.user_id=b.user_id
    AND d.organization_id=b.organization_id AND d.generation=b.generation
    AND (s.not_after IS NULL OR s.not_after>clock_timestamp())
    AND (NOT private.user_effective_mfa_required(s.user_id) OR s.aal='aal2'))<>p_count
 THEN RETURN false; END IF;
 -- Push never reserves paid-message quota. Keep tenant/runtime authorization
 -- and lock the pilot row so revocation cannot race the send reservation.
 PERFORM p.organization_id FROM private.aviso_pilot_allowlist p CROSS JOIN private.aviso_runtime s
 WHERE p.organization_id=r.organization_id AND p.enabled AND s.singleton AND s.delivery_enabled
 FOR UPDATE OF p;
 IF NOT FOUND THEN RETURN false; END IF;
 UPDATE private.aviso_admin_push_tests SET status='sending',reserved_count=p_count,reserved_at=clock_timestamp() WHERE id=r.id;
 RETURN true;
END $$;
