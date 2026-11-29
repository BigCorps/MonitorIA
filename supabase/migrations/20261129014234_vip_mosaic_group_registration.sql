begin;

create table public.vip_mosaic_group_revisions (
  group_id uuid not null references public.vip_mosaic_groups(id) on delete cascade,
  revision uuid not null,
  primary key (group_id, revision)
);
alter table public.vip_mosaic_group_revisions enable row level security;
revoke all on public.vip_mosaic_group_revisions from public, anon, authenticated;
grant select, insert on public.vip_mosaic_group_revisions to service_role;
insert into public.vip_mosaic_group_revisions(group_id,revision)
  select id,revision from public.vip_mosaic_groups;

create function public.register_vip_mosaic_group(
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
    and project.status in ('trial_running','active')
  for update of p;
  if not found then return false; end if;
  if p_timestamp_ms is null or abs(extract(epoch from clock_timestamp()) * 1000 - p_timestamp_ms) > 90000 then return false; end if;
  insert into public.agent_installation_nonces(agent_id, nonce, timestamp_ms)
    values (installation.id, p_nonce, p_timestamp_ms) on conflict do nothing;
  if not found then return false; end if;

  if (
    select count(*) from public.cameras c where c.id = any(p_camera_ids) and c.organization_id = installation.organization_id
      and c.site_id = installation.site_id and c.status <> 'disabled'
      and exists (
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
      )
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
  if other_camera_count + cardinality(p_camera_ids) > pilot.camera_limit or exists (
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

revoke all on function public.register_vip_mosaic_group(uuid,text,text,bigint,uuid,uuid,uuid,uuid[]) from public, anon, authenticated;
grant execute on function public.register_vip_mosaic_group(uuid,text,text,bigint,uuid,uuid,uuid,uuid[]) to service_role;
commit;
