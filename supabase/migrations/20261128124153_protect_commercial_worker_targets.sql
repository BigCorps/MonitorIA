-- Work selectors return only tenant or recipient IDs. Existing procedures still
-- claim each item, check authorization, and settle the exact claimed record.
create index protect_pending_delivery_work_idx on public.protect_deliveries (created_at, organization_id)
  where state = 'pending';
create index protect_sending_delivery_work_idx on public.protect_deliveries (claimed_at, organization_id)
  where state = 'sending';
create index protect_health_heartbeat_work_idx on public.protect_installation_health (last_sync_at, organization_id);
create index protect_contact_day_work_idx on public.protect_report_contact_days (reference_date, organization_id);

create function public.protect_pix_work_organizations()
returns table(organization_id uuid)
language sql stable security invoker set search_path = '' as $$
  with due as (
    select o.organization_id, c.next_check_at as ready_at
    from public.protect_pix_charges c join public.protect_orders o on o.id = c.order_id
    where c.status = 'pending' and o.paid_at is null
      and c.next_check_at <= now() and c.expires_at > now() - interval '3 days'
      and (c.check_lease_until is null or c.check_lease_until <= now())
    union all
    select o.organization_id, c.created_at + interval '1 minute'
    from public.protect_pix_charges c join public.protect_orders o on o.id = c.order_id
    where c.status = 'preparing' and c.created_at < now() - interval '1 minute'
  )
  select due.organization_id from due
  group by due.organization_id order by min(due.ready_at), due.organization_id limit 8;
$$;

create function public.protect_alert_work_organizations(p_channels text[])
returns table(organization_id uuid)
language sql stable security invoker set search_path = '' as $$
  with due as (
    select d.organization_id, d.created_at as ready_at
    from public.protect_deliveries d
    where d.state = 'pending' and (d.valid_until <= now() or d.channel = any(p_channels))
    union all
    select d.organization_id, d.claimed_at
    from public.protect_deliveries d
    where d.state = 'sending' and d.claimed_at < now() - interval '90 seconds'
    union all
    select c.organization_id, c.reference_date::timestamptz
    from public.protect_report_contact_days c
    where c.reference_date < (now() at time zone 'UTC')::date - 35
    union all
    select h.organization_id, h.last_sync_at
    from public.protect_installation_health h
    join public.protect_installations a on a.id = h.installation_id and a.revoked_at is null
    join public.protect_subscriptions s on s.organization_id = h.organization_id and s.site_id = h.site_id and s.paid_until > now()
    where h.last_sync_at < now() - interval '90 seconds'
      and exists(select 1 from public.protect_devices d where d.organization_id = h.organization_id and d.site_id = h.site_id
        and d.installation_id = h.installation_id and d.removed_at is null and d.paused_until <= extract(epoch from now()))
      and not exists(select 1 from public.protect_health_incidents i where i.organization_id = h.organization_id
        and i.site_id = h.site_id and i.ended_at is null)
    union all
    select i.organization_id, i.started_at
    from public.protect_health_incidents i
    left join public.protect_subscriptions s on s.organization_id = i.organization_id and s.site_id = i.site_id
    left join public.protect_installations a on a.id = i.installation_id
    left join public.protect_installation_health h on h.installation_id = i.installation_id
    where i.ended_at is null and (
      s.paid_until is null or s.paid_until <= now() or a.revoked_at is not null or
      (i.recovery_samples > 0 and h.last_sync_at < now() - interval '90 seconds') or
      not exists(select 1 from public.protect_devices d where d.organization_id = i.organization_id and d.site_id = i.site_id
        and d.installation_id = i.installation_id and d.removed_at is null and d.paused_until <= extract(epoch from now()))
    )
  )
  select due.organization_id from due
  group by due.organization_id order by min(due.ready_at), due.organization_id limit 8;
$$;

create function public.protect_report_work_organizations()
returns table(organization_id uuid)
language sql stable security definer set search_path = '' as $$
  select e.organization_id
  from (select distinct s.organization_id from public.protect_subscriptions s where s.paid_until > now()) e
  cross join lateral (select s.timezone from public.sites s where s.organization_id = e.organization_id order by s.created_at, s.id limit 1) site
  join pg_catalog.pg_timezone_names tz on tz.name = site.timezone
  where exists(select 1 from public.organization_members m where m.organization_id = e.organization_id)
    and not exists(select 1 from public.daily_report_runs r where r.organization_id = e.organization_id and r.preview_protect
      and r.reference_date = (now() at time zone tz.name)::date - 1
      and ((r.ready and r.updated_at > now() - interval '6 hours') or r.claimed_at > now() - interval '5 minutes'))
  order by e.organization_id limit 4;
$$;

create function public.protect_report_work_recipients()
returns table(organization_id uuid, user_id uuid)
language sql stable security definer set search_path = '' as $$
  select q.organization_id, q.user_id
  from public.daily_report_receipts q
  join public.daily_report_runs r on r.id = q.report_id and r.organization_id = q.organization_id
  join public.daily_report_preferences p on p.organization_id = q.organization_id and p.user_id = q.user_id and p.enabled
  where r.preview_protect and r.modules = array['protect'] and r.ready and r.expires_at > now()
    and r.reference_date = (now() at time zone r.timezone)::date - 1
    and (now() at time zone r.timezone)::time >= p.send_at and (p.include_empty_days or r.has_activity)
    and not exists(select 1 from public.daily_report_deliveries d where d.report_id = q.report_id and d.user_id = q.user_id)
    and (select count(*) from (select 1 from private.protect_daily_report_push_bindings(q.organization_id, q.user_id) limit 21) b) between 1 and 20
  order by r.reference_date, q.report_id, q.user_id limit 8;
$$;

create function public.protect_prune_report_work()
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_monitoria_service_role();
  update public.daily_report_deliveries d set state = 'unknown', updated_at = now()
  where (d.report_id, d.user_id) in (
    select pending.report_id, pending.user_id from public.daily_report_deliveries pending
    join public.daily_report_runs r on r.id = pending.report_id
    where r.preview_protect and pending.state = 'sending' and pending.claimed_at < now() - interval '5 minutes'
    order by pending.claimed_at limit 100 for update of pending skip locked
  );
  delete from public.daily_report_runs r where r.id in (
    select expired.id from public.daily_report_runs expired
    where expired.preview_protect and expired.expires_at <= now()
    order by expired.expires_at limit 100 for update skip locked
  );
end;
$$;

revoke all on function public.protect_pix_work_organizations(), public.protect_alert_work_organizations(text[]),
  public.protect_report_work_organizations(), public.protect_report_work_recipients(), public.protect_prune_report_work() from public, anon, authenticated;
grant execute on function public.protect_pix_work_organizations(), public.protect_alert_work_organizations(text[]),
  public.protect_report_work_organizations(), public.protect_report_work_recipients(), public.protect_prune_report_work() to service_role;
