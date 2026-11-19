-- Follow-up: protect immutable aviso financial history and avoid FK
-- collisions when purging old events referenced by operating sessions.
create or replace function private.monitoria_detach_event_sessions(p_event_ids uuid[])
returns integer
language plpgsql security definer set search_path=''
as $function$
declare
  v_rows integer := 0;
begin
  if p_event_ids is null or coalesce(array_length(p_event_ids,1),0)=0 then
    return 0;
  end if;
  -- Light, historical session summaries remain. Only foreign references to
  -- the specific expiring event/transition are detached. The existing
  -- precision guard still runs normally on this UPDATE.
  update public.site_operating_sessions session
  set
    open_transition_id = case when session.open_transition_id in (
      select vt.id from public.visual_state_transitions vt
      where vt.event_id = any(p_event_ids)
    ) then null else session.open_transition_id end,
    close_transition_id = case when session.close_transition_id in (
      select vt.id from public.visual_state_transitions vt
      where vt.event_id = any(p_event_ids)
    ) then null else session.close_transition_id end,
    opening_event_id = case when session.opening_event_id = any(p_event_ids)
      then null else session.opening_event_id end,
    closing_event_id = case when session.closing_event_id = any(p_event_ids)
      then null else session.closing_event_id end,
    opening_precision = case
      when session.opening_precision='visible_transition'
        and session.open_transition_id in (
          select vt.id from public.visual_state_transitions vt
          where vt.event_id=any(p_event_ids)
        ) then 'observed_only' else session.opening_precision end,
    closing_precision = case
      when session.closing_precision='visible_transition'
        and session.close_transition_id in (
          select vt.id from public.visual_state_transitions vt
          where vt.event_id=any(p_event_ids)
        ) then 'strong_snapshot' else session.closing_precision end
  where session.opening_event_id = any(p_event_ids)
     or session.closing_event_id = any(p_event_ids)
     or session.open_transition_id in (
       select vt.id from public.visual_state_transitions vt
       where vt.event_id = any(p_event_ids)
     )
     or session.close_transition_id in (
       select vt.id from public.visual_state_transitions vt
       where vt.event_id = any(p_event_ids)
     );
  get diagnostics v_rows = row_count;
  return v_rows;
end;
$function$;
revoke all on function private.monitoria_detach_event_sessions(uuid[])
from public, anon, authenticated;
grant execute on function private.monitoria_detach_event_sessions(uuid[]) to service_role;

