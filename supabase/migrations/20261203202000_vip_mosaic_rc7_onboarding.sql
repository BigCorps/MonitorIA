create table public.vip_mosaic_onboarding_maps (
  agent_id uuid primary key references public.agents(id) on delete cascade,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  id uuid not null default gen_random_uuid() unique,
  revision uuid not null default gen_random_uuid(),
  preview_id uuid not null,
  capture_source uuid not null,
  width integer not null check (width between 1 and 960),
  height integer not null check (height between 1 and 540),
  stage text not null check (stage in ('naming','review')),
  tiles jsonb not null check (jsonb_typeof(tiles)='array' and jsonb_array_length(tiles) between 1 and 64),
  updated_at timestamptz not null default now()
);
alter table public.vip_mosaic_onboarding_maps enable row level security;
revoke all on public.vip_mosaic_onboarding_maps from public, anon, authenticated;
grant select, insert, update on public.vip_mosaic_onboarding_maps to service_role;

create function private.vip_mosaic_onboarding_scope(p_org uuid)
returns table (site_id uuid, agent_id uuid, camera_limit integer, commercial_allowed boolean)
language sql stable security invoker set search_path='' as $$
  select s.id, installed.id, least(p.camera_limit, coalesce(t.max_cameras,p.camera_limit)),
    coalesce(v.status='active' or (v.status='trial_running' and t.status='running'
      and t.capture_started_at<=now() and t.capture_ends_at>now()),false)
  from public.vip_mosaic_pilots p
  join public.vip_projects v on v.id=p.project_id and v.organization_id=p.organization_id
  join public.sites s on s.id=p.setup_site_id and s.organization_id=p.organization_id
  left join public.trial_runs t on t.vip_project_id=v.id and t.organization_id=p.organization_id
  left join lateral (
    select a.id from public.agents a
    join public.agent_installation_keys k on k.agent_id=a.id
    where a.site_id=s.id and a.organization_id=p_org and a.agent_token_hash is null and a.status<>'disabled'
      and s.vip_mosaic_reserved_at is not null
      and exists (select 1 from public.vip_mosaic_pairing_codes c where c.site_id=s.id
        and c.organization_id=p_org and c.redeemed_agent_id=a.id)
    order by a.id limit 1
  ) installed on true
  where p.organization_id=p_org and p.enabled and p.starts_at<=now() and p.ends_at>now()
    and v.status in ('installing','calibrating','ready_for_trial','trial_running','active')
$$;
revoke all on function private.vip_mosaic_onboarding_scope(uuid) from public, anon, authenticated;
grant execute on function private.vip_mosaic_onboarding_scope(uuid) to service_role;

create function public.read_vip_mosaic_onboarding(p_org uuid)
returns jsonb language sql stable security invoker set search_path='' as $$
  select jsonb_build_object(
    'codeRequested', exists (select 1 from public.vip_mosaic_pairing_codes c
      where c.organization_id=p_org and c.site_id=s.site_id),
    'installation', s.agent_id, 'cameraLimit', greatest(s.camera_limit,0),
    'connected', status.connected,
    'capture', case
      when status.fresh_capture then 'available'
      when status.connected and x.diagnostic->>'capture'='waiting' then 'waiting'
      else 'unavailable' end,
    'previewAllowed', status.preview_allowed,
    'imageReceived', x.preview_received_at is not null,
    'requestPending', coalesce(status.preview_allowed and x.request_id is not null and
      x.requested_at>now()-interval '2 minutes',false),
    'previewId', case when status.preview_allowed and x.preview_jpeg is not null
      and x.preview_expires_at>now() and x.preview_source=x.capture_source then x.preview_id end,
    'draft', case when m.id is not null then jsonb_build_object('id',m.id,'revision',m.revision,
      'imageId',m.preview_id,'width',m.width,'height',m.height,'stage',m.stage,'tiles',m.tiles) end,
    'cameras', coalesce(groups.cameras,'[]'::jsonb),
    'mapApplied', status.connected and coalesce(groups.applied,false),
    'operationalAllowed', status.connected and s.commercial_allowed
      and coalesce(x.diagnostic->>'operationalAuthorization'='allowed',false),
    'monitoring', status.fresh_capture and s.commercial_allowed and
      coalesce(x.diagnostic->>'operationalAuthorization'='allowed',false) and coalesce(groups.observing,false))
  from private.vip_mosaic_onboarding_scope(p_org) s
  left join public.vip_mosaic_setup_transport x on x.agent_id=s.agent_id and x.organization_id=p_org
  left join public.vip_mosaic_onboarding_maps m on m.agent_id=s.agent_id and m.organization_id=p_org
  cross join lateral (
    select
      coalesce(x.last_contact_at>now()-interval '45 seconds',false) as connected,
      coalesce(x.last_contact_at>now()-interval '25 seconds' and x.diagnostic->>'capture'='available'
        and (x.diagnostic->>'lastImageAtMs')::double precision>extract(epoch from now()-interval '25 seconds')*1000,false) as fresh_capture,
      private.vip_mosaic_setup_preview_allowed(s.agent_id,p_org) as preview_allowed
  ) status
  left join lateral (
    select jsonb_agg(jsonb_build_object('id',c.id,'name',c.name) order by g.id,t.position) as cameras,
      bool_and(coalesce(g.revision::text=x.diagnostic->>'appliedRevision',false)) as applied,
      bool_or(g.revision::text=x.diagnostic->>'appliedRevision' and d.report->>'observing'='true' and d.report->>'reconfirm'='false' and d.report->>'revoked'='false') as observing
    from public.vip_mosaic_groups g
    join public.vip_mosaic_tiles t on t.group_id=g.id and t.organization_id=p_org
    join public.cameras c on c.id=t.camera_id and c.organization_id=p_org and c.site_id=s.site_id and c.status<>'disabled'
    left join public.vip_mosaic_group_diagnostics d on d.group_id=g.id and d.organization_id=p_org
      and d.revision=g.revision and d.received_at>now()-interval '75 seconds'
    where g.organization_id=p_org and g.agent_id=s.agent_id and g.active
  ) groups on true
