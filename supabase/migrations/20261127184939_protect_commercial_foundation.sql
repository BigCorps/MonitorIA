-- Protect owns its commercial state. Camera subscriptions and Agent records are independent.
alter table public.sites add constraint sites_org_site_key unique (organization_id, id);

create table public.protect_subscriptions (
  organization_id uuid not null,
  site_id uuid not null,
  plan text not null check (plan in ('monthly', 'annual')),
  paid_until timestamptz not null,
  last_paid_at timestamptz not null,
  primary key (organization_id, site_id),
  foreign key (organization_id, site_id) references public.sites (organization_id, id) on delete cascade
);

create table public.protect_orders (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  created_by uuid references auth.users(id) on delete set null,
  request_id uuid not null,
  created_at timestamptz not null default now(),
  amount_cents integer not null check (amount_cents > 0),
  paid_at timestamptz,
  provider text,
  provider_payment_id text,
  unique (organization_id, id),
  unique (organization_id, request_id),
  unique (provider, provider_payment_id),
  check ((paid_at is null and provider is null and provider_payment_id is null)
    or (paid_at is not null and provider is not null and provider_payment_id is not null))
);
create index protect_orders_org_created_idx on public.protect_orders (organization_id, created_at desc);

create table public.protect_order_sites (
  organization_id uuid not null,
  order_id uuid not null,
  site_id uuid not null,
  plan text not null check (plan in ('monthly', 'annual')),
  amount_cents integer not null,
  primary key (order_id, site_id),
  foreign key (organization_id, order_id) references public.protect_orders (organization_id, id) on delete cascade,
  check (amount_cents = case plan when 'monthly' then 4990 else 49990 end)
);
create index protect_order_sites_site_idx on public.protect_order_sites (organization_id, site_id);

alter table public.protect_subscriptions enable row level security;
alter table public.protect_orders enable row level security;
alter table public.protect_order_sites enable row level security;
revoke all on public.protect_subscriptions, public.protect_orders, public.protect_order_sites from public, anon, authenticated;
grant select on public.protect_subscriptions, public.protect_orders, public.protect_order_sites to authenticated;
grant select, insert, update on public.protect_subscriptions, public.protect_orders to service_role;
grant select, insert on public.protect_order_sites to service_role;
create policy protect_subscriptions_member_read on public.protect_subscriptions
  for select to authenticated using (private.is_org_member(organization_id));
create policy protect_orders_admin_read on public.protect_orders
  for select to authenticated using (private.has_org_role(organization_id, array['owner','admin']::public.organization_role[]));
create policy protect_order_sites_admin_read on public.protect_order_sites
  for select to authenticated using (private.has_org_role(organization_id, array['owner','admin']::public.organization_role[]));

-- The service supplies the authenticated actor and line choices. Prices are always computed here.
create function public.protect_create_order(p_actor uuid, p_org uuid, p_request_id uuid, p_sites jsonb)
returns uuid language plpgsql security invoker set search_path = '' as $$
declare
  v_id uuid;
  v_count integer;
  v_total integer;
  v_inserted boolean;
begin
  if not exists (select 1 from public.organization_members
    where organization_id = p_org and user_id = p_actor and role in ('owner','admin')) then
    raise exception 'protect_order_forbidden' using errcode = '42501';
  end if;
  if jsonb_typeof(p_sites) is distinct from 'array' then raise exception 'protect_invalid_order'; end if;
  if jsonb_array_length(p_sites) not between 1 and 200 then raise exception 'protect_invalid_order'; end if;

  select count(distinct item.site_id), sum(case item.plan when 'monthly' then 4990 else 49990 end)
    into v_count, v_total
  from jsonb_to_recordset(p_sites) as item(site_id uuid, plan text)
  join public.sites s on s.organization_id = p_org and s.id = item.site_id
  where item.plan in ('monthly','annual');
  if v_count <> jsonb_array_length(p_sites) then raise exception 'protect_invalid_order'; end if;

  insert into public.protect_orders (organization_id, created_by, request_id, amount_cents)
  values (p_org, p_actor, p_request_id, v_total)
  on conflict (organization_id, request_id) do nothing returning id into v_id;
  v_inserted := found;
  if not v_inserted then
    select id into v_id from public.protect_orders where organization_id = p_org and request_id = p_request_id;
    if exists (
      select site_id, plan from jsonb_to_recordset(p_sites) as item(site_id uuid, plan text)
      except select site_id, plan from public.protect_order_sites where order_id = v_id
    ) or (select count(*) from public.protect_order_sites where order_id = v_id) <> v_count then
      raise exception 'protect_order_request_mismatch';
    end if;
    return v_id;
  end if;
  insert into public.protect_order_sites (organization_id, order_id, site_id, plan, amount_cents)
  select p_org, v_id, site_id, plan, case plan when 'monthly' then 4990 else 49990 end
  from jsonb_to_recordset(p_sites) as item(site_id uuid, plan text);
  return v_id;
