-- Install server-only Avisos queue/authorization RPCs after 20261016235000.
-- Production calls remain OFF: no worker, cron, credits or provider changes here.
DO $guard$
BEGIN
 IF to_regclass('public.aviso_dispatches') IS NULL OR to_regclass('private.aviso_outbox') IS NULL
 OR to_regclass('public.aviso_rule_recipients') IS NULL OR to_regclass('public.aviso_recipient_consents') IS NULL
 OR to_regprocedure('public.aviso_evidence_receipt(uuid,uuid)') IS NULL
 OR to_regprocedure('private.require_monitoria_service_role()') IS NULL
 OR to_regprocedure('private.assistant_commercial_enforcement_enabled(uuid)') IS NULL
 OR to_regprocedure('private.reserve_assistant_interaction(uuid,text,uuid,uuid,uuid,jsonb)') IS NULL
 OR to_regprocedure('private.complete_assistant_interaction(uuid,uuid,text,integer,integer,numeric,jsonb)') IS NULL
 OR to_regprocedure('private.release_assistant_interaction(uuid,text,jsonb)') IS NULL
 THEN RAISE EXCEPTION 'aviso_engine_prerequisites_missing'; END IF;
 IF COALESCE((SELECT delivery_enabled OR paid_enabled OR global_daily_limit<>0 FROM private.aviso_runtime WHERE singleton),true)
 THEN RAISE EXCEPTION 'aviso_delivery_must_remain_off'; END IF;
END $guard$;


-- Source lookup uses existing alerts, never customer text or a new AI request.
create or replace function private.aviso_source(p_kind text,p_id uuid,p_org uuid)
returns table(camera_id uuid,alert_code text,observed_at timestamptz,revision timestamptz,live boolean)
language plpgsql stable set search_path='' as $$
begin
 if p_kind='intelligent' then
 return query select a.camera_id,a.alert_code,a.last_observed_at,a.updated_at,a.status='open' from public.intelligent_alerts a where a.id=p_id and a.organization_id=p_org;
 elsif p_kind='operational' then
 return query select a.camera_id,a.alert_code,a.last_observed_at,a.updated_at,a.status='open' from public.operational_alerts a where a.id=p_id and a.organization_id=p_org;
 end if;
end $$;
revoke all on function private.aviso_source(text,uuid,uuid) from public,anon,authenticated;

-- Every enqueue/claim/reconciliation takes this global budget lock first. It serializes
-- only short DB transactions, not HTTP. This bounds global caps without a second wallet.
create or replace function private.aviso_lock_budget() returns void language sql set search_path='' as $$
 select pg_advisory_xact_lock(hashtextextended('monitoria-aviso-budget-v1',0));
$$;
revoke all on function private.aviso_lock_budget() from public,anon,authenticated;

