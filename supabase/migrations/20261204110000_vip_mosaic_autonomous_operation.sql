begin;
set local lock_timeout = '3s';
set local statement_timeout = '60s';

create table public.vip_mosaic_operation_requests (
  agent_id uuid primary key references public.agents(id) on delete cascade,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  requested_at timestamptz not null default clock_timestamp(),
  observed_issue text,
  issue_since timestamptz,
  visible_state text,
  changed_at timestamptz
);
alter table public.vip_mosaic_operation_requests enable row level security;
revoke all on public.vip_mosaic_operation_requests from public, anon, authenticated;
grant select, insert, update on public.vip_mosaic_operation_requests to service_role;

create function public.request_vip_mosaic_operation(p_org uuid, p_revision uuid)
returns boolean language plpgsql security invoker set search_path='' as $$
declare
  scope record;
begin
  select * into scope from private.vip_mosaic_onboarding_scope(p_org);
  if scope.agent_id is null or not scope.commercial_allowed then return false; end if;
  perform 1 from public.agents where id=scope.agent_id and organization_id=p_org for update;
  if not exists (
    select 1 from public.vip_mosaic_setup_map_revisions r
    join public.vip_mosaic_onboarding_maps m on m.revision=r.revision and m.agent_id=r.agent_id and m.organization_id=r.organization_id
    join public.vip_mosaic_setup_transport x on x.agent_id=r.agent_id and x.organization_id=r.organization_id
    where r.agent_id=scope.agent_id and r.organization_id=p_org and r.revision=p_revision and r.result='applied'
      and x.capture_source=r.source and x.diagnostic->>'capture'='available' and x.last_contact_at>now()-interval '25 seconds'
      and (x.diagnostic->>'lastImageAtMs')::double precision>extract(epoch from now()-interval '15 seconds')*1000
  ) then return false; end if;
  insert into public.vip_mosaic_operation_requests(agent_id,organization_id) values(scope.agent_id,p_org)
    on conflict(agent_id) do nothing;
  return true;
end;
$$;
revoke all on function public.request_vip_mosaic_operation(uuid,uuid) from public, anon, authenticated;
grant execute on function public.request_vip_mosaic_operation(uuid,uuid) to service_role;

-- The installation key authenticates a native consent/identity check.
-- The backend resolves all commercial camera IDs within the dedicated site.
create function private.bind_vip_mosaic_operation(
  p_agent uuid,p_key text,p_nonce text,p_timestamp bigint,p_org uuid,p_revision uuid
) returns boolean language plpgsql security invoker set search_path='' as $$
declare
  candidate public.vip_mosaic_setup_map_revisions%rowtype;
  pilot public.vip_mosaic_pilots%rowtype;
  limits record;
  ids uuid[];
  previous uuid;
begin
  if not exists (select 1 from public.vip_mosaic_operation_requests where agent_id=p_agent and organization_id=p_org)
    then return false; end if;
  select * into pilot from public.vip_mosaic_pilots where organization_id=p_org for update;
  select * into limits from private.vip_mosaic_runtime_limits(p_org,p_agent);
  if not found or not limits.operational_allowed or not private.vip_mosaic_capacity_ok(p_org,p_agent)
    then return false; end if;
  select * into candidate from public.vip_mosaic_setup_map_revisions
    where organization_id=p_org and agent_id=p_agent and result='applied' order by serial desc limit 1;
  if not found or p_revision<>candidate.revision then return false; end if;
  select revision into previous from public.vip_mosaic_groups
    where id=candidate.group_id and agent_id=p_agent and organization_id=p_org and active for update;
  if previous=candidate.revision then return true; end if;
  if exists(select 1 from public.vip_mosaic_groups where id=candidate.group_id and (agent_id<>p_agent or organization_id<>p_org))
    then return false; end if;
  select array_agg((item->>'id')::uuid order by position) into ids
    from jsonb_array_elements(candidate.payload->'tiles') with ordinality t(item,position);
  if cardinality(ids) not between 1 and limits.group_camera_limit or
     (select count(distinct x) from unnest(ids) t(x))<>cardinality(ids) or
     (select count(*) from public.vip_mosaic_tiles t where t.organization_id=p_org and t.group_id<>candidate.group_id)
       +cardinality(ids)>limits.camera_limit or
     (select count(*) from public.vip_mosaic_groups g where g.organization_id=p_org and g.agent_id=p_agent
       and g.active and g.id<>candidate.group_id)>=limits.group_limit then return false; end if;

  if exists (
    select 1 from unnest(ids) as t(id) join public.cameras c on c.id=t.id
    where c.organization_id<>p_org or c.site_id<>pilot.setup_site_id or c.status='disabled'
      or exists(select 1 from public.agent_cameras ac where ac.camera_id=c.id and ac.enabled and ac.agent_id<>p_agent)
  ) then return false; end if;
  if limits.managed and limits.mode='homologation' then
    insert into public.cameras(id,organization_id,site_id,name,status)
      select (t->>'id')::uuid,p_org,pilot.setup_site_id,left(t->>'name',100),'active'
      from jsonb_array_elements(candidate.payload->'tiles') t on conflict(id) do nothing;
  elsif (select count(*) from unnest(ids) t(id) cross join lateral
      private.vip_mosaic_authorized_camera(p_org,p_agent,pilot.project_id,t.id))<>cardinality(ids) then return false;
  end if;
  if not public.register_vip_mosaic_group(p_agent,p_key,p_nonce,p_timestamp,
      candidate.group_id,candidate.revision,previous,ids) then
    raise exception 'mosaic_operation_registration_changed';
  end if;
  update public.cameras c set name=left(t->>'name',100)
    from jsonb_array_elements(candidate.payload->'tiles') t
    where c.id=(t->>'id')::uuid and c.organization_id=p_org and c.site_id=pilot.setup_site_id
      and c.name is distinct from left(t->>'name',100);
  insert into public.camera_profiles(organization_id,camera_id,version,is_active,environment_description)
    select p_org,(t->>'id')::uuid,1,true,left(coalesce(t->>'context',''),240)
    from jsonb_array_elements(candidate.payload->'tiles') t
    where not exists(select 1 from public.camera_profiles p where p.camera_id=(t->>'id')::uuid and p.organization_id=p_org)
    on conflict do nothing;
  return true;
