-- Fix aviso_begin_send from 20261021190000: the local variable `origin` collided with
-- the `origin` columns of aviso_push_bindings/aviso_push_devices in the fan-out query
-- ("column reference \"origin\" is ambiguous"), so every Push dispatch since then
-- failed with definitive_rejection. Only the variable is renamed; logic is unchanged.
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='45s';

DO $guard$
DECLARE original text;
BEGIN
 SELECT md5(p.prosrc) INTO original FROM pg_proc p
 JOIN pg_namespace n ON n.oid=p.pronamespace
 WHERE n.nspname='public' AND p.proname='aviso_begin_send'
 AND pg_get_function_identity_arguments(p.oid)='p_dispatch uuid, p_token uuid';
 IF original IS DISTINCT FROM 'a5bd5c828a056cbc89517b47552e02ac' THEN
  RAISE EXCEPTION 'aviso_push_fanout_fix_source_drift';
 END IF;
END $guard$;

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
COMMIT;
