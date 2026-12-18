-- Fase 2E, passo 2/4: evita escritas redundantes nos rollups de IA/saúde.
-- Mantém janelas, resultados, grants, search_path e retenção.
-- Falha fechada antes de alterar qualquer função se houver divergência.
set local lock_timeout = '3s';
set local statement_timeout = '30s';
do $guard$
begin
  if (select md5(replace(prosrc, chr(13) || chr(10), chr(10))) from pg_proc where oid = 'public.refresh_monitoria_ai_usage_daily(date,date)'::regprocedure) is distinct from '02f54382d74d291f226d40960c9636fc' then
    raise exception 'rollup_function_drift: refresh_monitoria_ai_usage_daily(date,date)';
  end if;
  if (select md5(replace(prosrc, chr(13) || chr(10), chr(10))) from pg_proc where oid = 'public.refresh_monitoria_ai_usage_monthly(date,date)'::regprocedure) is distinct from 'a23dc5dcf28cb7d5bcdf6eea41a16daa' then
    raise exception 'rollup_function_drift: refresh_monitoria_ai_usage_monthly(date,date)';
  end if;
  if (select md5(replace(prosrc, chr(13) || chr(10), chr(10))) from pg_proc where oid = 'public.rollup_monitoria_agent_health_v2(timestamp with time zone)'::regprocedure) is distinct from 'f68789ca81ecc4bfce562abf60af251a' then
    raise exception 'rollup_function_drift: rollup_monitoria_agent_health_v2(timestamp with time zone)';
  end if;
  if (select md5(replace(prosrc, chr(13) || chr(10), chr(10))) from pg_proc where oid = 'public.rollup_monitoria_processing_v2(timestamp with time zone)'::regprocedure) is distinct from '219c08656768e902c507197e565af49e' then
    raise exception 'rollup_function_drift: rollup_monitoria_processing_v2(timestamp with time zone)';
  end if;
end;
$guard$;

CREATE OR REPLACE FUNCTION public.refresh_monitoria_ai_usage_daily(p_from date DEFAULT (CURRENT_DATE - 3), p_to date DEFAULT CURRENT_DATE)
 RETURNS bigint
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_from date := coalesce(p_from, current_date - 3);
  v_to date := coalesce(p_to, current_date);
  v_rows bigint := 0;
