alter table public.protect_installations add constraint protect_installations_site_identity
  unique (organization_id, site_id, id);

create table public.protect_installation_health (
  installation_id uuid primary key,
  organization_id uuid not null,
  site_id uuid not null,
  last_sequence bigint not null check (last_sequence > 0),
  last_sync_at timestamptz not null,
  network text not null check (network in ('confirmed','interrupted','unknown')),
  foreign key (organization_id, site_id, installation_id)
    references public.protect_installations (organization_id, site_id, id) on delete cascade
);
create index protect_health_site_idx on public.protect_installation_health (organization_id, site_id);

create table public.protect_devices (
  organization_id uuid not null,
  site_id uuid not null,
  installation_id uuid not null,
  device_id uuid not null,
  name text not null check (length(name) between 1 and 80),
  operator text not null check (length(operator) <= 80),
  state text not null check (state in ('unknown','connected','checking','absent','paused')),
  last_detection bigint,
  paused_until bigint not null default 0 check (paused_until >= 0),
  removed_at timestamptz,
  revision integer not null default 0,
  applied_revision integer not null default 0,
  desired_name text,
  desired_pause bigint,
  primary key (organization_id, site_id, device_id),
  foreign key (organization_id, site_id, installation_id)
    references public.protect_installations (organization_id, site_id, id) on delete cascade
);
create index protect_devices_installation_idx on public.protect_devices (organization_id, site_id, installation_id);
create table public.protect_device_edits (
  organization_id uuid not null,
  site_id uuid not null,
  device_id uuid not null,
  revision integer not null,
  actor_id uuid references auth.users(id) on delete set null,
  new_name text,
  pause_minutes integer,
  created_at timestamptz not null default now(),
  primary key (organization_id, site_id, device_id, revision),
  foreign key (organization_id, site_id, device_id)
    references public.protect_devices (organization_id, site_id, device_id) on delete cascade
);
create index protect_device_edits_actor_idx on public.protect_device_edits (actor_id);
alter table public.protect_device_edits enable row level security;
revoke all on public.protect_device_edits from public, anon, authenticated;
grant select, insert on public.protect_device_edits to service_role;

alter table public.protect_installation_health enable row level security;
alter table public.protect_devices enable row level security;
revoke all on public.protect_installation_health, public.protect_devices from public, anon, authenticated;
grant select on public.protect_installation_health, public.protect_devices to authenticated;
grant select, insert, update on public.protect_installation_health, public.protect_devices to service_role;
create policy protect_health_member_read on public.protect_installation_health
  for select to authenticated using (private.is_org_member(organization_id) and (select public.current_session_meets_mfa_policy()));
create policy protect_devices_member_read on public.protect_devices
  for select to authenticated using (private.is_org_member(organization_id) and (select public.current_session_meets_mfa_policy()));

