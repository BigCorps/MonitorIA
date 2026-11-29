begin;
set local lock_timeout = '3s';

-- The reservation changes the row version as well as locking it. A legacy
-- transaction with an older snapshot must serialize or fail closed.
alter table public.sites add column vip_mosaic_reserved_at timestamptz;

create function private.guard_vip_mosaic_site_reservation() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if current_user in ('postgres', 'service_role') then return new; end if;
  if tg_op = 'INSERT' then
    if new.vip_mosaic_reserved_at is not null then raise exception 'site reservation is service-owned'; end if;
  elsif new.vip_mosaic_reserved_at is distinct from old.vip_mosaic_reserved_at then
    raise exception 'site reservation is service-owned';
  end if;
  return new;
end;
$$;
revoke all on function private.guard_vip_mosaic_site_reservation() from public, anon, authenticated;
create trigger guard_vip_mosaic_site_reservation before insert or update of vip_mosaic_reserved_at on public.sites
  for each row execute function private.guard_vip_mosaic_site_reservation();

-- Provisioned by the pilot operator for a dedicated logical site.
-- The code is a random 32-byte capability and only its SHA-256 is stored.
create table public.vip_mosaic_pairing_codes (
  code_hash text primary key check (code_hash ~ '^[a-f0-9]{64}$'),
  organization_id uuid not null references public.vip_mosaic_pilots(organization_id) on delete cascade,
  site_id uuid not null references public.sites(id) on delete cascade,
  expires_at timestamptz not null,
  redeemed_agent_id uuid unique references public.agents(id) on delete cascade,
  created_at timestamptz not null default now(),
  check (expires_at > created_at and expires_at <= created_at + interval '30 minutes')
);
create index vip_mosaic_pairing_codes_site on public.vip_mosaic_pairing_codes(site_id);
create index vip_mosaic_pairing_codes_org on public.vip_mosaic_pairing_codes(organization_id);
alter table public.vip_mosaic_pairing_codes enable row level security;
revoke all on public.vip_mosaic_pairing_codes from public, anon, authenticated;
grant select, insert, update, delete on public.vip_mosaic_pairing_codes to service_role;

-- Use a site-row lock in both enrollment channels. Existing sites without an
-- enrolled VIP installation retain the same behavior and data.
create function private.guard_legacy_pairing_at_vip_site() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare
  reserved_at timestamptz;
begin
  if tg_op = 'UPDATE' and new.used_at is not distinct from old.used_at then return new; end if;
  select s.vip_mosaic_reserved_at into reserved_at from public.sites s where s.id = new.site_id for update;
  if reserved_at is not null then
    raise exception 'site reserved for mosaic';
  end if;
  return new;
end;
$$;
revoke all on function private.guard_legacy_pairing_at_vip_site() from public, anon, authenticated;
-- The legacy consumption marks the code used in the same transaction as
-- switching the Agent; abort that entire transaction on a reserved site.
create trigger guard_legacy_pairing_at_vip_site before insert or update of used_at on public.agent_pairing_codes
  for each row execute function private.guard_legacy_pairing_at_vip_site();

create function public.pair_vip_mosaic_installation(
  p_code_hash text, p_agent_id uuid, p_key_id text, p_public_key_pem text
) returns boolean language plpgsql security invoker set search_path = ''
set lock_timeout = '3s' set statement_timeout = '10s' as $$
declare
  grant_row public.vip_mosaic_pairing_codes%rowtype;
begin
  if p_key_id is null or p_key_id !~ '^[a-f0-9]{64}$' or p_agent_id is null or
    p_public_key_pem is null or length(p_public_key_pem) not between 80 and 1024 then return false; end if;
  select c.* into grant_row from public.vip_mosaic_pairing_codes c where c.code_hash = p_code_hash for update;
  if not found then return false; end if;

  perform 1 from public.sites s where s.id = grant_row.site_id and s.organization_id = grant_row.organization_id for update;
  if not found or grant_row.expires_at <= clock_timestamp() then return false; end if;
  perform 1 from public.vip_mosaic_pilots p
    join public.vip_projects project on project.id = p.project_id and project.organization_id = p.organization_id
    where p.organization_id = grant_row.organization_id and p.enabled and clock_timestamp() >= p.starts_at and clock_timestamp() < p.ends_at
      and project.status in ('trial_running', 'active') for share of p;
  if not found then return false; end if;

  if grant_row.redeemed_agent_id is not null then
    return grant_row.redeemed_agent_id = p_agent_id and exists (
      select 1 from public.agents a join public.agent_installation_keys k on k.agent_id = a.id
      where a.id = p_agent_id and a.agent_token_hash is null
        and a.organization_id = grant_row.organization_id and a.site_id = grant_row.site_id and a.status <> 'disabled'
        and k.key_id = p_key_id and k.public_key_pem = p_public_key_pem
    );
  end if;

  if exists (
    select 1 from public.agents a where a.site_id = grant_row.site_id and a.status <> 'disabled'
  ) or exists (
    select 1 from public.agent_pairing_codes c where c.site_id = grant_row.site_id and c.expires_at > now()
      and c.used_at is null and c.revoked_at is null
  ) or exists (
    select 1 from public.cameras c join public.agent_cameras ac on ac.camera_id = c.id and ac.enabled
    where c.site_id = grant_row.site_id
  ) then return false; end if;

  -- No bearer token is minted in agents. The legacy authenticator never
  -- accepts this installation; future VIP requests must prove the bound key.
  update public.sites set vip_mosaic_reserved_at = coalesce(vip_mosaic_reserved_at, now())
    where id = grant_row.site_id and organization_id = grant_row.organization_id;
  insert into public.agents(id, organization_id, site_id, name, status, version, platform, architecture)
    values (p_agent_id, grant_row.organization_id, grant_row.site_id,
      'MonitorIA VIP Mosaico', 'pending', '1.0.0-beta.1', 'windows-vip-mosaic', 'x64');
  insert into public.agent_installation_keys(agent_id, key_id, public_key_pem)
    values (p_agent_id, p_key_id, p_public_key_pem);
  update public.vip_mosaic_pairing_codes set redeemed_agent_id = p_agent_id where code_hash = grant_row.code_hash;
  return true;
end;
$$;
revoke all on function public.pair_vip_mosaic_installation(text,uuid,text,text) from public, anon, authenticated;
grant execute on function public.pair_vip_mosaic_installation(text,uuid,text,text) to service_role;

commit;
