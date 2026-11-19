-- MonitorIA: repair retention/trial SQL and expose guarded media cleanup candidates.
-- No physical files are removed by this migration; binary removal is performed
-- only via the authenticated Storage API in the retention cron.

CREATE OR REPLACE FUNCTION private.monitoria_operating_precision_guard_v103()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_min_confidence numeric := 0.78;
  v_transition record;
  v_last_closed_at timestamptz;
  v_first_open record;
  v_last_closed_observation record;
  v_first_closed record;
  v_last_open_observation record;
begin
  -- RECORD has no defined fields until SELECT INTO assigns a row.
  -- Initialise the four optional observation records to avoid 55000 errors
  -- when an opening/closing transition has no matching observation.
  select null::timestamptz as observed_at,
         null::uuid as event_id,
         null::numeric as confidence into v_first_open;
  select null::timestamptz as observed_at,
         null::uuid as event_id,
         null::numeric as confidence into v_last_closed_observation;
  select null::timestamptz as observed_at,
         null::uuid as event_id,
         null::numeric as confidence into v_first_closed;
  select null::timestamptz as observed_at,
         null::uuid as event_id,
         null::numeric as confidence into v_last_open_observation;

  select coalesce(entity.min_confidence,0.78)
  into v_min_confidence
  from public.camera_visual_entities entity
  where entity.id = new.entity_id;

  if new.status = 'open'
     and new.opening_precision = 'visible_transition' then

    select
      transition.id,
      transition.from_state,
      transition.to_state,
      transition.transition_visible,
      observation.previous_visible_state,
      observation.observed_state,
      observation.transition_visible as observation_transition_visible
    into v_transition
    from public.visual_state_transitions transition
    join public.visual_state_observations observation
      on observation.id = transition.observation_id
    where transition.id = new.open_transition_id
      and transition.entity_id = new.entity_id;

    if not found
       or v_transition.from_state is null
       or v_transition.from_state = v_transition.to_state
       or v_transition.to_state <> 'open'
       or not coalesce(v_transition.transition_visible,false)
       or v_transition.previous_visible_state is null
       or v_transition.previous_visible_state = v_transition.observed_state
       or not coalesce(v_transition.observation_transition_visible,false) then

      select max(session.closed_at)
      into v_last_closed_at
      from public.site_operating_sessions session
      where session.entity_id = new.entity_id
        and session.closed_at is not null
        and session.closed_at < coalesce(new.first_open_observed_at,now());

      select
        observation.observed_at,
        observation.event_id,
        observation.confidence
      into v_first_open
      from public.visual_state_observations observation
      where observation.entity_id = new.entity_id
        and observation.observed_state in ('partially_open','open')
        and observation.visibility = 'clear'
        and observation.confidence >= v_min_confidence
        and observation.observed_at <= coalesce(new.first_open_observed_at,now())
        and observation.observed_at >= coalesce(
          v_last_closed_at,
          coalesce(new.first_open_observed_at,now()) - interval '12 hours'
        )
      order by observation.observed_at
      limit 1;

      if found then
        select
          observation.observed_at,
          observation.event_id,
          observation.confidence
        into v_last_closed_observation
        from public.visual_state_observations observation
        where observation.entity_id = new.entity_id
          and observation.observed_state = 'closed'
          and observation.visibility = 'clear'
          and observation.confidence >= v_min_confidence
          and observation.observed_at < v_first_open.observed_at
          and observation.observed_at >= coalesce(
            v_last_closed_at,
            v_first_open.observed_at - interval '12 hours'
          )
        order by observation.observed_at desc
        limit 1;
      end if;

      new.open_transition_id := null;

      if v_first_open.observed_at is not null
         and v_last_closed_observation.observed_at is not null then
        new.first_open_observed_at := v_first_open.observed_at;
        new.opening_event_id := v_first_open.event_id;
        new.opening_precision := 'estimated_interval';
        new.opening_window_start_at := v_last_closed_observation.observed_at;
        new.opening_window_end_at := v_first_open.observed_at;
        new.opened_at :=
          v_last_closed_observation.observed_at
          + (
              v_first_open.observed_at
              - v_last_closed_observation.observed_at
            ) / 2;
        new.opening_inference_source := 'visual_observation_interval_v103';
        new.opening_confidence := least(
          coalesce(v_first_open.confidence,0.78),
          coalesce(v_last_closed_observation.confidence,0.78)
        );
      else
        new.opened_at := null;
        new.opening_precision := 'observed_only';
        if v_first_open.observed_at is not null then
          new.first_open_observed_at := v_first_open.observed_at;
          new.opening_event_id := v_first_open.event_id;
        end if;
      end if;
    end if;
  end if;

  if new.status = 'closed'
     and new.closing_precision = 'visible_transition' then

    select
      transition.id,
      transition.from_state,
      transition.to_state,
      transition.transition_visible,
      observation.previous_visible_state,
      observation.observed_state,
      observation.transition_visible as observation_transition_visible
    into v_transition
    from public.visual_state_transitions transition
    join public.visual_state_observations observation
      on observation.id = transition.observation_id
    where transition.id = new.close_transition_id
      and transition.entity_id = new.entity_id;

    if not found
       or v_transition.from_state is null
       or v_transition.from_state = v_transition.to_state
       or v_transition.to_state <> 'closed'
       or not coalesce(v_transition.transition_visible,false)
       or v_transition.previous_visible_state is null
       or v_transition.previous_visible_state = v_transition.observed_state
       or not coalesce(v_transition.observation_transition_visible,false) then

      select
        observation.observed_at,
        observation.event_id,
        observation.confidence
      into v_first_closed
      from public.visual_state_observations observation
      where observation.entity_id = new.entity_id
        and observation.observed_state = 'closed'
        and observation.visibility = 'clear'
        and observation.confidence >= v_min_confidence
        and observation.observed_at >= coalesce(
          new.first_open_observed_at,
          coalesce(new.opened_at,now()) - interval '18 hours'
        )
        and observation.observed_at <= coalesce(new.closed_at,now())
      order by observation.observed_at
      limit 1;

      if found then
        select
          observation.observed_at,
          observation.event_id,
          observation.confidence
        into v_last_open_observation
        from public.visual_state_observations observation
        where observation.entity_id = new.entity_id
          and observation.observed_state in ('open','partially_open')
          and observation.visibility = 'clear'
          and observation.confidence >= v_min_confidence
          and observation.observed_at < v_first_closed.observed_at
          and observation.observed_at >= coalesce(
            new.first_open_observed_at,
            v_first_closed.observed_at - interval '18 hours'
          )
        order by observation.observed_at desc
        limit 1;
      end if;

      new.close_transition_id := null;

      if v_first_closed.observed_at is not null
         and v_last_open_observation.observed_at is not null then
        new.closing_event_id := v_first_closed.event_id;
        new.closing_precision := 'estimated_interval';
        new.closing_window_start_at := v_last_open_observation.observed_at;
        new.closing_window_end_at := v_first_closed.observed_at;
        new.closed_at :=
          v_last_open_observation.observed_at
          + (
              v_first_closed.observed_at
              - v_last_open_observation.observed_at
            ) / 2;
        new.closing_inference_source := 'visual_observation_interval_v103';
        new.closing_confidence := least(
          coalesce(v_first_closed.confidence,0.78),
          coalesce(v_last_open_observation.confidence,0.78)
        );
      else
        new.closing_precision := 'strong_snapshot';
      end if;
    end if;
  end if;

  return new;
