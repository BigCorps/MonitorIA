-- Read-only snapshot (2026-11-21) of the INSTALLED Avisos RPCs (create/begin_send/claim
-- abbreviated to their patched anchors and revalidate stubbed; source/evidence/enqueue/
-- scan/receipt verbatim). The verbatim send path lives in aviso-installed-send-rpcs-2026-11-21.sql.
-- patched by 20261121120000_aviso_pdv_item_difference.sql, copied from
-- pg_get_functiondef. Used only by PGlite tests to prove that the anchored
-- patches apply to the real installed code and that delivery gates remain.
CREATE OR REPLACE FUNCTION private.aviso_source(p_kind text, p_id uuid, p_org uuid)
 RETURNS TABLE(camera_id uuid, alert_code text, observed_at timestamp with time zone, revision timestamp with time zone, live boolean)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
begin
 if p_kind='intelligent' then
 return query select a.camera_id,a.alert_code,a.last_observed_at,a.updated_at,a.status='open' from public.intelligent_alerts a where a.id=p_id and a.organization_id=p_org;
 elsif p_kind='operational' then
 return query select a.camera_id,a.alert_code,a.last_observed_at,a.updated_at,a.status='open' from public.operational_alerts a where a.id=p_id and a.organization_id=p_org;
 end if;
end $function$;

