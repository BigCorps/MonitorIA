-- Additive follow-up; previous migration remains immutable. Pending approval.
alter table public.cloud_assisted_requests add column resolved_protocol text
  check (resolved_protocol in ('rtsp','rtmp'));

create function public.qualify_cloud_assisted_onboarding(p_request_id uuid,p_actor_id uuid,p_revision integer,p_protocol text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare r public.cloud_assisted_requests%rowtype;
begin
  perform private.require_monitoria_service_role();
  if p_actor_id is null or not exists(select 1 from auth.users where id=p_actor_id) then raise exception 'not_authorized'; end if;
  select * into r from public.cloud_assisted_requests where id=p_request_id for update;
  if not found then raise exception 'request_not_found'; end if;
  if p_revision is null or p_revision<>r.revision then raise exception 'revision_conflict'; end if;
  if r.state<>'diagnosticando' or exists(select 1 from private.cloud_assisted_installations where request_id=r.id) then raise exception 'invalid_transition'; end if;
  if p_protocol is null or p_protocol not in ('rtsp','rtmp') then raise exception 'protocol_unsupported'; end if;
  update public.cloud_assisted_requests set resolved_protocol=p_protocol,revision=revision+1,updated_at=now() where id=r.id returning * into r;
  insert into public.audit_logs(organization_id,actor_user_id,action,entity_type,entity_id,metadata)
    values(r.organization_id,p_actor_id,'cloud_assisted.qualify','cloud_assisted_request',r.id::text,jsonb_build_object('protocol',p_protocol,'revision',r.revision));
  return jsonb_build_object('requestId',r.id,'state',r.state,'revision',r.revision,'cameraId',r.camera_id);
end $$;
revoke all on function public.qualify_cloud_assisted_onboarding(uuid,uuid,integer,text) from public,anon,authenticated;
grant execute on function public.qualify_cloud_assisted_onboarding(uuid,uuid,integer,text) to service_role;

create or replace function public.manage_cloud_assisted_onboarding(
  p_request_id uuid,p_actor_id uuid,p_revision integer,p_action text,
  p_agent_id uuid default null,p_camera_id uuid default null,p_reason text default null,p_code_hash text default null,p_verified boolean default false
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  r public.cloud_assisted_requests%rowtype; i private.cloud_assisted_installations%rowtype;
  a public.agents%rowtype; v_site uuid; v_pair uuid; v_expires timestamptz;
  v_readiness jsonb; v_next text; v_reason text; v_result jsonb := '{}'::jsonb;
begin
  -- The HTTP boundary additionally verifies a current, confirmed internal operator.
  -- Never grant this RPC to authenticated: callers cannot self-assert actor_id.
  perform private.require_monitoria_service_role();
  if p_actor_id is null or not exists(select 1 from auth.users where id=p_actor_id) then raise exception 'not_authorized'; end if;
  select * into r from public.cloud_assisted_requests where id=p_request_id for update;
  if not found then raise exception 'request_not_found'; end if;
  if p_revision is null or p_revision<>r.revision then raise exception 'revision_conflict'; end if;
  select * into i from private.cloud_assisted_installations where request_id=r.id for update;
  if p_action in ('prepare','bind','validate') and not exists(select 1 from pg_catalog.pg_trigger where tgname='cloud_assisted_no_local_discovery' and tgrelid=to_regclass('public.discovery_runs') and tgenabled in ('O','A')) then
    raise exception 'cloud_assisted_security_not_ready';
  end if;
  v_reason := 'assistance_required';
  if p_action='diagnose' and r.state='aguardando' then v_next:='diagnosticando';
  elsif p_action='prepare' and r.state in ('diagnosticando','conectando') then
    if coalesce(r.resolved_protocol,r.protocol) not in ('rtsp','rtmp') then raise exception 'protocol_unsupported'; end if;
    if p_code_hash is null or p_code_hash !~ '^[a-f0-9]{64}$' then raise exception 'invalid_request'; end if;
    if i.id is null then
      insert into public.sites(organization_id,name) values(r.organization_id,'Conexão assistida') returning id into v_site;
      insert into private.cloud_assisted_installations(request_id,organization_id,site_id)
        values(r.id,r.organization_id,v_site) returning * into i;
    end if;
    perform 1 from public.sites where id=i.site_id and organization_id=r.organization_id for update;
    if not found or exists(select 1 from public.agents where site_id=i.site_id and status<>'disabled')
      or exists(select 1 from public.cameras where site_id=i.site_id) then raise exception 'installation_not_empty'; end if;
    perform set_config('monitoria.cloud_pairing_request',r.id::text,true);
    update public.agent_pairing_codes set revoked_at=now() where site_id=i.site_id and used_at is null and revoked_at is null;
    v_expires:=now()+interval '15 minutes';
    insert into public.agent_pairing_codes(organization_id,site_id,camera_id,code_hash,expires_at,created_by)
      values(r.organization_id,i.site_id,null,p_code_hash,v_expires,p_actor_id) returning id into v_pair;
    perform set_config('monitoria.cloud_pairing_request','',true);
    update private.cloud_assisted_installations set pairing_id=v_pair where id=i.id;
    v_result:=jsonb_build_object('installationId',i.id,'connectionSiteId',i.site_id,'expiresAt',v_expires);
    v_next:='conectando';
  elsif p_action='bind' and r.state='conectando' then
    if p_verified is distinct from true or i.id is null or p_agent_id is null or p_camera_id is null then raise exception 'unsafe_binding'; end if;
    select * into a from public.agents where id=p_agent_id and organization_id=r.organization_id and site_id=i.site_id and status<>'disabled' for update;
    if not found or a.platform is distinct from 'linux' or not exists(select 1 from public.agent_pairing_codes where id=i.pairing_id and used_by_agent_id=a.id and used_at is not null)
      or not exists(select 1 from public.cameras c join public.agent_cameras ac on ac.camera_id=c.id
        where c.id=p_camera_id and c.organization_id=r.organization_id and c.site_id=i.site_id and c.pairing_status='paired' and ac.agent_id=a.id and ac.enabled)
      or (i.agent_id is not null and i.agent_id<>a.id) then raise exception 'unsafe_binding'; end if;
    -- An installation fingerprint is assigned only before its first test. Keep
    -- existing fraud checks intact; never replace a device fingerprint or trial.
    if exists(select 1 from public.trial_runs where agent_id=a.id or camera_id=p_camera_id)
      or exists(select 1 from public.trial_run_cameras where agent_id=a.id or camera_id=p_camera_id) then raise exception 'trial_already_started'; end if;
    if nullif(a.metadata->>'installationFingerprintHash','') is not null
      and a.metadata->>'installationFingerprintHash' is distinct from i.fingerprint_hash then raise exception 'fingerprint_conflict'; end if;
    -- SHA-256 of server-created, stable installation identity; NOT a host-wide VM
    -- identifier, caller-chosen fingerprint or replacement for user/org checks.
    i.fingerprint_hash:=encode(sha256(convert_to('monitoria-cloud-v1:'||r.organization_id::text||':'||i.id::text,'UTF8')),'hex');
    update public.agents set metadata=metadata||jsonb_build_object('installationFingerprintHash',i.fingerprint_hash) where id=a.id;
    update private.cloud_assisted_installations set agent_id=a.id,fingerprint_hash=i.fingerprint_hash,verified_by=p_actor_id,verified_at=now() where id=i.id;
    update public.cloud_assisted_requests set agent_id=a.id,camera_id=p_camera_id where id=r.id;
    v_next:='validando'; v_reason:='validation_pending';
  elsif p_action='validate' and r.state in ('validando','pronto') then
    if r.camera_id is null or r.agent_id is null or i.verified_at is null or i.agent_id is distinct from r.agent_id
      or not exists(select 1 from public.agents where id=r.agent_id and organization_id=r.organization_id and site_id=i.site_id and status<>'disabled')
      or not exists(select 1 from public.cameras where id=r.camera_id and organization_id=r.organization_id and site_id=i.site_id) then raise exception 'unsafe_binding'; end if;
    v_readiness:=private.monitoria_trial_readiness(r.organization_id,r.camera_id);
    if coalesce((v_readiness->>'ready')::boolean,false) and v_readiness->>'agentId'=r.agent_id::text
      and exists(select 1 from public.storage_assets where organization_id=r.organization_id and camera_id=r.camera_id and status='ready' and deleted_at is null and kind in ('analysis_frame','event_keyframe') and captured_at is not null) then
      v_next:='pronto';v_reason:='ready';
    else v_next:='validando';v_reason:='validation_pending'; end if;
  elsif p_action='unsupported' and r.state in ('aguardando','diagnosticando','conectando','validando') then
    if p_reason is null or p_reason not in ('protocol_unsupported','network_unreachable','equipment_incompatible','assistance_required') then raise exception 'invalid_request'; end if;
    v_next:='incompativel';v_reason:=p_reason;
  elsif p_action='retry' and r.state in ('incompativel','pronto','validando') then
    if exists(select 1 from public.cloud_assisted_requests where site_id=r.site_id and id<>r.id and state<>'incompativel') then raise exception 'active_request_exists'; end if;
    -- Reuse the same camera and installation, including after conversion.
    v_next:=case when r.camera_id is not null then 'validando' when i.id is not null then 'conectando' else 'diagnosticando' end;
  else raise exception 'invalid_transition'; end if;
  update public.cloud_assisted_requests set state=v_next,reason=v_reason,revision=revision+1,updated_at=now() where id=r.id returning * into r;
  insert into public.audit_logs(organization_id,actor_user_id,action,entity_type,entity_id,metadata)
    values(r.organization_id,p_actor_id,'cloud_assisted.'||p_action,'cloud_assisted_request',r.id::text,jsonb_build_object('revision',r.revision,'state',r.state));
  return v_result||jsonb_build_object('requestId',r.id,'state',r.state,'revision',r.revision,'cameraId',r.camera_id);
end $$;
revoke all on function public.manage_cloud_assisted_onboarding(uuid,uuid,integer,text,uuid,uuid,text,text,boolean) from public,anon,authenticated;
grant execute on function public.manage_cloud_assisted_onboarding(uuid,uuid,integer,text,uuid,uuid,text,text,boolean) to service_role;


-- Both pre-existing trial engines must enforce the cloud readiness gate when
-- attaching a managed camera. Status-only updates/conversion remain possible
-- during outages; eligibility and explicit start confirmation stay unchanged.
create or replace function private.guard_cloud_assisted_trial() returns trigger
language plpgsql security definer set search_path = '' as $$
declare i private.cloud_assisted_installations%rowtype; v_camera uuid; v_state text; v_readiness jsonb;
begin
  select x.* into i from private.cloud_assisted_installations x where
    x.site_id=(select site_id from public.agents where id=new.agent_id)
    or x.site_id=(select site_id from public.cameras where id=new.camera_id) limit 1;
  if found then
    select camera_id,state into v_camera,v_state from public.cloud_assisted_requests where id=i.request_id;
    if i.verified_at is null or i.fingerprint_hash is null or i.agent_id is null
      or (new.agent_id is not null and new.agent_id<>i.agent_id)
      or (new.camera_id is not null and new.camera_id is distinct from v_camera) then
      raise exception 'cloud_assisted_not_validated';
    end if;
    if tg_op='INSERT' or new.agent_id is distinct from old.agent_id or new.camera_id is distinct from old.camera_id then
      v_readiness:=private.monitoria_trial_readiness(i.organization_id,v_camera);
      if v_state is distinct from 'pronto' or coalesce((v_readiness->>'ready')::boolean,false) is not true
        or v_readiness->>'agentId' is distinct from i.agent_id::text
        or not exists(select 1 from public.storage_assets where organization_id=i.organization_id and camera_id=v_camera and status='ready' and deleted_at is null and kind in ('analysis_frame','event_keyframe') and captured_at is not null) then
        raise exception 'cloud_assisted_not_ready';
      end if;
    end if;
  end if;
  return new;
end $$;
revoke all on function private.guard_cloud_assisted_trial() from public,anon,authenticated;