end;
$function$
;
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

  -- Keep the small accounting/audit record when an aviso references it.
  -- Detach that record from the trial allowance before purging the latter.
  update public.assistant_usage_events usage
  set allowance_id = null
  from public.assistant_allowances allowance
  where usage.allowance_id = allowance.id
    and allowance.source = 'trial'
    and allowance.source_reference_id = v_trial.id
    and exists (
      select 1 from public.aviso_dispatches dispatch
      where dispatch.credit_usage_event_id = usage.id
    );

  delete from public.assistant_usage_events usage
  using public.assistant_allowances allowance
  where usage.allowance_id = allowance.id
    and allowance.source = 'trial'
    and allowance.source_reference_id = v_trial.id;

  delete from public.assistant_allowances allowance
  where allowance.source = 'trial'
    and allowance.source_reference_id = v_trial.id;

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

-- The Storage API, never SQL DELETE on storage.objects, removes binary data.
-- RPC returns bounded, privileged, rechecked candidates only.
create or replace function public.monitoria_legacy_orphan_media_candidates(p_limit integer default 100)
returns table(bucket text, storage_path text, created_at timestamptz)
language sql stable security definer set search_path = ''
as $function$
  select obj.bucket_id, obj.name, obj.created_at
  from storage.objects obj
  left join public.storage_assets asset on asset.bucket=obj.bucket_id and asset.storage_path=obj.name
  left join public.clip_generation_requests clip on clip.bucket=obj.bucket_id and clip.storage_path=obj.name
  left join public.organizations org on org.id::text=split_part(obj.name,'/',1)
  left join public.cameras camera on camera.id::text=split_part(obj.name,'/',2)
  where (select auth.role())='service_role'
    and obj.bucket_id in ('event-clips','event-keyframes')
    and obj.created_at < now()-interval '45 days'
    and not coalesce(obj.is_delete_marker,false)
    and asset.id is null and clip.id is null
    and (org.id is null or camera.id is null)
  order by obj.created_at,obj.name limit greatest(1,least(coalesce(p_limit,100),100));
