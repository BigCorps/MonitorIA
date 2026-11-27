alter table public.protect_orders add column purpose text not null default 'subscription'
  check (purpose in ('subscription','credits'));

create table public.protect_credit_packs (
  order_id uuid primary key,
  organization_id uuid not null,
  site_id uuid not null,
  units integer not null check (units between 1 and 2000),
  validity_days integer not null check (validity_days between 1 and 730),
  foreign key (organization_id, order_id) references public.protect_orders(organization_id,id) on delete cascade,
  foreign key (organization_id, site_id) references public.sites(organization_id,id) on delete cascade
);
create index protect_credit_packs_site_idx on public.protect_credit_packs(organization_id,site_id);
alter table public.protect_credit_packs enable row level security;
revoke all on public.protect_credit_packs from public, anon, authenticated;
grant select, insert on public.protect_credit_packs to service_role;

create function public.protect_buy_credits(p_org uuid,p_site uuid,p_actor uuid,p_request uuid,p_code text)
returns uuid language plpgsql security invoker set search_path = '' as $$
declare
  v_order uuid;
  v_price integer;
  v_units integer;
  v_validity integer;
begin
  if not exists (select 1 from public.organization_members where organization_id = p_org and user_id = p_actor and role in ('owner','admin'))
    or not exists (select 1 from public.protect_subscriptions where organization_id = p_org and site_id = p_site and paid_until > now())
    or p_code not in ('assistant_pack_100','assistant_pack_500','assistant_pack_2000')
  then return null; end if;
  select amount_cents,(configuration->>'interactions')::int,(configuration->>'validityDays')::int
    into v_price,v_units,v_validity from public.addon_catalog where code = p_code and is_active and currency = 'BRL'
      and configuration->>'kind' = 'assistant_credit_pack';
  if not found then return null; end if;
  insert into public.protect_orders(organization_id,created_by,request_id,amount_cents,purpose)
    values (p_org,p_actor,p_request,v_price,'credits') on conflict (organization_id,request_id) do nothing returning id into v_order;
  if found then
    insert into public.protect_credit_packs values(v_order,p_org,p_site,v_units,v_validity);
    return v_order;
  end if;
  return (select o.id from public.protect_orders o join public.protect_credit_packs p on p.order_id = o.id
    where o.organization_id = p_org and o.created_by = p_actor and o.request_id = p_request
      and p.site_id = p_site and o.amount_cents = v_price and p.units = v_units);
end;
$$;

create function public.protect_apply_credit_payment(p_order uuid,p_provider text,p_payment_id text,p_amount_cents integer,p_paid_at timestamptz)
returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  v_order public.protect_orders%rowtype;
begin
  if p_provider is distinct from 'pix' or p_payment_id is null or p_payment_id !~ '^[!-~]{1,200}$'
    or p_paid_at is null or not isfinite(p_paid_at) or p_paid_at > now() + interval '5 minutes'
  then raise exception 'protect_invalid_payment'; end if;
  select * into v_order from public.protect_orders where id = p_order and purpose = 'credits' for update;
  if not found or v_order.amount_cents is distinct from p_amount_cents then raise exception 'protect_payment_mismatch'; end if;
  if v_order.paid_at is not null then
    if v_order.provider = p_provider and v_order.provider_payment_id = p_payment_id then return false; end if;
    raise exception 'protect_order_already_paid';
  end if;
  if p_paid_at < v_order.created_at - interval '5 minutes' then raise exception 'protect_payment_predates_order'; end if;
  if not exists (select 1 from public.protect_credit_packs where order_id = p_order)
  then raise exception 'protect_order_lines_mismatch'; end if;
  update public.protect_orders set paid_at = p_paid_at, provider = p_provider, provider_payment_id = p_payment_id where id = p_order;
  return true;
end;
$$;
revoke all on function public.protect_buy_credits(uuid,uuid,uuid,uuid,text),
  public.protect_apply_credit_payment(uuid,text,text,integer,timestamptz) from public, anon, authenticated;
