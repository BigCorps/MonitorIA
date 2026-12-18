-- Bounded automatic trial purge and a set-based retention health aggregate.
-- Keep the original finalization RPC for backwards compatibility and for
-- its canonical cleanup of assistant/credit/analysis/asset/usage rows.
set local lock_timeout = '1s';
set local statement_timeout = '8s';

create function public.purge_monitoria_trial_event_batch_v1(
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
  select array(
    select e.id from public.events e where e.trial_run_id=v_trial.id
    order by e.id limit p_limit
  ) into v_ids;

  if coalesce(cardinality(v_ids),0)=0 then
    -- The legacy RPC locks/rechecks the same trial and still performs
    -- final cleanup and audit. No event cascade remains in this call.
    v_final := public.purge_monitoria_trial_data(v_trial.id);
    if v_final->>'success' is distinct from 'true' then
      raise exception 'trial_purge_finalization_failed';
    end if;
    return v_final || jsonb_build_object('status','purged');
  end if;

  perform private.monitoria_detach_event_sessions(v_ids);
  delete from public.events e where e.trial_run_id=v_trial.id and e.id=any(v_ids);
  get diagnostics v_deleted = row_count;

  -- Each successful transaction has its own append-only audit entry. The
  -- existing trial.purged audit reports the final transaction only.
  if v_deleted > 0 then
    insert into public.audit_logs (organization_id,actor_user_id,action,entity_type,entity_id,metadata)
    values (v_trial.organization_id,null,'trial.purge_event_batch','trial_run',v_trial.id::text,
      jsonb_build_object('eventsDeleted',v_deleted));
  end if;

  -- Even the last event batch leaves finalization to a separate RPC. Every
  -- retry must re-check the current locked trial and storage eligibility.
  return jsonb_build_object('success',true,'status','pending','trialId',v_trial.id,'eventsDeleted',v_deleted);
end;
$function$;
revoke all on function public.purge_monitoria_trial_event_batch_v1(uuid,integer) from public, anon, authenticated;
grant execute on function public.purge_monitoria_trial_event_batch_v1(uuid,integer) to service_role;

-- Same per-event counts as camera_retention_usage, but compute all assets
-- grouped by event once for the global cron. Keep the dashboard view intact:
-- its camera-filtered plan is independently optimized and remains canonical.
create function public.retention_keyframe_health_total_v1()
returns bigint
language plpgsql stable security invoker
set search_path = ''
as $function$
declare
  v_total bigint;
begin
  perform private.require_monitoria_service_role();
  with asset_counts as (
    select a.event_id,
      count(*) filter(where a.retention_class='long_term') as long_term_count,
      count(*) filter(where a.kind<>'preserved_clip'::public.asset_kind) as available_frame_count
    from public.storage_assets a
    where a.deleted_at is null and a.event_id is not null
    group by a.event_id
  ), health as (
    select e.organization_id,e.camera_id,
      count(*) filter(where coalesce(a.long_term_count,0) <>
        least(coalesce((e.retention_snapshot->>'longTermKeyframes')::integer,1)::bigint,
          coalesce(a.available_frame_count,0))) as events_with_keyframe_mismatch
    from public.events e
    left join asset_counts a on a.event_id=e.id
    where e.deleted_at is null
    group by e.organization_id,e.camera_id
  )
  select coalesce(sum(coalesce(h.events_with_keyframe_mismatch,0)),0)::bigint into v_total
    from public.cameras c
    cross join lateral public.resolve_camera_entitlement(c.id) entitlement
    left join health h on h.organization_id=c.organization_id and h.camera_id=c.id;
  return v_total;
end;
$function$;
revoke all on function public.retention_keyframe_health_total_v1() from public, anon, authenticated;
grant execute on function public.retention_keyframe_health_total_v1() to service_role;
