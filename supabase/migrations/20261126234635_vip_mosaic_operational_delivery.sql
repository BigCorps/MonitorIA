begin;

create index vip_mosaic_submission_published_event on public.vip_mosaic_submission_events(published_event_id)
where published_event_id is not null;

create table public.vip_mosaic_operational_delivery (
  event_id uuid primary key references public.events(id) on delete cascade,
  ready_at timestamptz not null default now(),
  attempts integer not null default 0 check (attempts >= 0),
  lease uuid,
  lease_until timestamptz,
  completed_at timestamptz,
  effect_results jsonb not null default '{}',
  check ((lease is null) = (lease_until is null))
);

create index vip_mosaic_operational_delivery_ready on public.vip_mosaic_operational_delivery(ready_at,event_id)
where completed_at is null;
alter table public.vip_mosaic_operational_delivery enable row level security;
revoke all on public.vip_mosaic_operational_delivery from public, anon, authenticated;
grant select, insert, update on public.vip_mosaic_operational_delivery to service_role;

-- The publication transaction and the pending operational effects commit
-- together. Retransmissions and no-change analyses do not enqueue another item.
create function private.queue_vip_mosaic_operational_delivery() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  insert into public.vip_mosaic_operational_delivery(event_id)
  values(new.published_event_id) on conflict do nothing;
  return new;
end;
$$;
revoke all on function private.queue_vip_mosaic_operational_delivery() from public, anon, authenticated;

create trigger queue_vip_mosaic_operational_delivery
after update of published_event_id on public.vip_mosaic_submission_events
for each row
when (new.published_event_id is not null and old.published_event_id is distinct from new.published_event_id)
execute function private.queue_vip_mosaic_operational_delivery();

-- Existing pilot events are eligible while their camera and evidence remain active.
insert into public.vip_mosaic_operational_delivery(event_id)
select e.id from public.vip_mosaic_submission_events s
join public.events e on e.id=s.published_event_id and e.organization_id=s.organization_id and e.camera_id=s.camera_id
where e.deleted_at is null and e.expires_at>now()
on conflict do nothing;

create function private.vip_mosaic_operational_event_allowed(p_event uuid)
returns boolean language sql stable security invoker set search_path = '' as $$
  select exists (
    select 1 from public.events e
    join public.vip_mosaic_submission_events se on se.published_event_id=e.id
      and se.organization_id=e.organization_id and se.camera_id=e.camera_id
    join public.vip_mosaic_submissions d on d.id=se.submission_id and d.organization_id=e.organization_id
    join public.agents a on a.id=d.agent_id and a.organization_id=e.organization_id and a.status<>'disabled' and a.agent_token_hash is null
    join public.agent_installation_keys k on k.agent_id=a.id
    join public.vip_mosaic_pilots p on p.organization_id=e.organization_id and p.enabled
      and now()>=p.starts_at and now()<p.ends_at
    join public.vip_projects v on v.id=p.project_id and v.organization_id=e.organization_id and v.status in ('trial_running','active')
    join public.cameras c on c.id=e.camera_id and c.organization_id=e.organization_id and c.site_id=e.site_id and c.status<>'disabled'
      and c.source_kind='live_camera'
    where e.id=p_event and e.deleted_at is null and e.expires_at>now()
    and exists (
      select 1 from public.camera_entitlements ce where ce.organization_id=e.organization_id and ce.camera_id=e.camera_id
        and ce.monitoring_allowed and ce.plan_code='intensive' and ce.access_source in ('vip_contract','trial')
    )
  );
$$;
revoke all on function private.vip_mosaic_operational_event_allowed(uuid) from public, anon, authenticated;
grant execute on function private.vip_mosaic_operational_event_allowed(uuid) to service_role;

create function public.claim_vip_mosaic_operational_delivery(p_limit integer default 4)
returns table(event_id uuid, lease uuid, organization_id uuid, analyzed_payload jsonb,
  short_memory_enabled boolean, vehicle_memory_enabled boolean)