$function$;


-- Only media is removed after 30 days of unpaid service; events/metadata keep
-- their independent contract-based retention (normally 365 days).
-- End of paid coverage is the per-camera current_period_end, not invoice issue
-- date, so a newly paid period or courtesy with valid coverage blocks purging.
create or replace function public.monitoria_unpaid_media_candidates(p_limit integer default 100)
returns table(id uuid, bucket text, storage_path text, camera_id uuid)
language sql stable security definer set search_path = ''
as $function$
  select asset.id, asset.bucket, asset.storage_path, asset.camera_id
  from public.storage_assets asset
  join public.camera_subscriptions subscription on subscription.camera_id=asset.camera_id
    and subscription.organization_id=asset.organization_id
  where (select auth.role())='service_role'
    and asset.deleted_at is null
    and asset.status='ready'
    and asset.bucket in ('event-clips','event-keyframes','analysis-frames','preserved-clips')
    and subscription.current_period_end is not null
    and subscription.current_period_end < now()-interval '30 days'
    and coalesce(subscription.grace_ends_at,subscription.current_period_end) < now()-interval '30 days'
    and not exists (
      select 1 from public.billing_invoice_items item
      join public.billing_invoices invoice on invoice.id=item.invoice_id
      where item.camera_id=asset.camera_id
        and item.item_type='camera_subscription'
        and invoice.status='paid'
        and invoice.service_period_end >= now()-interval '30 days'
    )
    and not exists (
      select 1 from public.trial_runs trial
      where trial.camera_id=asset.camera_id
        and trial.status in ('running','exploration','converted')
        and coalesce(trial.exploration_ends_at,trial.capture_ends_at) > now()-interval '30 days'
    )
  order by asset.created_at,asset.id
  limit greatest(1,least(coalesce(p_limit,100),100));
$function$;


revoke all on function public.monitoria_legacy_orphan_media_candidates(integer) from public, anon, authenticated;
revoke all on function public.monitoria_unpaid_media_candidates(integer) from public, anon, authenticated;
grant execute on function public.monitoria_legacy_orphan_media_candidates(integer) to service_role;
grant execute on function public.monitoria_unpaid_media_candidates(integer) to service_role;