begin
  perform private.require_monitoria_service_role();

  if v_to < v_from then
    raise exception 'invalid_usage_window';
  end if;
  if v_to - v_from > 400 then
    raise exception 'usage_window_too_large';
  end if;

  with normalized_usage as (
    select usage.organization_id,
           usage.camera_id,
           usage.model,
           coalesce(usage.metadata->>'role', 'unknown') as usage_role,
           usage.input_tokens,
           usage.cached_input_tokens,
           usage.output_tokens,
           usage.reasoning_tokens,
           coalesce(usage.estimated_cost_usd, 0)::numeric as estimated_cost_usd,
           case
             when coalesce(usage.metadata->>'latency_ms', '') ~ '^[0-9]+([.][0-9]+)?$'
               then (usage.metadata->>'latency_ms')::numeric
             else null
           end as latency_ms,
           usage.created_at,
           usage.created_at::date as usage_date,
           usage.analysis_plan_code
    from public.usage_events usage
    where usage.camera_id is not null
      and usage.created_at::date between v_from and v_to
  ),
  job_daily as (
    select job.organization_id,
           job.camera_id,
           job.started_at::date as usage_date,
           mode() within group (order by job.analysis_plan_code)
             filter (where job.analysis_plan_code is not null) as plan_code,
           count(*)::integer as jobs_count,
           count(*) filter (where job.status = 'completed')::integer as completed_jobs,
           count(*) filter (where job.status = 'failed')::integer as failed_jobs,
           count(event.id)::integer as relevant_events,
           count(event.id) filter (where event.requires_review)::integer as review_required_events,
           count(*) filter (
             where jsonb_path_exists(coalesce(job.model_chain, '[]'::jsonb), '$[*] ? (@.role == "escalation")')
           )::integer as escalated_jobs,
           avg(event.confidence)::numeric(8,6) as avg_confidence,
           min(job.started_at) as observed_from,
           max(job.ended_at) as observed_to
    from public.analysis_jobs job
    left join public.events event
      on event.analysis_job_id = job.id
     and event.deleted_at is null
    where job.started_at::date between v_from and v_to
    group by job.organization_id, job.camera_id, job.started_at::date
  ),
  usage_daily as (
    select usage.organization_id,
           usage.camera_id,
           usage.usage_date,
           mode() within group (order by usage.analysis_plan_code)
             filter (where usage.analysis_plan_code is not null) as plan_code,
           count(*)::integer as total_model_calls,
           count(*) filter (where usage.model ilike '%nano%')::integer as nano_calls,
           count(*) filter (where usage.model ilike '%mini%')::integer as mini_calls,
           count(*) filter (where usage.usage_role = 'primary')::integer as primary_calls,
           count(*) filter (where usage.usage_role = 'verifier')::integer as verifier_calls,
           count(*) filter (where usage.usage_role = 'ab_candidate')::integer as experimental_calls,
           sum(usage.input_tokens)::bigint as input_tokens,
           sum(usage.cached_input_tokens)::bigint as cached_input_tokens,
           sum(usage.output_tokens)::bigint as output_tokens,
           sum(usage.reasoning_tokens)::bigint as reasoning_tokens,
           sum(usage.estimated_cost_usd)::numeric(20,10) as estimated_ai_cost_usd,
           coalesce(sum(usage.estimated_cost_usd) filter (where usage.usage_role <> 'ab_candidate'), 0)::numeric(20,10) as production_ai_cost_usd,
           coalesce(sum(usage.estimated_cost_usd) filter (where usage.usage_role = 'ab_candidate'), 0)::numeric(20,10) as experimental_ai_cost_usd,
           avg(usage.latency_ms)::numeric(14,2) as avg_latency_ms,
           (percentile_cont(0.95) within group (order by usage.latency_ms)
             filter (where usage.latency_ms is not null))::numeric(14,2) as p95_latency_ms,
           min(usage.created_at) as observed_from,
           max(usage.created_at) as observed_to
    from normalized_usage usage
    group by usage.organization_id, usage.camera_id, usage.usage_date
  ),
  combined as materialized (
    select coalesce(job.organization_id, usage.organization_id) as organization_id,
           coalesce(job.camera_id, usage.camera_id) as camera_id,
           coalesce(job.usage_date, usage.usage_date) as usage_date,
           coalesce(job.plan_code, usage.plan_code, camera.analysis_plan_code) as plan_code,
           coalesce(job.jobs_count, 0) as jobs_count,
           coalesce(job.completed_jobs, 0) as completed_jobs,
           coalesce(job.failed_jobs, 0) as failed_jobs,
           coalesce(job.relevant_events, 0) as relevant_events,
           coalesce(job.review_required_events, 0) as review_required_events,
           coalesce(job.escalated_jobs, 0) as escalated_jobs,
           coalesce(usage.total_model_calls, 0) as total_model_calls,
           coalesce(usage.nano_calls, 0) as nano_calls,
           coalesce(usage.mini_calls, 0) as mini_calls,
           coalesce(usage.primary_calls, 0) as primary_calls,
           coalesce(usage.verifier_calls, 0) as verifier_calls,
           coalesce(usage.experimental_calls, 0) as experimental_calls,
           coalesce(usage.input_tokens, 0) as input_tokens,
           coalesce(usage.cached_input_tokens, 0) as cached_input_tokens,
           coalesce(usage.output_tokens, 0) as output_tokens,
           coalesce(usage.reasoning_tokens, 0) as reasoning_tokens,
           coalesce(usage.estimated_ai_cost_usd, 0) as estimated_ai_cost_usd,
           coalesce(usage.production_ai_cost_usd, 0) as production_ai_cost_usd,
           coalesce(usage.experimental_ai_cost_usd, 0) as experimental_ai_cost_usd,
           usage.avg_latency_ms,
           usage.p95_latency_ms,
           job.avg_confidence,
           least(job.observed_from, usage.observed_from) as observed_from,
           greatest(job.observed_to, usage.observed_to) as observed_to
    from job_daily job
    full join usage_daily usage
      on usage.camera_id = job.camera_id
     and usage.usage_date = job.usage_date
    join public.cameras camera
      on camera.id = coalesce(job.camera_id, usage.camera_id)
  ),
  reset_missing as (
    update public.camera_usage_daily daily
  set plan_code = null,
      events_count = 0,
      nano_calls = 0,
      mini_calls = 0,
      escalation_calls = 0,
      input_tokens = 0,
      cached_input_tokens = 0,
      output_tokens = 0,
      reasoning_tokens = 0,
      estimated_ai_cost_usd = 0,
      jobs_count = 0,
      completed_jobs = 0,
      failed_jobs = 0,
      relevant_events = 0,
      review_required_events = 0,
      total_model_calls = 0,
      primary_calls = 0,
      verifier_calls = 0,
      experimental_calls = 0,
      production_ai_cost_usd = 0,
      experimental_ai_cost_usd = 0,
      avg_latency_ms = null,
      p95_latency_ms = null,
      avg_confidence = null,
      review_rate_basis_points = 0,
      escalation_rate_basis_points = 0,
      observed_from = null,
      observed_to = null,
      updated_at = now()
  where daily.usage_date between v_from and v_to
    and not exists (
      select 1 from combined computed
      where computed.camera_id = daily.camera_id
        and computed.usage_date = daily.usage_date
    )
    returning 1
  )
  insert into public.camera_usage_daily (
    organization_id, camera_id, usage_date, plan_code,
    events_count, nano_calls, mini_calls, escalation_calls,
    input_tokens, cached_input_tokens, output_tokens, reasoning_tokens,
    estimated_ai_cost_usd, jobs_count, completed_jobs, failed_jobs,
    relevant_events, review_required_events, total_model_calls,
    primary_calls, verifier_calls, experimental_calls,
    production_ai_cost_usd, experimental_ai_cost_usd,
    avg_latency_ms, p95_latency_ms, avg_confidence,
    review_rate_basis_points, escalation_rate_basis_points,
    observed_from, observed_to, updated_at
  )
  select combined.organization_id, combined.camera_id, combined.usage_date, combined.plan_code,
         combined.relevant_events, combined.nano_calls, combined.mini_calls, combined.escalated_jobs,
         combined.input_tokens, combined.cached_input_tokens, combined.output_tokens, combined.reasoning_tokens,
         combined.estimated_ai_cost_usd, combined.jobs_count, combined.completed_jobs, combined.failed_jobs,
         combined.relevant_events, combined.review_required_events, combined.total_model_calls,
         combined.primary_calls, combined.verifier_calls, combined.experimental_calls,
         combined.production_ai_cost_usd, combined.experimental_ai_cost_usd,
         combined.avg_latency_ms, combined.p95_latency_ms, combined.avg_confidence,
         case when combined.relevant_events > 0
           then round(combined.review_required_events::numeric * 10000 / combined.relevant_events)::integer
           else 0 end,
         case when combined.jobs_count > 0
           then round(combined.escalated_jobs::numeric * 10000 / combined.jobs_count)::integer
           else 0 end,
         combined.observed_from, combined.observed_to, now()
  from combined
  on conflict (camera_id, usage_date)
  do update set
    organization_id = excluded.organization_id,
    plan_code = excluded.plan_code,
    events_count = excluded.events_count,
    nano_calls = excluded.nano_calls,
    mini_calls = excluded.mini_calls,
    escalation_calls = excluded.escalation_calls,
    input_tokens = excluded.input_tokens,
    cached_input_tokens = excluded.cached_input_tokens,
    output_tokens = excluded.output_tokens,
    reasoning_tokens = excluded.reasoning_tokens,
    estimated_ai_cost_usd = excluded.estimated_ai_cost_usd,
    jobs_count = excluded.jobs_count,
    completed_jobs = excluded.completed_jobs,
    failed_jobs = excluded.failed_jobs,
    relevant_events = excluded.relevant_events,
    review_required_events = excluded.review_required_events,
    total_model_calls = excluded.total_model_calls,
    primary_calls = excluded.primary_calls,
    verifier_calls = excluded.verifier_calls,
    experimental_calls = excluded.experimental_calls,
    production_ai_cost_usd = excluded.production_ai_cost_usd,
    experimental_ai_cost_usd = excluded.experimental_ai_cost_usd,
    avg_latency_ms = excluded.avg_latency_ms,
    p95_latency_ms = excluded.p95_latency_ms,
    avg_confidence = excluded.avg_confidence,
    review_rate_basis_points = excluded.review_rate_basis_points,
    escalation_rate_basis_points = excluded.escalation_rate_basis_points,
    observed_from = excluded.observed_from,
    observed_to = excluded.observed_to,
    updated_at = now();

  get diagnostics v_rows = row_count;
  return v_rows;