create or replace function public.aviso_enqueue(p_rule uuid,p_source uuid,p_recipient uuid)
returns uuid language plpgsql security definer set search_path='' set lock_timeout='2s' as $$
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
 if s.observed_at<r.created_at or s.observed_at<clock_timestamp()-interval '15 minutes' or s.observed_at>clock_timestamp()+interval '1 minute' then raise exception 'source_stale'; end if;
 if not exists(select 1 from public.organization_members where organization_id=r.organization_id and user_id=p_recipient)
 or not exists(select 1 from public.aviso_rule_recipients where rule_id=r.id and organization_id=r.organization_id and user_id=p_recipient and revoked_at is null)
 then raise exception 'recipient_not_authorized'; end if;
 if r.channel='push' then
  select pb.* into b from public.aviso_push_bindings pb join private.aviso_push_devices pd on pd.origin=pb.origin and pd.device_id=pb.device_id
  where pb.organization_id=r.organization_id and pb.user_id=p_recipient and pb.revoked_at is null and pb.expires_at>clock_timestamp()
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
end $$;
revoke all on function public.aviso_enqueue(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.aviso_enqueue(uuid,uuid,uuid) to service_role;

-- Operational notices may describe camera health without an image. Intelligent notices
-- require at least one retained, same-tenant/camera event; URLs never enter the outbox.
create or replace function private.aviso_evidence_valid(p_kind text,p_source uuid,p_org uuid,p_camera uuid)
returns boolean language plpgsql stable set search_path='' as $$
declare ids uuid[];
begin
 if p_kind='operational' then return true; end if;
 select evidence_event_ids into ids from public.intelligent_alerts where id=p_source and organization_id=p_org;
 if coalesce(cardinality(ids),0)=0 then return false; end if;
 return not exists(select 1 from unnest(ids) i where not exists(select 1 from public.events e
  where e.id=i and e.organization_id=p_org and (p_camera is null or e.camera_id=p_camera) and e.deleted_at is null and e.expires_at>now()));
end $$;
revoke all on function private.aviso_evidence_valid(text,uuid,uuid,uuid) from public,anon,authenticated;

create or replace function private.aviso_revalidate(p_dispatch uuid) returns boolean
language plpgsql volatile set search_path='' as $$
declare d public.aviso_dispatches%rowtype; q private.aviso_outbox%rowtype; r public.aviso_rules%rowtype; s record;
begin
 select * into d from public.aviso_dispatches where id=p_dispatch;
 select * into q from private.aviso_outbox where dispatch_id=p_dispatch;
 select * into r from public.aviso_rules where id=d.rule_id for share;
 if not found or r.status<>'active' or r.organization_id<>d.organization_id or r.updated_at<>q.rule_revision
 or r.channel<>d.channel or d.recipient_user_id is null or q.expires_at<=clock_timestamp() then return false; end if;
 select * into s from private.aviso_source(d.source_kind,d.source_id,d.organization_id);
 if not found or not s.live or s.revision<>q.source_revision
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
   where b.id=q.binding_id and b.generation=q.binding_generation and b.revoked_at is null and b.expires_at>clock_timestamp()
   and b.organization_id=d.organization_id and b.user_id=d.recipient_user_id and pd.revoked_at is null
   and exists(select 1 from auth.sessions ss where ss.id=pd.session_id and ss.user_id=pd.user_id and (ss.not_after is null or ss.not_after>clock_timestamp()) and (not private.user_effective_mfa_required(ss.user_id) or ss.aal='aal2'))
   and pd.expires_at>clock_timestamp() and pd.user_id=b.user_id and pd.organization_id=b.organization_id and pd.generation=b.generation);
 end if;
 return private.assistant_commercial_enforcement_enabled(d.organization_id) and coalesce((select paid_enabled from private.aviso_runtime where singleton),false) and exists(select 1 from public.aviso_recipient_consents
  where id=q.consent_id and user_id=d.recipient_user_id and organization_id=d.organization_id and channel=d.channel
  and revoked_at is null and phone_verified_at is not null);
end $$;
revoke all on function private.aviso_revalidate(uuid) from public,anon,authenticated;

-- Exclusive claim. No network inside this transaction. Funding/reservation and hold
-- are committed together, or neither exists. Expired funding is handled by existing helpers.
create or replace function public.aviso_claim() returns jsonb
language plpgsql security definer set search_path='' set lock_timeout='2s' as $$
declare q private.aviso_outbox%rowtype; d public.aviso_dispatches%rowtype; token uuid:=gen_random_uuid(); usage_id uuid;
begin
 perform private.require_monitoria_service_role(); perform private.aviso_lock_budget();
 if not coalesce((select delivery_enabled from private.aviso_runtime where singleton),false) then return null; end if;
 select o.* into q from private.aviso_outbox o join public.aviso_dispatches ad on ad.id=o.dispatch_id
 where o.claim_token is null and o.reconciled_at is null and o.available_at<=clock_timestamp() and ad.status='pending'
 order by o.available_at,o.dispatch_id limit 1 for update of o skip locked;
 if not found then return null; end if;
 select * into d from public.aviso_dispatches where id=q.dispatch_id for update;
 if not private.aviso_revalidate(d.id) then
  update public.aviso_dispatches set status='blocked',reason_code='context_invalid',updated_at=clock_timestamp() where id=d.id;
  update private.aviso_outbox set reconciled_at=clock_timestamp(),outcome='cancelled' where dispatch_id=d.id;
  return jsonb_build_object('blocked',true,'dispatchId',d.id);
 end if;
 if d.channel<>'push' then
  begin
   usage_id:=private.reserve_assistant_interaction(d.organization_id,'aviso:'||d.id::text,p_actor_user_id=>d.recipient_user_id,p_metadata=>'{}'::jsonb);
   update public.aviso_dispatches set credit_usage_event_id=usage_id where id=d.id;
  exception when raise_exception then
   if sqlerrm not in ('assistant_access_not_entitled','assistant_allowance_exhausted') then raise; end if;
   update public.aviso_dispatches set status='blocked',reason_code='credit_unavailable',updated_at=clock_timestamp() where id=d.id;
   update private.aviso_outbox set reconciled_at=clock_timestamp(),outcome='cancelled' where dispatch_id=d.id;
   return jsonb_build_object('blocked',true,'dispatchId',d.id);
  end;
 end if;
 update public.aviso_dispatches set status='sending',updated_at=clock_timestamp() where id=d.id;
 update private.aviso_outbox set claim_token=token,claimed_at=clock_timestamp() where dispatch_id=d.id;
 return jsonb_build_object('dispatchId',d.id,'claimToken',token,'channel',d.channel,'receiptId',d.evidence_receipt_id);
