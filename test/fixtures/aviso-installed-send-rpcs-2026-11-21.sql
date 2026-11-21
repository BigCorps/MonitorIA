-- Read-only snapshot (2026-11-21) of the INSTALLED send-path Avisos RPCs, verbatim
-- from pg_get_functiondef: aviso_revalidate, aviso_claim, aviso_begin_send,
-- aviso_cancel_unsent, aviso_reconcile. Applied after
-- aviso-installed-rpcs-2026-11-21.sql (replacing its abbreviated begin_send)
-- and before 20261121120000_aviso_pdv_item_difference.sql in PGlite tests.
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
end $function$;

CREATE OR REPLACE FUNCTION public.aviso_claim()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET lock_timeout TO '2s'
AS $function$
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
end $function$;

CREATE OR REPLACE FUNCTION public.aviso_begin_send(p_dispatch uuid, p_token uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET lock_timeout TO '2s'
AS $function$
declare q private.aviso_outbox%rowtype; d public.aviso_dispatches%rowtype;
 destination text; app uuid; v_origin text; push_destinations text[];
begin
 perform private.require_monitoria_service_role(); perform private.aviso_lock_budget();
 select * into q from private.aviso_outbox where dispatch_id=p_dispatch for update;
 select * into d from public.aviso_dispatches where id=p_dispatch for update;
 if q.claim_token is distinct from p_token or p_token is null or q.reconciled_at is not null or q.send_started_at is not null
 or q.claimed_at<clock_timestamp()-interval '60 seconds' or d.status<>'sending' then return null; end if;
 if not coalesce((select delivery_enabled from private.aviso_runtime where singleton),false) or not private.aviso_revalidate(p_dispatch) then return null; end if;
 if d.channel='push' then
  select b.subscription_id::text,b.app_id,b.origin into destination,app,v_origin
  from public.aviso_push_bindings b where b.id=q.binding_id;
  if destination is null or app is null or v_origin is null then return null; end if;
  -- Match the original dispatch/recipient/app; revalidate each OTHER device
  -- independently against its active server-side consent and MFA session.
  select array_agg(distinct b.subscription_id::text order by b.subscription_id::text)
   into push_destinations
  from public.aviso_push_bindings b
  join private.aviso_push_devices pd on pd.origin=b.origin and pd.device_id=b.device_id
  where b.organization_id=d.organization_id and b.user_id=d.recipient_user_id
    and b.origin=v_origin and b.app_id=app
    and b.revoked_at is null and b.expires_at>clock_timestamp()
    and pd.revoked_at is null and pd.expires_at>clock_timestamp()
    and pd.user_id=b.user_id and pd.organization_id=b.organization_id
    and pd.app_id=b.app_id and pd.generation=b.generation
    and exists(select 1 from auth.sessions ss
      where ss.id=pd.session_id and ss.user_id=pd.user_id
        and (ss.not_after is null or ss.not_after>clock_timestamp())
        and (not private.user_effective_mfa_required(ss.user_id) or ss.aal='aal2'));
  -- Never truncate the list silently: OneSignal accepts max 2,000 IDs in a POST.
  if push_destinations is null or cardinality(push_destinations)>2000
    or not (destination=any(push_destinations)) then return null; end if;
 else
  select phone_e164 into destination from public.aviso_recipient_consents where id=q.consent_id;
 end if;
 if destination is null then return null; end if;
 update private.aviso_outbox set send_started_at=clock_timestamp() where dispatch_id=p_dispatch;
 return jsonb_build_object('claimToken',p_token,'dispatchId',d.id,'channel',d.channel,'destination',destination,'appId',app,'origin',v_origin,
 'receiptId',d.evidence_receipt_id,'idempotencyKey',d.id,'organizationId',d.organization_id,'ruleId',d.rule_ref_id,
 'cameraId',(select camera_id from private.aviso_source(d.source_kind,d.source_id,d.organization_id)),
 'alertCode',(select alert_code from public.aviso_rules where id=d.rule_id),'observedAt',(select observed_at from private.aviso_source(d.source_kind,d.source_id,d.organization_id)),
 'consentReference',q.consent_id)
 || case when d.channel='push' then jsonb_build_object('pushDestinations',to_jsonb(push_destinations))
         else '{}'::jsonb end;
end $function$;

CREATE OR REPLACE FUNCTION public.aviso_reconcile(p_dispatch uuid, p_token uuid, p_outcome text, p_receipt text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET lock_timeout TO '2s'
AS $function$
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
end $function$;

CREATE OR REPLACE FUNCTION public.aviso_cancel_unsent(p_dispatch uuid, p_token uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET lock_timeout TO '2s'
AS $function$
declare q private.aviso_outbox%rowtype;
begin
 perform private.require_monitoria_service_role();perform private.aviso_lock_budget();
 select * into q from private.aviso_outbox where dispatch_id=p_dispatch for update;
 if p_token is null or q.claim_token is distinct from p_token or q.send_started_at is not null then return null; end if;
 return public.aviso_reconcile(p_dispatch,p_token,'rejected');
end $function$;
