-- Additive correction for PR152. Apply AFTER both 20261114 cloud migrations.
-- No backfill, grant of service_role, plan/catalog change or local Agent change.
begin;

create policy monitoria_require_mfa
  on public.cloud_assisted_requests as restrictive for all to authenticated
  using ((select public.current_session_meets_mfa_policy()))
  with check ((select public.current_session_meets_mfa_policy()));

create or replace function private.guard_cloud_assisted_camera() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  i private.cloud_assisted_installations%rowtype;
  v_allowed text[] := array['analysis_plan_code','updated_at'];
  v_flags text[] := array['visual_state_enabled','short_memory_enabled',
    'operational_sessions_enabled','routine_intelligence_enabled',
    'process_intelligence_enabled','staff_profile_intelligence_enabled',
    'health_intelligence_enabled','vehicle_memory_enabled'];
  v_flag text;
begin
  -- Local cameras never enter the new authorization path, including their CRUD.
  if tg_op='DELETE' then
    select x.* into i from private.cloud_assisted_installations x where x.site_id=old.site_id limit 1;
    if found then perform private.require_monitoria_service_role(); end if;
    return old;
  end if;
  if tg_op='UPDATE' and (new.site_id is distinct from old.site_id or new.organization_id is distinct from old.organization_id)
    and exists(select 1 from private.cloud_assisted_installations where site_id=old.site_id) then
    raise exception 'cloud_assisted_identity_immutable';
  end if;
  select x.* into i from private.cloud_assisted_installations x where x.site_id=new.site_id limit 1;
  if not found then return new; end if;
  if new.organization_id is distinct from i.organization_id or new.site_id is distinct from i.site_id then
    raise exception 'cloud_assisted_identity_immutable';
  end if;
  if coalesce(auth.role(),'')='service_role' then return new; end if;
  if tg_op<>'UPDATE' or auth.role() is distinct from 'authenticated'
    or public.current_session_meets_mfa_policy() is distinct from true
    or not exists(select 1 from public.organization_members m where m.organization_id=i.organization_id
      and m.user_id=auth.uid() and m.role in ('owner','admin')) then
    raise exception 'service_role_required';
  end if;
  -- The existing included-intelligence BEFORE trigger can derive these booleans
  -- from a live-camera plan. Never permit disabling/arbitrary derived values.
  foreach v_flag in array v_flags loop
    if (to_jsonb(new)->v_flag) is distinct from (to_jsonb(old)->v_flag)
      and (to_jsonb(new)->v_flag) is distinct from 'true'::jsonb then
      raise exception 'cloud_assisted_identity_immutable';
    end if;
  end loop;
  v_allowed:=v_allowed||v_flags;
  if (to_jsonb(new)-v_allowed) is distinct from (to_jsonb(old)-v_allowed) then
    raise exception 'cloud_assisted_identity_immutable';
  end if;
  -- SECURITY DEFINER trial RPCs retain the authenticated JWT role. Allow only
  -- the plan ALREADY authorized by that running trial, never a client-chosen one.
  if i.verified_at is null or i.agent_id is null or not exists(
    select 1 from public.trial_runs t where t.organization_id=i.organization_id
      and t.status::text='running' and t.capture_started_at<=now() and t.capture_ends_at>now()
      and ((t.trial_mode<>'sales_assisted' and t.camera_id=new.id and t.agent_id=i.agent_id and t.selected_plan_code=new.analysis_plan_code)
        or (t.trial_mode='sales_assisted' and exists(select 1 from public.trial_run_cameras p where p.trial_run_id=t.id
          and p.organization_id=i.organization_id and p.camera_id=new.id and p.agent_id=i.agent_id
          and p.status='running' and coalesce(p.selected_plan_code,t.selected_plan_code)=new.analysis_plan_code)))
  ) then raise exception 'cloud_assisted_trial_plan_not_authorized'; end if;
  return new;
end $$;
revoke all on function private.guard_cloud_assisted_camera() from public,anon,authenticated;

-- Recheck not just attachment, but the explicit transition into running.
-- Already-running status/conversion updates must still work during an outage.
create or replace function private.guard_cloud_assisted_trial() returns trigger
language plpgsql security definer set search_path = '' as $$
declare i private.cloud_assisted_installations%rowtype; v_camera uuid; v_state text; v_readiness jsonb;
begin
  select x.* into i from private.cloud_assisted_installations x where
    x.site_id=(select site_id from public.agents where id=new.agent_id)
    or x.site_id=(select site_id from public.cameras where id=new.camera_id) limit 1;
  if found then
    select camera_id,state into v_camera,v_state from public.cloud_assisted_requests where id=i.request_id;
    if i.verified_at is null or i.fingerprint_hash is null or i.agent_id is null
      or (new.agent_id is not null and new.agent_id<>i.agent_id)
      or (new.camera_id is not null and new.camera_id is distinct from v_camera) then
      raise exception 'cloud_assisted_not_validated';
    end if;
    if tg_op='INSERT' or new.agent_id is distinct from old.agent_id or new.camera_id is distinct from old.camera_id
      or (to_jsonb(new)->>'status'='running' and to_jsonb(old)->>'status' is distinct from 'running') then
      v_readiness:=private.monitoria_trial_readiness(i.organization_id,v_camera);
      if v_state is distinct from 'pronto' or coalesce((v_readiness->>'ready')::boolean,false) is not true
        or v_readiness->>'agentId' is distinct from i.agent_id::text
        or not exists(select 1 from public.storage_assets where organization_id=i.organization_id and camera_id=v_camera and status='ready' and deleted_at is null and kind in ('analysis_frame','event_keyframe') and captured_at is not null) then
        raise exception 'cloud_assisted_not_ready';
      end if;
    end if;
  end if;
  return new;
end $$;
revoke all on function private.guard_cloud_assisted_trial() from public,anon,authenticated;
commit;
