-- Keep the deployed v1 RPC contract, and bound the remaining canonical purge
-- steps as well as events. The finalizer still owns assistant/credit history,
-- transition to purged, duplicate semantics and the final audit record.
set local lock_timeout = '1s';
set local statement_timeout = '8s';

create or replace function public.purge_monitoria_trial_event_batch_v1(
  p_trial_run_id uuid,
  p_limit integer default 100
) returns jsonb
language plpgsql security invoker
set search_path = ''
as $function$
declare
  v_trial public.trial_runs%rowtype;
  v_ids uuid[];
  v_deleted bigint;
  v_final jsonb;
  v_stage text;
  v_action text;
  v_count_key text;
begin
  perform private.require_monitoria_service_role();
  if p_limit is null or p_limit < 1 or p_limit > 100 then
    raise exception 'invalid_trial_purge_batch_limit';
  end if;
  select * into v_trial from public.trial_runs
    where id = p_trial_run_id for update;
  if not found then raise exception 'trial_not_found'; end if;
  if v_trial.status = 'purged' then
    return jsonb_build_object('success',true,'duplicate',true,'status','purged','trialId',v_trial.id);
  end if;
  if v_trial.status <> 'expired' or v_trial.purge_after is null or v_trial.purge_after > now() then
    raise exception 'trial_not_ready_for_purge';
  end if;
  if exists (
    select 1 from public.storage_assets a
    where a.trial_run_id=v_trial.id and a.deleted_at is null and a.status<>'deleted'
  ) then raise exception 'trial_storage_objects_not_deleted'; end if;

  select array(select e.id from public.events e where e.trial_run_id=v_trial.id
    order by e.id limit p_limit) into v_ids;
  if cardinality(v_ids)>0 then
    perform private.monitoria_detach_event_sessions(v_ids);
    delete from public.events e where e.trial_run_id=v_trial.id and e.id=any(v_ids);
    get diagnostics v_deleted = row_count;
    v_stage := 'events'; v_action := 'trial.purge_event_batch'; v_count_key := 'eventsDeleted';
  else
    select array(select j.id from public.analysis_jobs j where j.trial_run_id=v_trial.id
      order by j.id limit p_limit) into v_ids;
    if cardinality(v_ids)>0 then
      -- Jobs can cascade to their evidence. Refuse a different-tenant/trial
      -- or still-unmarked asset before any of those existing cascades run.
      if exists(select 1 from public.analysis_jobs j where j.id=any(v_ids)
                 and j.organization_id is distinct from v_trial.organization_id)
        or exists(select 1 from public.storage_assets a where a.analysis_job_id=any(v_ids)
          and (a.organization_id is distinct from v_trial.organization_id
            or a.trial_run_id is distinct from v_trial.id
            or (a.deleted_at is null and a.status<>'deleted')))
        or exists(select 1 from public.events e where e.analysis_job_id=any(v_ids))
      then raise exception 'trial_job_dependency_scope_invalid'; end if;
      delete from public.analysis_jobs j where j.trial_run_id=v_trial.id and j.id=any(v_ids);
      get diagnostics v_deleted = row_count;
      v_stage := 'jobs'; v_action := 'trial.purge_job_batch'; v_count_key := 'jobsDeleted';
    else
      select array(select a.id from public.storage_assets a where a.trial_run_id=v_trial.id
        order by a.id limit p_limit) into v_ids;
      if cardinality(v_ids)>0 then
        if exists(select 1 from public.storage_assets a where a.id=any(v_ids)
          and a.organization_id is distinct from v_trial.organization_id)
        then raise exception 'trial_asset_scope_invalid'; end if;
        delete from public.storage_assets a where a.trial_run_id=v_trial.id and a.id=any(v_ids);
        get diagnostics v_deleted = row_count;
        v_stage := 'assets'; v_action := 'trial.purge_asset_batch'; v_count_key := 'assetRowsDeleted';
      else
        select array(select u.id from public.usage_events u where u.trial_run_id=v_trial.id
          order by u.id limit p_limit) into v_ids;
        if cardinality(v_ids)>0 then
          if exists(select 1 from public.usage_events u where u.id=any(v_ids)
            and u.organization_id is distinct from v_trial.organization_id)
          then raise exception 'trial_usage_scope_invalid'; end if;
          delete from public.usage_events u where u.trial_run_id=v_trial.id and u.id=any(v_ids);
          get diagnostics v_deleted = row_count;
          v_stage := 'usage'; v_action := 'trial.purge_usage_batch'; v_count_key := 'usageRowsDeleted';
        else
          -- Reuse the original finalizer, including its ledger protection. It
          -- is called in a separate transaction with no known large cascade.
          v_final := public.purge_monitoria_trial_data(v_trial.id);
          if v_final->>'success' is distinct from 'true' then
            raise exception 'trial_purge_finalization_failed';
          end if;
          return v_final || jsonb_build_object('status','purged');
        end if;
      end if;
    end if;
  end if;

  if v_deleted>0 then
    insert into public.audit_logs (organization_id,actor_user_id,action,entity_type,entity_id,metadata)
    values (v_trial.organization_id,null,v_action,'trial_run',v_trial.id::text,
      jsonb_build_object(v_count_key,v_deleted));
  end if;
  -- No change in the deployed caller: eventsDeleted remains a nonnegative
  -- bounded integer even while processing later stages. Only the canonical
  -- finalizer is allowed to say purged.
  return jsonb_build_object('success',true,'status','pending','trialId',v_trial.id,
    'eventsDeleted',case when v_stage='events' then v_deleted else 0 end)
    || case when v_stage='events' then '{}'::jsonb else jsonb_build_object(v_count_key,v_deleted) end;
end;
$function$;
revoke all on function public.purge_monitoria_trial_event_batch_v1(uuid,integer) from public, anon, authenticated;
grant execute on function public.purge_monitoria_trial_event_batch_v1(uuid,integer) to service_role;
