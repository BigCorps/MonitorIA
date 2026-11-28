create table public.protect_health_incidents (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  site_id uuid not null,
  installation_id uuid not null,
  cause text not null check (cause in ('network','installation')),
  started_at timestamptz not null,
  ended_at timestamptz,
  closure text check (closure in ('restored','ended')),
  recovery_samples smallint not null default 0,
  unique (organization_id,site_id,id),
  foreign key (organization_id,site_id,installation_id)
    references public.protect_installations(organization_id,site_id,id) on delete cascade,
  check ((ended_at is null) = (closure is null)),
  check (ended_at is null or ended_at >= started_at)
);
create unique index protect_health_one_open_idx on public.protect_health_incidents(organization_id,site_id) where ended_at is null;
create index protect_health_incidents_report_idx on public.protect_health_incidents(organization_id,site_id,started_at);
create index protect_health_incidents_installation_idx on public.protect_health_incidents(installation_id);
create index protect_installation_stale_idx on public.protect_installation_health(organization_id,last_sync_at);

alter table public.protect_health_incidents enable row level security;
revoke all on public.protect_health_incidents from public,anon,authenticated;
grant select on public.protect_health_incidents to authenticated;
grant select,insert,update on public.protect_health_incidents to service_role;
create policy protect_health_incidents_read on public.protect_health_incidents for select to authenticated using
  (private.is_org_member(organization_id) and (select public.current_session_meets_mfa_policy()));

alter table public.protect_deliveries
  add column incident_id uuid,
  add column incident_stage text check (incident_stage in ('interrupted','restored')),
  add constraint protect_delivery_incident_fk foreign key (organization_id,site_id,incident_id)
    references public.protect_health_incidents(organization_id,site_id,id) on delete cascade,
  add constraint protect_delivery_source check ((incident_id is null) = (incident_stage is null) and
    (occurrence_id is null or incident_id is null)),
  add constraint protect_delivery_incident_once unique (organization_id,site_id,incident_id,incident_stage,recipient_id,channel);
grant select(incident_id,incident_stage) on public.protect_deliveries to authenticated;
alter table public.protect_devices add column registered_at timestamptz not null default now();

create table public.protect_report_contact_days (
  organization_id uuid not null,
  site_id uuid not null,
  reference_date date not null,
  first_contact timestamptz not null,
  primary key (organization_id,site_id,reference_date),
  foreign key (organization_id,site_id) references public.sites(organization_id,id) on delete cascade
);
alter table public.protect_report_contact_days enable row level security;
revoke all on public.protect_report_contact_days from public,anon,authenticated;
grant select,insert,delete on public.protect_report_contact_days to service_role;

create function public.protect_reconcile_site_health(p_org uuid,p_site uuid,p_installation uuid,p_heartbeat boolean)
returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  v_now timestamptz := clock_timestamp();
  v_health public.protect_installation_health%rowtype;
  v_incident public.protect_health_incidents%rowtype;
  v_installation uuid;
  v_entitlement timestamptz;
  v_changed text;
  v_timezone text;