grant execute on function public.protect_buy_credits(uuid,uuid,uuid,uuid,text),
  public.protect_apply_credit_payment(uuid,text,text,integer,timestamptz) to service_role;

create or replace function public.protect_claim_pix_charge(p_order uuid, p_org uuid, p_actor uuid)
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

  -- The bridge assigns the txid. Never retry a bank request whose outcome is unknown.
  insert into public.protect_pix_charges (order_id, status, expires_at)
  values (p_order, 'preparing', now() + interval '30 minutes')
  on conflict (order_id) do nothing;
  return found;
end;
$$;

create table public.protect_notification_preferences (
  organization_id uuid not null,
  site_id uuid not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  channel text not null check (channel in ('push','sms','whatsapp')),
  created_at timestamptz not null default now(),
  primary key (organization_id, site_id, user_id, channel),
  foreign key (organization_id, site_id) references public.sites(organization_id, id) on delete cascade
);
create index protect_notification_user_idx on public.protect_notification_preferences(user_id);

create table public.protect_occurrences (
  id uuid primary key,
  organization_id uuid not null,
  site_id uuid not null,
  installation_id uuid not null,
  device_id uuid not null,
  device_name text not null,
  kind text not null check (kind in ('absent','returned')),
  observed_at timestamptz not null,
  recorded_at timestamptz not null default now(),
  unique (organization_id, site_id, id),
  unique (installation_id, device_id, kind, observed_at),
  foreign key (organization_id, site_id, installation_id)
    references public.protect_installations(organization_id, site_id, id) on delete cascade,
  foreign key (organization_id, site_id, device_id)
    references public.protect_devices(organization_id, site_id, device_id) on delete cascade
);
create index protect_occurrences_site_time_idx on public.protect_occurrences(organization_id, site_id, observed_at desc);
create index protect_occurrences_device_idx on public.protect_occurrences(organization_id, site_id, device_id);
create index protect_occurrences_installation_idx on public.protect_occurrences(installation_id);

create table public.protect_deliveries (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  site_id uuid not null,
  occurrence_id uuid,
  recipient_id uuid references auth.users(id) on delete set null,
  channel text not null check (channel in ('push','sms','whatsapp')),
  state text not null default 'pending' check (state in ('pending','sending','accepted','rejected','unknown','skipped')),
  credit_period date,
  credit_order_id uuid references public.protect_credit_packs(order_id) on delete set null,
  test_phone_hash text,
  created_at timestamptz not null default now(),
  valid_until timestamptz not null,
  claimed_at timestamptz,
  provider_receipt text,
  settlement_evidence text,
  settled_at timestamptz,
  foreign key (organization_id, site_id) references public.sites(organization_id, id) on delete cascade,
  foreign key (organization_id, site_id, occurrence_id)
    references public.protect_occurrences(organization_id, site_id, id) on delete cascade,
  unique (organization_id, site_id, occurrence_id, recipient_id, channel)
);
create index protect_deliveries_pending_idx on public.protect_deliveries(organization_id, created_at) where state = 'pending';
create index protect_deliveries_sending_idx on public.protect_deliveries(organization_id, claimed_at) where state = 'sending';
create index protect_deliveries_credits_idx on public.protect_deliveries(organization_id, site_id, credit_period) where credit_period is not null;
create index protect_deliveries_pack_idx on public.protect_deliveries(credit_order_id) where credit_order_id is not null;
create index protect_deliveries_recipient_idx on public.protect_deliveries(recipient_id);
create index protect_deliveries_test_idx on public.protect_deliveries(organization_id, channel, created_at desc) where occurrence_id is null;
create index protect_deliveries_test_phone_idx on public.protect_deliveries(test_phone_hash, created_at desc) where test_phone_hash is not null;

alter table public.protect_notification_preferences enable row level security;
alter table public.protect_occurrences enable row level security;
alter table public.protect_deliveries enable row level security;
revoke all on public.protect_notification_preferences, public.protect_occurrences, public.protect_deliveries from public, anon, authenticated;
grant select on public.protect_notification_preferences, public.protect_occurrences to authenticated;
grant select (id, organization_id, site_id, channel, state, occurrence_id, created_at, settled_at) on public.protect_deliveries to authenticated;
grant select, insert, delete on public.protect_notification_preferences to service_role;
grant select, insert on public.protect_occurrences to service_role;
grant select, insert, update on public.protect_deliveries to service_role;