$$;
revoke all on function public.read_vip_mosaic_onboarding(uuid) from public, anon, authenticated;
grant execute on function public.read_vip_mosaic_onboarding(uuid) to service_role;

create function public.save_vip_mosaic_onboarding(p_org uuid,p_change jsonb,p_dimensions jsonb)
returns boolean language plpgsql security invoker set search_path=''
set lock_timeout='3s' set statement_timeout='10s' as $$
declare
  scope record;
  current_map public.vip_mosaic_onboarding_maps%rowtype;
  image public.vip_mosaic_setup_transport%rowtype;
  next_tiles jsonb := p_change->'tiles';
  written uuid;
  requested_revision uuid := (p_change->>'previousRevision')::uuid;
begin
  select * into scope from private.vip_mosaic_onboarding_scope(p_org);
  if scope.agent_id is null or jsonb_typeof(next_tiles) is distinct from 'array' then return false; end if;
  if jsonb_array_length(next_tiles) not between 1 and scope.camera_limit then return false; end if;
  perform 1 from public.agents where id=scope.agent_id and organization_id=p_org
    and status<>'disabled' and site_id=scope.site_id and agent_token_hash is null for update;
  if not found then return false; end if;
  if exists (select 1 from public.vip_mosaic_groups g where g.agent_id=scope.agent_id and g.organization_id=p_org and g.active)
    then return false; end if;
  select * into current_map from public.vip_mosaic_onboarding_maps where agent_id=scope.agent_id and organization_id=p_org;
  if current_map.revision is distinct from requested_revision then return false; end if;
  if (select count(distinct item->>'id') from jsonb_array_elements(next_tiles) item)<>jsonb_array_length(next_tiles)
    then return false; end if;

  if p_change->>'action'='selection' then
    if not private.vip_mosaic_setup_preview_allowed(scope.agent_id,p_org) then return false; end if;
    select * into image from public.vip_mosaic_setup_transport
    where agent_id=scope.agent_id and organization_id=p_org and preview_id=(p_change->>'imageId')::uuid
      and preview_source=capture_source and preview_jpeg is not null and preview_expires_at>now()
      and last_contact_at>now()-interval '25 seconds' and diagnostic->>'capture'='available'
      and (diagnostic->>'lastImageAtMs')::double precision>extract(epoch from now()-interval '25 seconds')*1000
      for share;
    if not found then return false; end if;
    -- Keep the customer's names and titles only for an unchanged selected area of the same origin.
    select jsonb_agg(jsonb_build_object('id',x.tile->>'id','rect',x.tile->'rect',
      'name',coalesce(y.tile->>'name',''),'context',coalesce(y.tile->>'context','')) order by x.position)
    into next_tiles from jsonb_array_elements(next_tiles) with ordinality x(tile,position)
    left join lateral (
      select old_tile as tile from jsonb_array_elements(current_map.tiles) old_tile
      where old_tile->>'id'=x.tile->>'id' and old_tile->'rect'=x.tile->'rect'
        and current_map.capture_source=image.capture_source
    ) y on true;
    insert into public.vip_mosaic_onboarding_maps (agent_id,organization_id,preview_id,capture_source,width,height,stage,tiles)
    values(scope.agent_id,p_org,image.preview_id,image.capture_source,
      (p_dimensions->>'width')::integer,(p_dimensions->>'height')::integer,'naming',next_tiles)
    on conflict (agent_id) do update set preview_id=excluded.preview_id,capture_source=excluded.capture_source,
      width=excluded.width,height=excluded.height,stage='naming',tiles=excluded.tiles,
      revision=gen_random_uuid(),updated_at=clock_timestamp()
    where vip_mosaic_onboarding_maps.organization_id=p_org and vip_mosaic_onboarding_maps.revision=requested_revision
    returning id into written;
    return written is not null;
  elsif p_change->>'action'='names' then
    if current_map.revision is null or jsonb_array_length(next_tiles)<>jsonb_array_length(current_map.tiles) then return false; end if;
    select jsonb_agg(old.tile || jsonb_build_object('name',new.tile->>'name','context',new.tile->>'context') order by old.position)
    into next_tiles from jsonb_array_elements(current_map.tiles) with ordinality old(tile,position)
    join jsonb_array_elements(next_tiles) new(tile) on old.tile->>'id'=new.tile->>'id'
    where length(new.tile->>'name') between 1 and 100 and length(new.tile->>'context') between 0 and 240;
    if coalesce(jsonb_array_length(next_tiles),0)<>jsonb_array_length(current_map.tiles) then return false; end if;
    update public.vip_mosaic_onboarding_maps
    set stage='review',tiles=next_tiles,revision=gen_random_uuid(),updated_at=clock_timestamp()
    where agent_id=scope.agent_id and organization_id=p_org and revision=requested_revision;
    return found;
  end if;
  return false;
end
$$;
revoke all on function public.save_vip_mosaic_onboarding(uuid,jsonb,jsonb) from public, anon, authenticated;
grant execute on function public.save_vip_mosaic_onboarding(uuid,jsonb,jsonb) to service_role;