begin
  perform pg_advisory_xact_lock(hashtextextended('protect-health:' || p_site::text,0));
  select id into v_installation from public.protect_installations
    where organization_id = p_org and site_id = p_site and revoked_at is null;
  if p_heartbeat and v_installation is distinct from p_installation then return false; end if;
  select paid_until into v_entitlement from public.protect_subscriptions where organization_id = p_org and site_id = p_site;
  select * into v_incident from public.protect_health_incidents where organization_id = p_org and site_id = p_site and ended_at is null;
  if v_incident.id is not null and (v_incident.installation_id is distinct from v_installation or
      coalesce(v_entitlement <= v_now,true) or not exists(select 1 from public.protect_devices
        where organization_id = p_org and site_id = p_site and installation_id = v_installation and removed_at is null
          and paused_until <= extract(epoch from v_now))) then
    update public.protect_health_incidents set ended_at = greatest(started_at,least(v_now,v_entitlement)),closure = 'ended'
      where id = v_incident.id;
    return true;
  end if;
  if v_installation is null or coalesce(v_entitlement <= v_now,true) then return false; end if;

  select * into v_health from public.protect_installation_health where installation_id = v_installation;
  if not found then return false; end if;
  if p_heartbeat then
    select s.timezone into v_timezone from public.sites s join pg_timezone_names z on z.name = s.timezone
      where s.organization_id = p_org and s.id = p_site;
    insert into public.protect_report_contact_days values
      (p_org,p_site,(v_health.last_sync_at at time zone coalesce(v_timezone,'America/Sao_Paulo'))::date,v_health.last_sync_at)
      on conflict do nothing;
  end if;
  if v_incident.id is not null then
    if p_heartbeat and v_health.network = 'confirmed' and v_health.last_sync_at >= v_now - interval '90 seconds' then
      if v_incident.recovery_samples = 0 then
        update public.protect_health_incidents set recovery_samples = 1 where id = v_incident.id;
      else
        update public.protect_health_incidents set ended_at = greatest(started_at,v_health.last_sync_at),closure = 'restored'
          where id = v_incident.id returning * into v_incident;
        v_changed := 'restored';
      end if;
    elsif (p_heartbeat or v_health.last_sync_at < v_now - interval '90 seconds') and v_incident.recovery_samples > 0 then
      update public.protect_health_incidents set recovery_samples = 0 where id = v_incident.id;
    end if;
  elsif (p_heartbeat and v_health.network = 'interrupted') or v_health.last_sync_at < v_now - interval '90 seconds' then
    if not exists(select 1 from public.protect_devices where organization_id = p_org and site_id = p_site
      and installation_id = v_installation and removed_at is null
      and paused_until <= extract(epoch from v_now)) then return false; end if;
    insert into public.protect_health_incidents(organization_id,site_id,installation_id,cause,started_at)
    values(p_org,p_site,v_installation,
      case when v_health.last_sync_at < v_now - interval '90 seconds' then 'installation' else 'network' end,
      case when v_health.last_sync_at < v_now - interval '90 seconds' then v_health.last_sync_at + interval '90 seconds' else v_now end)
    returning * into v_incident;
    v_changed := 'interrupted';
  end if;
  if v_changed is null then return false; end if;

  insert into public.protect_deliveries(organization_id,site_id,incident_id,incident_stage,recipient_id,channel,valid_until)
    select p_org,p_site,v_incident.id,v_changed,p.user_id,p.channel,v_now + interval '5 minutes'
    from public.protect_notification_preferences p
    where p.organization_id = p_org and p.site_id = p_site
      and (v_changed = 'interrupted' or exists(select 1 from public.protect_deliveries prior
        where prior.organization_id = p_org and prior.site_id = p_site and prior.incident_id = v_incident.id
          and prior.incident_stage = 'interrupted' and prior.recipient_id = p.user_id and prior.channel = p.channel
          and prior.state in ('sending','accepted','unknown')))
    on conflict do nothing;
  return true;
end;
$$;

create function public.protect_scan_health(p_org uuid)
returns integer language plpgsql security invoker set search_path = '' as $$
declare
  candidate record;
  changed integer := 0;
begin
  for candidate in
    select i.site_id,i.installation_id from public.protect_health_incidents i
    left join public.protect_subscriptions s on s.organization_id = i.organization_id and s.site_id = i.site_id
    left join public.protect_installations a on a.id = i.installation_id
    left join public.protect_installation_health h on h.installation_id = i.installation_id
    where i.organization_id = p_org and i.ended_at is null and
      (s.paid_until is null or s.paid_until <= now() or a.revoked_at is not null or
        (i.recovery_samples > 0 and h.last_sync_at < now() - interval '90 seconds') or
        not exists(select 1 from public.protect_devices d where d.organization_id = p_org and d.site_id = i.site_id
          and d.installation_id = i.installation_id and d.removed_at is null and d.paused_until <= extract(epoch from now())))
    union
    select h.site_id,h.installation_id from public.protect_installation_health h
    join public.protect_installations a on a.id = h.installation_id and a.revoked_at is null
    join public.protect_subscriptions s on s.organization_id = h.organization_id and s.site_id = h.site_id and s.paid_until > now()
    where h.organization_id = p_org and h.last_sync_at < now() - interval '90 seconds' and
      exists(select 1 from public.protect_devices d where d.organization_id = p_org and d.site_id = h.site_id
        and d.installation_id = h.installation_id and d.removed_at is null and d.paused_until <= extract(epoch from now())) and
      not exists(select 1 from public.protect_health_incidents i where i.organization_id = p_org and i.site_id = h.site_id and i.ended_at is null)
    order by site_id limit 100
  loop
    if public.protect_reconcile_site_health(p_org,candidate.site_id,candidate.installation_id,false) then changed := changed + 1; end if;
  end loop;
  delete from public.protect_report_contact_days where ctid in (
    select ctid from public.protect_report_contact_days where organization_id = p_org and reference_date < (now() at time zone 'UTC')::date - 35 limit 200);
  return changed;
end;
$$;
revoke all on function public.protect_reconcile_site_health(uuid,uuid,uuid,boolean),public.protect_scan_health(uuid) from public,anon,authenticated;
grant execute on function public.protect_reconcile_site_health(uuid,uuid,uuid,boolean),public.protect_scan_health(uuid) to service_role;