end;
$function$;

CREATE OR REPLACE FUNCTION public.refresh_monitoria_ai_usage_monthly(p_month_from date DEFAULT (date_trunc('month'::text, (CURRENT_DATE)::timestamp with time zone))::date, p_month_to date DEFAULT (date_trunc('month'::text, (CURRENT_DATE)::timestamp with time zone))::date)
 RETURNS bigint
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_month_from date := date_trunc('month', coalesce(p_month_from, current_date))::date;
  v_month_to date := date_trunc('month', coalesce(p_month_to, current_date))::date;
  v_usd_to_brl numeric(10,4);
  v_min_jobs integer;
  v_min_hours numeric(10,2);
  v_rows bigint := 0;
begin
  perform private.require_monitoria_service_role();

  if v_month_to < v_month_from then
    raise exception 'invalid_month_window';
  end if;
  if v_month_to > v_month_from + interval '24 months' then
    raise exception 'month_window_too_large';
  end if;

  select settings.usd_to_brl,
         settings.projection_min_jobs,
         settings.projection_min_hours
    into v_usd_to_brl, v_min_jobs, v_min_hours
  from public.ai_cost_settings settings
  where settings.id = 1;

  v_usd_to_brl := coalesce(v_usd_to_brl, 6.0000);
  v_min_jobs := coalesce(v_min_jobs, 10);
  v_min_hours := coalesce(v_min_hours, 2.00);

  with monthly_raw as (
    select daily.organization_id,
           daily.camera_id,
           date_trunc('month', daily.usage_date)::date as usage_month,
           mode() within group (order by daily.plan_code)
             filter (where daily.plan_code is not null) as plan_code,
           sum(daily.events_count)::bigint as events_count,
           sum(daily.nano_calls)::bigint as nano_calls,
           sum(daily.mini_calls)::bigint as mini_calls,
           sum(daily.escalation_calls)::bigint as escalation_calls,
           sum(daily.input_tokens)::bigint as input_tokens,
           sum(daily.cached_input_tokens)::bigint as cached_input_tokens,
           sum(daily.output_tokens)::bigint as output_tokens,
           sum(daily.reasoning_tokens)::bigint as reasoning_tokens,
           sum(daily.estimated_ai_cost_usd)::numeric(20,10) as estimated_ai_cost_usd,
           sum(daily.jobs_count)::bigint as jobs_count,
           sum(daily.completed_jobs)::bigint as completed_jobs,
           sum(daily.failed_jobs)::bigint as failed_jobs,
           sum(daily.relevant_events)::bigint as relevant_events,
           sum(daily.review_required_events)::bigint as review_required_events,
           sum(daily.total_model_calls)::bigint as total_model_calls,
           sum(daily.primary_calls)::bigint as primary_calls,
           sum(daily.verifier_calls)::bigint as verifier_calls,
           sum(daily.experimental_calls)::bigint as experimental_calls,
           sum(daily.production_ai_cost_usd)::numeric(20,10) as production_ai_cost_usd,
           sum(daily.experimental_ai_cost_usd)::numeric(20,10) as experimental_ai_cost_usd,
           case
             when sum(daily.total_model_calls) > 0
               then sum(coalesce(daily.avg_latency_ms, 0) * daily.total_model_calls)
                    / sum(daily.total_model_calls)
             else null
           end::numeric(14,2) as avg_latency_ms,
           max(daily.p95_latency_ms)::numeric(14,2) as p95_latency_ms,
           case
             when sum(daily.relevant_events) > 0
               then sum(coalesce(daily.avg_confidence, 0) * daily.relevant_events)
                    / sum(daily.relevant_events)
             else null
           end::numeric(8,6) as avg_confidence,
           min(daily.observed_from) as observed_from,
           max(daily.observed_to) as observed_to
    from public.camera_usage_daily daily
    where daily.usage_date >= v_month_from
      and daily.usage_date < v_month_to + interval '1 month'
    group by daily.organization_id, daily.camera_id, date_trunc('month', daily.usage_date)::date
  ),
  monthly_calculated as materialized (
    select raw.*,
           greatest(0, extract(epoch from (raw.observed_to - raw.observed_from)) / 3600)::numeric(14,4) as observation_hours
    from monthly_raw raw
  ),
  reset_missing as (
    update public.camera_usage_monthly monthly
  set plan_code = null,
      events_count = 0,
      nano_calls = 0,
      mini_calls = 0,
      escalation_calls = 0,
      input_tokens = 0,
      cached_input_tokens = 0,
      output_tokens = 0,
      reasoning_tokens = 0,
      estimated_ai_cost_usd = 0,
      jobs_count = 0,
      completed_jobs = 0,
      failed_jobs = 0,
      relevant_events = 0,
      review_required_events = 0,
      total_model_calls = 0,
      primary_calls = 0,
      verifier_calls = 0,
      experimental_calls = 0,
      production_ai_cost_usd = 0,
      experimental_ai_cost_usd = 0,
      avg_latency_ms = null,
      p95_latency_ms = null,
      avg_confidence = null,
      review_rate_basis_points = 0,
      escalation_rate_basis_points = 0,
      observed_from = null,
      observed_to = null,
      observation_hours = 0,
      known_ai_cost_brl_cents = 0,
      projected_30d_ai_cost_usd = null,
      projected_30d_ai_cost_brl_cents = null,
      routing_telemetry_available = false,
      updated_at = now()
  where monthly.usage_month between v_month_from and v_month_to
    and not exists (
      select 1 from monthly_calculated computed
      where computed.camera_id = monthly.camera_id
        and computed.usage_month = monthly.usage_month
    )
    returning 1
  )
  insert into public.camera_usage_monthly (
    organization_id, camera_id, usage_month, plan_code,
    events_count, nano_calls, mini_calls, escalation_calls,
    input_tokens, cached_input_tokens, output_tokens, reasoning_tokens,
    estimated_ai_cost_usd, jobs_count, completed_jobs, failed_jobs,
    relevant_events, review_required_events, total_model_calls,
    primary_calls, verifier_calls, experimental_calls,
    production_ai_cost_usd, experimental_ai_cost_usd,
    avg_latency_ms, p95_latency_ms, avg_confidence,
    review_rate_basis_points, escalation_rate_basis_points,
    observed_from, observed_to, observation_hours,
    known_ai_cost_brl_cents, projected_30d_ai_cost_usd,
    projected_30d_ai_cost_brl_cents, routing_telemetry_available, updated_at
  )
  select calculated.organization_id, calculated.camera_id, calculated.usage_month, calculated.plan_code,
         calculated.events_count, calculated.nano_calls, calculated.mini_calls, calculated.escalation_calls,
         calculated.input_tokens, calculated.cached_input_tokens, calculated.output_tokens, calculated.reasoning_tokens,
         calculated.estimated_ai_cost_usd, calculated.jobs_count, calculated.completed_jobs, calculated.failed_jobs,
         calculated.relevant_events, calculated.review_required_events, calculated.total_model_calls,
         calculated.primary_calls, calculated.verifier_calls, calculated.experimental_calls,
         calculated.production_ai_cost_usd, calculated.experimental_ai_cost_usd,
         calculated.avg_latency_ms, calculated.p95_latency_ms, calculated.avg_confidence,
         case when calculated.relevant_events > 0
           then round(calculated.review_required_events::numeric * 10000 / calculated.relevant_events)::integer
           else 0 end,
         case when calculated.jobs_count > 0
           then round(calculated.escalation_calls::numeric * 10000 / calculated.jobs_count)::integer
           else 0 end,
         calculated.observed_from, calculated.observed_to, calculated.observation_hours,
         round(calculated.estimated_ai_cost_usd * v_usd_to_brl * 100)::integer,
         case
           when calculated.jobs_count >= v_min_jobs and calculated.observation_hours >= v_min_hours
             then (calculated.production_ai_cost_usd / calculated.observation_hours * 720)::numeric(20,10)
           else null
         end,
         case
           when calculated.jobs_count >= v_min_jobs and calculated.observation_hours >= v_min_hours
             then round(calculated.production_ai_cost_usd / calculated.observation_hours * 720 * v_usd_to_brl * 100)::integer
           else null
         end,
         false,
         now()
  from monthly_calculated calculated
  on conflict (camera_id, usage_month)
  do update set
    organization_id = excluded.organization_id,
    plan_code = excluded.plan_code,
    events_count = excluded.events_count,
    nano_calls = excluded.nano_calls,
    mini_calls = excluded.mini_calls,
    escalation_calls = excluded.escalation_calls,
    input_tokens = excluded.input_tokens,
    cached_input_tokens = excluded.cached_input_tokens,
    output_tokens = excluded.output_tokens,
    reasoning_tokens = excluded.reasoning_tokens,
    estimated_ai_cost_usd = excluded.estimated_ai_cost_usd,
    jobs_count = excluded.jobs_count,
    completed_jobs = excluded.completed_jobs,
    failed_jobs = excluded.failed_jobs,
    relevant_events = excluded.relevant_events,
    review_required_events = excluded.review_required_events,
    total_model_calls = excluded.total_model_calls,
    primary_calls = excluded.primary_calls,
    verifier_calls = excluded.verifier_calls,
    experimental_calls = excluded.experimental_calls,
    production_ai_cost_usd = excluded.production_ai_cost_usd,
    experimental_ai_cost_usd = excluded.experimental_ai_cost_usd,
    avg_latency_ms = excluded.avg_latency_ms,
    p95_latency_ms = excluded.p95_latency_ms,
    avg_confidence = excluded.avg_confidence,
    review_rate_basis_points = excluded.review_rate_basis_points,
    escalation_rate_basis_points = excluded.escalation_rate_basis_points,
    observed_from = excluded.observed_from,
    observed_to = excluded.observed_to,
    observation_hours = excluded.observation_hours,
    known_ai_cost_brl_cents = excluded.known_ai_cost_brl_cents,
    projected_30d_ai_cost_usd = excluded.projected_30d_ai_cost_usd,
    projected_30d_ai_cost_brl_cents = excluded.projected_30d_ai_cost_brl_cents,
    routing_telemetry_available = excluded.routing_telemetry_available,
    updated_at = now();

  get diagnostics v_rows = row_count;
  return v_rows;