end;
$$;
revoke all on function private.bind_vip_mosaic_operation(uuid,text,text,bigint,uuid,uuid) from public, anon, authenticated;
grant execute on function private.bind_vip_mosaic_operation(uuid,text,text,bigint,uuid,uuid) to service_role;

alter table public.vip_mosaic_setup_transport add column last_valid_image_at timestamptz;
create function private.remember_vip_mosaic_image_time()
returns trigger language plpgsql security invoker set search_path='' as $$
declare seen timestamptz;
begin
  if new.diagnostic->>'capture'='available' then
    seen := to_timestamp((new.diagnostic->>'lastImageAtMs')::double precision/1000);
    if seen between clock_timestamp()-interval '30 seconds' and clock_timestamp()+interval '5 seconds' then
      new.last_valid_image_at := greatest(new.last_valid_image_at,seen);
    end if;
  end if;
  return new;
end
$$;
revoke all on function private.remember_vip_mosaic_image_time() from public, anon, authenticated;
create trigger vip_mosaic_remember_image_time before insert or update of diagnostic on public.vip_mosaic_setup_transport
for each row execute function private.remember_vip_mosaic_image_time();

create function public.read_vip_mosaic_operation(p_org uuid)
returns jsonb language sql stable security invoker set search_path='' as $$
  select jsonb_build_object('requested',q.agent_id is not null,'authorized',s.commercial_allowed,
    'lastContact',x.last_contact_at,'lastImage',x.last_valid_image_at,
    'lastConfirmation',d.last_confirmation,'healthyCameras',coalesce(d.healthy,0),'totalCameras',coalesce(d.total,0),
    'pending',coalesce((x.diagnostic->>'pendingBatches')::integer,0),'issue',x.diagnostic->>'startupIssue',
    'healthState',q.visible_state,'healthChangedAt',q.changed_at,'captureIssue',x.diagnostic->>'captureIssue','recovering',coalesce((x.diagnostic->>'recovery')::boolean,false))
  from private.vip_mosaic_onboarding_scope(p_org) s
  left join public.vip_mosaic_setup_transport x on x.agent_id=s.agent_id and x.organization_id=p_org
  left join public.vip_mosaic_operation_requests q on q.agent_id=s.agent_id and q.organization_id=p_org
  left join lateral (
    select max(d.received_at) filter(where d.report->>'observing'='true') as last_confirmation,
      sum((select count(*) from jsonb_array_elements(d.report->'cameraSamples') item where item->>'status'='available')) as healthy,
      sum((select count(*) from public.vip_mosaic_tiles t where t.group_id=g.id)) as total
    from public.vip_mosaic_groups g
    left join public.vip_mosaic_group_diagnostics d on d.group_id=g.id and d.organization_id=p_org
      and d.revision=g.revision and d.received_at>now()-interval '75 seconds'
    where g.organization_id=p_org and g.agent_id=s.agent_id and g.active
  ) d on true
$$;
revoke all on function public.read_vip_mosaic_operation(uuid) from public, anon, authenticated;
grant execute on function public.read_vip_mosaic_operation(uuid) to service_role;

create function private.import_vip_mosaic_legacy_layout(p_agent uuid,p_org uuid,p_source uuid,p_command jsonb)
returns boolean language plpgsql security invoker set search_path='' as $$
declare
  transport public.vip_mosaic_setup_transport%rowtype;
  group_row public.vip_mosaic_groups%rowtype;
  requested uuid[]; expected uuid[];
begin
  select * into transport from public.vip_mosaic_setup_transport where agent_id=p_agent and organization_id=p_org
    and capture_source=p_source and preview_source=p_source and preview_jpeg is not null and preview_expires_at>now();
  if not found or exists(select 1 from public.vip_mosaic_onboarding_maps where agent_id=p_agent) then return false; end if;
  select * into group_row from public.vip_mosaic_groups where agent_id=p_agent and organization_id=p_org and active
    and id=(p_command->>'groupId')::uuid and revision=(p_command->>'revision')::uuid;
  if not found then return false; end if;
  select array_agg(camera_id order by position) into expected from public.vip_mosaic_tiles where group_id=group_row.id and organization_id=p_org;
  select array_agg((t.item->>'id')::uuid order by t.position) into requested from jsonb_array_elements(p_command->'tiles') with ordinality t(item,position);
  if requested is null or requested is distinct from expected then return false; end if;
  insert into public.vip_mosaic_onboarding_maps(id,agent_id,organization_id,preview_id,capture_source,width,height,stage,tiles)
    values(group_row.id,p_agent,p_org,transport.preview_id,p_source,(p_command->>'width')::integer,(p_command->>'height')::integer,
      'review',p_command->'tiles') on conflict(agent_id) do nothing;
  return found;
end
$$;
revoke all on function private.import_vip_mosaic_legacy_layout(uuid,uuid,uuid,jsonb) from public, anon, authenticated;
grant execute on function private.import_vip_mosaic_legacy_layout(uuid,uuid,uuid,jsonb) to service_role;

