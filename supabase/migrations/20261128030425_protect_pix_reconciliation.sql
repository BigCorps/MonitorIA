begin;

alter table public.protect_pix_charges drop constraint protect_pix_charges_status_check;
alter table public.protect_pix_charges add constraint protect_pix_charges_status_check
  check (status in ('preparing','pending','review','paid','closed_unpaid'));
alter table public.protect_pix_charges
  add column next_check_at timestamptz not null default now(),
  add column last_checked_at timestamptz,
  add column check_token uuid,
  add column check_lease_until timestamptz,
  add column check_failures integer not null default 0 check (check_failures between 0 and 10),
  add column review_reason text check (review_reason in ('issuance_unconfirmed','bank_mismatch','settlement_conflict'));
create index protect_pix_due_idx on public.protect_pix_charges(next_check_at,order_id)
  where status = 'pending';
create index protect_pix_preparing_idx on public.protect_pix_charges(created_at,order_id)
  where status = 'preparing';

-- Bring existing already-confirmed preview charges into the new state machine.
update public.protect_pix_charges c set status='paid',copy_code=null
from public.protect_orders o where o.id=c.order_id and o.paid_at is not null;

create function public.protect_claim_pix_checks(p_org uuid,p_order uuid default null,p_limit integer default 5)
returns table(order_id uuid,txid text,amount_cents integer,check_token uuid)
language sql security invoker set search_path='' as $$
  with candidates as (
    select c.order_id,o.amount_cents
    from public.protect_pix_charges c join public.protect_orders o on o.id=c.order_id
    where o.organization_id=p_org and o.paid_at is null and c.status='pending'
      and (c.check_lease_until is null or c.check_lease_until<=clock_timestamp())
      and (case when p_order is null then c.next_check_at<=clock_timestamp() and c.expires_at>clock_timestamp()-interval '3 days'
        else c.order_id=p_order and (c.last_checked_at is null or c.last_checked_at<=clock_timestamp()-interval '10 seconds') end)
    order by c.next_check_at,c.order_id
    for update of c skip locked limit least(greatest(coalesce(p_limit,1),1),5)
  )
  update public.protect_pix_charges c set check_token=gen_random_uuid(),
    check_lease_until=clock_timestamp()+interval '40 seconds',last_checked_at=clock_timestamp()
  from candidates d where c.order_id=d.order_id
  returning c.order_id,c.txid,d.amount_cents,c.check_token;
$$;

create function public.protect_finish_pix_check(p_org uuid,p_order uuid,p_token uuid,p_result text)
returns boolean language plpgsql security invoker set search_path='' as $$
begin
  if p_result is null or p_result not in ('pending','bank_unavailable','bank_mismatch','settlement_conflict','closed_unpaid') then return false; end if;
  update public.protect_pix_charges c set check_token=null,check_lease_until=null,
    check_failures=case when p_result='bank_unavailable' then least(c.check_failures+1,10) else 0 end,
    next_check_at=clock_timestamp()+case when p_result='bank_unavailable' then make_interval(mins=>least(30, 2 << least(c.check_failures,4)))
      when c.expires_at<=clock_timestamp() then interval '15 minutes' else interval '5 minutes' end,
    status=case when p_result='closed_unpaid' then 'closed_unpaid'
      when p_result in ('bank_mismatch','settlement_conflict') then 'review' else c.status end,
    copy_code=case when p_result='closed_unpaid' then null else c.copy_code end,
    review_reason=case when p_result in ('bank_mismatch','settlement_conflict') then p_result else null end
  from public.protect_orders o where c.order_id=p_order and o.id=c.order_id and o.organization_id=p_org
    and o.paid_at is null and c.status='pending' and c.check_token=p_token and c.check_lease_until>clock_timestamp();
  return found;
end;
$$;

-- Charge, usage of the bank reference, and activation settle in the same transaction.
create function public.protect_settle_verified_pix(
  p_org uuid,p_order uuid,p_token uuid,p_txid text,p_amount_cents integer,p_payment_id text,p_paid_at timestamptz
) returns boolean language plpgsql security invoker set search_path='' as $$
declare
  v_order public.protect_orders%rowtype;
  v_charge public.protect_pix_charges%rowtype;