end $$;
revoke all on function public.aviso_claim() from public,anon,authenticated;
grant execute on function public.aviso_claim() to service_role;

-- One-shot dispatch permit. Caller must not retry an HTTP send after obtaining it.
-- A later revocation can still race with an in-flight provider: see operational gate.
create or replace function public.aviso_begin_send(p_dispatch uuid,p_token uuid) returns jsonb
language plpgsql security definer set search_path='' set lock_timeout='2s' as $$
declare q private.aviso_outbox%rowtype; d public.aviso_dispatches%rowtype; destination text; app uuid; origin text;
begin
 perform private.require_monitoria_service_role(); perform private.aviso_lock_budget();
 select * into q from private.aviso_outbox where dispatch_id=p_dispatch for update;
 select * into d from public.aviso_dispatches where id=p_dispatch for update;
 if q.claim_token is distinct from p_token or p_token is null or q.reconciled_at is not null or q.send_started_at is not null
 or q.claimed_at<clock_timestamp()-interval '60 seconds' or d.status<>'sending' then return null; end if;
 if not coalesce((select delivery_enabled from private.aviso_runtime where singleton),false) or not private.aviso_revalidate(p_dispatch) then return null; end if;
 if d.channel='push' then select b.subscription_id::text,b.app_id,b.origin into destination,app,origin from public.aviso_push_bindings b where b.id=q.binding_id;
 else select phone_e164 into destination from public.aviso_recipient_consents where id=q.consent_id; end if;
 if destination is null then return null; end if;
 update private.aviso_outbox set send_started_at=clock_timestamp() where dispatch_id=p_dispatch;
 return jsonb_build_object('claimToken',p_token,'dispatchId',d.id,'channel',d.channel,'destination',destination,'appId',app,'origin',origin,
 'receiptId',d.evidence_receipt_id,'idempotencyKey',d.id,'organizationId',d.organization_id,'ruleId',d.rule_ref_id,
 'cameraId',(select camera_id from private.aviso_source(d.source_kind,d.source_id,d.organization_id)),
 'alertCode',(select alert_code from public.aviso_rules where id=d.rule_id),'observedAt',(select observed_at from private.aviso_source(d.source_kind,d.source_id,d.organization_id)),
 'consentReference',q.consent_id);
end $$;
revoke all on function public.aviso_begin_send(uuid,uuid) from public,anon,authenticated;
grant execute on function public.aviso_begin_send(uuid,uuid) to service_role;

create or replace function public.aviso_reconcile(p_dispatch uuid,p_token uuid,p_outcome text,p_receipt text default null)
returns jsonb language plpgsql security definer set search_path='' set lock_timeout='2s' as $$
declare q private.aviso_outbox%rowtype; d public.aviso_dispatches%rowtype; result jsonb;
begin
 perform private.require_monitoria_service_role(); perform private.aviso_lock_budget();
 select * into q from private.aviso_outbox where dispatch_id=p_dispatch for update;
 select * into d from public.aviso_dispatches where id=p_dispatch for update;
 if p_token is null or q.claim_token is distinct from p_token then raise exception 'claim_invalid'; end if;
 if p_outcome not in ('accepted','rejected','unknown') then raise exception 'outcome_invalid'; end if;
 if q.reconciled_at is not null and q.outcome<>'unknown' then
  if q.outcome<>p_outcome or q.provider_receipt is distinct from p_receipt then raise exception 'reconciliation_conflict'; end if;
  return jsonb_build_object('status',d.status,'duplicate',true);
 end if;
 if (p_outcome='accepted' or (p_outcome='rejected' and q.send_started_at is not null)) and ((p_outcome='accepted' and q.send_started_at is null) or p_receipt is null or length(p_receipt) not between 1 and 200 or p_receipt ~ '[[:cntrl:]]') then raise exception 'acceptance_proof_required'; end if;
 if p_outcome='unknown' then
  update public.aviso_dispatches set status='manual_review',reason_code='ack_unknown',updated_at=clock_timestamp() where id=d.id;
 else
  if p_outcome='accepted' then
   if d.channel<>'push' then
    result:=private.complete_assistant_interaction(d.credit_usage_event_id,p_metadata=>'{}'::jsonb);
    if result->>'success' is distinct from 'true' then raise exception 'financial_reconciliation_required'; end if;
   end if;
   update public.aviso_dispatches set status='accepted',provider_message_id=p_receipt,reason_code=null,updated_at=clock_timestamp() where id=d.id;
  else
   -- Only the trusted adapter/reconciler may assert definitive rejection.
   update public.aviso_dispatches set status='failed',reason_code='definitive_rejection',updated_at=clock_timestamp() where id=d.id;
   if d.credit_usage_event_id is not null then
    perform private.release_assistant_interaction(d.credit_usage_event_id);
    if not exists(select 1 from public.assistant_usage_events where id=d.credit_usage_event_id and status='released') then raise exception 'financial_release_failed'; end if;
    update public.aviso_dispatches set status='refunded',updated_at=clock_timestamp() where id=d.id;
   end if;
  end if;
 end if;
 update private.aviso_outbox set outcome=p_outcome,provider_receipt=p_receipt,reconciled_at=clock_timestamp() where dispatch_id=d.id;
 return jsonb_build_object('status',(select status from public.aviso_dispatches where id=d.id),'duplicate',false);
