create table public.protect_pix_charges (
  order_id uuid primary key references public.protect_orders(id) on delete cascade,
  status text not null check (status in ('preparing','pending','review')),
  txid text unique check (txid is null or txid ~ '^[a-zA-Z0-9]{26,35}$'),
  copy_code text,
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  check (status <> 'pending' or (txid is not null and copy_code is not null))
);

alter table public.protect_pix_charges enable row level security;
revoke all on public.protect_pix_charges from public, anon, authenticated;
grant select, insert, update on public.protect_pix_charges to service_role;

create function public.protect_claim_pix_charge(p_order uuid, p_org uuid, p_actor uuid)
returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  v_order public.protect_orders%rowtype;
begin
  if not exists (select 1 from public.organization_members
    where organization_id = p_org and user_id = p_actor and role in ('owner','admin')) then
    raise exception 'protect_order_forbidden' using errcode = '42501';
  end if;
  select * into v_order from public.protect_orders where id = p_order and organization_id = p_org for update;
  if not found then raise exception 'protect_order_forbidden' using errcode = '42501'; end if;
  if v_order.paid_at is not null then return false; end if;
  if exists (select 1 from public.protect_order_sites l
    where l.order_id = p_order and not exists (select 1 from public.sites s
      where s.id = l.site_id and s.organization_id = p_org))
    or v_order.amount_cents is distinct from
      (select sum(amount_cents) from public.protect_order_sites where order_id = p_order)
  then raise exception 'protect_order_stale'; end if;

  -- The bridge assigns the txid. Never retry a bank request whose outcome is unknown.
  insert into public.protect_pix_charges (order_id, status, expires_at)
  values (p_order, 'preparing', now() + interval '30 minutes')
  on conflict (order_id) do nothing;
  return found;
end;
$$;

revoke all on function public.protect_claim_pix_charge(uuid,uuid,uuid) from public, anon, authenticated;
grant execute on function public.protect_claim_pix_charge(uuid,uuid,uuid) to service_role;
