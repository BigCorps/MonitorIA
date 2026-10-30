-- Read-only cohort report. Replace organization/time range for the desired run.
-- October 27 at 09:00 Sao Paulo = 12:00 UTC. Costs include ALL attempts on the
-- selected jobs, including later recovery, not unrelated Pesquisa IA/evaluations.
-- NULL provider usage is unknown cost, never free. Re-run after queue drains.
with params as (
  select 'acb1f441-24f7-4abb-93ba-54eaa062fb74'::uuid org,
    '2026-10-27T12:00:00Z'::timestamptz starts, now() ends
), jobs as (
  select j.* from public.analysis_jobs j, params p
  where j.organization_id = p.org and j.created_at >= p.starts and j.created_at < p.ends
), ledger as (
  select u.* from public.usage_events u join jobs j on j.id = u.analysis_job_id
  where u.organization_id = j.organization_id
), per_job as (
  select analysis_job_id, sum(estimated_cost_usd) known_usd,
    count(*) filter (where estimated_cost_usd is null) unknown_calls,
    count(*) filter (where metadata->>'purpose' in ('vision_failed_response','vision_request_failed')) failed_calls
  from ledger group by analysis_job_id
), camera_report as (
  select j.camera_id, count(*) jobs, count(*) filter (where j.status='completed') completed,
    count(*) filter (where j.status<>'completed') not_completed,
    count(*) filter (where j.status='completed' and j.provider='deepinfra') ling_completed,
    count(*) filter (where j.status='completed' and j.provider='openai') openai_completed,
    coalesce(sum(p.known_usd),0) known_usd, coalesce(sum(p.unknown_calls),0) unknown_cost_calls,
    coalesce(sum(p.failed_calls),0) failed_calls,
    1000 * sum(p.known_usd) / nullif(count(*) filter (where j.status='completed'),0) known_usd_per_1000_completed,
    count(*) filter (where j.status='completed' and p.analysis_job_id is null) completed_without_usage_ledger
  from jobs j left join per_job p on p.analysis_job_id=j.id group by j.camera_id
), call_report as (
  select provider, model, metadata->>'purpose' purpose,
    metadata->>'recovery_reason' recovery_reason, metadata->>'provider_circuit' provider_circuit,
    count(*) calls, sum(estimated_cost_usd) known_usd,
    count(*) filter (where estimated_cost_usd is null) unknown_cost_calls,
    sum(input_tokens) input_tokens, sum(cached_input_tokens) cached_tokens,
    round(100.0 * sum(cached_input_tokens) / nullif(sum(input_tokens),0),2) cached_input_pct,
    sum(output_tokens) output_tokens, sum(reasoning_tokens) reasoning_tokens,
    percentile_cont(0.5) within group (order by (metadata->>'latency_ms')::numeric) p50_ms,
    percentile_cont(0.95) within group (order by (metadata->>'latency_ms')::numeric) p95_ms,
    count(*) filter (where metadata->>'purpose' in ('vision_failed_response','vision_request_failed')
      and metadata->'provider_timings'->>'streamed' = 'true'
      and (metadata->'provider_timings'->>'timeToFirstTokenMs') is null) failures_without_content_start,
    count(*) filter (where metadata->>'purpose' in ('vision_failed_response','vision_request_failed')
      and (metadata->'provider_timings'->>'streamed') is distinct from 'true') failures_without_stream_telemetry,
    max((metadata->'provider_timings'->>'receivedReasoningCharacters')::numeric) max_reasoning_characters
  from ledger group by 1,2,3,4,5
)
select jsonb_build_object('camera_cohort', (select jsonb_agg(c) from camera_report c),
  'provider_calls', (select jsonb_agg(c) from call_report c),
  'unknown_cost_requires_reconciliation', exists(select 1 from ledger where estimated_cost_usd is null),
  'quality_requires_evidence_review', true) as report;