create or replace function public.exchange_vip_mosaic_setup_map(p_agent uuid,p_key text,p_nonce text,p_timestamp bigint,p_command jsonb)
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
  if p_command->>'action'='legacy' then
    return jsonb_build_object('imported',private.import_vip_mosaic_legacy_layout(p_agent,org,src,p_command));
  end if;
  if p_command->>'action'='bind' then
    return jsonb_build_object('bound',private.bind_vip_mosaic_operation(p_agent,p_key,p_nonce,p_timestamp,org,(p_command->>'revision')::uuid));
  end if;
  if p_command->>'action'='read' then
    return jsonb_build_object('map',case when current_map.source=src and current_map.result is null and
      jsonb_array_length(current_map.payload->'tiles') between 1 and scope.camera_limit then current_map.payload end,
      'legacyGroup',(select g.id from public.vip_mosaic_groups g where g.agent_id=p_agent and g.organization_id=org and g.active
        and (select count(*) from public.vip_mosaic_groups n where n.agent_id=p_agent and n.organization_id=org and n.active)=1
        and not exists(select 1 from public.vip_mosaic_onboarding_maps m where m.agent_id=p_agent)),
      'activeMap',(select r.payload from public.vip_mosaic_setup_map_revisions r join public.vip_mosaic_groups g
        on g.id=r.group_id and g.revision=r.revision and g.agent_id=r.agent_id and g.organization_id=r.organization_id and g.active
        where r.agent_id=p_agent and r.organization_id=org and r.result='applied' order by r.serial desc limit 1),
      'operationRequested',exists(select 1 from public.vip_mosaic_operation_requests where agent_id=p_agent and organization_id=org),
      'appliedMap',(select payload from public.vip_mosaic_setup_map_revisions r where r.agent_id=p_agent and r.organization_id=org
        and r.result='applied' and jsonb_array_length(r.payload->'tiles') between 1 and scope.camera_limit order by r.serial desc limit 1));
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

create or replace function private.vip_mosaic_same_setup_region(a jsonb,b jsonb)
returns boolean language sql immutable strict security invoker set search_path='' as $$
  select greatest(0,least((a->>'right')::float8,(b->>'right')::float8)-greatest((a->>'left')::float8,(b->>'left')::float8)) *
    greatest(0,least((a->>'bottom')::float8,(b->>'bottom')::float8)-greatest((a->>'top')::float8,(b->>'top')::float8)) >=
    .65 * greatest(((a->>'right')::float8-(a->>'left')::float8)*((a->>'bottom')::float8-(a->>'top')::float8),
               ((b->>'right')::float8-(b->>'left')::float8)*((b->>'bottom')::float8-(b->>'top')::float8))
$$;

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
  select * into current_map from public.vip_mosaic_onboarding_maps where agent_id=scope.agent_id and organization_id=p_org;
  if exists (select 1 from public.vip_mosaic_groups g where g.agent_id=scope.agent_id and g.organization_id=p_org and g.active)
    and (current_map.id is null or not exists(select 1 from public.vip_mosaic_groups g where g.id=current_map.id
      and g.agent_id=scope.agent_id and g.organization_id=p_org and g.active)) then return false; end if;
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
    if current_map.id is not null and exists (
      select 1 from jsonb_array_elements(next_tiles) t join jsonb_array_elements(current_map.tiles) old_tile
        on t->>'id'=old_tile->>'id' where not private.vip_mosaic_same_setup_region(t->'rect',old_tile->'rect')
    ) then return false; end if;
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

alter table public.vip_mosaic_managed_policies add column health_grace_seconds integer not null default 60
  check (health_grace_seconds between 30 and 1800);

create or replace function public.save_vip_mosaic_managed_policy(p_org uuid,p_expected uuid,p_settings jsonb)
returns uuid language plpgsql security invoker set search_path=''
set lock_timeout='3s' set statement_timeout='10s' as $$
declare
  pilot public.vip_mosaic_pilots%rowtype;
  old public.vip_mosaic_managed_policies%rowtype;
  agent uuid := (p_settings->>'agentId')::uuid;
  start_at timestamptz := (p_settings->>'windowStart')::timestamptz;
  end_at timestamptz := (p_settings->>'windowEnd')::timestamptz;
  wanted text := p_settings->>'state';
  kind text := p_settings->>'mode';
  change uuid;
  can_convert boolean;
