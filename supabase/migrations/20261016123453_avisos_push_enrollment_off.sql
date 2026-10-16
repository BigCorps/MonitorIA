-- Avisos / Push device-only foundation. No registration and no delivery enabled.
-- Full financial/delivery migrations NOT applied here; exact reviewed tables and RPC.
SET lock_timeout TO '3s';
SET statement_timeout TO '45s';

create table if not exists private.aviso_runtime (
 singleton boolean primary key default true check(singleton),
 enrollment_enabled boolean not null default false,
 delivery_enabled boolean not null default false,
 paid_enabled boolean not null default false,
 global_daily_limit integer not null default 0 check(global_daily_limit between 0 and 10000)
);
insert into private.aviso_runtime(singleton) values(true) on conflict do nothing;
alter table private.aviso_runtime enable row level security;
revoke all on private.aviso_runtime from public,anon,authenticated,service_role;

create table if not exists private.aviso_push_devices (
 origin text not null, device_id uuid not null,
 user_id uuid not null references auth.users(id) on delete cascade,
 session_id uuid not null references auth.sessions(id) on delete cascade,
 organization_id uuid not null references public.organizations(id) on delete cascade,
 app_id uuid not null, external_alias text not null,
 generation integer not null default 1 check(generation>0),
 consented_at timestamptz not null default now(),
 expires_at timestamptz not null default now()+interval '30 days',
 revoked_at timestamptz,
 primary key(origin,device_id),
 check((origin='https://monitoria.cam' and app_id='1cb0d906-83af-45b4-9763-38e4cc01cf4e') or
       (origin='https://vip.monitoria.cam' and app_id='6857c8d2-8ed4-407c-962c-5ed295cebddd'))
);
alter table private.aviso_push_devices enable row level security;
revoke all on private.aviso_push_devices from public,anon,authenticated,service_role;


create table if not exists public.aviso_push_bindings (
 id uuid primary key default gen_random_uuid(),
 organization_id uuid not null references public.organizations(id) on delete cascade,
 user_id uuid not null references auth.users(id) on delete cascade,
 app_id uuid not null,
 origin text not null check(origin in ('https://monitoria.cam','https://vip.monitoria.cam')),
 device_id uuid not null,
 subscription_id uuid not null,
 external_alias text not null,
 consent_version integer not null check(consent_version > 0),
 consented_at timestamptz not null,
 expires_at timestamptz not null,
 revoked_at timestamptz,
 generation integer not null default 1 check(generation>0),
 last_validated_at timestamptz,
 created_at timestamptz not null default now(),
 unique(app_id,origin,subscription_id),
 unique(app_id,origin,user_id,organization_id,device_id),
 constraint aviso_push_binding_app check(
  (origin='https://monitoria.cam' and app_id='1cb0d906-83af-45b4-9763-38e4cc01cf4e'::uuid) or
  (origin='https://vip.monitoria.cam' and app_id='6857c8d2-8ed4-407c-962c-5ed295cebddd'::uuid))
);
create index if not exists aviso_push_bindings_org_idx on public.aviso_push_bindings(organization_id,user_id);
alter table public.aviso_push_bindings enable row level security;
drop policy if exists aviso_push_bindings_read_own on public.aviso_push_bindings;
create policy aviso_push_bindings_read_own on public.aviso_push_bindings for select to authenticated
 using (user_id=(select auth.uid()) and private.is_org_member(organization_id) and (select public.current_session_meets_mfa_policy()));
revoke all on public.aviso_push_bindings from anon,authenticated;
grant select on public.aviso_push_bindings to authenticated;

create or replace function private.aviso_revoke_membership_devices()
returns trigger language plpgsql security definer set search_path='' set lock_timeout='2s' as $$
declare dev record;
begin
 for dev in select origin,device_id from private.aviso_push_devices where organization_id=old.organization_id and user_id=old.user_id order by origin,device_id loop
  perform pg_advisory_xact_lock(hashtextextended('aviso-device:'||dev.origin||dev.device_id::text,0));
 end loop;
 update public.aviso_push_bindings set revoked_at=coalesce(revoked_at,clock_timestamp())
 where organization_id=old.organization_id and user_id=old.user_id and revoked_at is null;
 update private.aviso_push_devices set revoked_at=coalesce(revoked_at,clock_timestamp())
 where organization_id=old.organization_id and user_id=old.user_id and revoked_at is null;
 -- Paid-channel consent registry is not present at this phase.
 return old;
end $$;
drop trigger if exists aviso_revoke_membership_devices on public.organization_members;
create trigger aviso_revoke_membership_devices before delete on public.organization_members
 for each row execute function private.aviso_revoke_membership_devices();
revoke all on function private.aviso_revoke_membership_devices() from public,anon,authenticated;