end $$;
revoke all on function public.aviso_reconcile(uuid,uuid,text,text) from public,anon,authenticated;
grant execute on function public.aviso_reconcile(uuid,uuid,text,text) to service_role;

-- Recovery never reissues a claim. No started send => provably unsent, invalidate token
-- and release. Started send => unknown ACK; retain hold until definitive reconciliation.
create or replace function public.aviso_recover() returns integer
language plpgsql security definer set search_path='' set lock_timeout='2s' as $$
declare q private.aviso_outbox%rowtype; ct integer:=0;
begin
 perform private.require_monitoria_service_role(); perform private.aviso_lock_budget();
 for q in select * from private.aviso_outbox where claimed_at<clock_timestamp()-interval '60 seconds' and reconciled_at is null for update skip locked loop
  if q.send_started_at is null then
   perform public.aviso_reconcile(q.dispatch_id,q.claim_token,'rejected');
  else perform public.aviso_reconcile(q.dispatch_id,q.claim_token,'unknown'); end if;
  ct:=ct+1;
 end loop;
 return ct;
end $$;
revoke all on function public.aviso_recover() from public,anon,authenticated;
grant execute on function public.aviso_recover() to service_role;

create or replace function public.aviso_scan(p_limit integer default 50) returns jsonb
language plpgsql security definer set search_path='' set lock_timeout='2s' as $$
declare candidate record; n integer:=0; skipped integer:=0;
begin
 perform private.require_monitoria_service_role();
 if not coalesce((select delivery_enabled from private.aviso_runtime where singleton),false) then return jsonb_build_object('off',true); end if;
 if p_limit is null or p_limit not between 1 and 100 then raise exception 'scan_limit_invalid'; end if;
 for candidate in
  select r.id rule_id,a.id source_id,rr.user_id from public.aviso_rules r
  join public.aviso_rule_recipients rr on rr.rule_id=r.id and rr.organization_id=r.organization_id and rr.revoked_at is null
  join (select id,organization_id,alert_code,last_observed_at,'intelligent'::text kind from public.intelligent_alerts
        union all select id,organization_id,alert_code,last_observed_at,'operational'::text from public.operational_alerts) a
   on a.organization_id=r.organization_id and a.kind=r.source_kind and a.alert_code=r.alert_code
  where r.status='active' and a.last_observed_at>=greatest(r.created_at,clock_timestamp()-interval '15 minutes')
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
end $$;
revoke all on function public.aviso_scan(integer) from public,anon,authenticated;
grant execute on function public.aviso_scan(integer) to service_role;

-- Any rule edit invalidates queued snapshots, including edits made outside the UI.
create or replace function private.aviso_rule_revision() returns trigger language plpgsql set search_path='' as $$
begin new.updated_at:=clock_timestamp(); return new; end $$;
drop trigger if exists aviso_rule_revision on public.aviso_rules;
create trigger aviso_rule_revision before update on public.aviso_rules for each row execute function private.aviso_rule_revision();
revoke all on function private.aviso_rule_revision() from public,anon,authenticated;

-- Limits are rechecked after edits and at period rollover. Pending reservations
-- from the preceding period are conservatively charged against the current cap
-- until reconciled; accepted/delivered receipts count by their booking period.
create or replace function private.aviso_budget_valid(p_dispatch uuid) returns boolean
language plpgsql stable set search_path='' as $$
declare d public.aviso_dispatches%rowtype; r public.aviso_rules%rowtype; lim public.aviso_organization_limits%rowtype;
 day_start timestamptz;month_start timestamptz;ct integer;
