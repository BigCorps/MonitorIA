-- Pending approval: no production application. No changes to trial, billing or Agent contracts.
create table public.cloud_assisted_requests (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete restrict,
  site_id uuid not null references public.sites(id) on delete restrict,
  requested_by uuid not null references auth.users(id) on delete restrict,
  idempotency_key uuid not null,
  mode text not null check (mode in ('cloud_assisted','vms_assisted')),
  protocol text not null check (protocol in ('rtsp','rtmp','other')),
  state text not null default 'aguardando' check (state in ('aguardando','diagnosticando','conectando','validando','pronto','incompativel')),
  reason text not null default 'assistance_required' check (reason in ('assistance_required','protocol_unsupported','network_unreachable','equipment_incompatible','validation_pending','ready')),
  revision integer not null default 0 check (revision >= 0),
  agent_id uuid references public.agents(id) on delete restrict,
  camera_id uuid references public.cameras(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id,idempotency_key),
  foreign key (organization_id, camera_id) references public.cameras(organization_id,id)
);
create unique index cloud_assisted_one_request_per_site on public.cloud_assisted_requests(site_id) where state <> 'incompativel';
create index cloud_assisted_org_created on public.cloud_assisted_requests(organization_id,created_at desc);
create index cloud_assisted_actor on public.cloud_assisted_requests(requested_by);
create index cloud_assisted_agent on public.cloud_assisted_requests(agent_id);
create index cloud_assisted_camera on public.cloud_assisted_requests(camera_id);
alter table public.cloud_assisted_requests enable row level security;
revoke all on public.cloud_assisted_requests from public, anon, authenticated;
grant select on public.cloud_assisted_requests to authenticated;
grant all on public.cloud_assisted_requests to service_role;
create policy cloud_assisted_member_read on public.cloud_assisted_requests for select to authenticated
  using (private.is_org_member(organization_id));

-- Not exposed by the Data API. Each installation gets a NEW dedicated site. No
-- existing site's Agent can be disabled by pairing this installation.
create table private.cloud_assisted_installations (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null unique references public.cloud_assisted_requests(id) on delete restrict,
  organization_id uuid not null references public.organizations(id) on delete restrict,
  site_id uuid not null unique references public.sites(id) on delete restrict,
  pairing_id uuid references public.agent_pairing_codes(id) on delete restrict,
  agent_id uuid unique references public.agents(id) on delete restrict,
  fingerprint_hash text unique,
  verified_by uuid references auth.users(id) on delete restrict,
  verified_at timestamptz,
  created_at timestamptz not null default now(),
  check (fingerprint_hash is null or fingerprint_hash ~ '^[a-f0-9]{64}$')
);
alter table private.cloud_assisted_installations enable row level security;
revoke all on private.cloud_assisted_installations from public, anon, authenticated;
grant all on private.cloud_assisted_installations to service_role;
create index cloud_assisted_installation_org on private.cloud_assisted_installations(organization_id);
create index cloud_assisted_installation_pairing on private.cloud_assisted_installations(pairing_id);

create function public.request_cloud_assisted_onboarding(p_actor_id uuid,p_site_id uuid,p_mode text,p_protocol text,p_idempotency_key uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_org uuid; v_request public.cloud_assisted_requests%rowtype;
begin
  perform private.require_monitoria_service_role();
  -- Locking the site serializes distinct keys as well as identical retries.
  select organization_id into v_org from public.sites where id=p_site_id for update;
  if v_org is null then raise exception 'site_not_found'; end if;
  if not exists(select 1 from public.organization_members where organization_id=v_org and user_id=p_actor_id and role in ('owner','admin')) then
    raise exception 'not_authorized';
  end if;
  if p_mode is null or p_mode not in ('cloud_assisted','vms_assisted') or p_protocol is null or p_protocol not in ('rtsp','rtmp','other') or p_idempotency_key is null then
    raise exception 'invalid_request';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(v_org::text||':'||p_idempotency_key::text,0));
  select * into v_request from public.cloud_assisted_requests where organization_id=v_org and idempotency_key=p_idempotency_key;
  if found then
    if v_request.site_id<>p_site_id or v_request.mode<>p_mode or v_request.protocol<>p_protocol then raise exception 'idempotency_conflict'; end if;
    return to_jsonb(v_request);
  end if;
  if exists(select 1 from public.cloud_assisted_requests where site_id=p_site_id and state<>'incompativel') then raise exception 'active_request_exists'; end if;
  insert into public.cloud_assisted_requests(organization_id,site_id,requested_by,idempotency_key,mode,protocol)
    values(v_org,p_site_id,p_actor_id,p_idempotency_key,p_mode,p_protocol) returning * into v_request;
  insert into public.audit_logs(organization_id,actor_user_id,action,entity_type,entity_id,metadata)
    values(v_org,p_actor_id,'cloud_assisted.requested','cloud_assisted_request',v_request.id::text,'{}');
  return to_jsonb(v_request);
