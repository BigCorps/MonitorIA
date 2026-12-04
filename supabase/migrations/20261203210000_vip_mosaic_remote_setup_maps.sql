create table public.vip_mosaic_setup_map_revisions (
  revision uuid primary key,
  agent_id uuid not null references public.agents(id) on delete cascade,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  group_id uuid not null,
  serial bigint generated always as identity,
  source uuid not null,
  payload jsonb not null check (jsonb_typeof(payload)='object' and octet_length(payload::text)<=98304),
  result text check (result in ('applied','rejected')),
  reason text check (reason in ('reference_missing','source_changed','invalid_geometry','identity_uncertain','storage_unavailable')),
  published_at timestamptz not null default clock_timestamp(),
  confirmed_at timestamptz
);
alter table public.vip_mosaic_setup_map_revisions enable row level security;
revoke all on public.vip_mosaic_setup_map_revisions from public, anon, authenticated;
grant select, insert, update on public.vip_mosaic_setup_map_revisions to service_role;
grant usage on sequence public.vip_mosaic_setup_map_revisions_serial_seq to service_role;
create index vip_mosaic_setup_map_agent_latest on public.vip_mosaic_setup_map_revisions(agent_id,serial desc);
create index vip_mosaic_setup_map_latest_applied on public.vip_mosaic_setup_map_revisions(agent_id,serial desc) where result='applied';

create function public.publish_vip_mosaic_setup_map(p_org uuid,p_revision uuid)
returns boolean language plpgsql security invoker set search_path=''
set lock_timeout='3s' set statement_timeout='10s' as $$
declare
  scope record;
  draft public.vip_mosaic_onboarding_maps%rowtype;
  created uuid;
begin
  select * into scope from private.vip_mosaic_onboarding_scope(p_org);
  if scope.agent_id is null or not private.vip_mosaic_setup_preview_allowed(scope.agent_id,p_org) then return false; end if;
  perform 1 from public.agents a where a.id=scope.agent_id and a.organization_id=p_org and a.site_id=scope.site_id
    and a.status<>'disabled' and a.agent_token_hash is null for update;
  if not found then return false; end if;
  select * into draft from public.vip_mosaic_onboarding_maps where agent_id=scope.agent_id and organization_id=p_org
    and revision=p_revision and stage='review' and jsonb_array_length(tiles) between 1 and scope.camera_limit;
  if not found then return false; end if;
  if exists (select 1 from public.vip_mosaic_setup_map_revisions r where r.revision=draft.revision
      and r.agent_id=scope.agent_id and r.organization_id=p_org) then return true; end if;
  if not exists (select 1 from public.vip_mosaic_setup_transport x where x.agent_id=scope.agent_id and x.organization_id=p_org
    and x.capture_source=draft.capture_source and x.last_contact_at>now()-interval '25 seconds'
    and x.diagnostic->>'capture'='available') then return false; end if;
  insert into public.vip_mosaic_setup_map_revisions(revision,agent_id,organization_id,group_id,source,payload)
    values(draft.revision,scope.agent_id,p_org,draft.id,draft.capture_source,
      jsonb_build_object('groupId',draft.id,'revision',draft.revision,'source',draft.capture_source,'previewId',draft.preview_id,
        'width',draft.width,'height',draft.height,'tiles',draft.tiles))
    on conflict (revision) do nothing returning revision into created;
  return created is not null;
end
$$;
revoke all on function public.publish_vip_mosaic_setup_map(uuid,uuid) from public, anon, authenticated;
grant execute on function public.publish_vip_mosaic_setup_map(uuid,uuid) to service_role;

create function public.read_vip_mosaic_setup_map_status(p_org uuid)
returns jsonb language sql stable security invoker set search_path='' as $$
  select jsonb_build_object('revision',r.revision,
    'previewNeedsConfirmation',m.id is not null and x.capture_source is distinct from m.capture_source,
    'state',case when r.revision is null then null when x.capture_source is distinct from r.source then 'source_changed'
      when r.result='applied' and (x.diagnostic->>'configurationRevision') is distinct from r.revision::text
        then case when r.confirmed_at>x.last_contact_at then 'pending' else 'source_changed' end
      else coalesce(r.result,'pending') end,
    'reason',r.reason,'previousAppliedRevision',case when old.source=x.capture_source and old.revision::text=x.diagnostic->>'configurationRevision' then old.revision end,'confirmedAt',r.confirmed_at)
  from private.vip_mosaic_onboarding_scope(p_org) s
  left join lateral (select * from public.vip_mosaic_setup_map_revisions where agent_id=s.agent_id and organization_id=p_org
    order by serial desc limit 1) r on true
  left join lateral (select a.revision,a.source from public.vip_mosaic_setup_map_revisions a where a.agent_id=s.agent_id
    and a.organization_id=p_org and a.result='applied' and a.serial<r.serial order by a.serial desc limit 1) old on true
  left join public.vip_mosaic_setup_transport x on x.agent_id=s.agent_id and x.organization_id=p_org
  left join public.vip_mosaic_onboarding_maps m on m.agent_id=s.agent_id and m.organization_id=p_org