create policy protect_notifications_own on public.protect_notification_preferences for select to authenticated using
  (user_id = (select auth.uid()) and private.is_org_member(organization_id) and (select public.current_session_meets_mfa_policy()));
create policy protect_occurrences_read on public.protect_occurrences for select to authenticated using
  (private.is_org_member(organization_id) and (select public.current_session_meets_mfa_policy()));
create policy protect_deliveries_read on public.protect_deliveries for select to authenticated using
  (private.is_org_member(organization_id) and (select public.current_session_meets_mfa_policy()) and
    (recipient_id = (select auth.uid()) or private.has_org_role(organization_id, array['owner','admin']::public.organization_role[])));

create function public.protect_save_notification(p_org uuid, p_site uuid, p_user uuid, p_channel text, p_enabled boolean)
returns boolean language plpgsql security invoker set search_path = '' as $$
begin
  if p_channel not in ('push','sms','whatsapp') or not exists (select 1 from public.sites where organization_id = p_org and id = p_site)
    or not exists (select 1 from public.organization_members where organization_id = p_org and user_id = p_user)
  then return false; end if;
  if p_enabled then
    if p_channel <> 'push' and not exists (select 1 from public.aviso_recipient_consents
      where organization_id = p_org and user_id = p_user and channel = p_channel and phone_verified_at is not null and revoked_at is null)
    then return false; end if;
    insert into public.protect_notification_preferences values (p_org, p_site, p_user, p_channel)
      on conflict do nothing;
  else
    delete from public.protect_notification_preferences
      where organization_id = p_org and site_id = p_site and user_id = p_user and channel = p_channel;
  end if;
  return true;
end;
$$;

