begin;
set local lock_timeout = '3s';

-- Setup is granted by the operator for one dedicated site. A null scope
-- retains the existing operational eligibility checks.
alter table public.vip_mosaic_pilots add column setup_site_id uuid
  references public.sites(id) on delete restrict;

create or replace function public.pair_vip_mosaic_installation(
  p_code_hash text, p_agent_id uuid, p_key_id text, p_public_key_pem text
) returns boolean language plpgsql security invoker set search_path = ''
set lock_timeout = '3s' set statement_timeout = '10s' as $$
declare
  grant_row public.vip_mosaic_pairing_codes%rowtype;
begin
  if p_key_id is null or p_key_id !~ '^[a-f0-9]{64}$' or p_agent_id is null or
    p_public_key_pem is null or length(p_public_key_pem) not between 80 and 1024 then return false; end if;
  select c.* into grant_row from public.vip_mosaic_pairing_codes c where c.code_hash = p_code_hash for update;
  if not found then return false; end if;

  perform 1 from public.sites s where s.id = grant_row.site_id and s.organization_id = grant_row.organization_id for update;
  if not found or grant_row.expires_at <= clock_timestamp() then return false; end if;
  perform 1 from public.vip_mosaic_pilots p
    join public.vip_projects project on project.id = p.project_id and project.organization_id = p.organization_id
    where p.organization_id = grant_row.organization_id and p.enabled and clock_timestamp() >= p.starts_at and clock_timestamp() < p.ends_at
      and (project.status in ('trial_running', 'active') or
        (project.status = 'installing' and p.setup_site_id = grant_row.site_id)) for share of p;
  if not found then return false; end if;

  if grant_row.redeemed_agent_id is not null then
    return grant_row.redeemed_agent_id = p_agent_id and exists (
      select 1 from public.agents a join public.agent_installation_keys k on k.agent_id = a.id
      where a.id = p_agent_id and a.agent_token_hash is null
        and a.organization_id = grant_row.organization_id and a.site_id = grant_row.site_id and a.status <> 'disabled'
        and k.key_id = p_key_id and k.public_key_pem = p_public_key_pem
    );
  end if;

  if exists (
    select 1 from public.agents a where a.site_id = grant_row.site_id and a.status <> 'disabled'
  ) or exists (
    select 1 from public.agent_pairing_codes c where c.site_id = grant_row.site_id and c.expires_at > now()
      and c.used_at is null and c.revoked_at is null
  ) or exists (
    select 1 from public.cameras c join public.agent_cameras ac on ac.camera_id = c.id and ac.enabled
    where c.site_id = grant_row.site_id
  ) then return false; end if;

  -- No bearer token is minted in agents. The legacy authenticator never
  -- accepts this installation; future VIP requests must prove the bound key.
  update public.sites set vip_mosaic_reserved_at = coalesce(vip_mosaic_reserved_at, now())
    where id = grant_row.site_id and organization_id = grant_row.organization_id;
  insert into public.agents(id, organization_id, site_id, name, status, version, platform, architecture)
    values (p_agent_id, grant_row.organization_id, grant_row.site_id,
      'MonitorIA VIP Mosaico', 'pending', '1.0.0-beta.1', 'windows-vip-mosaic', 'x64');
  insert into public.agent_installation_keys(agent_id, key_id, public_key_pem)
    values (p_agent_id, p_key_id, p_public_key_pem);
  update public.vip_mosaic_pairing_codes set redeemed_agent_id = p_agent_id where code_hash = grant_row.code_hash;
  return true;
end;
$$;

create or replace function public.register_vip_mosaic_group(
  p_agent_id uuid, p_key_id text, p_nonce text, p_timestamp_ms bigint,
  p_group_id uuid, p_revision uuid, p_previous_revision uuid, p_camera_ids uuid[]
) returns boolean language plpgsql security invoker set search_path = ''
set lock_timeout = '3s' set statement_timeout = '10s' as $$
declare
  installation public.agents%rowtype;
  pilot public.vip_mosaic_pilots%rowtype;
  previous_group public.vip_mosaic_groups%rowtype;
  other_camera_count integer;