end;
$function$;

CREATE OR REPLACE FUNCTION public.rollup_monitoria_agent_health_v2(p_before timestamp with time zone DEFAULT date_trunc('hour'::text, now()))
 RETURNS bigint
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_rows bigint := 0;
begin
  perform private.require_monitoria_service_role();

  with grouped (organization_id, agent_id, hour, status, average_cpu_percent, maximum_cpu_percent, average_memory_bytes, minimum_disk_free_bytes, maximum_queued_events, samples, maximum_queue_age_seconds, maximum_queue_bytes, maximum_active_cameras, maximum_degraded_cameras, events_sent, clips_sent, rtsp_reconnects, video_evidence_evictions, video_timeline_evictions, maximum_clip_backlog) as materialized (
    select
    h.organization_id,
    h.agent_id,
    date_trunc('hour', h.recorded_at) as hour,
    (array_agg(h.status order by h.recorded_at desc))[1] as status,
    avg(h.cpu_percent),
    max(h.cpu_percent),
    avg(h.memory_bytes),
    min(h.disk_free_bytes),
    max(h.queued_events),
    count(*)::integer,
    max(coalesce((h.metadata->>'queueAgeSeconds')::integer, 0)),
    max(coalesce((h.metadata->>'queueBytes')::bigint, 0)),
    max(coalesce((h.metadata->>'activeCameras')::integer, 0)),
    max(coalesce((h.metadata->>'degradedCameras')::integer, 0)),
    sum(coalesce((h.metadata->>'eventsSentDelta')::bigint, 0)),
    sum(coalesce((h.metadata->>'clipsSentDelta')::bigint, 0)),
    sum(coalesce((h.metadata->>'rtspReconnectsDelta')::bigint, 0)),
    sum(coalesce((h.metadata->>'videoEvidenceEvictionsDelta')::bigint, 0)),
    sum(coalesce((h.metadata->>'videoTimelineEvictionsDelta')::bigint, 0)),
    max(coalesce((h.metadata->>'clipBacklog')::integer, 0))
  from public.agent_health h
  where h.recorded_at < p_before
    and h.recorded_at >= p_before - interval '48 hours'
  group by h.organization_id, h.agent_id, date_trunc('hour', h.recorded_at)
  ), written as (
    insert into public.agent_health_hourly (organization_id, agent_id, hour, status, average_cpu_percent, maximum_cpu_percent, average_memory_bytes, minimum_disk_free_bytes, maximum_queued_events, samples, maximum_queue_age_seconds, maximum_queue_bytes, maximum_active_cameras, maximum_degraded_cameras, events_sent, clips_sent, rtsp_reconnects, video_evidence_evictions, video_timeline_evictions, maximum_clip_backlog)
    select * from grouped
    on conflict (agent_id, hour)
  do update set
    status = excluded.status,
    average_cpu_percent = excluded.average_cpu_percent,
    maximum_cpu_percent = excluded.maximum_cpu_percent,
    average_memory_bytes = excluded.average_memory_bytes,
    minimum_disk_free_bytes = excluded.minimum_disk_free_bytes,
    maximum_queued_events = excluded.maximum_queued_events,
    samples = excluded.samples,
    maximum_queue_age_seconds = excluded.maximum_queue_age_seconds,
    maximum_queue_bytes = excluded.maximum_queue_bytes,
    maximum_active_cameras = excluded.maximum_active_cameras,
    maximum_degraded_cameras = excluded.maximum_degraded_cameras,
    events_sent = excluded.events_sent,
    clips_sent = excluded.clips_sent,
    rtsp_reconnects = excluded.rtsp_reconnects,
    video_evidence_evictions = excluded.video_evidence_evictions,
    video_timeline_evictions = excluded.video_timeline_evictions,
    maximum_clip_backlog = excluded.maximum_clip_backlog
    where row(agent_health_hourly.status,
      agent_health_hourly.average_cpu_percent,
      agent_health_hourly.maximum_cpu_percent,
      agent_health_hourly.average_memory_bytes,
      agent_health_hourly.minimum_disk_free_bytes,
      agent_health_hourly.maximum_queued_events,
      agent_health_hourly.samples,
      agent_health_hourly.maximum_queue_age_seconds,
      agent_health_hourly.maximum_queue_bytes,
      agent_health_hourly.maximum_active_cameras,
      agent_health_hourly.maximum_degraded_cameras,
      agent_health_hourly.events_sent,
      agent_health_hourly.clips_sent,
      agent_health_hourly.rtsp_reconnects,
      agent_health_hourly.video_evidence_evictions,
      agent_health_hourly.video_timeline_evictions,
      agent_health_hourly.maximum_clip_backlog)
      is distinct from row(excluded.status,
      excluded.average_cpu_percent,
      excluded.maximum_cpu_percent,
      excluded.average_memory_bytes,
      excluded.minimum_disk_free_bytes,
      excluded.maximum_queued_events,
      excluded.samples,
      excluded.maximum_queue_age_seconds,
      excluded.maximum_queue_bytes,
      excluded.maximum_active_cameras,
      excluded.maximum_degraded_cameras,
      excluded.events_sent,
      excluded.clips_sent,
      excluded.rtsp_reconnects,
      excluded.video_evidence_evictions,
      excluded.video_timeline_evictions,
      excluded.maximum_clip_backlog)
    returning 1
  )
  select count(*) into v_rows from grouped;

  -- Raw é útil para diagnóstico recente. Depois de 48h o rollup é suficiente.
  delete from public.agent_health
  where recorded_at < now() - interval '48 hours';

  return v_rows;