create function public.protect_sync_inventory(
  p_hash text, p_site uuid, p_sequence bigint, p_captured_at bigint, p_network text, p_complete boolean, p_devices jsonb, p_removed jsonb
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  v_installation public.protect_installations%rowtype;
  v_config record;
  v_current bigint := floor(extract(epoch from clock_timestamp()));
  v_fresh boolean := p_captured_at between v_current - 90 and v_current + 10;
  v_received_at timestamptz := clock_timestamp();
  v_commands jsonb;
  v_sequence bigint;
begin
  select * into v_installation from public.protect_installations
    where token_hash = p_hash and site_id = p_site and revoked_at is null for update;
  if not found then return null; end if;
  select * into strict v_config from public.protect_installation_config(p_hash);

  insert into public.protect_installation_health (installation_id, organization_id, site_id, last_sequence, last_sync_at, network)
    values (v_installation.id, v_installation.organization_id, v_installation.site_id,
      p_sequence, v_received_at, case when v_config.mode = 'monitoring' and v_fresh and p_complete then p_network else 'unknown' end)
    on conflict (installation_id) do update
      set last_sequence = excluded.last_sequence, last_sync_at = excluded.last_sync_at, network = excluded.network
      where public.protect_installation_health.last_sequence < excluded.last_sequence;

  if found and v_fresh and p_complete then
    with incoming as (
      select * from jsonb_to_recordset(p_devices) as
        d(id uuid, name text, operator text, state text, last_detection bigint, paused_until bigint, revision integer)
    )
    insert into public.protect_devices as current (
      organization_id, site_id, installation_id, device_id, name, operator, state, last_detection, paused_until, revision, applied_revision
    )
    select v_installation.organization_id, v_installation.site_id, v_installation.id, id, name, operator,
      case when state = 'paused' and paused_until > v_current then 'paused'
           when v_config.mode = 'monitoring' and v_fresh and p_network = 'confirmed' and state <> 'paused' then state
           else 'unknown' end,
      case when v_config.mode = 'monitoring' and v_fresh and last_detection between 0 and v_current + 10
        then last_detection end, paused_until, revision, revision
    from incoming
    on conflict (organization_id, site_id, device_id) do update set
      installation_id = excluded.installation_id,
      name = case when excluded.applied_revision between current.applied_revision and current.revision then excluded.name else current.name end,
      operator = excluded.operator,
      paused_until = case when excluded.applied_revision between current.applied_revision and current.revision
        then excluded.paused_until else current.paused_until end,
      state = case when excluded.applied_revision < current.applied_revision then 'unknown' else excluded.state end,
      last_detection = greatest(current.last_detection, excluded.last_detection),
      applied_revision = case when excluded.applied_revision between current.applied_revision and current.revision
        then excluded.applied_revision else current.applied_revision end
    where current.removed_at is null and (current.installation_id <> excluded.installation_id
      or current.operator <> excluded.operator
      or current.state <> (case when excluded.applied_revision < current.applied_revision then 'unknown' else excluded.state end)
      or (excluded.applied_revision between current.applied_revision and current.revision and
        (current.name, current.paused_until, current.applied_revision) is distinct from
        (excluded.name, excluded.paused_until, excluded.applied_revision))
      or (excluded.last_detection is not null and
        (current.last_detection is null or excluded.last_detection >= current.last_detection + 120)));

    update public.protect_devices d set removed_at = v_received_at, state = 'unknown'
      where d.organization_id = v_installation.organization_id and d.site_id = v_installation.site_id
        and d.removed_at is null and d.device_id in (
          select id::uuid from jsonb_array_elements_text(p_removed) as removed(id));
    update public.protect_devices d set state = 'unknown', paused_until = 0
      where d.organization_id = v_installation.organization_id and d.site_id = v_installation.site_id
        and d.installation_id = v_installation.id and d.removed_at is null
        and (d.state <> 'unknown' or d.paused_until <> 0) and not exists (
          select 1 from jsonb_to_recordset(p_devices) as incoming(id uuid) where incoming.id = d.device_id);
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('id', d.device_id, 'revision', d.revision,
    'removed', d.removed_at is not null,
    'name', case when incoming.revision < d.applied_revision then coalesce(case when d.revision > d.applied_revision then d.desired_name end, d.name) else d.desired_name end,
    'paused_until', case when incoming.revision < d.applied_revision then coalesce(case when d.revision > d.applied_revision then d.desired_pause end, d.paused_until) else d.desired_pause end)
    order by d.device_id), '[]'::jsonb) into v_commands
    from public.protect_devices d
    join jsonb_to_recordset(p_devices) as incoming(id uuid, revision integer) on incoming.id = d.device_id
    where d.organization_id = v_installation.organization_id and d.site_id = v_installation.site_id
      and (d.removed_at is not null or d.revision > d.applied_revision or incoming.revision < d.applied_revision);
  select h.last_sequence into strict v_sequence from public.protect_installation_health h where h.installation_id = v_installation.id;
  return to_jsonb(v_config) || jsonb_build_object('commands', v_commands, 'last_sequence', v_sequence);
end;
$$;

create function public.protect_edit_device(
  p_org uuid, p_site uuid, p_device uuid, p_actor uuid, p_name text, p_pause_minutes integer
) returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  v_revision integer;
begin
  if not exists (select 1 from public.organization_members
      where organization_id = p_org and user_id = p_actor and role in ('owner','admin'))
  then return false; end if;
  if (p_name is null) = (p_pause_minutes is null) or
      (p_name is not null and (length(btrim(p_name)) not between 1 and 80)) or
      (p_pause_minutes is not null and p_pause_minutes not in (0,60,1440))
  then return false; end if;

  update public.protect_devices d set revision = revision + 1,
    desired_name = coalesce(p_name, case when revision > applied_revision then desired_name end),
    desired_pause = case when p_pause_minutes = 0 then 0
      when p_pause_minutes is not null then floor(extract(epoch from clock_timestamp()))::bigint + p_pause_minutes * 60
      when revision > applied_revision then desired_pause end
  where d.organization_id = p_org and d.site_id = p_site and d.device_id = p_device and d.removed_at is null
    and exists (select 1 from public.protect_installations i where i.id = d.installation_id and i.revoked_at is null)
  returning revision into v_revision;
  if not found then return false; end if;
  insert into public.protect_device_edits (organization_id, site_id, device_id, revision, actor_id, new_name, pause_minutes)
    values (p_org, p_site, p_device, v_revision, p_actor, p_name, p_pause_minutes);
  return true;
end;
$$;

revoke all on function public.protect_sync_inventory(text,uuid,bigint,bigint,text,boolean,jsonb,jsonb),
  public.protect_edit_device(uuid,uuid,uuid,uuid,text,integer) from public, anon, authenticated;
grant execute on function public.protect_sync_inventory(text,uuid,bigint,bigint,text,boolean,jsonb,jsonb),
  public.protect_edit_device(uuid,uuid,uuid,uuid,text,integer) to service_role;
