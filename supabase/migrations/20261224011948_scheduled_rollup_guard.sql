-- One bounded checkpoint per job. The original RPCs, grants, leases, service
-- checks and raw retention remain authoritative. No customer data here.
set local lock_timeout = '1s';
set local statement_timeout = '8s';
create table private.monitoria_rollup_progress (
  task text primary key check (task in ('ai-usage','agent-health','processing')),
  slot timestamptz not null,
  completed_at timestamptz not null,
  elapsed_ms integer not null,
  window_days integer,
  last_full_date date
);
alter table private.monitoria_rollup_progress enable row level security;
revoke all on private.monitoria_rollup_progress from public, anon, authenticated, service_role;
grant select, insert, update on private.monitoria_rollup_progress to service_role;

-- Schedule AI at :09, :24, :39 and :54. Keep today's and yesterday's UTC
-- totals current on every tick. Reconcile the original 11 dates hourly at
-- :39 outside the BRT peak. If the peak straddled UTC midnight, include the
-- date that just left the window in the first successful catch-up.
create function private.monitoria_rollup_days(p_slot timestamptz, p_last_full date)
returns integer language sql stable security invoker set search_path = '' as $$
  select case
    when extract(hour from p_slot at time zone 'America/Sao_Paulo') >= 16
     and extract(hour from p_slot at time zone 'America/Sao_Paulo') < 22 then 2
    when extract(minute from p_slot at time zone 'UTC') <> 30 then 2
    when p_last_full < (p_slot at time zone 'UTC')::date then 12
    else 11 end;
$$;
revoke all on function private.monitoria_rollup_days(timestamptz,date) from public, anon, authenticated;
grant execute on function private.monitoria_rollup_days(timestamptz,date) to service_role;

create function public.run_monitoria_scheduled_rollup_v1(p_task text)
returns jsonb language plpgsql security invoker set search_path = ''
set lock_timeout = '1s'
as $function$
declare
  started timestamptz := clock_timestamp();
  boundary timestamptz;
  today_utc date;
  days integer;
  progress private.monitoria_rollup_progress%rowtype;
  result jsonb;
  duration_ms integer;
begin
  perform private.require_monitoria_service_role();
  if p_task is null or p_task not in ('ai-usage','agent-health','processing') then
    raise exception 'invalid_rollup_task' using errcode='22023';
  end if;
  -- Database time only. A replica of the caller cannot move the watermark.
  boundary := date_bin(case when p_task='ai-usage' then interval '15 minutes'
                            else interval '1 hour' end, started, timestamptz '2000-01-01 00:00:00+00');
  -- A single, non-waiting transaction lock for these three aggregates only.
  -- No lock across HTTP requests, capture, ingestion, notifications or sales.
  if not pg_try_advisory_xact_lock(1297043017, 2401) then
    return jsonb_build_object('state','busy','slot',boundary);
  end if;
  select * into progress from private.monitoria_rollup_progress where task = p_task;
  if progress.slot >= boundary then
    return jsonb_build_object('state','already_completed','slot',boundary);
  end if;

  if p_task='ai-usage' then
    today_utc := (boundary at time zone 'UTC')::date;
    days := private.monitoria_rollup_days(boundary,progress.last_full_date);
    result := public.refresh_monitoria_ai_usage_rollups(today_utc-(days-1),today_utc);
    if (result->>'success') is distinct from 'true' then raise exception 'rollup_not_completed'; end if;
  elsif p_task='agent-health' then
    result := to_jsonb(public.rollup_monitoria_agent_health_v2(boundary));
  else
    result := to_jsonb(public.rollup_monitoria_processing_v2(boundary));
  end if;
  if result is null then raise exception 'rollup_not_completed'; end if;
  duration_ms := floor(extract(epoch from clock_timestamp()-started)*1000)::integer;
  -- The checkpoint commits with the aggregate. A timeout rolls back both,
  -- leaving the second minute available even when the client disconnected.
  insert into private.monitoria_rollup_progress
    (task,slot,completed_at,elapsed_ms,window_days,last_full_date)
  values (p_task,boundary,clock_timestamp(),duration_ms,days,
          case when days>=11 then today_utc else progress.last_full_date end)
  on conflict (task) do update set slot=excluded.slot,completed_at=excluded.completed_at,
    elapsed_ms=excluded.elapsed_ms,window_days=excluded.window_days,last_full_date=excluded.last_full_date;
  return jsonb_build_object('state','completed','slot',boundary,'result',result,
                            'elapsedMs',duration_ms,'windowDays',days);
end;
$function$;
revoke all on function public.run_monitoria_scheduled_rollup_v1(text) from public, anon, authenticated;
grant execute on function public.run_monitoria_scheduled_rollup_v1(text) to service_role;