CREATE OR REPLACE FUNCTION public.purge_monitoria_trial_data(p_trial_run_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_trial public.trial_runs%rowtype;
  v_events bigint := 0;
  v_jobs bigint := 0;
  v_assets bigint := 0;
  v_usage bigint := 0;
  v_threads bigint := 0;
begin
  perform private.require_monitoria_service_role();

  select trial.*
    into v_trial
  from public.trial_runs trial
  where trial.id = p_trial_run_id
  for update;

  if not found then
    raise exception 'trial_not_found';
  end if;

  if v_trial.status = 'purged' then
    return jsonb_build_object(
      'success', true,
      'duplicate', true,
      'trialId', v_trial.id
    );
  end if;

  if v_trial.status <> 'expired'
     or v_trial.purge_after is null
     or v_trial.purge_after > now() then
    raise exception 'trial_not_ready_for_purge';
  end if;

  if exists (
    select 1
    from public.storage_assets asset
    where asset.trial_run_id = v_trial.id
      and asset.deleted_at is null
      and asset.status <> 'deleted'
  ) then
    raise exception 'trial_storage_objects_not_deleted';
  end if;

  delete from public.assistant_threads thread
  where thread.organization_id = v_trial.organization_id
    and v_trial.capture_started_at is not null
    and thread.created_at >= v_trial.capture_started_at
    and thread.created_at < coalesce(v_trial.exploration_ends_at, now());
  get diagnostics v_threads = row_count;

  -- The credit ledger is immutable once linked to an aviso. Preserve those
  -- small usage/allowance records intact; purge only unreferenced trial usage.
  delete from public.assistant_usage_events usage
  using public.assistant_allowances allowance
  where usage.allowance_id = allowance.id
    and allowance.source = 'trial'
    and allowance.source_reference_id = v_trial.id
    and not exists (
      select 1 from public.aviso_dispatches dispatch
      where dispatch.credit_usage_event_id = usage.id
    );

  delete from public.assistant_allowances allowance
  where allowance.source = 'trial'
    and allowance.source_reference_id = v_trial.id
    and not exists (
      select 1 from public.assistant_usage_events usage
      where usage.allowance_id = allowance.id
    );

  -- Remove only trial event links from operating session summaries before
  -- deleting event/visual transitions; never disable the integrity triggers.
  perform private.monitoria_detach_event_sessions(
    array(select e.id from public.events e where e.trial_run_id = v_trial.id)
  );

  delete from public.events event
  where event.trial_run_id = v_trial.id;
  get diagnostics v_events = row_count;

  delete from public.analysis_jobs job
  where job.trial_run_id = v_trial.id;
  get diagnostics v_jobs = row_count;

  delete from public.storage_assets asset
  where asset.trial_run_id = v_trial.id;
  get diagnostics v_assets = row_count;

  delete from public.usage_events usage
  where usage.trial_run_id = v_trial.id;
  get diagnostics v_usage = row_count;

  update public.trial_runs
  set status = 'purged',
      purged_at = now(),
      status_reason = 'trial_data_purged',
      readiness_snapshot = '{}'::jsonb,
      updated_at = now()
  where id = v_trial.id;

  insert into public.audit_logs (
    organization_id,
    actor_user_id,
    action,
    entity_type,
    entity_id,
    metadata
  )
  values (
    v_trial.organization_id,
    null,
    'trial.purged',
    'trial_run',
    v_trial.id::text,
    jsonb_build_object(
      'eventsDeleted', v_events,
      'jobsDeleted', v_jobs,
      'assetRowsDeleted', v_assets,
      'usageRowsDeleted', v_usage,
      'threadsDeleted', v_threads
    )
  );

  return jsonb_build_object(
    'success', true,
    'duplicate', false,
    'trialId', v_trial.id,
    'eventsDeleted', v_events,
    'jobsDeleted', v_jobs,
    'assetRowsDeleted', v_assets,
    'usageRowsDeleted', v_usage,
    'threadsDeleted', v_threads
  );
end;
$function$
;
CREATE OR REPLACE FUNCTION public.purge_expired_monitoria_metadata(p_limit integer DEFAULT 500)
 RETURNS TABLE(events_deleted bigint, jobs_deleted bigint, asset_rows_deleted bigint)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_limit integer:=greatest(1,least(coalesce(p_limit,500),5000));
  v_events bigint:=0; v_jobs bigint:=0; v_assets bigint:=0;
begin
  if coalesce((select auth.role()),'')<>'service_role' then raise exception 'service_role_required'; end if;
  delete from public.storage_assets asset
  where asset.id in (
    select candidate.id from public.storage_assets candidate
    where candidate.deleted_at is not null and candidate.deleted_at<=now()-interval '1 hour'
    order by candidate.deleted_at limit v_limit
  );
  get diagnostics v_assets=row_count;
  perform private.monitoria_detach_event_sessions(
    array(
      select candidate.id from public.events candidate
      where candidate.expires_at<=now()
        and not exists(
          select 1 from public.storage_assets asset
          where asset.event_id=candidate.id and asset.deleted_at is null
        )
      order by candidate.expires_at limit v_limit
    )
  );
  delete from public.events event
  where event.id in (
    select candidate.id from public.events candidate
    where candidate.expires_at<=now()
      and not exists(select 1 from public.storage_assets asset where asset.event_id=candidate.id and asset.deleted_at is null)
    order by candidate.expires_at limit v_limit
  );
  get diagnostics v_events=row_count;
  delete from public.analysis_jobs job
  where job.id in (
    select candidate.id from public.analysis_jobs candidate
    where candidate.status in ('completed'::public.analysis_job_status,'failed'::public.analysis_job_status,'cancelled'::public.analysis_job_status)
      and candidate.ended_at<=now()-pg_catalog.make_interval(days=>greatest(1,coalesce((candidate.retention_snapshot->>'metadataRetentionDays')::integer,365)))
      and not exists(select 1 from public.events event where event.analysis_job_id=candidate.id)
      and not exists(select 1 from public.storage_assets asset where asset.analysis_job_id=candidate.id and asset.deleted_at is null)
    order by candidate.ended_at limit v_limit
  );
  get diagnostics v_jobs=row_count;
  return query select v_events,v_jobs,v_assets;
end;
$function$
;