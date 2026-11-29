begin;

-- Called only after the server verifies the installation's signed request.
-- Read the eligible cameras and the saved revisions in the same snapshot.
create function public.read_vip_mosaic_configuration(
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
    select a.id as agent_id, a.organization_id, a.site_id, p.project_id, p.camera_limit
    from public.agents a
    join public.agent_installation_keys k on k.agent_id = a.id
    join public.sites s on s.id = a.site_id and s.organization_id = a.organization_id
    join public.vip_mosaic_pilots p on p.organization_id = a.organization_id
    join public.vip_projects project on project.id = p.project_id and project.organization_id = p.organization_id
    where a.id = p_agent_id and k.key_id = p_key_id and a.agent_token_hash is null and a.status <> 'disabled'
      and s.vip_mosaic_reserved_at is not null and p.enabled and now() >= p.starts_at and now() < p.ends_at
      and project.status in ('trial_running', 'active')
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
      and exists (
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
      )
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
    'cameras', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', name) order by name, id) from eligible), '[]'::jsonb),
    'groups', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'revision', revision, 'cameraIds', cameras) order by id)
      from registered), '[]'::jsonb)
  ) into result
  from scope join claimed on claimed.agent_id = scope.agent_id
  where (select count(*) from eligible) <= 64;
  return result;
end;
$$;

revoke all on function public.read_vip_mosaic_configuration(uuid,text,text,bigint) from public, anon, authenticated;
grant execute on function public.read_vip_mosaic_configuration(uuid,text,text,bigint) to service_role;
commit;
