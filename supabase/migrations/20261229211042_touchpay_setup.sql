-- A confirmed diagnostic only. No Agent, fiscal receipt, polling or entitlement.
create table public.touchpay_connections (
  id uuid primary key,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  site_id uuid not null references public.sites(id) on delete cascade,
  point_id integer not null check (point_id > 0),
  machine_box_id integer not null check (machine_box_id > 0),
  local_name text not null check (length(trim(local_name)) between 1 and 200),
  credential_ciphertext text not null check (
    length(credential_ciphertext) between 45 and 5600 and
    credential_ciphertext ~ '^v1\.[a-zA-Z0-9_-]{16}\.[a-zA-Z0-9_-]{22}\.[a-zA-Z0-9_-]+$'
  ),
  audit_day date not null,
  sale_count integer not null check (sale_count > 0),
  line_count integer not null check (line_count >= sale_count),
  unit_count numeric(16,3) not null check (unit_count > 0),
  total_cents bigint not null check (total_cents >= 0 and total_cents <= 9007199254740991),
  revision uuid not null default gen_random_uuid(),
  checked_by uuid references auth.users(id) on delete set null,
  checked_at timestamptz not null default now(),
  unique (organization_id, machine_box_id)
);
create index touchpay_connections_site_idx on public.touchpay_connections(site_id);
create index touchpay_connections_checker_idx on public.touchpay_connections(checked_by);
alter table public.touchpay_connections enable row level security;
revoke all on public.touchpay_connections from public, anon, authenticated, service_role;
grant select, insert, update, delete on public.touchpay_connections to service_role;

-- Do not reassign a box, even if another site uses the same point number.
-- The server provides a validated preview or an existing binding with its revision.
create function public.touchpay_write_setup(
  p_org uuid, p_site uuid, p_user uuid, p_id uuid, p_revision uuid, p_intent text,
  p_point integer default null, p_box integer default null, p_name text default null,
  p_ciphertext text default null, p_day date default null, p_sales integer default null,
  p_lines integer default null, p_units numeric default null, p_cents bigint default null
) returns boolean language plpgsql security invoker set search_path = '' as $$
begin
  perform 1 from public.organization_members m
    join public.sites s on s.organization_id = m.organization_id
    where m.organization_id = p_org and m.user_id = p_user and s.id = p_site
    and m.role in ('owner','admin') for share of m,s;
  if not found then return false; end if;

  if p_intent = 'remove' then
    delete from public.touchpay_connections
      where id = p_id and organization_id = p_org and site_id = p_site and revision = p_revision;
    return found;
  end if;
  if p_day is null or p_day >= (now() at time zone 'America/Sao_Paulo')::date
     or p_units <> round(p_units,3) then return false; end if;

  if p_intent = 'save' and p_revision is null then
    insert into public.touchpay_connections
      (id,organization_id,site_id,point_id,machine_box_id,local_name,credential_ciphertext,
       audit_day,sale_count,line_count,unit_count,total_cents,checked_by)
      values (p_id,p_org,p_site,p_point,p_box,p_name,p_ciphertext,
              p_day,p_sales,p_lines,p_units,p_cents,p_user)
      on conflict do nothing;
    return found;
  end if;
  if (p_intent = 'save' and p_ciphertext is not null)
      or (p_intent = 'recheck' and p_ciphertext is null) then
    update public.touchpay_connections
      set local_name = p_name, credential_ciphertext = coalesce(p_ciphertext,credential_ciphertext),
          audit_day = p_day, sale_count = p_sales, line_count = p_lines, unit_count = p_units,
          total_cents = p_cents, revision = gen_random_uuid(), checked_at = now(), checked_by = p_user
      where id = p_id and revision = p_revision and organization_id = p_org and site_id = p_site
        and point_id = p_point and machine_box_id = p_box;
    return found;
  end if;
  return false;
end;
$$;

revoke all on function public.touchpay_write_setup(uuid,uuid,uuid,uuid,uuid,text,integer,integer,text,text,date,integer,integer,numeric,bigint)
  from public, anon, authenticated, service_role;
grant execute on function public.touchpay_write_setup(uuid,uuid,uuid,uuid,uuid,text,integer,integer,text,text,date,integer,integer,numeric,bigint)
  to service_role;