begin
  select * into pilot from public.vip_mosaic_pilots where organization_id=p_org for update;
  if not found or pilot.setup_site_id is null then return null; end if;
  if not exists (select 1 from public.vip_projects v where v.id=pilot.project_id and v.organization_id=p_org
      and v.status not in ('cancelled','trial_completed','proposal','payment_pending')) then return null; end if;
  if agent is not null and not exists (
    select 1 from public.agents a join public.agent_installation_keys k on k.agent_id=a.id
    join public.sites s on s.id=a.site_id and s.organization_id=p_org and s.vip_mosaic_reserved_at is not null
    where a.id=agent and a.organization_id=p_org and a.site_id=pilot.setup_site_id and a.status<>'disabled' and a.agent_token_hash is null
    and exists (select 1 from public.vip_mosaic_pairing_codes c where c.redeemed_agent_id=a.id and c.organization_id=p_org and c.site_id=a.site_id)
  ) then return null; end if;
  select * into old from public.vip_mosaic_managed_policies where organization_id=p_org;
  can_convert := old.mode='homologation' and kind='contract' and exists (
    select 1 from public.vip_projects v where v.id=pilot.project_id and v.organization_id=p_org and v.status='active');
  if old.revision is distinct from p_expected or old.state='ended' and wanted<>'ended' and not can_convert then return null; end if;
  if old.activated_at is not null and kind is distinct from old.mode and not can_convert then return null; end if;
  insert into public.vip_mosaic_managed_policies(organization_id,project_id,agent_id,mode,state,camera_limit,group_camera_limit,
    group_limit,duration_minutes,budget_usd,window_start,window_end,activated_at,accounting_from,health_grace_seconds)
  values (p_org,pilot.project_id,agent,kind,wanted,(p_settings->>'cameraLimit')::smallint,(p_settings->>'groupCameraLimit')::smallint,
    (p_settings->>'groupLimit')::smallint,(p_settings->>'durationMinutes')::integer,(p_settings->>'budgetUsd')::numeric,start_at,end_at,
    coalesce(case when not can_convert then old.activated_at end,case when wanted='active' then greatest(clock_timestamp(),start_at) end),coalesce(old.accounting_from,pilot.starts_at),coalesce((p_settings->>'healthGraceSeconds')::integer,old.health_grace_seconds,60))
  on conflict (organization_id) do update set agent_id=excluded.agent_id,mode=excluded.mode,state=excluded.state,camera_limit=excluded.camera_limit,
    group_camera_limit=excluded.group_camera_limit,group_limit=excluded.group_limit,duration_minutes=excluded.duration_minutes,
    budget_usd=excluded.budget_usd,window_start=excluded.window_start,window_end=excluded.window_end,activated_at=excluded.activated_at,
    health_grace_seconds=excluded.health_grace_seconds,revision=gen_random_uuid(),updated_at=clock_timestamp()
  where vip_mosaic_managed_policies.revision=p_expected and vip_mosaic_managed_policies.project_id=pilot.project_id
  returning revision into change;
  return change;
end
$$;

create table public.vip_mosaic_health_cycle (
  singleton boolean primary key default true check (singleton),
  evaluated_at timestamptz not null
);
alter table public.vip_mosaic_health_cycle enable row level security;
revoke all on public.vip_mosaic_health_cycle from public, anon, authenticated;
grant select, insert, update on public.vip_mosaic_health_cycle to service_role;

create function private.vip_mosaic_health_cycle_fresh()
returns boolean language sql stable security invoker set search_path='' as $$
  select exists(select from public.vip_mosaic_health_cycle where singleton and evaluated_at>now()-interval '3 minutes')
$$;
revoke all on function private.vip_mosaic_health_cycle_fresh() from public, anon, authenticated;
grant execute on function private.vip_mosaic_health_cycle_fresh() to service_role;

create function public.evaluate_vip_mosaic_health()
returns integer language plpgsql security invoker set search_path=''
set statement_timeout='15s' as $$
declare
  item record;
  issue text;
  checked timestamptz := clock_timestamp();
  touched integer := 0;
  grace interval;
  source_camera uuid;
