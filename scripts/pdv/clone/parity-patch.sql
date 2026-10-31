-- Clone parity patch: makes the isolated clone match production (xwejfayeackbrilipgrj, 2026-10-31,
-- read-only catalog inspection) for the cross-zone dependency closure. Bodies copied verbatim from
-- pg_get_functiondef. Objects marked STUB exist in production with more columns; only the columns used
-- by the copied function bodies are reproduced.
begin;
do $$ begin if not exists(select 1 from pg_roles where rolname='monitoria_mcp_readonly') then create role monitoria_mcp_readonly nologin; end if; end $$;
-- Supabase gotrue-provided helper (same definition as hosted auth schema).
create or replace function auth.jwt() returns jsonb language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claim', true), ''), nullif(current_setting('request.jwt.claims', true), ''))::jsonb $$;
-- Production auth.uid()/auth.role() (gotrue definitions); the base image ships an older claim.sub-only uid().
create or replace function auth.uid() returns uuid language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''), (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'))::uuid $$;
create or replace function auth.role() returns text language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role'))::text $$;
grant execute on function auth.jwt() to anon,authenticated,service_role,monitoria_mcp_readonly;
create table if not exists public.mcp_oauth_grants(user_id uuid,client_id text,organization_id uuid,revoked_at timestamptz); -- STUB
create table if not exists public.operational_process_refresh_queue(operational_session_id uuid primary key,organization_id uuid,camera_id uuid,reason text,requested_at timestamptz,next_attempt_at timestamptz,locked_at timestamptz,last_error text); -- STUB
create table if not exists private.organization_auth_policies(organization_id uuid primary key,mfa_policy text); -- STUB
alter table private.user_auth_preferences add column if not exists require_mfa boolean;

CREATE OR REPLACE FUNCTION private.mcp_client_id() RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $function$
  select nullif(auth.jwt() ->> 'client_id', '');
$function$;
CREATE OR REPLACE FUNCTION private.mcp_org_granted(target_organization_id uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $function$
  select case
    when private.mcp_client_id() is null then true
    else exists (
      select 1
      from public.mcp_oauth_grants grant_row
      where grant_row.user_id = auth.uid()
        and grant_row.client_id = private.mcp_client_id()
        and grant_row.organization_id = target_organization_id
        and grant_row.revoked_at is null
    )
  end;
$function$;
CREATE OR REPLACE FUNCTION private.is_org_member(target_organization_id uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $function$
  select
    exists (
      select 1
      from public.organization_members membership
      where membership.organization_id = target_organization_id
        and membership.user_id = auth.uid()
    )
    and private.mcp_org_granted(target_organization_id);
$function$;
CREATE OR REPLACE FUNCTION private.has_org_role(target_organization_id uuid, allowed_roles organization_role[]) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $function$
  select
    exists (
      select 1
      from public.organization_members membership
      where membership.organization_id = target_organization_id
        and membership.user_id = auth.uid()
        and membership.role = any(allowed_roles)
    )
    and private.mcp_client_id() is null;
$function$;
CREATE OR REPLACE FUNCTION private.assistant_accessible_orgs_v3() RETURNS uuid[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $function$
  select coalesce(array_agg(m.organization_id), '{}'::uuid[])
  from public.organization_members m
  where (select auth.uid()) is not null and m.user_id=(select auth.uid())
    and private.mcp_org_granted(m.organization_id);
$function$;
CREATE OR REPLACE FUNCTION private.user_effective_mfa_required(p_user_id uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $function$
  select
    coalesce((select preference.require_mfa from private.user_auth_preferences preference where preference.user_id = p_user_id), false)
    or exists (
      select 1 from public.organization_members membership
      left join private.organization_auth_policies policy on policy.organization_id = membership.organization_id
      where membership.user_id = p_user_id
        and (coalesce(policy.mfa_policy, 'optional') = 'all'
          or (coalesce(policy.mfa_policy, 'optional') = 'admins' and membership.role::text in ('owner', 'admin'))));
$function$;
CREATE OR REPLACE FUNCTION public.current_session_meets_mfa_policy() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $function$
  select
    case
      when (select auth.uid()) is null then false
      when not private.user_effective_mfa_required((select auth.uid())) then true
      else coalesce((select auth.jwt() ->> 'aal') = 'aal2', false)
    end;
$function$;
grant execute on function public.current_session_meets_mfa_policy() to authenticated;
CREATE OR REPLACE FUNCTION private.monitoria_session_has_visible_event(p_session_id uuid, p_organization_id uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $function$
  select exists (
    select 1 from public.operational_session_events chapter
    join public.events event on event.id = chapter.event_id
    where chapter.session_id = p_session_id and chapter.organization_id = p_organization_id
      and event.organization_id = p_organization_id and event.deleted_at is null
      and event.human_verdict is distinct from 'irrelevant');
$function$;

-- cameras: production-only columns/constraints/index
alter table public.cameras
 add column if not exists health_intelligence_enabled boolean not null default false,
 add column if not exists health_last_observed_at timestamptz,
 add column if not exists health_observation_interval_seconds integer not null default 300,
 add column if not exists health_stale_multiplier numeric(5,2) not null default 3,
 add column if not exists health_status text not null default 'unknown',
 add column if not exists health_thresholds jsonb not null default jsonb_build_object('minimum_brightness', 32, 'maximum_brightness', 224, 'maximum_dark_ratio', 0.70, 'maximum_bright_ratio', 0.70, 'minimum_contrast', 14, 'minimum_edge_density', 0.018, 'minimum_blur_score', 8, 'frame_shift_distance', 0.22, 'profile_drift_consecutive', 3, 'freeze_detection_enabled', false, 'freeze_consecutive', 4),
 add column if not exists operational_access_enabled boolean not null default false,
 add column if not exists process_intelligence_enabled boolean not null default false,
 add column if not exists process_max_unexpected_steps integer not null default 4,
 add column if not exists process_min_confidence numeric(4,3) not null default 0.650,
 add column if not exists process_stall_minutes integer not null default 20,
 add column if not exists routine_deviation_sensitivity text not null default 'balanced',
 add column if not exists routine_grace_minutes integer not null default 15,
 add column if not exists routine_intelligence_enabled boolean not null default false,
 add column if not exists routine_learning_window_days integer not null default 42,
 add column if not exists routine_minimum_days integer not null default 5,
 add column if not exists staff_profile_candidate_min_days integer not null default 2,
 add column if not exists staff_profile_candidate_min_observations integer not null default 5,
 add column if not exists staff_profile_candidate_retention_days integer not null default 30,
 add column if not exists staff_profile_context_min_confidence numeric(4,3) not null default 0.720,
 add column if not exists staff_profile_intelligence_enabled boolean not null default false,
 add column if not exists staff_profile_review_required boolean not null default true;
alter table public.cameras
 add constraint cameras_health_interval_check CHECK (((health_observation_interval_seconds >= 60) AND (health_observation_interval_seconds <= 3600))),
 add constraint cameras_health_stale_multiplier_check CHECK (((health_stale_multiplier >= 1.5) AND (health_stale_multiplier <= (12)::numeric))),
 add constraint cameras_health_status_check CHECK ((health_status = ANY (ARRAY['unknown'::text, 'learning'::text, 'healthy'::text, 'degraded'::text, 'critical'::text, 'offline'::text]))),
 add constraint cameras_health_thresholds_object_check CHECK ((jsonb_typeof(health_thresholds) = 'object'::text)),
 add constraint cameras_process_max_unexpected_steps_check CHECK (((process_max_unexpected_steps >= 0) AND (process_max_unexpected_steps <= 50))),
 add constraint cameras_process_min_confidence_check CHECK (((process_min_confidence >= 0.4) AND (process_min_confidence <= (1)::numeric))),
 add constraint cameras_process_stall_minutes_check CHECK (((process_stall_minutes >= 2) AND (process_stall_minutes <= 1440))),
 add constraint cameras_routine_grace_check CHECK (((routine_grace_minutes >= 0) AND (routine_grace_minutes <= 180))),
 add constraint cameras_routine_learning_window_check CHECK (((routine_learning_window_days >= 14) AND (routine_learning_window_days <= 180))),
 add constraint cameras_routine_minimum_days_check CHECK (((routine_minimum_days >= 3) AND (routine_minimum_days <= 60))),
 add constraint cameras_routine_sensitivity_check CHECK ((routine_deviation_sensitivity = ANY (ARRAY['conservative'::text, 'balanced'::text, 'sensitive'::text]))),
 add constraint cameras_staff_profile_candidate_days_check CHECK (((staff_profile_candidate_min_days >= 1) AND (staff_profile_candidate_min_days <= 30))),
 add constraint cameras_staff_profile_candidate_observations_check CHECK (((staff_profile_candidate_min_observations >= 2) AND (staff_profile_candidate_min_observations <= 100))),
 add constraint cameras_staff_profile_candidate_retention_check CHECK (((staff_profile_candidate_retention_days >= 7) AND (staff_profile_candidate_retention_days <= 90))),
 add constraint cameras_staff_profile_context_confidence_check CHECK (((staff_profile_context_min_confidence >= 0.5) AND (staff_profile_context_min_confidence <= (1)::numeric)));
CREATE UNIQUE INDEX cameras_one_operational_access_per_site_uidx ON public.cameras USING btree (site_id) WHERE operational_access_enabled;
alter table public.sites add column if not exists operational_inference_config jsonb not null default '{}'::jsonb;
CREATE INDEX if not exists idx_operational_sessions_fk_b89604db ON public.operational_sessions USING btree (site_id);

-- Trigger functions (verbatim)
CREATE OR REPLACE FUNCTION private.apply_monitoria_included_intelligence_v1() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
begin
  if new.analysis_plan_code in ('basic', 'standard', 'intensive') then
    new.visual_state_enabled := true;
    new.short_memory_enabled := true;
    new.operational_sessions_enabled := true;
    new.routine_intelligence_enabled := true;
    new.process_intelligence_enabled := true;
    new.staff_profile_intelligence_enabled := true;
    new.vehicle_memory_enabled := true;

    new.health_intelligence_enabled :=
      new.source_kind = 'live_camera';
  end if;

  return new;
end;
$function$;
CREATE OR REPLACE FUNCTION private.monitoria_source_kind_immutable_v1() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
begin
  if old.source_kind is distinct from new.source_kind then
    raise exception 'source_kind_immutable';
  end if;

  return new;
end;
$function$;
CREATE OR REPLACE FUNCTION private.sync_camera_plan_operational_defaults() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
begin
  case new.analysis_plan_code::text
    when 'basic' then
      new.capture_interval_seconds := 3; new.consolidation_interval_seconds := 60; new.motion_start_threshold := 1.5; new.motion_continue_threshold := 0.75; new.event_close_after_seconds := 45; new.motion_start_consecutive_frames := 3; new.motion_end_consecutive_frames := 4; new.motion_cooldown_seconds := 15;
    when 'standard' then
      new.capture_interval_seconds := 1; new.consolidation_interval_seconds := 10; new.motion_start_threshold := 1.25; new.motion_continue_threshold := 0.6; new.event_close_after_seconds := 20; new.motion_start_consecutive_frames := 3; new.motion_end_consecutive_frames := 6; new.motion_cooldown_seconds := 10;
    when 'intensive' then
      new.capture_interval_seconds := 1; new.consolidation_interval_seconds := 5; new.motion_start_threshold := 1; new.motion_continue_threshold := 0.5; new.event_close_after_seconds := 25; new.motion_start_consecutive_frames := 3; new.motion_end_consecutive_frames := 8; new.motion_cooldown_seconds := 15;
    else
      raise exception 'invalid_analysis_plan_code';
  end case;
  return new;
end;
$function$;
CREATE OR REPLACE FUNCTION private.enqueue_operational_process_session_v1() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
declare v_session_id uuid; v_organization_id uuid; v_camera_id uuid;
begin
  if tg_table_name = 'operational_sessions' then
    if tg_op = 'DELETE' then v_session_id := old.id; else v_session_id := new.id; end if;
  else
    if tg_op = 'DELETE' then v_session_id := old.session_id; else v_session_id := new.session_id; end if;
  end if;
  select session.organization_id, session.camera_id into v_organization_id, v_camera_id
  from public.operational_sessions session join public.cameras camera on camera.id = session.camera_id
  where session.id = v_session_id and camera.process_intelligence_enabled = true;
  if v_organization_id is not null then
    insert into public.operational_process_refresh_queue (operational_session_id, organization_id, camera_id, reason, requested_at, next_attempt_at, locked_at, last_error)
    values (v_session_id, v_organization_id, v_camera_id, tg_table_name || ':' || lower(tg_op), now(), now(), null, null)
    on conflict (operational_session_id) do update set reason = excluded.reason, requested_at = excluded.requested_at,
      next_attempt_at = least(public.operational_process_refresh_queue.next_attempt_at, excluded.next_attempt_at), locked_at = null, last_error = null;
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$function$;
-- Operational-access reconciler (production body; whitespace-normalized, state descriptions identical).
CREATE OR REPLACE FUNCTION private.monitoria_reconcile_primary_access_markers_v5(p_profile_id uuid) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
declare
  v_profile public.camera_profiles%rowtype; v_camera public.cameras%rowtype; v_zone record; v_entity record; v_entity_id uuid; v_entity_name text;
  v_states jsonb := jsonb_build_array(
    jsonb_build_object('state','closed','description','A barreira está visualmente fechada e bloqueia o acesso observado.'),
    jsonb_build_object('state','opening','description','A sequência visual mostra a barreira abrindo.'),
    jsonb_build_object('state','partially_open','description','A barreira está parcialmente aberta.'),
    jsonb_build_object('state','open','description','A barreira está visualmente aberta e permite passagem pelo acesso observado.'),
    jsonb_build_object('state','closing','description','A sequência visual mostra a barreira fechando.'));
begin
  select * into v_profile from public.camera_profiles where id = p_profile_id;
  if not found or not v_profile.is_active then return null; end if;
  select * into v_camera from public.cameras where id = v_profile.camera_id and organization_id = v_profile.organization_id;
  if not found then return null; end if;
  if not coalesce(v_camera.operational_access_enabled, false) then
    update public.camera_visual_entities set primary_operational_marker = false,
        metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object('operationalAccessOptIn', false, 'operationalAccessDisabledAt', now()), updated_at = now()
    where organization_id = v_profile.organization_id and camera_id = v_profile.camera_id and entity_type = 'access_barrier' and primary_operational_marker;
    return null;
  end if;
  select z.id, z.name, z.zone_type, z.description, z.polygon, z.sort_order,
    private.monitoria_operational_access_zone_score_v3(z.name, z.description, z.zone_type) as score
  into v_zone from public.camera_zones z
  where z.organization_id = v_profile.organization_id and z.camera_profile_id = v_profile.id and z.zone_type <> 'ignore'
  order by score desc, z.sort_order, z.id limit 1;
  if not found or coalesce(v_zone.score, 0) < 10 then
    update public.camera_visual_entities set primary_operational_marker = false, updated_at = now()
    where organization_id = v_profile.organization_id and camera_id = v_profile.camera_id and camera_profile_id = v_profile.id and entity_type = 'access_barrier' and primary_operational_marker;
    return null;
  end if;
  update public.camera_visual_entities set primary_operational_marker = false, updated_at = now()
  where organization_id = v_profile.organization_id and camera_profile_id = v_profile.id and primary_operational_marker;
  select e.* into v_entity from public.camera_visual_entities e
  where e.organization_id = v_profile.organization_id and e.camera_id = v_profile.camera_id and e.camera_profile_id = v_profile.id and e.entity_type = 'access_barrier'
  order by case when coalesce(e.metadata->>'zone_id', '') = v_zone.id::text then 0 else 1 end,
    case when lower(e.name) = lower(left(trim(v_zone.name), 120)) then 0 else 1 end, e.enabled desc, e.updated_at desc, e.created_at desc limit 1;
  if found then v_entity_id := v_entity.id;
  else
    select e.* into v_entity from public.camera_visual_entities e join public.camera_profiles old_profile on old_profile.id = e.camera_profile_id
    where e.organization_id = v_profile.organization_id and e.camera_id = v_profile.camera_id and e.camera_profile_id <> v_profile.id and e.entity_type = 'access_barrier'
    order by e.primary_operational_marker desc, e.enabled desc, old_profile.version desc, e.updated_at desc, e.created_at desc limit 1;
    if found and not exists (select 1 from public.camera_visual_entities current_entity where current_entity.camera_profile_id = v_profile.id and lower(current_entity.name) = lower(v_entity.name)) then
      update public.camera_visual_entities set camera_profile_id = v_profile.id, primary_operational_marker = false, updated_at = now() where id = v_entity.id;
      v_entity_id := v_entity.id;
    end if;
  end if;
  if v_entity_id is null then
    v_entity_name := left(trim(v_zone.name), 120);
    if exists (select 1 from public.camera_visual_entities e where e.camera_profile_id = v_profile.id and lower(e.name) = lower(v_entity_name)) then
      v_entity_name := left(trim(v_zone.name), 96) || ' · acesso operacional';
    end if;
    insert into public.camera_visual_entities (organization_id, camera_id, camera_profile_id, name, entity_type, polygon, state_definitions, primary_operational_marker, min_confidence, reliability, enabled, sort_order, metadata, approved_by, approved_at)
    values (v_profile.organization_id, v_profile.camera_id, v_profile.id, v_entity_name, 'access_barrier', v_zone.polygon, v_states, false, 0.780, 'medium', true, coalesce(v_zone.sort_order, 0),
      jsonb_build_object('source','operational_access_opt_in_v5','zone_id',v_zone.id,'zone_name',v_zone.name,'profile_version',v_profile.version,'auto_score',v_zone.score,'operationalAccessOptIn',true,'generated_from','approved_camera_profile'),
      v_profile.reviewed_by, coalesce(v_profile.reviewed_at, now()))
    returning id into v_entity_id;
  end if;
  update public.camera_visual_entities set enabled = true, primary_operational_marker = true, polygon = v_zone.polygon, sort_order = coalesce(v_zone.sort_order, 0), state_definitions = v_states,
      metadata = (coalesce(metadata, '{}'::jsonb) - 'operationalAccessDisabledAt') || jsonb_build_object('source','operational_access_opt_in_v5','zone_id',v_zone.id,'zone_name',v_zone.name,'profile_version',v_profile.version,'auto_score',v_zone.score,'operationalAccessOptIn',true,'syncedAt',now()),
      updated_at = now()
  where id = v_entity_id;
  return v_entity_id;
end;
$function$;
CREATE OR REPLACE FUNCTION private.monitoria_operational_access_camera_trigger_v1() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
declare v_profile_id uuid;
begin
  if new.operational_access_enabled is not distinct from old.operational_access_enabled then return new; end if;
  select id into v_profile_id from public.camera_profiles where organization_id = new.organization_id and camera_id = new.id and is_active order by version desc limit 1;
  if v_profile_id is not null then perform private.monitoria_reconcile_primary_access_markers_v5(v_profile_id); end if;
  return new;
end;
$function$;
CREATE OR REPLACE FUNCTION private.monitoria_operational_access_zone_trigger_v1() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
declare v_profile_id uuid;
begin
  v_profile_id := case when tg_op = 'DELETE' then old.camera_profile_id else new.camera_profile_id end;
  if exists (select 1 from public.camera_profiles where id = v_profile_id and is_active) then
    perform private.monitoria_reconcile_primary_access_markers_v5(v_profile_id);
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$function$;
CREATE OR REPLACE FUNCTION private.monitoria_sync_primary_access_barrier_trigger_v5() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
begin
  if new.is_active then perform private.monitoria_reconcile_primary_access_markers_v5(new.id); end if;
  return new;
end;
$function$;

-- Triggers: production set
drop trigger if exists camera_profiles_sync_operational_access_v3 on public.camera_profiles;
CREATE TRIGGER camera_profiles_sync_operational_access_v5 AFTER INSERT OR UPDATE OF is_active ON public.camera_profiles FOR EACH ROW EXECUTE FUNCTION private.monitoria_sync_primary_access_barrier_trigger_v5();
CREATE TRIGGER camera_zones_sync_operational_access_v1 AFTER INSERT OR DELETE OR UPDATE ON public.camera_zones FOR EACH ROW EXECUTE FUNCTION private.monitoria_operational_access_zone_trigger_v1();
drop trigger if exists cameras_apply_included_intelligence on public.cameras;
CREATE TRIGGER cameras_apply_included_intelligence BEFORE INSERT OR UPDATE OF analysis_plan_code ON public.cameras FOR EACH ROW EXECUTE FUNCTION private.apply_monitoria_included_intelligence_v1();
CREATE TRIGGER cameras_source_kind_immutable BEFORE UPDATE OF source_kind ON public.cameras FOR EACH ROW EXECUTE FUNCTION private.monitoria_source_kind_immutable_v1();
CREATE TRIGGER cameras_sync_operational_access_opt_in_v1 AFTER UPDATE OF operational_access_enabled ON public.cameras FOR EACH ROW EXECUTE FUNCTION private.monitoria_operational_access_camera_trigger_v1();
CREATE TRIGGER trg_cameras_sync_plan_operational_defaults BEFORE UPDATE OF analysis_plan_code ON public.cameras FOR EACH ROW EXECUTE FUNCTION private.sync_camera_plan_operational_defaults();
CREATE TRIGGER operational_sessions_enqueue_process_refresh AFTER INSERT OR UPDATE OF status, last_event_at, ended_at, duration_seconds, chapter_count, outcome_code, confidence ON public.operational_sessions FOR EACH ROW EXECUTE FUNCTION private.enqueue_operational_process_session_v1();

-- Policies: production set
drop policy if exists camera_profiles_select_member on public.camera_profiles;
create policy camera_profiles_select_member on public.camera_profiles for select to authenticated using (private.is_org_member(organization_id));
drop policy if exists camera_zones_select_member on public.camera_zones;
create policy camera_zones_select_member on public.camera_zones for select to authenticated using (private.is_org_member(organization_id));
drop policy if exists storage_assets_select_member on public.storage_assets;
create policy storage_assets_select_member on public.storage_assets for select to authenticated using (private.is_org_member(organization_id));
drop policy if exists cameras_select_member on public.cameras;
create policy cameras_select_member on public.cameras for select to authenticated using (organization_id = ANY (( SELECT private.assistant_accessible_orgs_v3() AS assistant_accessible_orgs_v3)::uuid[]));
drop policy if exists sites_select_member on public.sites;
create policy sites_select_member on public.sites for select to authenticated using (organization_id = ANY (( SELECT private.assistant_accessible_orgs_v3() AS assistant_accessible_orgs_v3)::uuid[]));
drop policy if exists organizations_update_admin on public.organizations;
create policy organizations_update_admin on public.organizations for update to authenticated using (private.has_org_role(id, ARRAY['owner'::organization_role, 'admin'::organization_role])) with check (private.has_org_role(id, ARRAY['owner'::organization_role, 'admin'::organization_role]));
do $$ declare t text; begin
 foreach t in array array['camera_profiles','camera_zones','cameras','operational_sessions','sites','storage_assets'] loop
  execute format('create policy monitoria_require_mfa on public.%I as restrictive for all to authenticated using (( SELECT public.current_session_meets_mfa_policy() AS current_session_meets_mfa_policy)) with check (( SELECT public.current_session_meets_mfa_policy() AS current_session_meets_mfa_policy))', t);
 end loop;
 foreach t in array array['cameras','operational_sessions','organizations','sites','storage_assets'] loop
  execute format('create policy %I on public.%I for select to monitoria_mcp_readonly using (private.mcp_org_granted(%s))', t||'_mcp_select_granted', t, case when t='organizations' then 'id' else 'organization_id' end);
 end loop;
end $$;
create policy operational_sessions_review_visibility on public.operational_sessions as restrictive for select to authenticated, monitoria_mcp_readonly using (private.monitoria_session_has_visible_event(id, organization_id));

-- ACLs: production set
revoke all on public.cameras, public.sites, public.organizations, public.storage_assets, public.operational_sessions from anon, authenticated, monitoria_mcp_readonly;
grant select,insert,update,delete on public.cameras, public.sites to authenticated;
grant select on public.organizations, public.storage_assets to authenticated;
grant all on public.operational_sessions to anon, authenticated;  -- production grants arwdDxtm to anon/authenticated (RLS-protected); mirrored for fidelity
grant select on public.cameras, public.sites, public.organizations, public.storage_assets, public.operational_sessions to monitoria_mcp_readonly;
grant all on public.cameras, public.sites, public.organizations, public.storage_assets, public.operational_sessions to service_role;
commit;
grant insert(name,slug,created_by), update(name,slug) on public.organizations to authenticated;