create or replace function public.protect_sync_with_events(
  p_hash text, p_site uuid, p_sequence bigint, p_captured_at bigint, p_network text,
  p_complete boolean, p_devices jsonb, p_removed jsonb, p_events jsonb
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  v_sync jsonb;
  v_installation public.protect_installations%rowtype;
  v_ack jsonb;
  v_before bigint;
  v_previous_sync timestamptz;
  v_org uuid;
begin
  -- Serialize for this installation before using the previous sequence.
  perform 1 from public.protect_installations where token_hash = p_hash and site_id = p_site and revoked_at is null for update;
  if not found then return null; end if;
  select h.last_sequence,h.last_sync_at,i.organization_id into v_before,v_previous_sync,v_org from public.protect_installation_health h join public.protect_installations i on i.id = h.installation_id
    where i.token_hash = p_hash and i.site_id = p_site and i.revoked_at is null;
  if p_sequence > coalesce(v_before,0) and v_previous_sync < clock_timestamp() - interval '90 seconds' then
    perform public.protect_reconcile_site_health(v_org,p_site,null,false);
  end if;
  v_sync := public.protect_sync_inventory(p_hash,p_site,p_sequence,p_captured_at,p_network,p_complete,p_devices,p_removed);
  if v_sync is null then return null; end if;
  select * into strict v_installation from public.protect_installations where id = (v_sync->>'installation_id')::uuid;

  if p_sequence > coalesce(v_before,0) then
    perform public.protect_reconcile_site_health(v_installation.organization_id,v_installation.site_id,v_installation.id,true);
  end if;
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

create or replace function public.protect_queue_test(p_org uuid, p_site uuid, p_user uuid, p_channel text)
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
    if exists (select 1 from public.protect_deliveries where occurrence_id is null and incident_id is null and channel = p_channel
      and created_at > v_now - interval '24 hours' and (test_phone_hash = v_phone or organization_id = p_org))
    then return 'rate_limited'; end if;
  elsif exists (select 1 from public.protect_deliveries where organization_id = p_org and channel = 'push'
    and occurrence_id is null and incident_id is null and recipient_id = p_user and created_at > v_now - interval '5 minutes' )
  then return 'rate_limited'; end if;
  insert into public.protect_deliveries (organization_id,site_id,recipient_id,channel,test_phone_hash,valid_until)
    values (p_org,p_site,p_user,p_channel,v_phone,v_now + interval '5 minutes');
  return 'queued';
end;
$$;


create or replace function public.protect_claim_notification(p_org uuid, p_channels text[])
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
  v_incident public.protect_health_incidents%rowtype;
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

  if v_authorized and v_delivery.incident_id is not null then
    select h.* into v_incident from public.protect_health_incidents h
      join public.protect_installations i on i.id = h.installation_id and i.revoked_at is null
      join public.protect_subscriptions s on s.organization_id = h.organization_id and s.site_id = h.site_id
      where h.organization_id = v_delivery.organization_id and h.site_id = v_delivery.site_id
        and h.id = v_delivery.incident_id and s.paid_until > clock_timestamp()
        and ((v_delivery.incident_stage = 'interrupted' and h.ended_at is null) or
          (v_delivery.incident_stage = 'restored' and h.closure = 'restored' and not exists(
            select 1 from public.protect_health_incidents newer where newer.organization_id = p_org
              and newer.site_id = h.site_id and newer.started_at > h.started_at)));
    v_authorized := found;
    v_kind := case when v_delivery.incident_stage = 'restored' then 'restored'
      when v_incident.cause = 'network' then 'network_interrupted' else 'installation_interrupted' end;
  end if;
  if v_authorized and v_delivery.occurrence_id is not null then
    select e.kind,d.name into v_kind,v_name from public.protect_occurrences e
    join public.protect_devices d on d.organization_id = e.organization_id and d.site_id = e.site_id and d.device_id = e.device_id
    join public.protect_installations i on i.id = e.installation_id and i.id = d.installation_id and i.revoked_at is null
    join public.protect_installation_health h on h.installation_id = i.id
    join public.protect_subscriptions s on s.organization_id = e.organization_id and s.site_id = e.site_id
    where e.id = v_delivery.occurrence_id and e.organization_id = p_org and e.site_id = v_delivery.site_id
      and s.paid_until > clock_timestamp() and d.removed_at is null
      and not exists(select 1 from public.protect_health_incidents incident
        where incident.organization_id = p_org and incident.site_id = e.site_id and incident.ended_at is null)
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
      and (v_delivery.occurrence_id is not null or v_delivery.incident_id is not null or encode(sha256(convert_to(c.phone_e164,'UTF8')),'hex') = v_delivery.test_phone_hash)
    order by c.consented_at desc limit 1;
    v_authorized := found;
  end if;

  if v_authorized and (v_delivery.occurrence_id is not null or v_delivery.incident_id is not null) and v_delivery.channel <> 'push' then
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
    credit_period = case when v_pack is null and (v_delivery.occurrence_id is not null or v_delivery.incident_id is not null) and v_delivery.channel <> 'push' then v_period end,
    credit_order_id = v_pack
    where id = v_delivery.id;
  select name into v_site from public.sites where organization_id = p_org and id = v_delivery.site_id;
  return jsonb_build_object('id',v_delivery.id,'channel',v_delivery.channel,'occurrence',v_delivery.occurrence_id,
    'incident',v_delivery.incident_id,'site',v_site,'device',v_name,'kind',coalesce(v_kind,'test'),'phone',v_phone,'push',v_push);
end;
$$;


create index protect_occurrences_device_time_idx on public.protect_occurrences(organization_id,site_id,device_id,observed_at desc);
create index protect_delivery_report_time_idx on public.protect_deliveries(organization_id,site_id,settled_at) where state = 'accepted';

create function private.protect_daily_summary(p_org uuid,p_site uuid,p_date date)
returns jsonb language sql stable security invoker set search_path = '' as $$
  with sites as (
    select c.id,c.name,coalesce(tz.name,'America/Sao_Paulo') as zone,
      least(now(),s.paid_until) as cutoff
    from public.sites c join public.protect_subscriptions s on s.organization_id = c.organization_id and s.site_id = c.id
    left join pg_timezone_names tz on tz.name = c.timezone
    where c.organization_id = p_org and (p_site is null or c.id = p_site) and s.paid_until > now()
      and p_date between (now() at time zone coalesce(tz.name,'America/Sao_Paulo'))::date - 30
        and (now() at time zone coalesce(tz.name,'America/Sao_Paulo'))::date
  ), windows as (
    select id,name,zone,p_date::timestamp at time zone zone as start_at,
      least((p_date+1)::timestamp at time zone zone,cutoff) as end_at from sites
  )
  select coalesce(jsonb_agg(summary order by c.name,c.id),'[]'::jsonb) from windows c
  cross join lateral (
    with events as materialized (
      select id,device_id,device_name,kind,observed_at from public.protect_occurrences
      where organization_id = p_org and site_id = c.id and observed_at >= c.start_at and observed_at < c.end_at
    ), previous as (
      select distinct on (device_id) id,device_id,device_name,kind,observed_at from public.protect_occurrences
      where organization_id = p_org and site_id = c.id
        and observed_at >= c.start_at - interval '35 days' and observed_at < c.start_at
      order by device_id,observed_at desc,id desc
    ), chronicle as (
      select *,lead(observed_at,1,c.end_at) over(partition by device_id order by observed_at,id) as next_at,
        row_number() over(partition by device_id order by observed_at desc,id desc) as newest
      from (select * from previous union all select * from events) combined
    ), absences as (
      select greatest(e.observed_at,c.start_at) as starts,least(e.next_at,coalesce(d.removed_at,c.end_at)) as ends
      from chronicle e join public.protect_devices d on d.organization_id=p_org and d.site_id=c.id and d.device_id=e.device_id
      where e.kind='absent'
    ), interruptions as materialized (
      select id,cause,greatest(started_at,c.start_at) as starts,
        least(coalesce(ended_at,c.end_at),c.end_at) as ends,ended_at is null as remains_open
      from public.protect_health_incidents
      where organization_id = p_org and site_id = c.id and started_at < c.end_at
        and (ended_at is null or ended_at > c.start_at)
    ), equipment as (
      select count(*) as total from public.protect_devices
      where organization_id = p_org and site_id = c.id and registered_at < c.end_at
        and (removed_at is null or removed_at >= c.end_at)
    )
    select jsonb_build_object(
      'siteId',c.id,'name',c.name,'timezone',c.zone,'devices',(select total from equipment),
      'contact',exists(select 1 from public.protect_report_contact_days
        where organization_id = p_org and site_id = c.id and reference_date = p_date),
      'absences',(select count(*) from events where kind = 'absent'),
      'returns',(select count(*) from events where kind = 'returned'),
      'pending',(select count(*) from chronicle e where e.newest = 1 and e.kind = 'absent' and exists (
        select 1 from public.protect_devices d where d.organization_id = p_org and d.site_id = c.id
          and d.device_id = e.device_id and (d.removed_at is null or d.removed_at >= c.end_at))),
      'outageSeconds',coalesce((select sum(extract(epoch from ends-starts))::bigint from interruptions),0),
      'absenceSeconds',coalesce((select sum(greatest(0,extract(epoch from e.ends - e.starts)
        - coalesce((select sum(greatest(0,extract(epoch from least(i.ends,e.ends) - greatest(i.starts,e.starts))))
          from interruptions i),0)))::bigint
        from absences e),0),
      'sent',(select count(*) from public.protect_deliveries d where d.organization_id = p_org and d.site_id = c.id
        and d.state = 'accepted' and (d.occurrence_id is not null or d.incident_id is not null)
        and d.settled_at >= c.start_at and d.settled_at < c.end_at),
      'incidents',coalesce((select jsonb_agg(to_jsonb(i) order by i.starts desc) from
        (select * from interruptions order by starts desc,id limit 10) i),'[]'::jsonb),
      'top',coalesce((select jsonb_agg(to_jsonb(a) order by a.absences desc,a.name) from
        (select device_id as id,min(device_name) as name,count(*) as absences from events
          where kind = 'absent' group by device_id order by absences desc, name,id limit 5) a),'[]'::jsonb),
      'events',coalesce((select jsonb_agg(to_jsonb(e) order by e.observed_at desc) from
        (select id,device_name,kind,observed_at from events order by observed_at desc,id limit 10) e),'[]'::jsonb)
    ) as summary
  ) payload;
$$;
revoke all on function private.protect_daily_summary(uuid,uuid,date) from public,anon,authenticated;

create function public.protect_daily_report(p_org uuid,p_site uuid,p_date date)
returns jsonb language sql stable security definer set search_path = '' as $$
  select case when (select auth.uid()) is not null and private.is_org_member(p_org)
    and (select public.current_session_meets_mfa_policy())
    then private.protect_daily_summary(p_org,p_site,p_date) end;
$$;
revoke all on function public.protect_daily_report(uuid,uuid,date) from public,anon;
grant execute on function public.protect_daily_report(uuid,uuid,date) to authenticated;

create function public.protect_daily_report_internal(p_org uuid,p_site uuid,p_date date)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_monitoria_service_role();
  return private.protect_daily_summary(p_org,p_site,p_date);
end;
$$;
revoke all on function public.protect_daily_report_internal(uuid,uuid,date) from public,anon,authenticated;
grant execute on function public.protect_daily_report_internal(uuid,uuid,date) to service_role;


-- Share the existing report materialization, preferences, receipts and OneSignal queue.
-- Preview reports have a distinct identity even when testing an existing camera customer.
alter table public.daily_report_runs add column preview_protect boolean not null default false;
alter table public.daily_report_runs drop constraint daily_report_runs_organization_id_reference_date_key;
alter table public.daily_report_runs add constraint daily_report_runs_variant_key unique(organization_id,reference_date,preview_protect);

create or replace function public.daily_report_claim_run()
returns jsonb language plpgsql security definer set search_path='' as $$
declare c record; r public.daily_report_runs; token uuid:=gen_random_uuid();
begin
 perform private.require_monitoria_service_role();
 delete from public.daily_report_runs where id in(select expired.id from public.daily_report_runs expired where expired.expires_at<=now() or (not expired.preview_protect and not exists(select 1 from public.camera_entitlements e where e.organization_id=expired.organization_id and e.assistant_access_allowed)) limit 100);
 select o.id,o.name,s.timezone,(now() at time zone s.timezone)::date-1 as day
 into c from public.organizations o
 cross join lateral(select s.timezone from public.sites s where s.organization_id=o.id order by s.created_at,s.id limit 1)s
 where exists(select 1 from pg_timezone_names tz where tz.name=s.timezone)
 and exists(select 1 from public.organization_members m where m.organization_id=o.id)
 and exists(select 1 from public.camera_entitlements e where e.organization_id=o.id and e.assistant_access_allowed and e.metadata_retention_days>0)
 and not exists(select 1 from public.daily_report_runs d where d.organization_id=o.id and not d.preview_protect and d.reference_date=(now() at time zone s.timezone)::date-1
 and (d.ready and d.updated_at>now()-interval '6 hours' or d.claimed_at>now()-interval '5 minutes'))
 order by o.id limit 1;
 if not found then return null; end if;
 insert into public.daily_report_runs(organization_id,reference_date,timezone,completeness,expires_at,claim_token,claimed_at)
 values(c.id,c.day,c.timezone,'partial',now()+interval '1 day',token,now())
 on conflict(organization_id,reference_date,preview_protect) do update set claim_token=token,claimed_at=now()
 where (public.daily_report_runs.claimed_at is null or public.daily_report_runs.claimed_at<=now()-interval '5 minutes')
 and (not public.daily_report_runs.ready or public.daily_report_runs.updated_at<=now()-interval '6 hours')
 returning * into r;
 if not found then return null;end if;
 return jsonb_build_object('id',r.id,'token',token,'organizationId',c.id,'name',c.name,'date',c.day,'timezone',c.timezone);
end $$;

create function public.protect_daily_report_claim_run(p_org uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare c record; r public.daily_report_runs; token uuid:=gen_random_uuid();
begin
 perform private.require_monitoria_service_role();
 delete from public.daily_report_runs where id in(select expired.id from public.daily_report_runs expired where expired.organization_id=p_org and expired.preview_protect and expired.expires_at<=now() limit 100);
 select o.id,o.name,s.timezone,(now() at time zone s.timezone)::date-1 as day
 into c from public.organizations o
 cross join lateral(select s.timezone from public.sites s where s.organization_id=o.id order by s.created_at,s.id limit 1)s
 where o.id=p_org and exists(select 1 from pg_timezone_names tz where tz.name=s.timezone)
 and exists(select 1 from public.organization_members m where m.organization_id=o.id)
 and exists(select 1 from public.protect_subscriptions e where e.organization_id=o.id and e.paid_until>now())
 and not exists(select 1 from public.daily_report_runs d where d.organization_id=o.id and d.preview_protect and d.reference_date=(now() at time zone s.timezone)::date-1
 and (d.ready and d.updated_at>now()-interval '6 hours' or d.claimed_at>now()-interval '5 minutes'))
 order by o.id limit 1;
 if not found then return null; end if;
 insert into public.daily_report_runs(organization_id,reference_date,timezone,completeness,expires_at,claim_token,claimed_at,preview_protect)
 values(c.id,c.day,c.timezone,'partial',now()+interval '1 day',token,now(),true)
 on conflict(organization_id,reference_date,preview_protect) do update set claim_token=token,claimed_at=now()
 where (public.daily_report_runs.claimed_at is null or public.daily_report_runs.claimed_at<=now()-interval '5 minutes')
 and (not public.daily_report_runs.ready or public.daily_report_runs.updated_at<=now()-interval '6 hours')
 returning * into r;
 if not found then return null;end if;
 return jsonb_build_object('id',r.id,'token',token,'organizationId',c.id,'name',c.name,'date',c.day,'timezone',c.timezone);
end $$;

create or replace function public.daily_report_finish_run(p_id uuid,p_token uuid,p_snapshot jsonb,p_modules text[],p_activity boolean,p_complete boolean)
returns boolean language plpgsql security definer set search_path='' as $$
declare r public.daily_report_runs;
begin
 perform private.require_monitoria_service_role();
 if jsonb_typeof(p_snapshot)<>'object' or octet_length(p_snapshot::text)>250000 or cardinality(p_modules)>2 then return false;end if;
 update public.daily_report_runs set snapshot=p_snapshot,modules=p_modules,has_activity=p_activity,completeness=case when p_complete then 'complete' else 'partial' end,
 ready=true,updated_at=now(),claim_token=null,claimed_at=null,expires_at=now()+interval '2 days'
 where id=p_id and claim_token=p_token and claimed_at>now()-interval '5 minutes'
 and ((not preview_protect and 'protect'<>all(p_modules) and exists(
   select 1 from public.camera_entitlements e where e.organization_id=daily_report_runs.organization_id and e.assistant_access_allowed))
   or (preview_protect and p_modules=array['protect'] and exists(select 1 from public.protect_subscriptions e
     where e.organization_id=daily_report_runs.organization_id and e.paid_until>now())))
 returning * into r;
 if not found then return false;end if;
 insert into public.daily_report_receipts(report_id,organization_id,user_id)
 select r.id,r.organization_id,m.user_id from public.organization_members m where m.organization_id=r.organization_id
 on conflict do nothing;
 return true;
end $$;

create function private.protect_daily_report_push_bindings(p_org uuid,p_user uuid)
returns table(app_id uuid,origin text,subscription_id uuid,external_alias text)
language sql stable security definer set search_path='' as $$
 select distinct b.app_id,b.origin,b.subscription_id,b.external_alias from public.aviso_push_bindings b
 join public.organization_members m on m.organization_id=b.organization_id and m.user_id=b.user_id
 join private.aviso_push_devices d on d.origin=b.origin and d.device_id=b.device_id
 join auth.sessions s on s.id=d.session_id and s.user_id=d.user_id
 where b.organization_id=p_org and b.user_id=p_user and b.origin=private.aviso_expected_push_origin(p_org)
 and b.revoked_at is null and b.expires_at>now()
 and d.revoked_at is null and d.expires_at>now() and d.user_id=b.user_id and d.organization_id=b.organization_id and d.generation=b.generation
 and (s.not_after is null or s.not_after>now()) and (not private.user_effective_mfa_required(s.user_id) or s.aal='aal2')
 and exists(select 1 from public.protect_subscriptions e where e.organization_id=p_org and e.paid_until>now())
 and exists(select 1 from public.daily_report_preferences p where p.organization_id=p_org and p.user_id=p_user and p.enabled)
 -- Report push has its own opt-in and production feature flag. Retain the
 -- global provider kill switch and exact enrollment, but do not restrict
 -- entitled users to the historic Avisos pilot allowlist.
 and exists(select 1 from private.aviso_runtime v where v.singleton and v.delivery_enabled);
$$;

create or replace function public.daily_report_claim_delivery(p_test_user uuid default null,p_test_org uuid default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare job record; delivery public.daily_report_deliveries; token uuid:=gen_random_uuid(); bindings jsonb;
begin
 perform private.require_monitoria_service_role();
 -- An interrupted sending operation remains unknown; never auto-resend.
 update public.daily_report_deliveries set state='unknown',updated_at=now() where state='sending' and exists(select 1 from public.daily_report_runs r where r.id=report_id and not r.preview_protect) and claimed_at<now()-interval '5 minutes';
 select q.report_id,q.organization_id,q.user_id,r.reference_date,r.modules,private.aviso_expected_push_origin(q.organization_id) origin into job
 from public.daily_report_receipts q join public.daily_report_runs r on r.id=q.report_id and r.organization_id=q.organization_id
 left join public.daily_report_preferences p on p.organization_id=q.organization_id and p.user_id=q.user_id
 where not r.preview_protect and ((p_test_user is null and p_test_org is null) or (p_test_user=q.user_id and p_test_org=q.organization_id)) and r.ready and r.expires_at>now() and r.reference_date=(now() at time zone r.timezone)::date-1
 and (now() at time zone r.timezone)::time>=coalesce(p.send_at,'08:00'::time)
 and coalesce(p.enabled,true) and (coalesce(p.include_empty_days,true) or r.has_activity)
 and not exists(select 1 from public.daily_report_deliveries d where d.report_id=q.report_id and d.user_id=q.user_id)
 and exists(select 1 from private.daily_report_push_bindings(q.organization_id,q.user_id))
 order by r.reference_date,q.report_id,q.user_id limit 1;
 if not found then return null;end if;
 select jsonb_agg(to_jsonb(b)) into bindings from (select * from private.daily_report_push_bindings(job.organization_id,job.user_id) limit 21)b;
 if bindings is null or jsonb_array_length(bindings)>20 then return null;end if;
 insert into public.daily_report_deliveries(report_id,organization_id,user_id,origin,state,claim_token,claimed_at,attempts)
 values(job.report_id,job.organization_id,job.user_id,job.origin,'sending',token,now(),1)
 on conflict do nothing returning * into delivery;
 if not found then return null;end if;
 return jsonb_build_object('reportId',delivery.report_id,'userId',delivery.user_id,'organizationId',delivery.organization_id,'token',token,'idempotencyKey',delivery.idempotency_key,'date',job.reference_date,'pdv','pdv'=any(job.modules),'origin',delivery.origin,'bindings',bindings);
end $$;

create function public.protect_daily_report_claim_delivery(p_test_user uuid,p_test_org uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare job record; delivery public.daily_report_deliveries; token uuid:=gen_random_uuid(); bindings jsonb;
begin
 perform private.require_monitoria_service_role();
 if p_test_user is null or p_test_org is null then return null;end if;
 -- An interrupted sending operation remains unknown; never auto-resend.
 update public.daily_report_deliveries set state='unknown',updated_at=now() where state='sending' and organization_id=p_test_org and user_id=p_test_user
 and exists(select 1 from public.daily_report_runs r where r.id=report_id and r.preview_protect) and claimed_at<now()-interval '5 minutes';
 select q.report_id,q.organization_id,q.user_id,r.reference_date,r.modules,private.aviso_expected_push_origin(q.organization_id) origin into job
 from public.daily_report_receipts q join public.daily_report_runs r on r.id=q.report_id and r.organization_id=q.organization_id
 left join public.daily_report_preferences p on p.organization_id=q.organization_id and p.user_id=q.user_id
 where r.preview_protect and r.modules=array['protect'] and p_test_user=q.user_id and p_test_org=q.organization_id and r.ready and r.expires_at>now() and r.reference_date=(now() at time zone r.timezone)::date-1
 and (now() at time zone r.timezone)::time>=coalesce(p.send_at,'08:00'::time)
 and coalesce(p.enabled,true) and (coalesce(p.include_empty_days,true) or r.has_activity)
 and not exists(select 1 from public.daily_report_deliveries d where d.report_id=q.report_id and d.user_id=q.user_id)
 and exists(select 1 from private.protect_daily_report_push_bindings(q.organization_id,q.user_id))
 order by r.reference_date,q.report_id,q.user_id limit 1;
 if not found then return null;end if;
 select jsonb_agg(to_jsonb(b)) into bindings from (select * from private.protect_daily_report_push_bindings(job.organization_id,job.user_id) limit 21)b;
 if bindings is null or jsonb_array_length(bindings)>20 then return null;end if;
 insert into public.daily_report_deliveries(report_id,organization_id,user_id,origin,state,claim_token,claimed_at,attempts)
 values(job.report_id,job.organization_id,job.user_id,job.origin,'sending',token,now(),1)
 on conflict do nothing returning * into delivery;
 if not found then return null;end if;
 return jsonb_build_object('reportId',delivery.report_id,'userId',delivery.user_id,'organizationId',delivery.organization_id,'token',token,'idempotencyKey',delivery.idempotency_key,'date',job.reference_date,'pdv',false,'protectOnly',true,'origin',delivery.origin,'bindings',bindings);
end $$;

create or replace function public.daily_report_confirm_delivery(p_report uuid,p_user uuid,p_token uuid,p_subscriptions uuid[])
returns boolean language plpgsql security definer set search_path='' as $$
declare d public.daily_report_deliveries;
begin
 perform private.require_monitoria_service_role();
 select * into d from public.daily_report_deliveries where report_id=p_report and user_id=p_user and claim_token=p_token and state='sending' and claimed_at>now()-interval '1 minute' for update;
 if not found or cardinality(p_subscriptions) not between 1 and 20 then return false;end if;
 if not exists(select 1 from public.daily_report_runs r left join public.daily_report_preferences p on p.organization_id=d.organization_id and p.user_id=p_user where r.id=p_report and r.organization_id=d.organization_id and r.ready and r.expires_at>now() and r.reference_date=(now() at time zone r.timezone)::date-1 and coalesce(p.enabled,true) and (coalesce(p.include_empty_days,true) or r.has_activity) and (now() at time zone r.timezone)::time>=coalesce(p.send_at,'08:00'::time)) or
 (select count(distinct authorized.subscription_id) from (
   select b.subscription_id from public.daily_report_runs r
   cross join lateral private.daily_report_push_bindings(d.organization_id,p_user) b
   where r.id=d.report_id and not r.preview_protect and b.origin=d.origin
   union all
   select b.subscription_id from public.daily_report_runs r
   cross join lateral private.protect_daily_report_push_bindings(d.organization_id,p_user) b
   where r.id=d.report_id and r.preview_protect and r.modules=array['protect'] and b.origin=d.origin
 ) authorized where authorized.subscription_id=any(p_subscriptions))<>cardinality(p_subscriptions) then return false;end if;
 update public.daily_report_deliveries set subscription_ids=p_subscriptions,updated_at=now() where report_id=p_report and user_id=p_user and claim_token=p_token;
 return true;
end $$;

create or replace function public.daily_report_history(p_org uuid)
returns table(reference_date date,updated_at timestamptz,completeness text)
language sql stable security definer set search_path='' as $$
 select r.reference_date,r.updated_at,r.completeness from public.daily_report_runs r
 join public.daily_report_receipts q on q.report_id=r.id and q.organization_id=r.organization_id
 where r.organization_id=p_org and not r.preview_protect and q.user_id=(select auth.uid())
 and private.is_org_member(p_org) and (select public.current_session_meets_mfa_policy())
 and r.ready and r.expires_at>now()
 and exists(select 1 from public.camera_entitlements e where e.organization_id=p_org and e.assistant_access_allowed and e.metadata_retention_days>0)
 order by r.reference_date desc limit 31;
$$;

create function public.protect_daily_report_history(p_org uuid)
returns table(reference_date date,updated_at timestamptz,completeness text)
language sql stable security definer set search_path='' as $$
 select r.reference_date,r.updated_at,r.completeness from public.daily_report_runs r
 join public.daily_report_receipts q on q.report_id=r.id and q.organization_id=r.organization_id
 where r.organization_id=p_org and r.preview_protect and q.user_id=(select auth.uid())
 and private.is_org_member(p_org) and (select public.current_session_meets_mfa_policy())
 and r.ready and r.expires_at>now()
 and r.modules=array['protect'] and exists(select 1 from public.protect_subscriptions e where e.organization_id=p_org and e.paid_until>now())
 order by r.reference_date desc limit 31;
$$;
revoke all on function private.protect_daily_report_push_bindings(uuid,uuid) from public,anon,authenticated;
revoke all on function public.protect_daily_report_claim_run(uuid),public.protect_daily_report_claim_delivery(uuid,uuid) from public,anon,authenticated;
grant execute on function public.protect_daily_report_claim_run(uuid),public.protect_daily_report_claim_delivery(uuid,uuid) to service_role;
revoke all on function public.protect_daily_report_history(uuid) from public,anon;
grant execute on function public.protect_daily_report_history(uuid) to authenticated;