language plpgsql security invoker set search_path = ''
set lock_timeout = '3s' set statement_timeout = '15s' as $$
declare capacity integer;
begin
  -- This lock protects only the global slot count and claim. Canonical
  -- effects use their own event lease and run outside this transaction.
  if not pg_try_advisory_xact_lock(hashtextextended('vip-mosaic-operational-delivery',0)) then return; end if;
  select greatest(0,4-count(*)::integer) into capacity from public.vip_mosaic_operational_delivery q
    where q.completed_at is null and q.lease_until>clock_timestamp();
  return query
  with due as (
    select q.event_id,e.organization_id,e.analyzed_payload,c.short_memory_enabled,c.vehicle_memory_enabled
    from public.vip_mosaic_operational_delivery q
    join public.events e on e.id=q.event_id and e.deleted_at is null and e.expires_at>now()
    join public.cameras c on c.id=e.camera_id and c.organization_id=e.organization_id and c.site_id=e.site_id and c.status<>'disabled'
    where q.completed_at is null and q.ready_at<=now() and (q.lease_until is null or q.lease_until<=now())
      and not exists (
        select 1 from public.vip_mosaic_operational_delivery prior
        join public.events pe on pe.id=prior.event_id and pe.camera_id=c.id
          and pe.organization_id=e.organization_id and pe.deleted_at is null and pe.expires_at>now()
        where prior.completed_at is null and (pe.started_at,prior.event_id)<(e.started_at,q.event_id)
      )
      and private.vip_mosaic_operational_event_allowed(q.event_id)
    order by q.ready_at,e.started_at,q.event_id limit greatest(0,least(capacity,coalesce(p_limit,4)))
    for update of q skip locked
  ), claimed as (
    update public.vip_mosaic_operational_delivery q set lease=gen_random_uuid(), lease_until=clock_timestamp()+interval '3 minutes',
      attempts=q.attempts+1
    from due d where q.event_id=d.event_id
    returning q.event_id,q.lease
  )
  select c.event_id,c.lease,d.organization_id,d.analyzed_payload,d.short_memory_enabled,d.vehicle_memory_enabled
  from claimed c join due d on d.event_id=c.event_id;
end;
$$;

-- The canonical routines can increment observations. Commit each effect
-- and its checkpoint together, so a lost reply cannot count it again.
create function public.apply_vip_mosaic_operational_effect(p_event uuid,p_lease uuid,p_effect text)
returns jsonb language plpgsql security invoker set search_path = ''
set lock_timeout = '3s' set statement_timeout = '15s' as $$
declare
  item public.vip_mosaic_operational_delivery%rowtype;
  output jsonb;
begin
  select * into item from public.vip_mosaic_operational_delivery q
    where q.event_id=p_event and q.lease=p_lease and q.completed_at is null for update;
  if not found or item.lease_until<=clock_timestamp() or not private.vip_mosaic_operational_event_allowed(p_event)
    then raise exception 'vip_mosaic_effect_unauthorized'; end if;
  if item.effect_results ? p_effect then return item.effect_results->p_effect; end if;
  case p_effect
    when 'process_event_continuity_v1' then output := public.process_event_continuity_v1(p_event);
    when 'reconcile_event_people_memory_v2' then output := public.reconcile_event_people_memory_v2(p_event);
    when 'process_event_vehicle_memory_v1' then output := public.process_event_vehicle_memory_v1(p_event);
    when 'reconcile_event_vehicle_memory_v2' then output := public.reconcile_event_vehicle_memory_v2(p_event);
    else raise exception 'vip_mosaic_effect_unsupported';
  end case;
  output := coalesce(output,'null'::jsonb);
  update public.vip_mosaic_operational_delivery set effect_results=effect_results||jsonb_build_object(p_effect,output)
    where event_id=p_event;
  return output;
end;
$$;
revoke all on function public.apply_vip_mosaic_operational_effect(uuid,uuid,text) from public, anon, authenticated;
grant execute on function public.apply_vip_mosaic_operational_effect(uuid,uuid,text) to service_role;

create function public.finish_vip_mosaic_operational_delivery(p_event_id uuid,p_lease uuid,p_success boolean)
returns boolean language plpgsql security invoker set search_path = ''
set lock_timeout = '3s' set statement_timeout = '10s' as $$
begin
  if p_lease is null or p_success is null then return false; end if;
  update public.vip_mosaic_operational_delivery
  set completed_at=case when p_success then clock_timestamp() else null end,
    ready_at=case when p_success then ready_at
      else clock_timestamp()+pg_catalog.make_interval(secs=>60*least(attempts,15)) end,
    lease=null,lease_until=null,
    effect_results=case when p_success then '{}'::jsonb else effect_results end
  where event_id=p_event_id and lease=p_lease and lease_until>clock_timestamp() and completed_at is null;
  return found;
end;
$$;

revoke all on function public.claim_vip_mosaic_operational_delivery(integer) from public, anon, authenticated;
grant execute on function public.claim_vip_mosaic_operational_delivery(integer) to service_role;
revoke all on function public.finish_vip_mosaic_operational_delivery(uuid,uuid,boolean) from public, anon, authenticated;
grant execute on function public.finish_vip_mosaic_operational_delivery(uuid,uuid,boolean) to service_role;

commit;