begin
 select * into d from public.aviso_dispatches where id=p_dispatch;
 select * into r from public.aviso_rules where id=d.rule_id;
 day_start:=date_trunc('day',now() at time zone 'America/Sao_Paulo') at time zone 'America/Sao_Paulo';
 month_start:=date_trunc('month',now() at time zone 'America/Sao_Paulo') at time zone 'America/Sao_Paulo';
 select count(*) into ct from public.aviso_dispatches where rule_ref_id=r.id and (private.aviso_budget_time(id,created_at)>=day_start or status in ('pending','sending','manual_review')) and status in ('pending','sending','manual_review','accepted','delivered');
 if ct>r.daily_limit then return false; end if;
 select count(*) into ct from public.aviso_dispatches where (private.aviso_budget_time(id,created_at)>=day_start or status in ('pending','sending','manual_review')) and status in ('pending','sending','manual_review','accepted','delivered');
 if ct>coalesce((select global_daily_limit from private.aviso_runtime where singleton),0) then return false; end if;
 if d.channel='push' then return true; end if;
 select * into lim from public.aviso_organization_limits where organization_id=d.organization_id;
 if not found then return false; end if;
 select count(*) into ct from public.aviso_dispatches where organization_id=d.organization_id and channel<>'push' and (private.aviso_budget_time(id,created_at)>=day_start or status in ('pending','sending','manual_review')) and status in ('pending','sending','manual_review','accepted','delivered');
 if ct>lim.daily_paid_message_cap then return false; end if;
 select count(*) into ct from public.aviso_dispatches where organization_id=d.organization_id and channel<>'push' and (private.aviso_budget_time(id,created_at)>=month_start or status in ('pending','sending','manual_review')) and status in ('pending','sending','manual_review','accepted','delivered');
 if ct>lim.monthly_credit_cap then return false; end if;
 select count(*) into ct from public.aviso_dispatches where rule_ref_id=r.id and channel<>'push' and (private.aviso_budget_time(id,created_at)>=month_start or status in ('pending','sending','manual_review')) and status in ('pending','sending','manual_review','accepted','delivered');
 return ct<=r.monthly_credit_limit;
end $$;
revoke all on function private.aviso_budget_valid(uuid) from public,anon,authenticated;

create or replace function public.aviso_cancel_unsent(p_dispatch uuid,p_token uuid) returns jsonb
language plpgsql security definer set search_path='' set lock_timeout='2s' as $$
declare q private.aviso_outbox%rowtype;
begin
 perform private.require_monitoria_service_role();perform private.aviso_lock_budget();
 select * into q from private.aviso_outbox where dispatch_id=p_dispatch for update;
 if p_token is null or q.claim_token is distinct from p_token or q.send_started_at is not null then return null; end if;
 return public.aviso_reconcile(p_dispatch,p_token,'rejected');
end $$;
revoke all on function public.aviso_cancel_unsent(uuid,uuid) from public,anon,authenticated;
grant execute on function public.aviso_cancel_unsent(uuid,uuid) to service_role;

-- Evidence access is user-scoped, MFA-protected and bound to the actual recipient.
-- No URLs, contact details, camera credentials or public storage identifiers.

create or replace function private.aviso_budget_time(p_dispatch uuid,p_created timestamptz) returns timestamptz
language sql stable set search_path='' as $$
 select coalesce((select send_started_at from private.aviso_outbox where dispatch_id=p_dispatch),p_created);
$$;
revoke all on function private.aviso_budget_time(uuid,timestamptz) from public,anon,authenticated;
-- Runtime/budget edits use the same lock as enqueue/permits, never while HTTP is in flight.
create or replace function private.aviso_budget_edit_lock() returns trigger language plpgsql security definer set search_path='' set lock_timeout='2s' as $$
begin perform private.aviso_lock_budget(); if tg_op='DELETE' then return old; end if;return new;end $$;
drop trigger if exists aviso_budget_edit_lock on public.aviso_organization_limits;
create trigger aviso_budget_edit_lock before insert or update or delete on public.aviso_organization_limits for each row execute function private.aviso_budget_edit_lock();
drop trigger if exists aviso_budget_edit_lock on private.aviso_runtime;
create trigger aviso_budget_edit_lock before update or delete on private.aviso_runtime for each row execute function private.aviso_budget_edit_lock();
revoke all on function private.aviso_budget_edit_lock() from public,anon,authenticated;

create or replace function public.aviso_set_recipient(p_rule uuid,p_consent boolean) returns boolean
language plpgsql security definer set search_path='' set lock_timeout='2s' as $$
declare org uuid; uid uuid:=auth.uid();
begin
 if uid is null or not public.current_session_meets_mfa_policy() or p_consent is null
 or not exists(select 1 from auth.sessions where id=(auth.jwt()->>'session_id')::uuid and user_id=uid and (not_after is null or not_after>clock_timestamp())) then raise exception 'authentication_required'; end if;
 select organization_id into org from public.aviso_rules where id=p_rule;
 if org is null or not private.is_org_member(org) then raise exception 'organization_not_authorized'; end if;
 if p_consent then
  if not coalesce((select enrollment_enabled from private.aviso_runtime where singleton),false) then raise exception 'enrollment_off'; end if;
  -- Explicit opt-in only, no automatic reactivation on dashboard/reload.
  insert into public.aviso_rule_recipients(rule_id,organization_id,user_id) values(p_rule,org,uid)
  on conflict(rule_id,user_id) do update set revoked_at=null;
 else update public.aviso_rule_recipients set revoked_at=coalesce(revoked_at,clock_timestamp()) where rule_id=p_rule and user_id=uid and organization_id=org;
 end if;
 return true;