end;
$function$;

CREATE OR REPLACE FUNCTION public.rollup_monitoria_processing_v2(p_before timestamp with time zone DEFAULT date_trunc('hour'::text, now()))
 RETURNS bigint
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_rows bigint := 0;
begin
  perform private.require_monitoria_service_role();

  with grouped (organization_id, hour, ingestions_received, ingestions_completed, terminal_failures, retries, maximum_attempt_count, average_completion_seconds, maximum_completion_seconds) as materialized (
    select
    e.organization_id,
    date_trunc('hour', e.created_at),
    count(*)::bigint,
    count(*) filter (where e.completed_at is not null)::bigint,
    count(*) filter (where e.status = 'failed_terminal')::bigint,
    count(*) filter (where e.attempt_count > 1)::bigint,
    max(e.attempt_count),
    avg(extract(epoch from (e.completed_at - e.created_at)))
      filter (where e.completed_at is not null),
    max(extract(epoch from (e.completed_at - e.created_at)))
      filter (where e.completed_at is not null)
  from public.event_ingestions e
  where e.created_at < p_before
    and e.created_at >= p_before - interval '48 hours'
  group by e.organization_id, date_trunc('hour', e.created_at)
  ), written as (
    insert into public.monitoria_processing_hourly (organization_id, hour, ingestions_received, ingestions_completed, terminal_failures, retries, maximum_attempt_count, average_completion_seconds, maximum_completion_seconds)
    select * from grouped
    on conflict (organization_id, hour)
  do update set
    ingestions_received = excluded.ingestions_received,
    ingestions_completed = excluded.ingestions_completed,
    terminal_failures = excluded.terminal_failures,
    retries = excluded.retries,
    maximum_attempt_count = excluded.maximum_attempt_count,
    average_completion_seconds = excluded.average_completion_seconds,
    maximum_completion_seconds = excluded.maximum_completion_seconds
    where row(monitoria_processing_hourly.ingestions_received,
      monitoria_processing_hourly.ingestions_completed,
      monitoria_processing_hourly.terminal_failures,
      monitoria_processing_hourly.retries,
      monitoria_processing_hourly.maximum_attempt_count,
      monitoria_processing_hourly.average_completion_seconds,
      monitoria_processing_hourly.maximum_completion_seconds)
      is distinct from row(excluded.ingestions_received,
      excluded.ingestions_completed,
      excluded.terminal_failures,
      excluded.retries,
      excluded.maximum_attempt_count,
      excluded.average_completion_seconds,
      excluded.maximum_completion_seconds)
    returning 1
  )
  select count(*) into v_rows from grouped;
  return v_rows;
end;
$function$;