begin
  update public.operational_alerts set status='resolved',resolved_at=checked,resolution_reason='notice_expired'
    where dedupe_key like 'vip_mosaic:recovery:%' and status in ('open','acknowledged') and last_observed_at<checked-interval '15 minutes';
  for item in
    select q.*,a.site_id,x.last_contact_at,x.diagnostic,h.health_grace_seconds,l.operational_allowed,
      g.id as group_id,d.report,d.received_at
    from public.vip_mosaic_operation_requests q
    join public.agents a on a.id=q.agent_id and a.organization_id=q.organization_id
    left join public.vip_mosaic_setup_transport x on x.agent_id=q.agent_id and x.organization_id=q.organization_id
    left join public.vip_mosaic_managed_policies h on h.organization_id=q.organization_id
    left join lateral private.vip_mosaic_runtime_limits(q.organization_id,q.agent_id) l on true
    left join public.vip_mosaic_onboarding_maps m on m.agent_id=q.agent_id and m.organization_id=q.organization_id
    left join public.vip_mosaic_groups g on g.id=m.id and g.agent_id=q.agent_id and g.organization_id=q.organization_id and g.active
    left join public.vip_mosaic_group_diagnostics d on d.group_id=g.id and d.organization_id=q.organization_id and d.revision=g.revision
    where coalesce(l.operational_allowed,false) or q.visible_state is not null
    order by q.agent_id for update of q skip locked
  loop
    grace := make_interval(secs=>coalesce(item.health_grace_seconds,60));
    source_camera := null;
    if not coalesce(item.operational_allowed,false)
        or not private.vip_mosaic_capacity_ok(item.organization_id,item.agent_id) then issue := 'authorization_inactive';
    elsif coalesce(item.last_contact_at,item.requested_at)<checked-interval '35 seconds' then issue := 'heartbeat_missing';
    elsif item.diagnostic->>'capture'<>'available' or
        coalesce(to_timestamp((item.diagnostic->>'lastImageAtMs')::double precision/1000),item.requested_at)<checked-interval '25 seconds'
      then issue := 'capture_unavailable';
    elsif item.group_id is null or coalesce(item.received_at,item.requested_at)<checked-interval '75 seconds'
      then issue := 'processing_unavailable';
    elsif item.report->>'observing' is distinct from 'true' and item.report->>'reconfirm'='true'
      then issue := 'identity_uncertain';
    elsif item.report->>'processingFailed'='true' then issue := 'processing_unavailable';
    elsif exists(select 1 from jsonb_array_elements(item.report->'cameraSamples') z where z->>'status' in ('black','stale','layout_changed','unverified'))
      then
        issue := 'partial_capture';
        select case when count(*)=1 then min(z->>'cameraId')::uuid end into source_camera
        from jsonb_array_elements(item.report->'cameraSamples') z where z->>'status' in ('black','stale','layout_changed','unverified');
    elsif item.report->>'observing'='true' then issue := 'healthy';
    else issue := 'processing_unavailable';
    end if;
    if item.observed_issue is distinct from issue then
      update public.vip_mosaic_operation_requests set observed_issue=issue,issue_since=checked where agent_id=item.agent_id;
      if issue<>'authorization_inactive' then continue; end if;
    elsif item.visible_state is not distinct from issue or
      (issue<>'authorization_inactive' and checked-item.issue_since < case when issue='healthy' then interval '30 seconds' else grace end)
      then continue;
    end if;

    update public.operational_alerts set status='resolved',resolved_at=checked,
      resolution_reason=case issue when 'healthy' then 'mosaic_recovered' when 'authorization_inactive' then 'authorization_inactive' else 'condition_changed' end
    where organization_id=item.organization_id and dedupe_key in ('vip_mosaic:'||item.agent_id,'vip_mosaic:recovery:'||item.agent_id) and status in ('open','acknowledged');
    if issue='healthy' and item.visible_state not in ('healthy','authorization_inactive') then
      insert into public.operational_alerts(organization_id,site_id,agent_id,alert_code,severity,dedupe_key,title,summary,
        condition,first_observed_at,last_observed_at,last_evaluated_at)
      values(item.organization_id,item.site_id,item.agent_id,'vip_mosaic_recovered','info','vip_mosaic:recovery:'||item.agent_id,
        'Monitoramento do Mosaico retomado','A MonitorIA voltou a receber e processar imagens das câmeras.',
        jsonb_build_object('source','vip_mosaic','issue','healthy','groupId',item.group_id),checked,checked,checked);
    elsif issue not in ('healthy','authorization_inactive') then
      insert into public.operational_alerts(organization_id,site_id,camera_id,agent_id,alert_code,severity,
        dedupe_key,title,summary,condition,first_observed_at,last_observed_at,last_evaluated_at)
      values(item.organization_id,item.site_id,source_camera,item.agent_id,
        case issue when 'heartbeat_missing' then 'agent_offline' when 'processing_unavailable' then 'clip_failing' else 'camera_offline' end,
        'warning','vip_mosaic:'||item.agent_id,
        case issue when 'heartbeat_missing' then 'Aplicativo Mosaico sem comunicação' when 'partial_capture' then 'Parte do Mosaico indisponível'
          when 'processing_unavailable' then 'O Mosaico deixou de processar imagens'
          when 'identity_uncertain' then 'A origem das câmeras precisa de conferência' else 'Imagem das câmeras indisponível' end,
        case issue when 'heartbeat_missing' then 'Confira se o computador está ligado, conectado e com a MonitorIA aberta.'
          when 'partial_capture' then 'Confira as câmeras indicadas no painel.'
          when 'processing_unavailable' then 'Confira o aplicativo no computador que recebe as câmeras.'
          else 'Abra a janela das câmeras e confira se ela continua autorizada.' end,
        jsonb_build_object('source','vip_mosaic','issue',issue,'groupId',item.group_id),item.issue_since,checked,checked);
    end if;
    update public.vip_mosaic_operation_requests set visible_state=issue,changed_at=checked where agent_id=item.agent_id;
    touched:=touched+1;
  end loop;
  insert into public.vip_mosaic_health_cycle(singleton,evaluated_at) values(true,checked)
    on conflict(singleton) do update set evaluated_at=greatest(vip_mosaic_health_cycle.evaluated_at,excluded.evaluated_at);
  return touched;
end
$$;
revoke all on function public.evaluate_vip_mosaic_health() from public, anon, authenticated;
grant execute on function public.evaluate_vip_mosaic_health() to service_role;