end $$;
revoke all on function public.aviso_set_recipient(uuid,boolean) from public,anon;
grant execute on function public.aviso_set_recipient(uuid,boolean) to authenticated;

create table if not exists private.aviso_gateway_requests (
 dispatch_id uuid primary key references public.aviso_dispatches(id),
 recipient_user_id uuid references auth.users(id) on delete set null,
 request_body text check(request_body is null or octet_length(request_body)<=2500),
 request_digest text not null check(request_digest ~ '^[a-f0-9]{64}$'),
 posted_at timestamptz,
 gateway_revision bigint not null default 0 check(gateway_revision>=0),
 gateway_state text check(gateway_state in ('accepted','rejected','in_progress','ack_unknown')),
 provider_receipt text,
 reason_code text,
 result_body text check(octet_length(result_body)<=4096),
 result_signature text,
 result_timestamp text,
 checked_at timestamptz,
 created_at timestamptz not null default now()
);
alter table private.aviso_gateway_requests enable row level security;
revoke all on private.aviso_gateway_requests from public,anon,authenticated,service_role;
create or replace function private.aviso_gateway_request_guard() returns trigger language plpgsql set search_path='' as $$
begin
 if new.dispatch_id is distinct from old.dispatch_id or new.request_digest is distinct from old.request_digest
 or new.created_at is distinct from old.created_at or (old.posted_at is not null and new.posted_at is distinct from old.posted_at)
 or (new.request_body is distinct from old.request_body and new.request_body is not null)
 or (new.recipient_user_id is distinct from old.recipient_user_id and (new.recipient_user_id is not null or exists(select 1 from auth.users where id=old.recipient_user_id)))
 then raise exception 'gateway_request_identity_immutable'; end if;
 if new.recipient_user_id is null then new.request_body:=null; end if;
 return new;
end $$;
drop trigger if exists aviso_gateway_request_guard on private.aviso_gateway_requests;
create trigger aviso_gateway_request_guard before update on private.aviso_gateway_requests for each row execute function private.aviso_gateway_request_guard();
revoke all on function private.aviso_gateway_request_guard() from public,anon,authenticated;

create or replace function public.aviso_gateway_prepare(p_dispatch uuid,p_token uuid,p_body text) returns jsonb
language plpgsql security definer set search_path='' set lock_timeout='2s' as $$
declare q private.aviso_outbox%rowtype; d public.aviso_dispatches%rowtype; g private.aviso_gateway_requests%rowtype;
 s record; c public.aviso_recipient_consents%rowtype; b jsonb; expected jsonb; digest text;
begin
 perform private.require_monitoria_service_role();perform private.aviso_lock_budget();
 select * into q from private.aviso_outbox where dispatch_id=p_dispatch for update;
 select * into d from public.aviso_dispatches where id=p_dispatch for update;
 if p_token is null or q.claim_token is distinct from p_token or d.channel='push' then raise exception 'gateway_claim_invalid'; end if;
 if p_body is null or octet_length(p_body)>2500 then raise exception 'gateway_body_invalid'; end if;
 digest:=encode(sha256(convert_to(p_body,'UTF8')),'hex');
 select * into g from private.aviso_gateway_requests where dispatch_id=p_dispatch for update;
 if found then
  if g.request_digest<>digest then raise exception 'gateway_message_conflict'; end if;
  return jsonb_build_object('requestDigest',g.request_digest,'duplicate',true);
 end if;
 if d.status<>'sending' or q.send_started_at is null or q.claimed_at<clock_timestamp()-interval '60 seconds'
 or not coalesce((select delivery_enabled from private.aviso_runtime where singleton),false) or not private.aviso_revalidate(d.id)
 then raise exception 'gateway_context_invalid'; end if;
 select * into s from private.aviso_source(d.source_kind,d.source_id,d.organization_id);
 select * into c from public.aviso_recipient_consents where id=q.consent_id;
 b:=p_body::jsonb;
 expected:=jsonb_build_object('version','monitoria.aviso.v1','messageId',d.id,'organizationId',d.organization_id,
  'ruleId',d.rule_ref_id,'evidenceReceiptId',d.evidence_receipt_id,'channel',d.channel,'phoneE164',c.phone_e164,
  'alertCode',s.alert_code,'cameraId',s.camera_id,'lastObservedAt',b->>'lastObservedAt','consentReference',c.id);
 if b is distinct from expected or jsonb_typeof(b->'lastObservedAt')<>'string' or (b->>'lastObservedAt')::timestamptz is distinct from s.observed_at
 then raise exception 'gateway_body_outside_permit'; end if;
 insert into private.aviso_gateway_requests(dispatch_id,recipient_user_id,request_body,request_digest) values(d.id,d.recipient_user_id,p_body,digest);
 return jsonb_build_object('requestDigest',digest,'duplicate',false);