begin
  if p_group_id is null or p_revision is null or p_camera_ids is null or cardinality(p_camera_ids) not between 1 and 24 or
     (select count(distinct x) from unnest(p_camera_ids) as t(x)) <> cardinality(p_camera_ids) then return false; end if;

  select a.* into installation
  from public.agents a join public.agent_installation_keys k on k.agent_id = a.id
  join public.sites s on s.id = a.site_id and s.organization_id = a.organization_id
  where a.id = p_agent_id and k.key_id = p_key_id and a.agent_token_hash is null and a.status <> 'disabled'
    and s.vip_mosaic_reserved_at is not null
    and exists (select 1 from public.vip_mosaic_pairing_codes pc where pc.redeemed_agent_id = a.id
      and pc.organization_id = a.organization_id and pc.site_id = a.site_id)
  for share of a,k,s;
  if not found then return false; end if;

  select p.* into pilot from public.vip_mosaic_pilots p
  join public.vip_projects project on project.id = p.project_id and project.organization_id = p.organization_id
  where p.organization_id = installation.organization_id and p.enabled
    and clock_timestamp() >= p.starts_at and clock_timestamp() < p.ends_at
    and (project.status in ('trial_running','active') or
      (project.status = 'installing' and p.setup_site_id = installation.site_id))
  for update of p;
  if not found then return false; end if;
  if p_timestamp_ms is null or abs(extract(epoch from clock_timestamp()) * 1000 - p_timestamp_ms) > 90000 then return false; end if;
  insert into public.agent_installation_nonces(agent_id, nonce, timestamp_ms)
    values (installation.id, p_nonce, p_timestamp_ms) on conflict do nothing;
  if not found then return false; end if;

  if (
    select count(*) from public.cameras c where c.id = any(p_camera_ids) and c.organization_id = installation.organization_id
      and c.site_id = installation.site_id and c.status <> 'disabled'
      and ((pilot.setup_site_id = installation.site_id and exists (
        select 1 from public.vip_projects v where v.id = pilot.project_id
          and v.organization_id = installation.organization_id and v.status = 'installing'
      )) or exists (
        select 1 from public.camera_entitlements e where e.camera_id = c.id and e.organization_id = c.organization_id
          and e.monitoring_allowed and e.plan_code = 'intensive' and (
            (e.access_source = 'vip_contract' and exists (select 1 from public.vip_project_cameras pc
              where pc.project_id = pilot.project_id and pc.organization_id = c.organization_id and pc.camera_id = c.id and pc.status = 'active'))
            or (e.access_source = 'trial' and exists (select 1 from public.trial_runs tr
              join public.trial_run_cameras participant on participant.trial_run_id = tr.id
              where tr.id = e.trial_run_id and tr.vip_project_id = pilot.project_id and tr.organization_id = c.organization_id
                and tr.status = 'running' and tr.capture_started_at <= now() and tr.capture_ends_at > now()
                and participant.organization_id = c.organization_id and participant.camera_id = c.id and participant.status <> 'removed'))
          )
      ))
      and not exists (select 1 from public.agent_cameras ac where ac.camera_id = c.id and ac.enabled and ac.agent_id <> installation.id)
  ) <> cardinality(p_camera_ids) then return false; end if;

  select * into previous_group from public.vip_mosaic_groups where id = p_group_id for update;
  if found and (previous_group.organization_id <> installation.organization_id or previous_group.agent_id <> installation.id) then
    return false;
  end if;
  if previous_group.revision = p_revision then
    return previous_group.active and p_camera_ids = (
      select array_agg(camera_id order by position) from public.vip_mosaic_tiles where group_id = p_group_id
    );
  end if;
  if p_previous_revision is distinct from previous_group.revision or exists (
    select 1 from public.vip_mosaic_group_revisions history where history.group_id=p_group_id and history.revision=p_revision
  ) then return false; end if;

  select count(*) into other_camera_count from public.vip_mosaic_tiles t
    where t.organization_id = installation.organization_id and t.group_id <> p_group_id;
  if other_camera_count + cardinality(p_camera_ids) > (case when pilot.setup_site_id is not null then least(6, pilot.camera_limit) else pilot.camera_limit end) or exists (
    select 1 from public.vip_mosaic_tiles t where t.organization_id = installation.organization_id
      and t.group_id <> p_group_id and t.camera_id = any(p_camera_ids)
  ) then return false; end if;

  if previous_group.id is null then
    insert into public.vip_mosaic_groups(id,organization_id,agent_id,revision,active)
      values (p_group_id,installation.organization_id,installation.id,p_revision,true)
      on conflict (id) do nothing;
    if not found then return false; end if;
  else
    update public.vip_mosaic_groups set revision=p_revision, active=true where id=p_group_id;
    update public.agent_cameras l set enabled=false from public.vip_mosaic_tiles t
      where t.group_id = p_group_id and l.agent_id = installation.id and l.camera_id = t.camera_id
        and l.camera_id <> all(p_camera_ids);
    delete from public.vip_mosaic_tiles where group_id=p_group_id;
  end if;
  insert into public.vip_mosaic_group_revisions(group_id,revision) values (p_group_id,p_revision);
  insert into public.agent_cameras(agent_id,camera_id,enabled)
    select installation.id,x,true from unnest(p_camera_ids) as t(x)
    on conflict (agent_id,camera_id) do update set enabled=true;
  insert into public.vip_mosaic_tiles(organization_id,group_id,camera_id,position)
    select installation.organization_id,p_group_id,camera_id,position
    from unnest(p_camera_ids) with ordinality as t(camera_id,position);
  return true;
