-- Intake only: an explicit per-organization opt-in, not an enabled fiscal connection.
create table public.vmpay_credential_setup (
  organization_id uuid primary key references public.organizations(id) on delete cascade,
  credential_intake_enabled boolean not null default false,
  credential_ciphertext text check (credential_ciphertext is null or length(credential_ciphertext) between 20 and 4096),
  configured boolean generated always as (credential_ciphertext is not null) stored,
  configured_by uuid references auth.users(id) on delete set null,
  revision uuid not null default gen_random_uuid(),
  updated_at timestamptz not null default now()
);
comment on table public.vmpay_credential_setup is
  'Service-only VMpay credential intake; no authorization to read sales or activate a machine. Customer access exclusively through a server action.';
alter table public.vmpay_credential_setup enable row level security;
revoke all on public.vmpay_credential_setup from public, anon, authenticated, service_role;
grant select, insert, update, delete on public.vmpay_credential_setup to service_role;

-- Recheck authoritative membership and lease-like revision in the write, even
-- if a user lost membership after the dashboard session was checked.
create function public.vmpay_write_credential_setup(
  p_organization_id uuid,
  p_user_id uuid,
  p_revision uuid,
  p_ciphertext text
) returns boolean
language sql
security invoker
set search_path = ''
as $$
  with changed as (
    update public.vmpay_credential_setup s
       set credential_ciphertext = p_ciphertext,
           configured_by = p_user_id,
           revision = gen_random_uuid(),
           updated_at = now()
     where s.organization_id = p_organization_id
       and s.credential_intake_enabled
       and s.revision = p_revision
       and (select count(*) from public.organization_members m where m.user_id = p_user_id) = 1
       and exists (
         select 1 from public.organization_members m
          where m.user_id = p_user_id and m.organization_id = s.organization_id
            and m.role in ('owner', 'admin')
       )
       and (p_ciphertext is null or p_ciphertext ~ '^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$')
    returning 1
  )
  select exists(select 1 from changed);
$$;
revoke all on function public.vmpay_write_credential_setup(uuid, uuid, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.vmpay_write_credential_setup(uuid, uuid, uuid, text)
  to service_role;