end $$;
revoke all on function public.aviso_gateway_prepare(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.aviso_gateway_prepare(uuid,uuid,text) to service_role;

create or replace function public.aviso_gateway_post_once(p_dispatch uuid,p_token uuid) returns jsonb
language plpgsql security definer set search_path='' set lock_timeout='2s' as $$
declare q private.aviso_outbox%rowtype; d public.aviso_dispatches%rowtype; g private.aviso_gateway_requests%rowtype; body text;
begin
 perform private.require_monitoria_service_role();perform private.aviso_lock_budget();
 select * into q from private.aviso_outbox where dispatch_id=p_dispatch for update;
 select * into d from public.aviso_dispatches where id=p_dispatch for update;
 select * into g from private.aviso_gateway_requests where dispatch_id=p_dispatch for update;
 if not found or p_token is null or q.claim_token is distinct from p_token then raise exception 'gateway_claim_invalid'; end if;
 if g.posted_at is not null then return null; end if;
 if g.request_body is null or d.status<>'sending' or q.claimed_at<clock_timestamp()-interval '60 seconds'
 or not coalesce((select delivery_enabled from private.aviso_runtime where singleton),false) or not private.aviso_revalidate(d.id)
 then raise exception 'gateway_context_invalid'; end if;
 body:=g.request_body;
 -- Commit this uncertainty marker BEFORE side effects. Never clear/reclaim it.
 update private.aviso_gateway_requests set posted_at=clock_timestamp(),request_body=null where dispatch_id=p_dispatch;
 return jsonb_build_object('body',body,'requestDigest',g.request_digest);
end $$;
revoke all on function public.aviso_gateway_post_once(uuid,uuid) from public,anon,authenticated;
grant execute on function public.aviso_gateway_post_once(uuid,uuid) to service_role;

-- Called ONLY after server-side verification of the signed response's raw bytes.
-- Service-only, never browser authority. Proof persistence + original ledger +
-- receipt reconciliation form ONE transaction. No current-source check on late ACK:
-- revoked/deleted context prevents new sends, not settlement of an existing obligation.
create or replace function public.aviso_gateway_apply_result(p_dispatch uuid,p_token uuid,p_result text,p_signature text,p_timestamp text) returns jsonb
language plpgsql security definer set search_path='' set lock_timeout='2s' as $$
declare q private.aviso_outbox%rowtype; d public.aviso_dispatches%rowtype; g private.aviso_gateway_requests%rowtype;
 b jsonb; revision bigint; state text; provider text; reason text; settled jsonb;
begin
 perform private.require_monitoria_service_role();perform private.aviso_lock_budget();
 select * into q from private.aviso_outbox where dispatch_id=p_dispatch for update;
 select * into d from public.aviso_dispatches where id=p_dispatch for update;
 select * into g from private.aviso_gateway_requests where dispatch_id=p_dispatch for update;
 if not found or p_token is null or q.claim_token is distinct from p_token or g.posted_at is null then raise exception 'gateway_claim_invalid'; end if;
 if p_result is null or octet_length(p_result)>4096 or p_signature is null or p_signature !~ '^[a-f0-9]{64}$'
 or p_timestamp is null or p_timestamp !~ '^[0-9]{10}$' then raise exception 'gateway_proof_invalid'; end if;
 b:=p_result::jsonb;
 if b->>'version' is distinct from 'monitoria.aviso.result.v1' or b->>'messageId' is distinct from d.id::text
 or b->>'organizationId' is distinct from d.organization_id::text or b->>'requestDigest' is distinct from g.request_digest
 or b->>'channel' is distinct from d.channel then raise exception 'gateway_result_context_invalid'; end if;
 revision:=(b->>'revision')::bigint;state:=b->>'state';provider:=b->>'providerMessageId';reason:=b->>'reasonCode';
 if revision is null or revision<1 or state is null or state not in ('accepted','rejected','in_progress','ack_unknown')
 or ((state='accepted') is distinct from (provider is not null)) or (provider is not null and provider !~ '^[A-Za-z0-9._:-]{1,200}$')
 or ((state='rejected') is distinct from (reason is not null)) or (reason is not null and reason not in ('provider_rejected','authorization_denied'))
 then raise exception 'gateway_result_invalid'; end if;
 if revision<g.gateway_revision then return jsonb_build_object('status',d.status,'stale',true); end if;
 if (revision=g.gateway_revision or g.gateway_state in ('accepted','rejected')) and
 (state is distinct from g.gateway_state or provider is distinct from g.provider_receipt or reason is distinct from g.reason_code)
 then raise exception 'gateway_result_conflict'; end if;
 if g.gateway_state='ack_unknown' and state='in_progress' then raise exception 'gateway_result_regression'; end if;
 if revision=g.gateway_revision then return jsonb_build_object('status',d.status,'duplicate',true); end if;
 settled:=public.aviso_reconcile(d.id,p_token,case state when 'accepted' then 'accepted' when 'rejected' then 'rejected' else 'unknown' end,
  case state when 'accepted' then provider when 'rejected' then 'gateway:'||reason else null end);
 update private.aviso_gateway_requests set gateway_revision=revision,gateway_state=state,provider_receipt=provider,reason_code=reason,
 result_body=p_result,result_signature=p_signature,result_timestamp=p_timestamp,checked_at=clock_timestamp() where dispatch_id=p_dispatch;
 return settled;
end $$;
revoke all on function public.aviso_gateway_apply_result(uuid,uuid,text,text,text) from public,anon,authenticated;
grant execute on function public.aviso_gateway_apply_result(uuid,uuid,text,text,text) to service_role;

create or replace function public.aviso_gateway_pending(p_limit integer default 10) returns jsonb
language plpgsql security definer set search_path='' set lock_timeout='2s' as $$
declare row record; result jsonb:='[]'::jsonb;
begin
 perform private.require_monitoria_service_role();perform private.aviso_lock_budget();
 if p_limit is null or p_limit not between 1 and 50 then raise exception 'gateway_limit_invalid'; end if;
 -- Contact payloads are not needed for lookup/reconciliation, including abandoned prepares.
 update private.aviso_gateway_requests set request_body=null where request_body is not null and created_at<clock_timestamp()-interval '15 minutes';
 for row in select g.dispatch_id,g.request_digest,d.organization_id,d.channel,q.claim_token from private.aviso_gateway_requests g
 join public.aviso_dispatches d on d.id=g.dispatch_id join private.aviso_outbox q on q.dispatch_id=d.id
 where d.status in ('sending','manual_review') order by g.checked_at nulls first,g.created_at,g.dispatch_id limit p_limit for update of g skip locked loop
  update private.aviso_gateway_requests set checked_at=clock_timestamp() where dispatch_id=row.dispatch_id;
  result:=result||jsonb_build_array(jsonb_build_object('dispatchId',row.dispatch_id,'claimToken',row.claim_token,'organizationId',row.organization_id,'channel',row.channel,'requestDigest',row.request_digest));
 end loop;
 return result;
end $$;
revoke all on function public.aviso_gateway_pending(integer) from public,anon,authenticated;
grant execute on function public.aviso_gateway_pending(integer) to service_role;

-- Read-only cross-project authorizer. The gateway must call this immediately before
-- the provider, in addition to its own tenant/consent checks. Result lookup/late ACK
-- NEVER use this gate: present-day revocation cannot erase a prior obligation.
create or replace function public.aviso_gateway_authorize(p_message_id uuid,p_organization_id uuid,p_digest text) returns boolean
language plpgsql security definer set search_path='' set lock_timeout='2s' as $$
declare d public.aviso_dispatches%rowtype; g private.aviso_gateway_requests%rowtype;
begin
 perform private.require_monitoria_service_role();
 select * into d from public.aviso_dispatches where id=p_message_id and organization_id=p_organization_id;
 if not found or d.status<>'sending' or d.channel='push' then return false; end if;
 select * into g from private.aviso_gateway_requests where dispatch_id=d.id;
 if not found or g.posted_at is null or g.request_digest is distinct from p_digest then return false; end if;
 return coalesce((select delivery_enabled and paid_enabled from private.aviso_runtime where singleton),false)
 and private.aviso_revalidate(d.id) and exists(select 1 from public.assistant_usage_events u where u.id=d.credit_usage_event_id
 and u.organization_id=d.organization_id and u.request_key='aviso:'||d.id::text and u.status in ('reserved','completed')
 and d.financial_hold_at>=u.reserved_at and d.financial_hold_at<u.reservation_expires_at and d.financial_hold_at<=g.posted_at);
end $$;
revoke all on function public.aviso_gateway_authorize(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.aviso_gateway_authorize(uuid,uuid,text) to service_role;