create function public.protect_sync_with_events(
  p_hash text, p_site uuid, p_sequence bigint, p_captured_at bigint, p_network text,
  p_complete boolean, p_devices jsonb, p_removed jsonb, p_events jsonb
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  v_sync jsonb;
  v_installation public.protect_installations%rowtype;
  v_ack jsonb;
begin
  v_sync := public.protect_sync_inventory(p_hash,p_site,p_sequence,p_captured_at,p_network,p_complete,p_devices,p_removed);
  if v_sync is null then return null; end if;
  select * into strict v_installation from public.protect_installations where id = (v_sync->>'installation_id')::uuid;

  with inserted as (
    insert into public.protect_occurrences (id,organization_id,site_id,installation_id,device_id,device_name,kind,observed_at)
    select e.id, v_installation.organization_id, v_installation.site_id, v_installation.id, e.device, d.name, e.kind, to_timestamp(e.at)
    from jsonb_to_recordset(p_events) as e(id uuid,device uuid,kind text,at bigint)
    join public.protect_devices d on d.organization_id = v_installation.organization_id and d.site_id = v_installation.site_id
      and d.device_id = e.device and d.installation_id = v_installation.id
    join public.protect_subscriptions s on s.organization_id = d.organization_id and s.site_id = d.site_id
    where e.at <= extract(epoch from s.paid_until)
      and ((v_sync->>'mode') = 'monitoring' or exists (select 1 from public.protect_order_sites l join public.protect_orders o on o.id = l.order_id
        where l.organization_id = d.organization_id and l.site_id = d.site_id and o.paid_at <= to_timestamp(e.at)))
      and e.at >= extract(epoch from now() - interval '7 days')
      and e.at <= extract(epoch from now() + interval '15 seconds')
    on conflict do nothing returning *
  )
  insert into public.protect_deliveries (organization_id,site_id,occurrence_id,recipient_id,channel,valid_until)
  select e.organization_id,e.site_id,e.id,p.user_id,p.channel,e.observed_at + interval '5 minutes'
  from inserted e join public.protect_notification_preferences p on p.organization_id = e.organization_id
    and p.site_id = e.site_id and p.created_at <= e.observed_at
  where (v_sync->>'mode') = 'monitoring' and e.observed_at > clock_timestamp() - interval '5 minutes'
  on conflict do nothing;

  -- Acknowledge handled IDs, including events too old or ineligible for delivery.
  select coalesce(jsonb_agg(e.id), '[]'::jsonb) into v_ack from jsonb_to_recordset(p_events) as e(id uuid);
  return v_sync || jsonb_build_object('event_ack',v_ack);
end;
$$;

create function public.protect_queue_test(p_org uuid, p_site uuid, p_user uuid, p_channel text)
returns text language plpgsql security invoker set search_path = '' as $$
declare
  v_now timestamptz := clock_timestamp();
  v_phone text;
begin
  if p_channel not in ('push','whatsapp','sms') or not exists (select 1 from public.organization_members
    where organization_id = p_org and user_id = p_user)
    or not exists (select 1 from public.protect_installations where organization_id = p_org and site_id = p_site and revoked_at is null)
  then return 'unavailable'; end if;
  if not exists (select 1 from public.protect_notification_preferences
    where organization_id = p_org and site_id = p_site and user_id = p_user and channel = p_channel)
  then return 'consent_required'; end if;
  perform pg_advisory_xact_lock(hashtextextended('protect-test-org:' || p_org::text, 0));
  if p_channel <> 'push' then
    select encode(sha256(convert_to(phone_e164,'UTF8')),'hex') into v_phone from public.aviso_recipient_consents
      where organization_id = p_org and user_id = p_user and channel = p_channel
        and phone_verified_at is not null and revoked_at is null order by consented_at desc limit 1;
    if not found then return 'consent_required'; end if;
    perform pg_advisory_xact_lock(hashtextextended('protect-test-phone:' || v_phone, 0));
    if exists (select 1 from public.protect_deliveries where occurrence_id is null and channel = p_channel
      and created_at > v_now - interval '24 hours' and (test_phone_hash = v_phone or organization_id = p_org))
    then return 'rate_limited'; end if;
  elsif exists (select 1 from public.protect_deliveries where organization_id = p_org and channel = 'push'
    and occurrence_id is null and recipient_id = p_user and created_at > v_now - interval '5 minutes' )
  then return 'rate_limited'; end if;
  insert into public.protect_deliveries (organization_id,site_id,recipient_id,channel,test_phone_hash,valid_until)
    values (p_org,p_site,p_user,p_channel,v_phone,v_now + interval '5 minutes');
  return 'queued';
end;
$$;

-- Existing browser registrations must still match their active server session, MFA and device generation.
-- This RPC crosses into the existing private enrollment schema and is restricted to service_role.
create function public.protect_claim_notification(p_org uuid, p_channels text[])
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_delivery public.protect_deliveries%rowtype;
  v_period date := date_trunc('month', now() at time zone 'America/Sao_Paulo')::date;
  v_usages integer;
  v_pack uuid;
  v_phone text;
  v_push jsonb;
  v_site text;
  v_name text;
  v_kind text;
  v_authorized boolean;
begin
  perform private.require_monitoria_service_role();
  select * into v_delivery from public.protect_deliveries
    where organization_id = p_org and state = 'pending' and channel = any(p_channels)
    order by created_at,id limit 1 for update skip locked;
  if not found then return null; end if;

  v_authorized := v_delivery.valid_until > clock_timestamp()
    and exists(select 1 from public.protect_notification_preferences p join public.organization_members m
      on m.organization_id = p.organization_id and m.user_id = p.user_id
      where p.organization_id = p_org and p.site_id = v_delivery.site_id and
        p.user_id = v_delivery.recipient_id and p.channel = v_delivery.channel)
    and exists(select 1 from public.protect_installations i
      where i.organization_id = p_org and i.site_id = v_delivery.site_id and i.revoked_at is null);

  if v_authorized and v_delivery.occurrence_id is not null then
    select e.kind,d.name into v_kind,v_name from public.protect_occurrences e
    join public.protect_devices d on d.organization_id = e.organization_id and d.site_id = e.site_id and d.device_id = e.device_id
    join public.protect_installations i on i.id = e.installation_id and i.id = d.installation_id and i.revoked_at is null
    join public.protect_installation_health h on h.installation_id = i.id
    join public.protect_subscriptions s on s.organization_id = e.organization_id and s.site_id = e.site_id
    where e.id = v_delivery.occurrence_id and e.organization_id = p_org and e.site_id = v_delivery.site_id
      and s.paid_until > clock_timestamp() and d.removed_at is null
      and d.paused_until <= extract(epoch from clock_timestamp()) and h.network = 'confirmed'
      and h.last_sync_at > clock_timestamp() - interval '90 seconds'
      and d.state = case e.kind when 'absent' then 'absent' else 'connected' end
      and not exists (select 1 from public.protect_occurrences newer
        where newer.organization_id = e.organization_id and newer.site_id = e.site_id and newer.device_id = e.device_id
          and (newer.observed_at > e.observed_at or (newer.kind = e.kind and newer.id <> e.id
            and newer.observed_at >= e.observed_at - interval '55 seconds' and newer.observed_at < e.observed_at
            and exists (select 1 from public.protect_deliveries prior
              where prior.occurrence_id = newer.id and prior.organization_id = p_org and prior.site_id = v_delivery.site_id
                and prior.channel = v_delivery.channel and prior.recipient_id = v_delivery.recipient_id
                and prior.state in ('sending','accepted','unknown')))));
    v_authorized := found;
  end if;
  if v_authorized and v_delivery.channel = 'push' then
    select jsonb_agg(to_jsonb(q)) into v_push from (
      select distinct b.origin,b.app_id,b.subscription_id from public.aviso_push_bindings b
      join private.aviso_push_devices d on d.origin = b.origin and d.device_id = b.device_id and d.generation = b.generation
        and d.organization_id = b.organization_id and d.user_id = b.user_id and d.app_id = b.app_id and d.external_alias = b.external_alias
      join auth.sessions s on s.id = d.session_id and s.user_id = d.user_id
      where b.organization_id = p_org and b.user_id = v_delivery.recipient_id
        and b.origin = private.aviso_expected_push_origin(p_org)
        and b.revoked_at is null and d.revoked_at is null and b.expires_at > now() and d.expires_at > now()
        and (s.not_after is null or s.not_after > now()) and (not private.user_effective_mfa_required(s.user_id) or s.aal = 'aal2')
      order by b.origin,b.app_id,b.subscription_id limit 2000
    ) q;
    v_authorized := v_push is not null;
  elsif v_authorized then
    select c.phone_e164 into v_phone from public.aviso_recipient_consents c
    where c.organization_id = p_org and c.user_id = v_delivery.recipient_id and c.channel = v_delivery.channel
      and c.revoked_at is null and c.phone_verified_at is not null
      and (v_delivery.occurrence_id is not null or encode(sha256(convert_to(c.phone_e164,'UTF8')),'hex') = v_delivery.test_phone_hash)
    order by c.consented_at desc limit 1;
    v_authorized := found;
  end if;

  if v_authorized and v_delivery.occurrence_id is not null and v_delivery.channel <> 'push' then
    -- Reserve once before the provider call. Definitive rejection frees the unit.
    perform pg_advisory_xact_lock(hashtextextended('protect-credits:' || v_delivery.site_id::text, 0));
    select count(*) into v_usages from public.protect_deliveries
      where organization_id = p_org and site_id = v_delivery.site_id and credit_period = v_period
        and state in ('sending','accepted','unknown');
    if v_usages >= 90 then
      select p.order_id into v_pack from public.protect_credit_packs p join public.protect_orders o on o.id = p.order_id
        where p.organization_id = p_org and p.site_id = v_delivery.site_id and o.paid_at <= now()
          and o.paid_at + make_interval(days=>p.validity_days) > now()
          and p.units > (select count(*) from public.protect_deliveries
            where credit_order_id = p.order_id and state in ('sending','accepted','unknown'))
        order by (o.paid_at + make_interval(days=>p.validity_days)),p.order_id limit 1;
      v_authorized := found;
    end if;
  end if;
  if not v_authorized then
    update public.protect_deliveries set state = 'skipped', settled_at = clock_timestamp() where id = v_delivery.id;
    return jsonb_build_object('skipped',true);
  end if;

  update public.protect_deliveries set state = 'sending', claimed_at = clock_timestamp(),
    credit_period = case when v_pack is null and v_delivery.occurrence_id is not null and v_delivery.channel <> 'push' then v_period end,
    credit_order_id = v_pack
    where id = v_delivery.id;
  select name into v_site from public.sites where organization_id = p_org and id = v_delivery.site_id;
  return jsonb_build_object('id',v_delivery.id,'channel',v_delivery.channel,'occurrence',v_delivery.occurrence_id,
    'site',v_site,'device',v_name,'kind',coalesce(v_kind,'test'),'phone',v_phone,'push',v_push);
end;
$$;

create function public.protect_settle_notification(p_org uuid,p_id uuid,p_state text,p_receipt text,p_evidence text default null)
returns boolean language plpgsql security invoker set search_path = '' as $$
begin
  if p_state not in ('accepted','rejected','unknown') or
    (p_state = 'accepted' and (p_receipt is null or length(p_receipt) not between 1 and 200 or p_receipt ~ '[[:cntrl:]]')) or
    (p_evidence is not null and (length(p_evidence) not between 1 and 200 or p_evidence ~ '[[:cntrl:]]'))
  then return false; end if;
  update public.protect_deliveries set state = p_state, provider_receipt = p_receipt,
    settlement_evidence = p_evidence, settled_at = clock_timestamp()
    where id = p_id and organization_id = p_org and
      (state = 'sending' or (state = 'unknown' and p_evidence is not null and p_state in ('accepted','rejected')));
  return found;
end;
$$;
revoke all on function public.protect_settle_notification(uuid,uuid,text,text,text) from public, anon, authenticated;
grant execute on function public.protect_settle_notification(uuid,uuid,text,text,text) to service_role;

create function public.protect_alert_balance(p_org uuid, p_site uuid, p_user uuid)
returns integer language sql stable security invoker set search_path = '' as $$
  select case when s.paid_until > now() then greatest(0,90 - (select count(*)::integer from public.protect_deliveries d
    where d.organization_id = p_org and d.site_id = p_site and d.credit_period = date_trunc('month',now() at time zone 'America/Sao_Paulo')::date
      and d.state in ('sending','accepted','unknown'))) + coalesce((select sum(greatest(0,p.units - (select count(*)::int
        from public.protect_deliveries d where d.credit_order_id = p.order_id and d.state in ('sending','accepted','unknown'))))::int
      from public.protect_credit_packs p join public.protect_orders o on o.id = p.order_id
      where p.organization_id = p_org and p.site_id = p_site and o.paid_at <= now()
        and o.paid_at + make_interval(days=>p.validity_days) > now()),0) else 0 end
  from public.sites c left join public.protect_subscriptions s on s.organization_id = c.organization_id and s.site_id = c.id
  where c.organization_id = p_org and c.id = p_site and exists(
    select 1 from public.organization_members where organization_id = p_org and user_id = p_user);
$$;

revoke all on function public.protect_save_notification(uuid,uuid,uuid,text,boolean),
  public.protect_sync_with_events(text,uuid,bigint,bigint,text,boolean,jsonb,jsonb,jsonb),
  public.protect_queue_test(uuid,uuid,uuid,text), public.protect_claim_notification(uuid,text[]),
  public.protect_alert_balance(uuid,uuid,uuid) from public, anon, authenticated;
grant execute on function public.protect_save_notification(uuid,uuid,uuid,text,boolean),
  public.protect_sync_with_events(text,uuid,bigint,bigint,text,boolean,jsonb,jsonb,jsonb),
  public.protect_queue_test(uuid,uuid,uuid,text), public.protect_claim_notification(uuid,text[]),
  public.protect_alert_balance(uuid,uuid,uuid) to service_role;