create or replace function public.aviso_push_device(
 p_action text,p_origin text,p_device uuid,p_user uuid default null,p_org uuid default null,
 p_alias text default null,p_generation integer default null,p_subscription uuid default null,p_session uuid default null
) returns jsonb language plpgsql security definer set search_path='' set lock_timeout='2s' as $$
declare d private.aviso_push_devices%rowtype; app uuid; binding uuid;
begin
 perform private.require_monitoria_service_role();
 if p_action='status' then return jsonb_build_object('enrollmentEnabled',coalesce((select enrollment_enabled from private.aviso_runtime where singleton),false)); end if;
 if p_device is null then raise exception 'device_required'; end if;
 app:=case p_origin when 'https://monitoria.cam' then '1cb0d906-83af-45b4-9763-38e4cc01cf4e'::uuid
 when 'https://vip.monitoria.cam' then '6857c8d2-8ed4-407c-962c-5ed295cebddd'::uuid else null end;
 if app is null then raise exception 'origin_invalid'; end if;
 perform pg_advisory_xact_lock(hashtextextended('aviso-device:'||p_origin||p_device::text,0));
 select * into d from private.aviso_push_devices where origin=p_origin and device_id=p_device for update;
 if p_action='revoke' then
  if d.device_id is not null and ((p_generation is not null and d.generation<>p_generation) or (p_generation is null and (p_session is null or d.session_id<>p_session))) then raise exception 'device_context_changed'; end if;
  update private.aviso_push_devices set revoked_at=coalesce(revoked_at,clock_timestamp()) where origin=p_origin and device_id=p_device;
  update public.aviso_push_bindings set revoked_at=coalesce(revoked_at,clock_timestamp()) where origin=p_origin and device_id=p_device and revoked_at is null;
  return jsonb_build_object('revoked',true);
 end if;
 if not exists(select 1 from public.organization_members where organization_id=p_org and user_id=p_user)
 then raise exception 'membership_required'; end if;
 if not exists(select 1 from auth.sessions where id=p_session and user_id=p_user and (not_after is null or not_after>clock_timestamp()) and (not private.user_effective_mfa_required(p_user) or aal='aal2')) then raise exception 'session_required'; end if;
 if p_action='read' then
  if d.session_id is distinct from p_session or d.user_id is distinct from p_user or d.organization_id is distinct from p_org or d.revoked_at is not null or d.expires_at<=clock_timestamp() then return null; end if;
  return jsonb_build_object('generation',d.generation,'expiresAt',d.expires_at);
 end if;
 if not coalesce((select enrollment_enabled from private.aviso_runtime where singleton),false) then raise exception 'enrollment_off'; end if;
 if p_action='prepare' then
  if p_alias is null or p_alias !~ '^mwp_[A-Za-z0-9_-]{43}$' then raise exception 'alias_invalid'; end if;
  -- Repeating preparation preserves a healthy lease; it does not silently extend consent.
  if d.session_id=p_session and d.user_id=p_user and d.organization_id=p_org and d.external_alias=p_alias and d.revoked_at is null and d.expires_at>clock_timestamp() then
   return jsonb_build_object('generation',d.generation,'expiresAt',d.expires_at);
  end if;
  update public.aviso_push_bindings set revoked_at=coalesce(revoked_at,clock_timestamp()) where origin=p_origin and device_id=p_device and revoked_at is null;
  insert into private.aviso_push_devices(origin,device_id,user_id,session_id,organization_id,app_id,external_alias,generation)
  values(p_origin,p_device,p_user,p_session,p_org,app,p_alias,coalesce(d.generation,0)+1)
  on conflict(origin,device_id) do update set session_id=excluded.session_id,user_id=excluded.user_id,organization_id=excluded.organization_id,
   external_alias=excluded.external_alias,generation=excluded.generation,consented_at=clock_timestamp(),
   expires_at=clock_timestamp()+interval '30 days',revoked_at=null
  returning * into d;
  return jsonb_build_object('generation',d.generation,'expiresAt',d.expires_at);
 end if;
 if p_action<>'confirm' or p_subscription is null or d.session_id is distinct from p_session or d.user_id is distinct from p_user or d.organization_id is distinct from p_org
  or d.external_alias is distinct from p_alias or d.generation is distinct from p_generation or d.revoked_at is not null or d.expires_at<=clock_timestamp()
 then raise exception 'device_context_changed'; end if;
 -- A subscription cannot be stolen by a different device/account, even if client aliases are forged.
 perform pg_advisory_xact_lock(hashtextextended('aviso-sub:'||app::text||p_subscription::text,0));
 if exists(select 1 from public.aviso_push_bindings where app_id=app and subscription_id=p_subscription
  and (device_id<>p_device or ((user_id<>p_user or organization_id<>p_org) and revoked_at is null))) then raise exception 'subscription_owned_elsewhere'; end if;
 delete from public.aviso_push_bindings where app_id=app and origin=p_origin and subscription_id=p_subscription and device_id=p_device and revoked_at is not null and (user_id<>p_user or organization_id<>p_org);
 insert into public.aviso_push_bindings(organization_id,user_id,app_id,origin,device_id,subscription_id,external_alias,
 consent_version,consented_at,expires_at,generation,last_validated_at)
 values(p_org,p_user,app,p_origin,p_device,p_subscription,p_alias,1,d.consented_at,d.expires_at,d.generation,clock_timestamp())
 on conflict(app_id,origin,user_id,organization_id,device_id) do update set subscription_id=excluded.subscription_id,
 external_alias=excluded.external_alias,consented_at=excluded.consented_at,expires_at=excluded.expires_at,
 generation=excluded.generation,last_validated_at=excluded.last_validated_at,revoked_at=null
 returning id into binding;
 return jsonb_build_object('persisted',true,'bindingId',binding,'generation',d.generation);
end $$;
revoke all on function public.aviso_push_device(text,text,uuid,uuid,uuid,text,integer,uuid,uuid) from public,anon,authenticated;
grant execute on function public.aviso_push_device(text,text,uuid,uuid,uuid,text,integer,uuid,uuid) to service_role;


-- All three runtime gates remain FALSE. No provider call or sender exists in SQL.
