create schema private;
create role service_role; create role anon; create role authenticated;
create type agent_status as enum ('online','offline','degraded'); create type analysis_job_status as enum ('completed','failed','queued','processing');
create function private.require_monitoria_service_role() returns void language plpgsql as $$begin if current_setting('test.service_role',true) is distinct from 'yes' then raise exception 'forbidden'; end if; end$$;
create table public.usage_events (
id bigint,
organization_id uuid,
camera_id uuid,
model text,
input_tokens integer,
output_tokens integer,
estimated_cost_usd numeric(14,8),
metadata jsonb,
created_at timestamp with time zone,
cached_input_tokens integer,
reasoning_tokens integer,
analysis_plan_code text
);
create table public.analysis_jobs (
id uuid,
organization_id uuid,
camera_id uuid,
status analysis_job_status,
started_at timestamp with time zone,
ended_at timestamp with time zone,
analysis_plan_code text,
model_chain jsonb
);
create table public.events (
id uuid,
analysis_job_id uuid,
confidence numeric(5,4),
requires_review boolean,
deleted_at timestamp with time zone
);
create table public.cameras (
id uuid,
organization_id uuid,
analysis_plan_code text
);
create table public.ai_cost_settings (
id smallint,
usd_to_brl numeric(10,4),
projection_min_jobs integer,
projection_min_hours numeric(10,2)
);
create table public.agent_health (
id bigint,
organization_id uuid,
agent_id uuid,
recorded_at timestamp with time zone,
status agent_status,
cpu_percent numeric(6,3),
memory_bytes bigint,
disk_free_bytes bigint,
queued_events integer,
metadata jsonb
);
create table public.event_ingestions (
id uuid,
organization_id uuid,
status text,
attempt_count integer,
completed_at timestamp with time zone,
created_at timestamp with time zone
);
create table public.camera_usage_daily (
organization_id uuid,
camera_id uuid,
usage_date date,
events_count integer,
nano_calls integer,
mini_calls integer,
escalation_calls integer,
input_tokens bigint,
cached_input_tokens bigint,
output_tokens bigint,
reasoning_tokens bigint,
estimated_ai_cost_usd numeric(16,8),
storage_bytes_added bigint,
keyframes_added integer,
clips_added integer,
updated_at timestamp with time zone,
plan_code text,
jobs_count integer,
completed_jobs integer,
failed_jobs integer,
relevant_events integer,
review_required_events integer,
total_model_calls integer,
primary_calls integer,
verifier_calls integer,
experimental_calls integer,
production_ai_cost_usd numeric(20,10),
experimental_ai_cost_usd numeric(20,10),
avg_latency_ms numeric(14,2),
p95_latency_ms numeric(14,2),
avg_confidence numeric(8,6),
review_rate_basis_points integer,
escalation_rate_basis_points integer,
observed_from timestamp with time zone,
observed_to timestamp with time zone,
primary key (camera_id,usage_date)
);
create table public.camera_usage_monthly (
organization_id uuid,
camera_id uuid,
usage_month date,
events_count bigint,
nano_calls bigint,
mini_calls bigint,
escalation_calls bigint,
input_tokens bigint,
cached_input_tokens bigint,
output_tokens bigint,
reasoning_tokens bigint,
estimated_ai_cost_usd numeric(16,8),
storage_bytes_added bigint,
updated_at timestamp with time zone,
plan_code text,
jobs_count bigint,
completed_jobs bigint,
failed_jobs bigint,
relevant_events bigint,
review_required_events bigint,
total_model_calls bigint,
primary_calls bigint,
verifier_calls bigint,
experimental_calls bigint,
production_ai_cost_usd numeric(20,10),
experimental_ai_cost_usd numeric(20,10),
avg_latency_ms numeric(14,2),
p95_latency_ms numeric(14,2),
avg_confidence numeric(8,6),
review_rate_basis_points integer,
escalation_rate_basis_points integer,
observed_from timestamp with time zone,
observed_to timestamp with time zone,
observation_hours numeric(14,4),
known_ai_cost_brl_cents integer,
projected_30d_ai_cost_usd numeric(20,10),
projected_30d_ai_cost_brl_cents integer,
routing_telemetry_available boolean,
primary key (camera_id,usage_month)
);
create table public.agent_health_hourly (
organization_id uuid,
agent_id uuid,
hour timestamp with time zone,
status agent_status,
average_cpu_percent numeric,
maximum_cpu_percent numeric,
average_memory_bytes numeric,
minimum_disk_free_bytes bigint,
maximum_queued_events integer,
samples integer,
maximum_queue_age_seconds integer,
maximum_queue_bytes bigint,
maximum_active_cameras integer,
maximum_degraded_cameras integer,
events_sent bigint,
clips_sent bigint,
rtsp_reconnects bigint,
video_evidence_evictions bigint,
video_timeline_evictions bigint,
maximum_clip_backlog integer,
primary key (agent_id,hour)
);
create table public.monitoria_processing_hourly (
organization_id uuid,
hour timestamp with time zone,
ingestions_received bigint,
ingestions_completed bigint,
terminal_failures bigint,
retries bigint,
maximum_attempt_count integer,
average_completion_seconds numeric,
maximum_completion_seconds numeric,
primary key (organization_id,hour)
);
create function private.sync_monitoria_daily_escalation_metrics() returns trigger language plpgsql as $$begin
  new.escalation_calls := greatest(coalesce(new.escalation_calls, 0),coalesce(new.verifier_calls, 0));
  new.escalation_rate_basis_points := case when coalesce(new.jobs_count, 0) > 0 then round(new.escalation_calls::numeric * 10000 / new.jobs_count)::integer else 0 end;
  return new;
end;$$;
create trigger camera_usage_daily_sync_escalation_metrics before insert or update on public.camera_usage_daily for each row execute function private.sync_monitoria_daily_escalation_metrics();
create table test_writes (table_name text);
create function public.count_test_writes() returns trigger language plpgsql as $$begin insert into public.test_writes values (tg_table_name); return new; end$$;
create trigger track_updates after update on public.camera_usage_daily for each row execute function public.count_test_writes();
create trigger track_updates after update on public.camera_usage_monthly for each row execute function public.count_test_writes();
create trigger track_updates after update on public.agent_health_hourly for each row execute function public.count_test_writes();
create trigger track_updates after update on public.monitoria_processing_hourly for each row execute function public.count_test_writes();