end;
$$;

create or replace function public.read_vip_mosaic_configuration(
  p_agent_id uuid, p_key_id text, p_nonce text, p_timestamp_ms bigint
) returns jsonb language plpgsql security invoker set search_path = ''
set lock_timeout = '3s' set statement_timeout = '10s' as $$
declare
  result jsonb;
begin
  if p_timestamp_ms is null or abs(extract(epoch from clock_timestamp()) * 1000 - p_timestamp_ms) > 90000 then
    return null;
  end if;
  with scope as materialized (
    select a.id as agent_id, a.organization_id, a.site_id, p.project_id, p.camera_limit, (project.status = 'installing') as setup_only
    from public.agents a
    join public.agent_installation_keys k on k.agent_id = a.id
    join public.sites s on s.id = a.site_id and s.organization_id = a.organization_id
    join public.vip_mosaic_pilots p on p.organization_id = a.organization_id
    join public.vip_projects project on project.id = p.project_id and project.organization_id = p.organization_id
    where a.id = p_agent_id and k.key_id = p_key_id and a.agent_token_hash is null and a.status <> 'disabled'
      and s.vip_mosaic_reserved_at is not null and p.enabled and now() >= p.starts_at and now() < p.ends_at
      and (project.status in ('trial_running', 'active') or
        (project.status = 'installing' and p.setup_site_id = a.site_id))
      and exists (
        select 1 from public.vip_mosaic_pairing_codes pc where pc.redeemed_agent_id = a.id
          and pc.organization_id = a.organization_id and pc.site_id = a.site_id
      )
  ), claimed as (
    insert into public.agent_installation_nonces(agent_id, nonce, timestamp_ms)
      select agent_id, p_nonce, p_timestamp_ms from scope on conflict do nothing returning agent_id
  ), eligible as materialized (
    select c.id, left(c.name, 120) as name
    from public.cameras c cross join scope
    where c.organization_id = scope.organization_id and c.site_id = scope.site_id and c.status <> 'disabled'
      and not exists (
        select 1 from public.agent_cameras ac
        where ac.camera_id = c.id and ac.enabled and ac.agent_id <> p_agent_id
      )
      and (scope.setup_only or exists (
        select 1 from public.camera_entitlements e
        where e.camera_id = c.id and e.organization_id = c.organization_id and e.monitoring_allowed and e.plan_code = 'intensive'
          and (
            (e.access_source = 'vip_contract' and exists (
              select 1 from public.vip_project_cameras pc where pc.project_id = scope.project_id
                and pc.organization_id = c.organization_id and pc.camera_id = c.id and pc.status = 'active'
            )) or (e.access_source = 'trial' and exists (
              select 1 from public.trial_runs tr join public.trial_run_cameras tc on tc.trial_run_id = tr.id
              where tr.id = e.trial_run_id and tr.organization_id = c.organization_id and tr.vip_project_id = scope.project_id
                and tr.status = 'running' and tr.capture_started_at <= now() and tr.capture_ends_at > now()
                and tc.organization_id = c.organization_id and tc.camera_id = c.id and tc.status <> 'removed'
            ))
          )
      ))
    order by c.id
    limit 65
  ), registered as (
    select g.id, g.revision, array_agg(t.camera_id order by t.position) as cameras
    from public.vip_mosaic_groups g
    join public.vip_mosaic_tiles t on t.group_id = g.id and t.organization_id = g.organization_id
    cross join scope
    where g.organization_id = scope.organization_id and g.agent_id = p_agent_id and g.active
    group by g.id, g.revision
  )
  select jsonb_build_object(
    'cameraLimit', scope.camera_limit,
    'setupOnly', scope.setup_only,
    'cameras', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', name) order by name, id) from eligible), '[]'::jsonb),
    'groups', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'revision', revision, 'cameraIds', cameras) order by id)
      from registered), '[]'::jsonb)
  ) into result
  from scope join claimed on claimed.agent_id = scope.agent_id
  where (select count(*) from eligible) <= 64;
  return result;
end;
$$;

commit;