CREATE OR REPLACE FUNCTION private.aviso_evidence_valid(p_kind text, p_source uuid, p_org uuid, p_camera uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
declare ids uuid[];
begin
 if p_kind='operational' then return true; end if;
 select evidence_event_ids into ids from public.intelligent_alerts where id=p_source and organization_id=p_org;
 if coalesce(cardinality(ids),0)=0 then return false; end if;
 return not exists(select 1 from unnest(ids) i where not exists(select 1 from public.events e
  where e.id=i and e.organization_id=p_org and (p_camera is null or e.camera_id=p_camera) and e.deleted_at is null and e.expires_at>now()));
end $function$;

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

 day_start:=date_trunc('day',clock_timestamp() at time zone 'America/Sao_Paulo')
   at time zone 'America/Sao_Paulo';
 select count(*) into ct from public.aviso_dispatches
 where rule_ref_id=r.id
  and (private.aviso_budget_time(id,created_at)>=day_start or status in ('pending','sending','manual_review'))
  and status in ('pending','sending','manual_review','accepted','delivered');
 if r.daily_limit>0 and ct>=r.daily_limit then
   raise exception 'rule_daily_limit';
 end if;
 if r.cooldown_minutes>0 AND NOT (r.alert_code='probable_child' AND r.channel='push')
 and exists (
  select 1 from public.aviso_dispatches where rule_ref_id=r.id
   and created_at>clock_timestamp()-make_interval(mins=>r.cooldown_minutes)
   and NOT (source_kind=r.source_kind AND source_id=p_source)
   and status in ('pending','sending','manual_review','accepted','delivered')
 ) then raise exception 'cooldown_active'; end if;
 insert into public.aviso_dispatches(id,organization_id,rule_id,rule_ref_id,source_kind,source_id,channel,status,recipient_user_id)
 values(d,r.organization_id,r.id,r.id,r.source_kind,p_source,r.channel,'pending',p_recipient);
 insert into private.aviso_outbox(dispatch_id,rule_revision,source_revision,evidence_ids,binding_id,binding_generation,consent_id,expires_at)
 values(d,r.updated_at,s.revision,case when r.source_kind='intelligent' then (select evidence_event_ids from public.intelligent_alerts where id=p_source and organization_id=r.organization_id) else '{}'::uuid[] end,b.id,b.generation,c.id,least(s.observed_at+interval '15 minutes',clock_timestamp()+interval '15 minutes'));
 return d;
end $function$;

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
 perform private.aviso_materialize_openings(p_limit);
 perform private.aviso_materialize_closings(p_limit);
 perform private.aviso_materialize_probable_children(p_limit);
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
end $function$;

CREATE OR REPLACE FUNCTION public.aviso_evidence_receipt(p_receipt uuid, p_org uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET lock_timeout TO '2s'
AS $function$
declare d public.aviso_dispatches%rowtype; ids uuid[];
begin
 if auth.uid() is null or not public.current_session_meets_mfa_policy() or not private.is_org_member(p_org)
 or not exists(select 1 from auth.sessions where id=(auth.jwt()->>'session_id')::uuid and user_id=auth.uid() and (not_after is null or not_after>clock_timestamp())) then return null; end if;
 select * into d from public.aviso_dispatches where evidence_receipt_id=p_receipt and organization_id=p_org
 and recipient_user_id=auth.uid() and (status in ('accepted','delivered')
    or (status='manual_review' and channel in ('sms','whatsapp')
      and exists (
        select 1 from private.aviso_outbox q
        where q.dispatch_id=public.aviso_dispatches.id and q.outcome='unknown'
          and q.send_started_at is not null
      )));
 if not found then return null; end if;
 select evidence_ids into ids from private.aviso_outbox where dispatch_id=d.id;
 if ids is null then return null; end if;
 if exists(select 1 from unnest(ids) i where not exists(select 1 from public.events e where e.id=i and e.organization_id=p_org and e.deleted_at is null and e.expires_at>now())) then return null; end if;
 return jsonb_build_object('eventIds',ids,'sourceKind',d.source_kind);
end $function$;

CREATE OR REPLACE FUNCTION public.aviso_create_and_activate_self(p_org uuid, p_name text, p_code text, p_source text, p_camera uuid, p_scope text, p_channel text, p_cooldown integer, p_daily integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET lock_timeout TO '2s'
AS $function$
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
  ) OR (p_code='probable_child' AND p_channel='sms')
 THEN RAISE EXCEPTION 'aviso_rule_invalid'; END IF;

 IF p_camera IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM public.cameras c WHERE c.id=p_camera AND c.organization_id=p_org
 ) THEN RAISE EXCEPTION 'aviso_camera_invalid'; END IF;
 v_ready:=public.aviso_pilot_customer_ready(p_org);
 v_channel_ready:=EXISTS (
   SELECT 1 FROM public.aviso_recipient_consents c
   WHERE c.organization_id=p_org AND c.user_id=v_uid AND c.channel=p_channel
    AND c.revoked_at IS NULL AND c.phone_verified_at IS NOT NULL
  ) OR p_channel='push';
 v_status:=CASE WHEN v_ready AND v_channel_ready THEN 'active' ELSE 'draft' END;
 INSERT INTO public.aviso_rules(
  organization_id,name,source_kind,alert_code,camera_id,
  camera_scope,channel,status,cooldown_minutes,daily_limit,monthly_credit_limit
 ) VALUES (
  p_org,trim(p_name),p_source,p_code,p_camera,
  p_scope,p_channel,'draft',p_cooldown,p_daily,0
 ) RETURNING id INTO v_id;
 RETURN jsonb_build_object('id',v_id,'status',v_status);
END $function$;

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
 perform private.require_monitoria_service_role();
 select * into q from private.aviso_outbox where dispatch_id=p_dispatch;
 select * into d from public.aviso_dispatches where id=p_dispatch;
 if not coalesce((select delivery_enabled from private.aviso_runtime where singleton),false) or not private.aviso_revalidate(p_dispatch) then return null; end if;
 destination:='00000000-0000-4000-8000-0000000000aa';
 return jsonb_build_object('claimToken',p_token,'dispatchId',d.id,'channel',d.channel,'destination',destination,'appId',app,'origin',v_origin,
 'receiptId',d.evidence_receipt_id,'idempotencyKey',d.id,'organizationId',d.organization_id,'ruleId',d.rule_ref_id,
 'cameraId',(select camera_id from private.aviso_source(d.source_kind,d.source_id,d.organization_id)),
 'alertCode',(select alert_code from public.aviso_rules where id=d.rule_id),'observedAt',(select observed_at from private.aviso_source(d.source_kind,d.source_id,d.organization_id)),
 'consentReference',q.consent_id)
 || case when d.channel='push' then jsonb_build_object('pushDestinations',to_jsonb(push_destinations))
         else '{}'::jsonb end;
end $function$;

-- Stub: the dispatch revalidation is exercised verbatim in the send-path fixture.
CREATE OR REPLACE FUNCTION private.aviso_revalidate(p_dispatch uuid)
 RETURNS boolean LANGUAGE sql STABLE SET search_path TO '' AS $function$ SELECT true $function$;

-- Abbreviated claim keeping the exact installed revalidation anchor.
CREATE OR REPLACE FUNCTION public.aviso_claim()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare d public.aviso_dispatches%rowtype;
begin
 perform private.require_monitoria_service_role();
 select * into d from public.aviso_dispatches where status='pending' order by created_at,id limit 1;
 if not found then return null; end if;
 if not private.aviso_revalidate(d.id) then
  return jsonb_build_object('blocked',true,'dispatchId',d.id);
 end if;
 return jsonb_build_object('dispatchId',d.id);
end $function$;