$$;
revoke all on function public.read_vip_mosaic_setup_map_status(uuid) from public, anon, authenticated;
grant execute on function public.read_vip_mosaic_setup_map_status(uuid) to service_role;

create function public.exchange_vip_mosaic_setup_map(p_agent uuid,p_key text,p_nonce text,p_timestamp bigint,p_command jsonb)
returns jsonb language plpgsql security invoker set search_path=''
set lock_timeout='3s' set statement_timeout='10s' as $$
declare
  org uuid;
  current_map public.vip_mosaic_setup_map_revisions%rowtype;
  src uuid := (p_command->>'source')::uuid;
  scope record;
begin
  if p_timestamp is null or abs(extract(epoch from clock_timestamp())*1000-p_timestamp)>90000 then return null; end if;
  select a.organization_id into org from public.agents a
    join public.agent_installation_keys k on k.agent_id=a.id and k.key_id=p_key
    where a.id=p_agent and a.agent_token_hash is null and a.status<>'disabled' for update of a;
  if not found or not private.vip_mosaic_setup_preview_allowed(p_agent,org) then return null; end if;
  select * into scope from private.vip_mosaic_onboarding_scope(org);
  if scope.agent_id is distinct from p_agent then return null; end if;
  if not exists (select 1 from public.vip_mosaic_setup_transport x where x.agent_id=p_agent and x.organization_id=org
    and x.capture_source=src and x.last_contact_at>now()-interval '25 seconds' and x.diagnostic->>'capture'='available') then return null; end if;
  insert into public.vip_mosaic_setup_nonces(agent_id,nonce) values(p_agent,p_nonce) on conflict do nothing;
  if not found then return null; end if;
  select * into current_map from public.vip_mosaic_setup_map_revisions where agent_id=p_agent and organization_id=org
    order by serial desc limit 1;
  if p_command->>'action'='read' then
    return jsonb_build_object('map',case when current_map.source=src and current_map.result is null and
      jsonb_array_length(current_map.payload->'tiles') between 1 and scope.camera_limit then current_map.payload end);
  end if;
  if current_map.revision is distinct from (p_command->>'revision')::uuid or current_map.source is distinct from src or
    jsonb_array_length(current_map.payload->'tiles')>scope.camera_limit then return jsonb_build_object('confirmed',false); end if;
  if current_map.result is not null then
    return jsonb_build_object('confirmed',current_map.result=p_command->>'result' and
      current_map.reason is not distinct from p_command->>'reason');
  end if;
  update public.vip_mosaic_setup_map_revisions set result=p_command->>'result',reason=p_command->>'reason',
    confirmed_at=clock_timestamp() where revision=current_map.revision;
  return jsonb_build_object('confirmed',true);
end
$$;
revoke all on function public.exchange_vip_mosaic_setup_map(uuid,text,text,bigint,jsonb) from public, anon, authenticated;
grant execute on function public.exchange_vip_mosaic_setup_map(uuid,text,text,bigint,jsonb) to service_role;

create function private.vip_mosaic_same_setup_region(a jsonb,b jsonb)
returns boolean language sql immutable strict security invoker set search_path='' as $$
  select greatest(0,least((a->>'right')::float8,(b->>'right')::float8)-greatest((a->>'left')::float8,(b->>'left')::float8)) *
    greatest(0,least((a->>'bottom')::float8,(b->>'bottom')::float8)-greatest((a->>'top')::float8,(b->>'top')::float8)) >=
    .5 * least(((a->>'right')::float8-(a->>'left')::float8)*((a->>'bottom')::float8-(a->>'top')::float8),
               ((b->>'right')::float8-(b->>'left')::float8)*((b->>'bottom')::float8-(b->>'top')::float8))
$$;
revoke all on function private.vip_mosaic_same_setup_region(jsonb,jsonb) from public, anon, authenticated;
grant execute on function private.vip_mosaic_same_setup_region(jsonb,jsonb) to service_role;

create or replace function public.save_vip_mosaic_onboarding(p_org uuid,p_change jsonb,p_dimensions jsonb)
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
    if not found or (current_map.id is not null and current_map.capture_source is distinct from image.capture_source
       and p_change->'confirmedSource' is distinct from 'true'::jsonb) then return false; end if;
    -- Keep the customer's names and titles only for a geometrically continuous area of the same origin.
    select jsonb_agg(jsonb_build_object('id',x.tile->>'id','rect',x.tile->'rect',
      'name',coalesce(y.tile->>'name',''),'context',coalesce(y.tile->>'context','')) order by x.position)
    into next_tiles from jsonb_array_elements(next_tiles) with ordinality x(tile,position)
    left join lateral (
      select old_tile as tile from jsonb_array_elements(current_map.tiles) old_tile
      where old_tile->>'id'=x.tile->>'id' and private.vip_mosaic_same_setup_region(old_tile->'rect',x.tile->'rect')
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