CREATE OR REPLACE FUNCTION public.refresh_operational_alerts_v1(p_recommended_agent_version text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private', 'pg_temp'
AS $function$
declare
  v_now timestamptz := clock_timestamp();
  v_open_before integer;
  v_open_after integer;
  v_resolved integer;
  v_mosaic_health_active boolean := private.vip_mosaic_health_cycle_fresh();
begin
  if coalesce((select auth.role()), '') <> 'service_role' then
    raise exception 'service role required' using errcode = '42501';
  end if;

  select count(*) into v_open_before
  from public.operational_alerts where status in ('open', 'acknowledged');

  perform private.upsert_operational_alert_v1(
    a.organization_id, a.site_id, null, a.id, 'agent_offline', 'critical',
    'agent_offline:' || a.id, 'Agent sem comunicação',
    format('O Agent %s não envia sinal há mais de 10 minutos.', a.name),
    jsonb_build_object('lastHeartbeatAt', a.last_heartbeat_at, 'thresholdMinutes', 10),
    jsonb_build_object('agentId', a.id, 'agentName', a.name), v_now
  )
  from public.agents a
  where a.status::text <> 'disabled'
    and (not v_mosaic_health_active or not exists(
      select 1 from public.vip_mosaic_operation_requests q where q.agent_id=a.id and q.organization_id=a.organization_id))
    and coalesce(a.last_heartbeat_at, a.created_at) < v_now - interval '10 minutes';

  perform private.upsert_operational_alert_v1(
    c.organization_id, c.site_id, c.id, null, 'camera_offline', 'critical',
    'camera_offline:' || c.id, 'Câmera sem comunicação',
    format('A câmera %s não envia sinal há mais de 15 minutos.', c.name),
    jsonb_build_object('lastSeenAt', c.last_seen_at, 'thresholdMinutes', 15),
    jsonb_build_object('cameraId', c.id, 'cameraName', c.name), v_now
  )
  from public.cameras c
  where c.source_kind = 'live_camera' and c.status::text <> 'disabled'
    and (not v_mosaic_health_active or not exists(select 1 from public.vip_mosaic_tiles t join public.vip_mosaic_groups g on g.id=t.group_id and g.organization_id=t.organization_id
      join public.vip_mosaic_operation_requests q on q.agent_id=g.agent_id and q.organization_id=g.organization_id
      where t.camera_id=c.id and t.organization_id=c.organization_id and g.active))
    and coalesce(c.last_seen_at, c.created_at) < v_now - interval '15 minutes';

  perform private.upsert_operational_alert_v1(
    x.organization_id, a.site_id, null, x.agent_id, 'queue_accumulated',
    case when x.queued_events >= 500 then 'critical' else 'warning' end,
    'queue_accumulated:' || x.agent_id, 'Fila local acumulada',
    format('O Agent %s tem %s acontecimentos aguardando envio.', a.name, x.queued_events),
    jsonb_build_object('queuedEvents', x.queued_events, 'warningThreshold', 100, 'criticalThreshold', 500),
    jsonb_build_object('agentId', x.agent_id, 'recordedAt', x.recorded_at), v_now
  )
  from (
    select distinct on (h.agent_id)
      h.organization_id, h.agent_id, h.queued_events, h.recorded_at
    from public.agent_health h
    order by h.agent_id, h.recorded_at desc
  ) x
  join public.agents a on a.id = x.agent_id
  where x.queued_events >= 100;

  perform private.upsert_operational_alert_v1(
    x.organization_id, c.site_id, x.camera_id, null, 'analysis_failing',
    case when x.failures >= 10 then 'critical' else 'warning' end,
    'analysis_failing:' || x.camera_id, 'Análises com falha',
    format('%s análises da fonte %s falharam nos últimos 30 minutos.', x.failures, c.name),
    jsonb_build_object('failures', x.failures, 'windowMinutes', 30),
    jsonb_build_object('cameraId', x.camera_id, 'lastErrorCode', x.last_error_code), v_now
  )
  from (
    select organization_id, camera_id, count(*)::integer failures,
      max(left(coalesce(last_error, 'unknown'), 100)) last_error_code
    from public.analysis_jobs
    where status::text = 'failed' and created_at >= v_now - interval '30 minutes'
    group by organization_id, camera_id having count(*) >= 3
  ) x join public.cameras c on c.id = x.camera_id;

  perform private.upsert_operational_alert_v1(
    x.organization_id, c.site_id, x.camera_id, null, 'clip_failing',
    case when x.failures >= 10 then 'critical' else 'warning' end,
    'clip_failing:' || x.camera_id, 'Geração de clipes com falha',
    format('%s clipes da câmera %s falharam na última hora.', x.failures, c.name),
    jsonb_build_object('failures', x.failures, 'windowMinutes', 60),
    jsonb_build_object('cameraId', x.camera_id, 'lastErrorCode', x.last_error_code), v_now
  )
  from (
    select organization_id, camera_id, count(*)::integer failures,
      max(left(coalesce(error_code, 'unknown'), 100)) last_error_code
    from public.clip_generation_requests
    where status = 'failed' and updated_at >= v_now - interval '1 hour'
    group by organization_id, camera_id having count(*) >= 3
  ) x join public.cameras c on c.id = x.camera_id;

  perform private.upsert_operational_alert_v1(
    a.organization_id, c.site_id, a.camera_id, null, 'high_cost',
    case when a.severity = 'critical' then 'critical' else 'warning' end,
    'high_cost:' || a.id, 'Custo de IA acima do limite',
    'O consumo projetado atingiu o limite configurado para esta fonte.',
    jsonb_build_object('alertType', a.alert_type, 'observed', a.observed_value, 'threshold', a.threshold_value, 'unit', a.unit),
    jsonb_build_object('costAlertId', a.id, 'cameraId', a.camera_id), v_now
  )
  from public.ai_cost_alerts a
  left join public.cameras c on c.id = a.camera_id
  where a.status <> 'resolved';

  perform private.upsert_operational_alert_v1(
    x.organization_id, null, null, null, 'storage_pressure',
    case when x.expired_assets >= 250 then 'critical' else 'warning' end,
    'storage_pressure:' || x.organization_id, 'Armazenamento aguardando expurgo',
    format('%s arquivos expirados ainda aguardam remoção.', x.expired_assets),
    jsonb_build_object('expiredAssets', x.expired_assets, 'warningThreshold', 25),
    jsonb_build_object('oldestExpiredAt', x.oldest_expired_at), v_now
  )
  from (
    select organization_id, count(*)::integer expired_assets, min(expires_at) oldest_expired_at
    from public.storage_assets
    where expires_at < v_now - interval '2 hours' and deleted_at is null
    group by organization_id having count(*) >= 25
  ) x;

  perform private.upsert_operational_alert_v1(
    t.organization_id, c.site_id, t.camera_id, t.agent_id, 'trial_overdue', 'warning',
    'trial_overdue:' || t.id, 'Trial fora do prazo',
    'O período de exploração terminou e o trial ainda não foi encerrado.',
    jsonb_build_object('explorationEndsAt', t.exploration_ends_at, 'status', t.status::text),
    jsonb_build_object('trialRunId', t.id, 'cameraId', t.camera_id), v_now
  )
  from public.trial_runs t
  left join public.cameras c on c.id = t.camera_id
  where t.exploration_ends_at < v_now
    and t.status::text not in ('converted', 'expired', 'purged');

  perform private.upsert_operational_alert_v1(
    t.organization_id, c.site_id, t.camera_id, t.agent_id, 'purge_delayed', 'critical',
    'purge_delayed:' || t.id, 'Expurgo do trial atrasado',
    'O prazo de exclusão do trial venceu e o expurgo ainda não foi registrado.',
    jsonb_build_object('purgeAfter', t.purge_after, 'delayHours', round(extract(epoch from (v_now - t.purge_after)) / 3600, 1)),
    jsonb_build_object('trialRunId', t.id, 'cameraId', t.camera_id), v_now
  )
  from public.trial_runs t
  left join public.cameras c on c.id = t.camera_id
  where t.purge_after < v_now - interval '1 hour' and t.purged_at is null;

  perform private.upsert_operational_alert_v1(
    i.organization_id, null, null, null, 'pix_pending',
    case when i.due_at < v_now then 'critical' else 'warning' end,
    'pix_pending:' || i.id, 'Pagamento Pix pendente',
    format('A fatura %s permanece em aberto.', i.invoice_number),
    jsonb_build_object('dueAt', i.due_at, 'totalCents', i.total_cents, 'invoiceStatus', i.status::text),
    jsonb_build_object('invoiceId', i.id, 'invoiceNumber', i.invoice_number), v_now
  )
  from public.billing_invoices i
  where i.status::text in ('open', 'pending_payment')
    and coalesce(i.due_at, i.created_at + interval '1 day') < v_now + interval '1 hour';

  perform private.upsert_operational_alert_v1(
    p.organization_id, null, null, null, 'payment_divergent', 'critical',
    'payment_divergent:' || p.id, 'Valor do pagamento divergente',
    'O valor do Pix não corresponde ao total da fatura vinculada.',
    jsonb_build_object('paymentAmountCents', p.amount_cents, 'invoiceTotalCents', i.total_cents),
    jsonb_build_object('paymentId', p.id, 'invoiceId', i.id), v_now
  )
  from public.billing_pix_payments p
  join public.billing_invoices i on i.id = p.invoice_id
  where p.amount_cents <> i.total_cents;

  if nullif(trim(coalesce(p_recommended_agent_version, '')), '') is not null then
    perform private.upsert_operational_alert_v1(
      a.organization_id, a.site_id, null, a.id, 'outdated_agent', 'warning',
      'outdated_agent:' || a.id, 'Agent desatualizado',
      format('O Agent %s usa a versão %s; a recomendada é %s.', a.name, coalesce(a.version, 'não informada'), target.recommended_version),
      jsonb_build_object('installedVersion', a.version, 'recommendedVersion', target.recommended_version),
      jsonb_build_object('agentId', a.id, 'agentName', a.name), v_now
    )
    from public.agents a
    cross join lateral (select case
      when a.android_private then case when p_recommended_agent_version = '1.0.9' then '0.2.22-private' else null end
      when a.android_conventional then case when p_recommended_agent_version = '1.0.9' then '0.3.1' else null end
      when a.platform = 'android' then null
      else p_recommended_agent_version end as recommended_version) target
    where a.status::text <> 'disabled'
      and target.recommended_version is not null
      and coalesce(a.version, '') <> target.recommended_version;
  end if;

  perform private.upsert_operational_alert_v1(
    x.organization_id, null, null, null, 'assistant_unavailable',
    case when x.failures >= 10 then 'critical' else 'warning' end,
    'assistant_unavailable:' || x.organization_id, 'Assistente com falhas',
    format('%s solicitações do Assistente falharam nos últimos 30 minutos.', x.failures),
    jsonb_build_object('failures', x.failures, 'windowMinutes', 30),
    '{}'::jsonb, v_now
  )
  from (
    select organization_id, count(*)::integer failures
    from public.assistant_usage_events
    where status in ('failed', 'error') and created_at >= v_now - interval '30 minutes'
    group by organization_id having count(*) >= 3
  ) x;

  update public.operational_alerts
  set status = 'resolved', resolved_at = v_now,
      resolution_reason = 'condition_cleared'
  where status in ('open', 'acknowledged') and alert_code <> 'pdv_sync_delayed' and (not v_mosaic_health_active or dedupe_key not like 'vip_mosaic:%') and last_evaluated_at < v_now;
  get diagnostics v_resolved = row_count;

  perform private.refresh_pdv_sync_health_v1();

  select count(*) into v_open_after
  from public.operational_alerts where status in ('open', 'acknowledged');

  return jsonb_build_object(
    'evaluatedAt', v_now,
    'opened', greatest(0, v_open_after - v_open_before + v_resolved),
    'resolved', v_resolved,
    'active', v_open_after
  );
end;
$function$;

ALTER TABLE public.operational_alerts DROP CONSTRAINT operational_alerts_alert_code_check;
ALTER TABLE public.operational_alerts ADD CONSTRAINT operational_alerts_alert_code_check CHECK
 (alert_code IN ('agent_offline','camera_offline','queue_accumulated','analysis_failing','clip_failing','high_cost','storage_pressure','purge_delayed','pix_pending','payment_divergent','trial_overdue','outdated_agent','assistant_unavailable','pdv_sync_delayed','vip_mosaic_recovered')) not valid;

ALTER TABLE public.aviso_rules DROP CONSTRAINT aviso_rules_alert_code_check;
ALTER TABLE public.aviso_rules ADD CONSTRAINT aviso_rules_alert_code_check CHECK(alert_code IN (
 'restricted_access','camera_low_quality','process_incomplete','session_long','object_removed',
 'opening_late','queue_excessive','camera_offline','agent_offline','storage_pressure',
 'clip_failing','analysis_failing','establishment_opened','establishment_closed','probable_child',
 'pdv_item_difference','vip_mosaic_recovered')) not valid;
ALTER TABLE public.aviso_rules DROP CONSTRAINT aviso_code_kind;
ALTER TABLE public.aviso_rules ADD CONSTRAINT aviso_code_kind CHECK (
 (source_kind='intelligent' AND alert_code IN ('restricted_access','camera_low_quality',
 'process_incomplete','session_long','object_removed','opening_late','queue_excessive',
 'establishment_opened','establishment_closed','probable_child','pdv_item_difference')) OR
 (source_kind='operational' AND alert_code IN ('camera_offline','agent_offline','storage_pressure','clip_failing','analysis_failing','vip_mosaic_recovered'))) not valid;
-- Only the device channel is enabled for this new event kind.
alter table public.aviso_rules add constraint aviso_vip_mosaic_recovery_push
  check (alert_code<>'vip_mosaic_recovered' or (channel='push' and camera_scope='all')) not valid;

CREATE OR REPLACE FUNCTION public.aviso_create_and_activate_self(
 p_org uuid,p_name text,p_code text,p_source text,p_camera uuid,
 p_scope text,p_channel text,p_cooldown integer,p_daily integer
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' SET lock_timeout TO '2s'
AS $body$
DECLARE
 v_uid uuid;
 v_ready boolean;
 v_channel_ready boolean;
 v_id uuid;
 v_status text;
BEGIN
 v_uid:=private.aviso_self_rule_actor(p_org);
 IF NOT EXISTS (
  SELECT 1 FROM public.organization_members m
  WHERE m.organization_id=p_org AND m.user_id=v_uid AND m.role IN ('owner','admin')
 ) THEN RAISE EXCEPTION 'aviso_rule_editor_required'; END IF;

 IF p_name IS NULL OR length(trim(p_name)) NOT BETWEEN 3 AND 100
  OR p_channel NOT IN ('push','sms','whatsapp')
  OR p_scope NOT IN ('all','camera')
  OR (p_scope='all' AND p_camera IS NOT NULL)
  OR (p_scope='camera' AND p_camera IS NULL)
  OR p_cooldown IS NULL OR p_cooldown NOT BETWEEN 0 AND 1440
  OR p_daily IS NULL OR p_daily NOT BETWEEN 0 AND 1000000
  OR NOT (
    (p_source='intelligent' AND p_code=ANY(ARRAY[
      'restricted_access','camera_low_quality','process_incomplete','session_long',
      'object_removed','opening_late','queue_excessive','establishment_opened',
      'establishment_closed','probable_child']))
    OR (p_source='operational' AND p_code=ANY(ARRAY[
      'camera_offline','agent_offline','storage_pressure','clip_failing','analysis_failing','vip_mosaic_recovered']))
    OR (p_source='intelligent' AND p_code='pdv_item_difference')
  ) OR (p_code='probable_child' AND p_channel<>'push')
 THEN RAISE EXCEPTION 'aviso_rule_invalid'; END IF;

 IF p_code='vip_mosaic_recovered' AND (p_channel<>'push' OR p_scope<>'all' OR NOT EXISTS (
    SELECT FROM public.vip_mosaic_pilots p WHERE p.organization_id=p_org AND p.enabled AND p.setup_site_id IS NOT NULL
 )) THEN RAISE EXCEPTION 'aviso_rule_invalid'; END IF;

 IF p_camera IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM public.cameras c WHERE c.id=p_camera AND c.organization_id=p_org
 ) THEN RAISE EXCEPTION 'aviso_camera_invalid'; END IF;

 -- Preconditions are checked server-side: a configured delivery gate is
 -- distinct from channel consent. Never represent a draft as active.
 v_ready:=public.aviso_pilot_customer_ready(p_org);
 IF p_channel='push' THEN
  v_channel_ready:=EXISTS (
   SELECT 1 FROM public.aviso_push_bindings b
   JOIN private.aviso_push_devices pd ON pd.origin=b.origin AND pd.device_id=b.device_id
   JOIN auth.sessions s ON s.id=pd.session_id AND s.user_id=v_uid
   WHERE b.organization_id=p_org AND b.user_id=v_uid
     AND b.revoked_at IS NULL AND b.expires_at>clock_timestamp()
     AND pd.user_id=v_uid AND pd.organization_id=p_org
     AND pd.app_id=b.app_id AND pd.generation=b.generation
     AND pd.revoked_at IS NULL AND pd.expires_at>clock_timestamp()
     AND (s.not_after IS NULL OR s.not_after>clock_timestamp())
     AND (NOT private.user_effective_mfa_required(v_uid) OR s.aal='aal2')
  );
 ELSE
  v_channel_ready:=EXISTS (
   SELECT 1 FROM public.aviso_recipient_consents c
   WHERE c.organization_id=p_org AND c.user_id=v_uid AND c.channel=p_channel
    AND c.revoked_at IS NULL AND c.phone_verified_at IS NOT NULL
  );
 END IF;
 v_status:=CASE WHEN v_ready AND v_channel_ready THEN 'active' ELSE 'draft' END;

 -- Insert a safe draft first, then opt in only this authenticated user.
 -- Status becomes active only after authorization succeeds, atomically.
 INSERT INTO public.aviso_rules(
  organization_id,created_by,name,source_kind,alert_code,camera_id,
  camera_scope,channel,status,cooldown_minutes,daily_limit,monthly_credit_limit
 ) VALUES (
  p_org,v_uid,trim(p_name),p_source,p_code,p_camera,
  p_scope,p_channel,'draft',p_cooldown,p_daily,0
 ) RETURNING id INTO v_id;

 IF v_status='active' THEN
  IF public.aviso_set_self_rule_recipient(v_id,p_org,true) IS DISTINCT FROM true THEN
   RAISE EXCEPTION 'aviso_recipient_authorization_failed';
  END IF;
  UPDATE public.aviso_rules SET status='active' WHERE id=v_id AND organization_id=p_org;
 END IF;
 RETURN jsonb_build_object(
  'id',v_id,'status',v_status,
  'needsDeviceOrPhone',NOT v_channel_ready,'serviceReady',v_ready
 );
END $body$;

commit;