begin
  select * into v_order from public.protect_orders where id=p_order and organization_id=p_org for update;
  if not found or v_order.amount_cents is distinct from p_amount_cents then return false; end if;
  select * into v_charge from public.protect_pix_charges where order_id=p_order for update;
  if not found or v_charge.txid is null or v_charge.txid is distinct from p_txid then return false; end if;
  if v_order.paid_at is not null then
    return v_charge.status='paid' and v_order.provider='pix' and v_order.provider_payment_id=p_payment_id and v_order.paid_at=p_paid_at;
  end if;
  if v_charge.status<>'pending' or p_token is null or v_charge.check_token is distinct from p_token
    or coalesce(v_charge.check_lease_until<=clock_timestamp(),true) then return false; end if;
  if p_payment_id is null or p_payment_id !~ '^E[a-zA-Z0-9]{31}$' or p_paid_at is null
    or p_paid_at<v_charge.created_at-interval '2 minutes' then raise exception 'protect_invalid_payment'; end if;
  if v_order.purpose='credits' then
    perform public.protect_apply_credit_payment(p_order,'pix',p_payment_id,p_amount_cents,p_paid_at);
  else
    perform public.protect_apply_confirmed_payment(p_order,'pix',p_payment_id,p_amount_cents,p_paid_at);
  end if;
  update public.protect_pix_charges set status='paid',copy_code=null,check_token=null,check_lease_until=null,review_reason=null
    where order_id=p_order;
  return true;
end;
$$;

create function public.protect_flag_unconfirmed_pix(p_org uuid)
returns integer language plpgsql security invoker set search_path='' as $$
declare v_count integer;
begin
  update public.protect_pix_charges c set status='review',review_reason='issuance_unconfirmed'
  from public.protect_orders o where c.order_id=o.id and o.organization_id=p_org
    and c.status='preparing' and c.created_at<clock_timestamp()-interval '60 seconds';
  get diagnostics v_count=row_count;
  return v_count;
end;
$$;

revoke all on function public.protect_claim_pix_checks(uuid,uuid,integer),
  public.protect_finish_pix_check(uuid,uuid,uuid,text),public.protect_settle_verified_pix(uuid,uuid,uuid,text,integer,text,timestamptz),
  public.protect_flag_unconfirmed_pix(uuid) from public,anon,authenticated;
grant execute on function public.protect_claim_pix_checks(uuid,uuid,integer),
  public.protect_finish_pix_check(uuid,uuid,uuid,text),public.protect_settle_verified_pix(uuid,uuid,uuid,text,integer,text,timestamptz),
  public.protect_flag_unconfirmed_pix(uuid) to service_role;

create or replace function public.protect_claim_pix_charge(p_order uuid, p_org uuid, p_actor uuid)
returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  v_order public.protect_orders%rowtype;
  v_locked integer;
begin
  if not exists (select 1 from public.organization_members
    where organization_id = p_org and user_id = p_actor and role in ('owner','admin')) then
    raise exception 'protect_order_forbidden' using errcode = '42501';
  end if;
  select * into v_order from public.protect_orders where id = p_order and organization_id = p_org for update;
  if not found then raise exception 'protect_order_forbidden' using errcode = '42501'; end if;
  if v_order.paid_at is not null then return false; end if;
  if v_order.purpose = 'credits' then
    if not exists (select 1 from public.protect_credit_packs p join public.protect_subscriptions s
        on s.organization_id = p.organization_id and s.site_id = p.site_id
        where p.order_id = p_order and p.organization_id = p_org and s.paid_until > now())
    then raise exception 'protect_order_stale'; end if;
  elsif exists (select 1 from public.protect_order_sites l
    where l.order_id = p_order and not exists (select 1 from public.sites s
      where s.id = l.site_id and s.organization_id = p_org))
    or v_order.amount_cents is distinct from
      (select sum(amount_cents) from public.protect_order_sites where order_id = p_order)
  then raise exception 'protect_order_stale'; end if;

  if exists(select 1 from public.protect_pix_charges where order_id=p_order) then return false; end if;
  if v_order.purpose='subscription' then
    -- Serialize overlapping grouped orders in site order before issuing a bank charge.
    perform s.id from public.sites s join public.protect_order_sites l on l.site_id=s.id
      where l.order_id=p_order and s.organization_id=p_org order by s.id for update of s;
    get diagnostics v_locked=row_count;
    if v_locked is distinct from (select count(*)::integer from public.protect_order_sites where order_id=p_order)
    then raise exception 'protect_order_stale'; end if;
    if exists(select 1 from public.protect_order_sites selected
      join public.protect_order_sites overlapping on overlapping.site_id=selected.site_id and overlapping.organization_id=p_org
      join public.protect_orders o on o.id=overlapping.order_id and o.paid_at is null
      join public.protect_pix_charges c on c.order_id=o.id
      where selected.order_id=p_order and c.order_id<>p_order and c.status in ('preparing','pending','review'))
    then raise exception 'protect_pix_already_open'; end if;
  end if;

  -- The bridge assigns the txid. Never retry a bank request whose outcome is unknown.
  insert into public.protect_pix_charges (order_id, status, expires_at)
  values (p_order, 'preparing', now() + interval '30 minutes')
  on conflict (order_id) do nothing;
  return found;
end;
$$;

commit;