end $$;
revoke all on function public.request_cloud_assisted_onboarding(uuid,uuid,text,text,uuid) from public,anon,authenticated;
grant execute on function public.request_cloud_assisted_onboarding(uuid,uuid,text,text,uuid) to service_role;

create function public.manage_cloud_assisted_onboarding(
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
    if r.protocol not in ('rtsp','rtmp') then raise exception 'protocol_unsupported'; end if;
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
    if coalesce((v_readiness->>'ready')::boolean,false) and v_readiness->>'agentId'=r.agent_id::text then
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

-- Local discovery accepts LAN targets and sealed credentials. It must NEVER be
-- scheduled on a shared cloud VM, even through an older dashboard action/API.
create function private.guard_cloud_assisted_discovery() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists(select 1 from private.cloud_assisted_installations i
    where i.site_id=new.site_id or i.agent_id=new.agent_id
      or exists(select 1 from public.agents a where a.id=new.agent_id and a.site_id=i.site_id)) then
    raise exception 'cloud_assisted_local_discovery_forbidden';
  end if;
  return new;
end $$;
revoke all on function private.guard_cloud_assisted_discovery() from public,anon,authenticated;
-- This pre-existing operational table is not present in every historical local
-- schema snapshot. Install the guard when available; validate it before rollout.
do $$ begin
  if to_regclass('public.discovery_runs') is not null then
    execute 'create trigger cloud_assisted_no_local_discovery before insert or update on public.discovery_runs for each row execute function private.guard_cloud_assisted_discovery()';
  end if;
end $$;

-- Preserve the reserved site's ownership and the server-assigned antifraud
-- identity against generic CRUD/RLS paths. Normal heartbeat updates still work.
create function private.guard_cloud_assisted_agent() returns trigger
language plpgsql security definer set search_path = '' as $$
declare i private.cloud_assisted_installations%rowtype;
begin
  if tg_op='UPDATE' and (new.site_id is distinct from old.site_id or new.organization_id is distinct from old.organization_id)
    and exists(select 1 from private.cloud_assisted_installations where site_id=old.site_id) then
    raise exception 'cloud_assisted_identity_immutable';
  end if;
  select x.* into i from private.cloud_assisted_installations x where
    x.site_id=new.site_id or x.site_id=old.site_id or x.agent_id=old.id limit 1;
  if found then
    perform private.require_monitoria_service_role();
    if tg_op='DELETE' then return old; end if;
    if new.organization_id is distinct from i.organization_id or new.site_id is distinct from i.site_id
      or (i.fingerprint_hash is not null and i.agent_id=new.id and new.metadata->>'installationFingerprintHash' is distinct from i.fingerprint_hash) then
      raise exception 'cloud_assisted_identity_immutable';
    end if;
  end if;
  if tg_op='DELETE' then return old; end if;
  return new;
end $$;
revoke all on function private.guard_cloud_assisted_agent() from public,anon,authenticated;
create trigger cloud_assisted_agent_identity before insert or update or delete on public.agents for each row execute function private.guard_cloud_assisted_agent();

create function private.guard_cloud_assisted_site() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists(select 1 from private.cloud_assisted_installations where site_id=old.id) then
    perform private.require_monitoria_service_role();
    if new.organization_id is distinct from old.organization_id then raise exception 'cloud_assisted_identity_immutable'; end if;
  end if;
  return new;
end $$;
revoke all on function private.guard_cloud_assisted_site() from public,anon,authenticated;
create trigger cloud_assisted_site_identity before update on public.sites for each row execute function private.guard_cloud_assisted_site();

create function private.guard_cloud_assisted_mapping() returns trigger
language plpgsql security definer set search_path = '' as $$
declare i private.cloud_assisted_installations%rowtype;
begin
  if tg_op='DELETE' then
    if exists(select 1 from private.cloud_assisted_installations x where
      x.site_id=(select site_id from public.agents where id=old.agent_id)
      or x.site_id=(select site_id from public.cameras where id=old.camera_id)) then
      perform private.require_monitoria_service_role();
    end if;
    return old;
  end if;
  if tg_op='UPDATE' and (new.agent_id is distinct from old.agent_id or new.camera_id is distinct from old.camera_id)
    and exists(select 1 from private.cloud_assisted_installations x where
      x.site_id=(select site_id from public.agents where id=old.agent_id)
      or x.site_id=(select site_id from public.cameras where id=old.camera_id)) then
    raise exception 'cloud_assisted_identity_immutable';
  end if;
  select x.* into i from private.cloud_assisted_installations x where
    x.site_id=(select site_id from public.agents where id=new.agent_id)
    or x.site_id=(select site_id from public.cameras where id=new.camera_id) limit 1;
  if found then
    perform private.require_monitoria_service_role();
    if not exists(select 1 from public.cameras c where c.id=new.camera_id and c.organization_id=i.organization_id and c.site_id=i.site_id)
      or not exists(select 1 from public.agents a where a.id=new.agent_id and a.organization_id=i.organization_id and a.site_id=i.site_id)
      or to_jsonb(new)->>'encrypted_rtsp_config' is not null then
      raise exception 'unsafe_binding';
    end if;
  end if;
  return new;
end $$;
revoke all on function private.guard_cloud_assisted_mapping() from public,anon,authenticated;
create trigger cloud_assisted_mapping_scope before insert or update or delete on public.agent_cameras for each row execute function private.guard_cloud_assisted_mapping();

create function private.guard_cloud_assisted_camera() returns trigger
language plpgsql security definer set search_path = '' as $$
declare i private.cloud_assisted_installations%rowtype;
begin
  if tg_op='UPDATE' and (new.site_id is distinct from old.site_id or new.organization_id is distinct from old.organization_id)
    and exists(select 1 from private.cloud_assisted_installations where site_id=old.site_id) then
    raise exception 'cloud_assisted_identity_immutable';
  end if;
  select x.* into i from private.cloud_assisted_installations x where x.site_id=old.site_id or x.site_id=new.site_id limit 1;
  if found then
    perform private.require_monitoria_service_role();
    if tg_op='DELETE' then return old; end if;
    if new.organization_id is distinct from i.organization_id or new.site_id is distinct from i.site_id then
      raise exception 'cloud_assisted_identity_immutable';
    end if;
  end if;
  if tg_op='DELETE' then return old; end if;
  return new;
end $$;
revoke all on function private.guard_cloud_assisted_camera() from public,anon,authenticated;
create trigger cloud_assisted_camera_identity before insert or update or delete on public.cameras for each row execute function private.guard_cloud_assisted_camera();

-- Existing customer pairing actions must not replace an operator-managed runtime.
create function private.guard_cloud_assisted_pairing() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_request uuid;
begin
  select request_id into v_request from private.cloud_assisted_installations where site_id=new.site_id;
  if found and current_setting('monitoria.cloud_pairing_request',true) is distinct from v_request::text then
    raise exception 'cloud_assisted_pairing_operator_required';
  end if;
  return new;
end $$;
revoke all on function private.guard_cloud_assisted_pairing() from public,anon,authenticated;
create trigger cloud_assisted_pairing_scope before insert on public.agent_pairing_codes for each row execute function private.guard_cloud_assisted_pairing();

-- The existing trial endpoints remain unchanged. A managed runtime must acquire
-- its stable antifraud identity and operator verification BEFORE either trial
-- engine can attach it, even if the customer races the operator's bind action.
create function private.guard_cloud_assisted_trial() returns trigger
language plpgsql security definer set search_path = '' as $$
declare i private.cloud_assisted_installations%rowtype; v_camera uuid;
begin
  select x.* into i from private.cloud_assisted_installations x where
    x.site_id=(select site_id from public.agents where id=new.agent_id)
    or x.site_id=(select site_id from public.cameras where id=new.camera_id) limit 1;
  if found then
    select camera_id into v_camera from public.cloud_assisted_requests where id=i.request_id;
    if i.verified_at is null or i.fingerprint_hash is null or i.agent_id is null
      or (new.agent_id is not null and new.agent_id<>i.agent_id)
      or (new.camera_id is not null and new.camera_id is distinct from v_camera) then
      raise exception 'cloud_assisted_not_validated';
    end if;
  end if;
  return new;
end $$;
revoke all on function private.guard_cloud_assisted_trial() from public,anon,authenticated;
create trigger cloud_assisted_trial_identity before insert or update on public.trial_runs for each row execute function private.guard_cloud_assisted_trial();
create trigger cloud_assisted_trial_camera_identity before insert or update on public.trial_run_cameras for each row execute function private.guard_cloud_assisted_trial();
