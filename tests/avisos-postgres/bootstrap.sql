create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
create schema auth; create schema private;
grant usage on schema public,auth,private to anon,authenticated,service_role;
create type public.organization_role as enum ('owner','admin','operator','viewer');
create table auth.users(id uuid primary key,mfa_required boolean not null default true);
create table public.organizations(id uuid primary key);
create table public.organization_members(organization_id uuid references organizations(id),user_id uuid references auth.users(id) on delete cascade,role public.organization_role,primary key(organization_id,user_id));
create table public.cameras(id uuid primary key,organization_id uuid references organizations(id));
create table public.assistant_usage_events(id uuid primary key,organization_id uuid references organizations(id),status text,request_key text,unique(organization_id,request_key));
create table public.intelligent_alerts(id uuid primary key,organization_id uuid references organizations(id),alert_code text,camera_id uuid references cameras(id));
create table public.operational_alerts(id uuid primary key,organization_id uuid references organizations(id),alert_code text,camera_id uuid references cameras(id));
create function auth.uid() returns uuid language sql stable as $$ select (nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'sub')::uuid $$;
create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims',true),'')::jsonb,'{}'::jsonb) $$;
create function private.mcp_org_granted(uuid) returns boolean language sql stable as $$ select true $$;
create function private.mcp_client_id() returns text language sql stable as $$ select null::text $$;
create function private.user_effective_mfa_required(uuid) returns boolean language sql stable security definer set search_path='' as $$ select coalesce((select mfa_required from auth.users where id=$1),true) $$;
create or replace function private.is_org_member(target_organization_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select
    exists (
      select 1
      from public.organization_members membership
      where membership.organization_id = target_organization_id
        and membership.user_id = auth.uid()
    )
    and private.mcp_org_granted(target_organization_id);
$$;

create or replace function private.has_org_role(
  target_organization_id uuid,
  allowed_roles public.organization_role[]
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select
    exists (
      select 1
      from public.organization_members membership
      where membership.organization_id = target_organization_id
        and membership.user_id = auth.uid()
        and membership.role = any(allowed_roles)
    )
    and private.mcp_client_id() is null;
$$;

create or replace function public.current_session_meets_mfa_policy()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select
    case
      when (select auth.uid()) is null then false
      when not private.user_effective_mfa_required(
        (select auth.uid())
      ) then true
      else coalesce(
        (select auth.jwt() ->> 'aal') = 'aal2',
        false
      )
    end;
$$;

revoke all on function public.current_session_meets_mfa_policy()
  from public, anon;

grant execute on function public.current_session_meets_mfa_policy()
  to authenticated;

grant execute on all functions in schema auth,private to authenticated,service_role;
grant select on public.organization_members,public.cameras,public.assistant_usage_events,public.intelligent_alerts,public.operational_alerts to authenticated;
alter table public.cameras enable row level security;
create policy cameras_member on public.cameras for select to authenticated using(private.is_org_member(organization_id) and public.current_session_meets_mfa_policy());
alter table public.assistant_usage_events enable row level security;
create policy usage_member on public.assistant_usage_events for select to authenticated using(private.is_org_member(organization_id) and public.current_session_meets_mfa_policy());
alter default privileges in schema public grant all on tables to service_role;
