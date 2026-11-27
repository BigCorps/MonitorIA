create table public.protect_pairing_codes (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  site_id uuid not null,
  created_by uuid references auth.users(id) on delete set null,
  code_hash text not null unique check (code_hash ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz not null,
  consumed_at timestamptz,
  revoked_at timestamptz,
  foreign key (organization_id, site_id) references public.sites (organization_id, id) on delete cascade
);

create table public.protect_installations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  site_id uuid not null,
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  paired_at timestamptz not null default now(),
  revoked_at timestamptz,
  revoked_by uuid references auth.users(id) on delete set null,
  foreign key (organization_id, site_id) references public.sites (organization_id, id) on delete cascade
);

create index protect_pairing_site_idx on public.protect_pairing_codes (organization_id, site_id);
create index protect_pairing_issuer_idx on public.protect_pairing_codes (created_by);
create index protect_installations_site_idx on public.protect_installations (organization_id, site_id);
create index protect_installations_revoker_idx on public.protect_installations (revoked_by);
create unique index protect_installations_active_site_idx on public.protect_installations (organization_id, site_id)
  where revoked_at is null;

alter table public.protect_pairing_codes enable row level security;
alter table public.protect_installations enable row level security;
revoke all on public.protect_pairing_codes, public.protect_installations from public, anon, authenticated;
grant select, insert, update on public.protect_pairing_codes, public.protect_installations to service_role;

create function public.protect_issue_pairing_code(p_org uuid, p_site uuid, p_actor uuid, p_hash text)
returns timestamptz language plpgsql security invoker set search_path = '' as $$
declare
  v_expires timestamptz := clock_timestamp() + interval '10 minutes';
begin
  if not exists (select 1 from public.organization_members
    where organization_id = p_org and user_id = p_actor and role in ('owner','admin'))
  then raise exception 'protect_pairing_forbidden' using errcode = '42501'; end if;

  perform 1 from public.sites where organization_id = p_org and id = p_site for update;
  if not found then raise exception 'protect_pairing_forbidden' using errcode = '42501'; end if;
  if exists (select 1 from public.protect_installations where organization_id = p_org and site_id = p_site and revoked_at is null)
  then raise exception 'protect_installation_already_linked'; end if;

  update public.protect_pairing_codes set revoked_at = clock_timestamp()
    where organization_id = p_org and site_id = p_site and consumed_at is null and revoked_at is null;
  insert into public.protect_pairing_codes (organization_id,site_id,created_by,code_hash,expires_at)
    values (p_org,p_site,p_actor,p_hash,v_expires);
  return v_expires;
end;
$$;

create function public.protect_exchange_pairing_code(p_hash text, p_token_hash text, p_expected_site uuid default null)
returns uuid language plpgsql security invoker set search_path = '' as $$
declare
  v_code public.protect_pairing_codes%rowtype;
  v_installation uuid;
begin
  -- Use the same site → code lock ordering as code issuance.
  select * into v_code from public.protect_pairing_codes where code_hash = p_hash;
  if not found or (p_expected_site is not null and v_code.site_id <> p_expected_site) then return null; end if;
  perform 1 from public.sites where organization_id = v_code.organization_id and id = v_code.site_id for update;
  if not found then return null; end if;

  update public.protect_pairing_codes c set consumed_at = clock_timestamp()
    where c.id = v_code.id and c.consumed_at is null and c.revoked_at is null and c.expires_at > clock_timestamp()
      and exists (select 1 from public.organization_members m
        where m.organization_id = c.organization_id and m.user_id = c.created_by and m.role in ('owner','admin'))
      and not exists (select 1 from public.protect_installations i
        where i.organization_id = c.organization_id and i.site_id = c.site_id and i.revoked_at is null)
    returning c.* into v_code;
  if not found then return null; end if;

  insert into public.protect_installations (organization_id, site_id, token_hash)
    values (v_code.organization_id, v_code.site_id, p_token_hash) returning id into v_installation;
  return v_installation;
end;
$$;

-- Return only the installation identified by the opaque credential. Expired plans
-- keep their setup access, so a later payment does not require another pairing.
create function public.protect_installation_config(p_token_hash text)
returns table(installation_id uuid, site_id uuid, site_name text, mode text, monitoring_until timestamptz, checked_at timestamptz)
language sql stable security invoker set search_path = '' as $$
  select i.id, i.site_id, s.name,
    case when p.paid_until > now() then 'monitoring' else 'setup' end,
    case when p.paid_until > now() then least(p.paid_until, now() + interval '5 minutes') end,
    now()
  from public.protect_installations i
  join public.sites s on s.organization_id = i.organization_id and s.id = i.site_id
  left join public.protect_subscriptions p on p.organization_id = i.organization_id and p.site_id = i.site_id
  where i.token_hash = p_token_hash and i.revoked_at is null;
$$;

create function public.protect_revoke_installation(p_org uuid, p_site uuid, p_actor uuid)
returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  v_revoked boolean;
begin
  if not exists (select 1 from public.organization_members
    where organization_id = p_org and user_id = p_actor and role in ('owner','admin'))
  then raise exception 'protect_pairing_forbidden' using errcode = '42501'; end if;
  perform 1 from public.sites where organization_id = p_org and id = p_site for update;
  if not found then raise exception 'protect_pairing_forbidden' using errcode = '42501'; end if;

  update public.protect_installations set revoked_at = clock_timestamp(), revoked_by = p_actor
    where organization_id = p_org and site_id = p_site and revoked_at is null;
  v_revoked := found;
  update public.protect_pairing_codes set revoked_at = clock_timestamp()
    where organization_id = p_org and site_id = p_site and consumed_at is null and revoked_at is null;
  return v_revoked;
end;
$$;

revoke all on function public.protect_issue_pairing_code(uuid,uuid,uuid,text),
  public.protect_exchange_pairing_code(text,text,uuid), public.protect_installation_config(text),
  public.protect_revoke_installation(uuid,uuid,uuid) from public, anon, authenticated;
grant execute on function public.protect_issue_pairing_code(uuid,uuid,uuid,text),
  public.protect_exchange_pairing_code(text,text,uuid), public.protect_installation_config(text),
  public.protect_revoke_installation(uuid,uuid,uuid) to service_role;
