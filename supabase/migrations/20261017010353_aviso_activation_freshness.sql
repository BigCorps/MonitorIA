-- Cross-origin device records remain intact, but only the canonical app may send.
CREATE OR REPLACE FUNCTION private.aviso_expected_push_origin(p_org uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT CASE WHEN EXISTS(SELECT 1 FROM public.vip_projects WHERE organization_id=p_org AND status<>'cancelled')
 THEN 'https://vip.monitoria.cam' ELSE 'https://monitoria.cam' END;
$$;
REVOKE ALL ON FUNCTION private.aviso_expected_push_origin(uuid) FROM PUBLIC,anon,authenticated,service_role;

-- A real occurrence must be newer than the latest activation/material change.
ALTER TABLE public.aviso_rules ADD COLUMN activated_at timestamptz;
CREATE OR REPLACE FUNCTION private.aviso_activation_clock()
RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
 IF NEW.status='active' AND (TG_OP='INSERT' OR OLD.status IS DISTINCT FROM 'active' OR
  (NEW.alert_code,NEW.source_kind,NEW.camera_scope,NEW.camera_id,NEW.channel) IS DISTINCT FROM
  (OLD.alert_code,OLD.source_kind,OLD.camera_scope,OLD.camera_id,OLD.channel)) THEN
  NEW.activated_at:=clock_timestamp();
 ELSIF TG_OP='UPDATE' THEN NEW.activated_at:=OLD.activated_at;
 ELSE NEW.activated_at:=NULL; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.aviso_activation_clock() FROM PUBLIC,anon,authenticated,service_role;
UPDATE public.aviso_rules SET activated_at=clock_timestamp() WHERE status='active' AND activated_at IS NULL;
CREATE TRIGGER aviso_activation_clock BEFORE INSERT OR UPDATE ON public.aviso_rules
 FOR EACH ROW EXECUTE FUNCTION private.aviso_activation_clock();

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
 select count(*) into ct from public.aviso_dispatches where rule_ref_id=r.id and (private.aviso_budget_time(id,created_at)>=day_start or status in ('pending','sending','manual_review')) and status in ('pending','sending','manual_review','accepted','delivered');
 if ct>=r.daily_limit then raise exception 'rule_daily_limit'; end if;
 if exists(select 1 from public.aviso_dispatches where rule_ref_id=r.id and created_at>clock_timestamp()-make_interval(mins=>r.cooldown_minutes) and status in ('pending','sending','manual_review','accepted','delivered')) then raise exception 'cooldown_active'; end if;
 select count(*) into ct from public.aviso_dispatches where (private.aviso_budget_time(id,created_at)>=day_start or status in ('pending','sending','manual_review')) and status in ('pending','sending','manual_review','accepted','delivered');
 if ct>=coalesce((select global_daily_limit from private.aviso_runtime where singleton),0) then raise exception 'global_daily_limit'; end if;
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
end $function$
;

CREATE OR REPLACE FUNCTION public.aviso_scan(p_limit integer DEFAULT 50)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET lock_timeout TO '2s'
AS $function$
declare candidate record; n integer:=0; skipped integer:=0;
begin
 perform private.require_monitoria_service_role();
 if not coalesce((select delivery_enabled from private.aviso_runtime where singleton),false) then return jsonb_build_object('off',true); end if;
 if p_limit is null or p_limit not between 1 and 100 then raise exception 'scan_limit_invalid'; end if;
 for candidate in
  select r.id rule_id,a.id source_id,rr.user_id from public.aviso_rules r
  join public.aviso_rule_recipients rr on rr.rule_id=r.id and rr.organization_id=r.organization_id and rr.revoked_at is null
  join (select id,organization_id,alert_code,last_observed_at,created_at,'intelligent'::text kind from public.intelligent_alerts
        union all select id,organization_id,alert_code,last_observed_at,created_at,'operational'::text from public.operational_alerts) a
   on a.organization_id=r.organization_id and a.kind=r.source_kind and a.alert_code=r.alert_code
  where r.status='active' and a.created_at>=coalesce(r.activated_at,r.created_at) and a.last_observed_at>=greatest(r.created_at,coalesce(r.activated_at,r.created_at),clock_timestamp()-interval '15 minutes')
  and not exists(select 1 from public.aviso_dispatches d where d.rule_ref_id=r.id and d.source_kind=r.source_kind and d.source_id=a.id and d.recipient_ref_id=rr.user_id)
  order by a.last_observed_at desc,r.id,a.id,rr.user_id limit p_limit
 loop
  begin
   perform public.aviso_enqueue(candidate.rule_id,candidate.source_id,candidate.user_id);n:=n+1;
  exception when raise_exception then
   if sqlerrm not in ('rule_not_active','source_invalid','source_stale','evidence_unavailable','recipient_not_authorized',
    'device_not_verified','paid_off','commercial_off','consent_missing','rule_daily_limit','cooldown_active','global_daily_limit',
    'organization_limits_missing','organization_daily_limit','organization_monthly_limit','rule_monthly_limit') then raise; end if;
   skipped:=skipped+1;
  end;
 end loop;
 return jsonb_build_object('enqueued',n,'skipped',skipped);
end $function$
;

CREATE OR REPLACE FUNCTION private.aviso_revalidate(p_dispatch uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare d public.aviso_dispatches%rowtype; q private.aviso_outbox%rowtype; r public.aviso_rules%rowtype; s record;
begin
 select * into d from public.aviso_dispatches where id=p_dispatch;
 select * into q from private.aviso_outbox where dispatch_id=p_dispatch;
 select * into r from public.aviso_rules where id=d.rule_id for share;
 if not found or r.status<>'active' or r.organization_id<>d.organization_id or r.updated_at<>q.rule_revision
 or r.channel<>d.channel or d.recipient_user_id is null or q.expires_at<=clock_timestamp() then return false; end if;
 select * into s from private.aviso_source(d.source_kind,d.source_id,d.organization_id);
 if not found or not s.live or s.observed_at<greatest(r.created_at,coalesce(r.activated_at,r.created_at)) or s.revision<>q.source_revision
 or (d.source_kind='intelligent' and q.evidence_ids is distinct from (select evidence_event_ids from public.intelligent_alerts where id=d.source_id and organization_id=d.organization_id)) or s.alert_code<>r.alert_code
 or (r.camera_scope='camera' and (r.camera_id is null or r.camera_id is distinct from s.camera_id))
 or (s.camera_id is not null and not exists(select 1 from public.cameras where id=s.camera_id and organization_id=d.organization_id))
 or not private.aviso_evidence_valid(d.source_kind,d.source_id,d.organization_id,s.camera_id) or not private.aviso_budget_valid(d.id)
 then return false; end if;
 if not exists(select 1 from public.organization_members where organization_id=d.organization_id and user_id=d.recipient_user_id)
 or not exists(select 1 from public.aviso_rule_recipients where rule_id=r.id and user_id=d.recipient_user_id and organization_id=d.organization_id and revoked_at is null)
 then return false; end if;
 if d.channel='push' then
  return exists(select 1 from public.aviso_push_bindings b join private.aviso_push_devices pd on pd.origin=b.origin and pd.device_id=b.device_id
   where b.id=q.binding_id and b.origin=private.aviso_expected_push_origin(d.organization_id) and b.generation=q.binding_generation and b.revoked_at is null and b.expires_at>clock_timestamp()
   and b.organization_id=d.organization_id and b.user_id=d.recipient_user_id and pd.revoked_at is null
   and exists(select 1 from auth.sessions ss where ss.id=pd.session_id and ss.user_id=pd.user_id and (ss.not_after is null or ss.not_after>clock_timestamp()) and (not private.user_effective_mfa_required(ss.user_id) or ss.aal='aal2'))
   and pd.expires_at>clock_timestamp() and pd.user_id=b.user_id and pd.organization_id=b.organization_id and pd.generation=b.generation);
 end if;
 return private.assistant_commercial_enforcement_enabled(d.organization_id) and coalesce((select paid_enabled from private.aviso_runtime where singleton),false) and exists(select 1 from public.aviso_recipient_consents
  where id=q.consent_id and user_id=d.recipient_user_id and organization_id=d.organization_id and channel=d.channel
  and revoked_at is null and phone_verified_at is not null);
end $function$
;

