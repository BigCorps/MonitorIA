CREATE OR REPLACE FUNCTION private.monitoria_trial_readiness(p_organization_id uuid, p_camera_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_camera public.cameras%rowtype;
  v_profile_id uuid;
  v_agent public.agents%rowtype;
  v_mapping_enabled boolean := false;
  v_camera_online boolean := false;
  v_camera_paired boolean := false;
  v_profile_ready boolean := false;
  v_agent_online boolean := false;
  v_heartbeat_recent boolean := false;
  v_reasons jsonb := '[]'::jsonb;
  v_ready boolean := false;
begin
  select camera.*
    into v_camera
  from public.cameras camera
  where camera.id = p_camera_id
    and camera.organization_id = p_organization_id;

  if not found then
    return jsonb_build_object(
      'ready', false,
      'cameraFound', false,
      'reasons', jsonb_build_array('camera_not_found')
    );
  end if;

  -- Set only inside the service-role Mosaico start transaction.
  if current_setting('monitoria.vip_mosaic_start_group', true) <> '' then
    select a.* into v_agent
    from public.vip_mosaic_groups g
    join public.vip_mosaic_tiles t on t.group_id = g.id and t.organization_id = g.organization_id
    join public.agents a on a.id = g.agent_id and a.organization_id = g.organization_id
    join public.agent_cameras ac on ac.agent_id = a.id and ac.camera_id = t.camera_id and ac.enabled
    where g.id::text = current_setting('monitoria.vip_mosaic_start_group', true)
      and g.organization_id = p_organization_id and g.active and t.camera_id = p_camera_id
      and a.site_id = v_camera.site_id and v_camera.status <> 'disabled';
    return jsonb_build_object('ready', found, 'cameraFound', true, 'cameraId', p_camera_id,
      'agentId', v_agent.id, 'sourceKind', 'vip_mosaic', 'checkedAt', now());
  end if;

  select profile.id
    into v_profile_id
  from public.camera_profiles profile
  where profile.organization_id = p_organization_id
    and profile.camera_id = p_camera_id
    and profile.is_active
  order by profile.version desc
  limit 1;

  v_profile_ready := v_profile_id is not null;

  if v_camera.source_kind = 'local_recording' then
    if not v_profile_ready then
      v_reasons := v_reasons || jsonb_build_array('active_profile_required');
    end if;

    v_ready := v_profile_ready;

    return jsonb_build_object(
      'ready', v_ready,
      'cameraFound', true,
      'sourceKind', 'local_recording',
      'cameraId', v_camera.id,
      'cameraName', v_camera.name,
      'cameraOnline', true,
      'cameraPaired', true,
      'activeProfile', v_profile_ready,
      'activeProfileId', v_profile_id,
      'agentCameraEnabled', false,
      'agentId', null,
      'agentName', null,
      'agentOnline', false,
      'agentHeartbeatRecent', false,
      'lastHeartbeatAt', null,
      'reasons', v_reasons,
      'checkedAt', now()
    );
  end if;

  v_camera_online := v_camera.status = 'online';
  v_camera_paired := coalesce(v_camera.pairing_status, '') = 'paired';

  select agent.*
    into v_agent
  from public.agent_cameras mapping
  join public.agents agent on agent.id = mapping.agent_id
  where mapping.camera_id = p_camera_id
    and agent.organization_id = p_organization_id
    and mapping.enabled
  order by agent.last_heartbeat_at desc nulls last,
           mapping.updated_at desc
  limit 1;

  v_mapping_enabled := found;

  if v_mapping_enabled then
    v_agent_online := v_agent.status = 'online';
    v_heartbeat_recent :=
      v_agent.last_heartbeat_at is not null
      and v_agent.last_heartbeat_at >= now() - interval '10 minutes';
  end if;

  if not v_camera_online then
    v_reasons := v_reasons || jsonb_build_array('camera_offline');
  end if;
  if not v_camera_paired then
    v_reasons := v_reasons || jsonb_build_array('camera_not_paired');
  end if;
  if not v_profile_ready then
    v_reasons := v_reasons || jsonb_build_array('active_profile_required');
  end if;
  if not v_mapping_enabled then
    v_reasons := v_reasons || jsonb_build_array('agent_camera_not_enabled');
  end if;
  if v_mapping_enabled and not v_agent_online then
    v_reasons := v_reasons || jsonb_build_array('agent_offline');
  end if;
  if v_mapping_enabled and not v_heartbeat_recent then
    v_reasons := v_reasons || jsonb_build_array('agent_heartbeat_stale');
  end if;

  v_ready :=
    v_camera_online
    and v_camera_paired
    and v_profile_ready
    and v_mapping_enabled
    and v_agent_online
    and v_heartbeat_recent;

  return jsonb_build_object(
    'ready', v_ready,
    'cameraFound', true,
    'sourceKind', 'live_camera',
    'cameraId', v_camera.id,
    'cameraName', v_camera.name,
    'cameraOnline', v_camera_online,
    'cameraPaired', v_camera_paired,
    'activeProfile', v_profile_ready,
    'activeProfileId', v_profile_id,
    'agentCameraEnabled', v_mapping_enabled,
    'agentId', v_agent.id,
    'agentName', v_agent.name,
    'agentOnline', v_agent_online,
    'agentHeartbeatRecent', v_heartbeat_recent,
    'lastHeartbeatAt', v_agent.last_heartbeat_at,
    'reasons', v_reasons,
    'checkedAt', now()
  );
end;
$function$
;

create function public.start_vip_mosaic_trial(p_organization_id uuid, p_group_id uuid, p_capture_confirmed boolean)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  trial public.trial_runs%rowtype;
  pilot public.vip_mosaic_pilots%rowtype;
  installation_id uuid;
  group_cameras uuid[];
  participants uuid[];
  result jsonb;
begin
  if p_capture_confirmed is distinct from true or (select auth.uid()) is null
    or not private.monitoria_billing_manager(p_organization_id) then
    raise exception 'mosaic_confirmation_required';
  end if;
  select * into trial from public.trial_runs where organization_id = p_organization_id for update;
  if not found or trial.trial_mode <> 'sales_assisted' or trial.duration_minutes <> 60
    or trial.max_cameras <> 6 then raise exception 'mosaic_trial_unavailable'; end if;

  select * into pilot from public.vip_mosaic_pilots
  where organization_id = p_organization_id and project_id = trial.vip_project_id
    and enabled and starts_at <= now() and ends_at >= now() + interval '60 minutes' and budget_usd > 0
  for share;
  if not found then raise exception 'mosaic_trial_unavailable'; end if;

  select g.agent_id into installation_id
  from public.vip_mosaic_groups g
  join public.agents a on a.id = g.agent_id and a.organization_id = g.organization_id
  join public.agent_installation_keys k on k.agent_id = a.id
  join public.sites s on s.id = a.site_id and s.organization_id = g.organization_id
  where g.id = p_group_id and g.organization_id = p_organization_id and g.active
    and a.id::text = trial.metadata->>'mosaicOperationalAgentId'
    and a.site_id = pilot.setup_site_id and s.vip_mosaic_reserved_at is not null
    and a.status <> 'disabled' and a.agent_token_hash is null
  for share of g,a,k,s;
  if not found then raise exception 'mosaic_trial_unavailable'; end if;

  select array_agg(camera_id order by camera_id) into group_cameras
  from public.vip_mosaic_tiles where group_id = p_group_id and organization_id = p_organization_id;
  select array_agg(camera_id order by camera_id) into participants
  from public.trial_run_cameras where trial_run_id = trial.id and organization_id = p_organization_id
    and status <> 'removed';
  if coalesce(cardinality(group_cameras),0) not between 1 and 6
    or group_cameras is distinct from participants then raise exception 'mosaic_group_selection_changed'; end if;

  if exists(select 1 from public.vip_projects where id=pilot.project_id and status='installing') then
    perform public.transition_vip_project(pilot.project_id,'calibrating',(select auth.uid()),null,jsonb_build_object('source','mosaic_capture_confirmation'));
  end if;
  if exists(select 1 from public.vip_projects where id=pilot.project_id and status='calibrating') then
    perform public.transition_vip_project(pilot.project_id,'ready_for_trial',(select auth.uid()),null,jsonb_build_object('source','mosaic_capture_confirmation'));
  end if;

  perform set_config('monitoria.vip_mosaic_start_group',p_group_id::text,true);
  result := public.start_sales_monitoria_trial(p_organization_id);
  perform set_config('monitoria.vip_mosaic_start_group','',true);
  if not coalesce((result->>'duplicate')::boolean,false) then
    insert into public.audit_logs (organization_id, actor_user_id, action, entity_type, entity_id, metadata)
    values (p_organization_id, (select auth.uid()), 'trial.mosaic_capture_confirmed', 'vip_mosaic_group', p_group_id::text,
      jsonb_build_object('agentId',installation_id,'trialId',trial.id));
  end if;
  return result;
end;
$$;

revoke all on function public.start_vip_mosaic_trial(uuid,uuid,boolean) from public, anon, authenticated;
grant execute on function public.start_vip_mosaic_trial(uuid,uuid,boolean) to authenticated;
