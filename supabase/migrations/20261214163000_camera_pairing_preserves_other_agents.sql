-- Individual pairing replaces only the selected camera; full-site replacement remains explicit.
CREATE OR REPLACE FUNCTION public.consume_agent_pairing_code(p_code_hash text, p_agent_name text, p_agent_token_hash text, p_platform text DEFAULT NULL::text, p_architecture text DEFAULT NULL::text, p_version text DEFAULT NULL::text, p_metadata jsonb DEFAULT '{}'::jsonb)
 RETURNS TABLE(agent_id uuid, organization_id uuid, site_id uuid, camera_id uuid, camera_name text, analysis_plan_code text, capture_interval_seconds numeric, consolidation_interval_seconds integer, motion_start_threshold numeric, motion_continue_threshold numeric, event_close_after_seconds integer, monitoring_goals jsonb)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private', 'pg_temp'
AS $function$
declare
  v_pairing public.agent_pairing_codes%rowtype;
  v_agent_id uuid;
  v_camera public.cameras%rowtype;
  v_previous_agent_ids uuid[] := array[]::uuid[];
  v_previous_camera_ids uuid[] := array[]::uuid[];
begin
  select pc.* into v_pairing
  from public.agent_pairing_codes pc
  where pc.code_hash = p_code_hash
    and pc.used_at is null
    and pc.revoked_at is null
    and pc.expires_at > now()
  for update;

  if v_pairing.id is null then
    raise exception 'invalid or expired pairing code';
  end if;

  -- Serialize independent pairing codes for the same site.
  perform 1 from public.sites s
   where s.id = v_pairing.site_id and s.organization_id = v_pairing.organization_id
   for update;
  if not found then raise exception 'site not found'; end if;

  if v_pairing.camera_id is not null then
    select c.* into v_camera
    from public.cameras c
    where c.id = v_pairing.camera_id
      and c.organization_id = v_pairing.organization_id
      and c.site_id = v_pairing.site_id
    for update;

    if v_camera.id is null then
      raise exception 'camera not found';
    end if;

    select coalesce(array_agg(distinct a.id), array[]::uuid[])
      into v_previous_agent_ids
    from public.agent_cameras ac
    join public.agents a on a.id = ac.agent_id
    where ac.camera_id = v_camera.id and ac.enabled
      and a.organization_id = v_pairing.organization_id
      and a.site_id = v_pairing.site_id
      and a.status <> 'disabled';

    update public.agent_cameras ac
       set enabled = false,
           updated_at = now()
     where ac.camera_id = v_camera.id
       and ac.enabled;
  else
    select coalesce(array_agg(a.id order by a.created_at), array[]::uuid[])
      into v_previous_agent_ids
    from public.agents a
    where a.organization_id = v_pairing.organization_id
      and a.site_id = v_pairing.site_id
      and a.status <> 'disabled';
  end if;

  update public.agents a
     set status = 'disabled',
         updated_at = now()
   where a.organization_id = v_pairing.organization_id
     and a.site_id = v_pairing.site_id
     and a.status <> 'disabled'
     and a.id = any(v_previous_agent_ids)
     and (v_pairing.camera_id is null or not exists (
       select 1 from public.agent_cameras ac
       where ac.agent_id = a.id and ac.enabled
     ));

  if v_pairing.camera_id is null
     and cardinality(v_previous_agent_ids) > 0 then
    select coalesce(
      array_agg(distinct ac.camera_id order by ac.camera_id),
      array[]::uuid[]
    )
      into v_previous_camera_ids
    from public.agent_cameras ac
    where ac.agent_id = any(v_previous_agent_ids)
      and ac.enabled;

    update public.agent_cameras ac
       set enabled = false,
           updated_at = now()
     where ac.agent_id = any(v_previous_agent_ids)
       and ac.camera_id = any(v_previous_camera_ids)
       and ac.enabled;

    update public.cameras c
       set pairing_status = 'pairing',
           status = 'offline'
     where c.organization_id = v_pairing.organization_id
       and c.site_id = v_pairing.site_id
       and c.id = any(v_previous_camera_ids);
  end if;

  insert into public.agents(
    organization_id,
    site_id,
    name,
    status,
    version,
    platform,
    architecture,
    agent_token_hash,
    metadata
  ) values (
    v_pairing.organization_id,
    v_pairing.site_id,
    left(coalesce(nullif(trim(p_agent_name), ''), 'MonitorIA Agent'), 160),
    'pending',
    nullif(trim(p_version), ''),
    nullif(trim(p_platform), ''),
    nullif(trim(p_architecture), ''),
    p_agent_token_hash,
    coalesce(p_metadata, '{}'::jsonb)
  ) returning id into v_agent_id;

  if v_camera.id is not null then
    insert into public.agent_cameras(agent_id, camera_id, enabled)
    values (v_agent_id, v_camera.id, true);

    update public.cameras c
       set pairing_status = 'paired',
           paired_at = now()
     where c.id = v_camera.id;
  elsif cardinality(v_previous_agent_ids) > 0 then
    update public.trial_runs tr
       set agent_id = v_agent_id
     where tr.organization_id = v_pairing.organization_id
       and tr.agent_id = any(v_previous_agent_ids)
       and tr.status in ('ready', 'running', 'capture_completed', 'exploration');
  end if;

  update public.agent_pairing_codes pc
     set used_at = now(),
         used_by_agent_id = v_agent_id
   where pc.id = v_pairing.id;

  return query
  select
    v_agent_id,
    v_pairing.organization_id,
    v_pairing.site_id,
    v_camera.id,
    v_camera.name,
    v_camera.analysis_plan_code,
    v_camera.capture_interval_seconds,
    v_camera.consolidation_interval_seconds,
    v_camera.motion_start_threshold,
    v_camera.motion_continue_threshold,
    v_camera.event_close_after_seconds,
    v_camera.monitoring_goals;
end;
$function$;