end;
$$;

-- Only a trusted payment adapter may call this after independently verifying provider settlement.
create function public.protect_apply_confirmed_payment(
  p_order uuid, p_provider text, p_payment_id text, p_amount_cents integer, p_paid_at timestamptz
)
returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  v_order public.protect_orders%rowtype;
  v_item public.protect_order_sites%rowtype;
begin
  if p_provider is null or p_provider !~ '^[a-z][a-z0-9_-]{0,39}$'
    or p_payment_id is null or p_payment_id !~ '^[!-~]{1,200}$'
    or p_paid_at is null or not isfinite(p_paid_at) or p_paid_at > now() + interval '5 minutes' then
    raise exception 'protect_invalid_payment';
  end if;

  select * into v_order from public.protect_orders where id = p_order for update;
  if not found or v_order.amount_cents is distinct from p_amount_cents then raise exception 'protect_payment_mismatch'; end if;
  if v_order.paid_at is not null then
    if v_order.provider = p_provider and v_order.provider_payment_id = p_payment_id then return false; end if;
    raise exception 'protect_order_already_paid';
  end if;

  if p_paid_at < v_order.created_at - interval '5 minutes' then raise exception 'protect_payment_predates_order'; end if;
  if v_order.amount_cents is distinct from (select sum(amount_cents) from public.protect_order_sites where order_id = p_order)
    then raise exception 'protect_order_lines_mismatch'; end if;

  update public.protect_orders set paid_at = p_paid_at, provider = p_provider, provider_payment_id = p_payment_id where id = p_order;

  -- Consistent ordering avoids deadlocks for grouped payments with overlapping locations.
  for v_item in select * from public.protect_order_sites where order_id = p_order order by site_id loop
    perform 1 from public.sites where id = v_item.site_id and organization_id = v_item.organization_id for key share;
    if not found then raise exception 'protect_site_no_longer_available'; end if;
    insert into public.protect_subscriptions as s (organization_id, site_id, plan, last_paid_at, paid_until)
    values (v_item.organization_id, v_item.site_id, v_item.plan, p_paid_at,
      ((p_paid_at at time zone 'America/Sao_Paulo') +
        case v_item.plan when 'monthly' then interval '1 month' else interval '1 year' end)
      at time zone 'America/Sao_Paulo')
    on conflict (organization_id, site_id) do update
      set plan = case when p_paid_at >= s.last_paid_at then excluded.plan else s.plan end,
          last_paid_at = greatest(s.last_paid_at, p_paid_at),
          paid_until = ((greatest(s.paid_until, p_paid_at) at time zone 'America/Sao_Paulo') +
            case excluded.plan when 'monthly' then interval '1 month' else interval '1 year' end)
            at time zone 'America/Sao_Paulo';
  end loop;
  return true;
end;
$$;

revoke all on function public.protect_create_order(uuid, uuid, uuid, jsonb) from public, anon, authenticated;
revoke all on function public.protect_apply_confirmed_payment(uuid, text, text, integer, timestamptz) from public, anon, authenticated;
grant execute on function public.protect_create_order(uuid, uuid, uuid, jsonb) to service_role;
grant execute on function public.protect_apply_confirmed_payment(uuid, text, text, integer, timestamptz) to service_role;
