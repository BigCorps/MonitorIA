-- Run after the additive migration and before enabling the new application.
-- No inference, events or billing writes. All fixture state rolls back.
begin;
do $$
declare
  org uuid;
  permit jsonb;
  stale jsonb;
  probe jsonb;
  n integer;
  state private.monitoria_ling_circuit%rowtype;
begin
  select id into strict org from public.organizations order by created_at limit 1;
  delete from private.monitoria_ling_circuit where organization_id = org;
  stale := public.acquire_monitoria_ling_permit(org);
  if stale->>'decision' <> 'closed' then raise exception 'initial state'; end if;
  for n in 1..3 loop
    permit := public.acquire_monitoria_ling_permit(org);
    perform public.settle_monitoria_ling_permit(org, (permit->>'permit_id')::uuid, false);
    if public.settle_monitoria_ling_permit(org, (permit->>'permit_id')::uuid, false) then raise exception 'duplicate settlement'; end if;
  end loop;
  if public.acquire_monitoria_ling_permit(org)->>'decision' <> 'cooldown' then raise exception 'three failures'; end if;
  if public.settle_monitoria_ling_permit(org, (stale->>'permit_id')::uuid, true) then raise exception 'stale generation'; end if;
  update private.monitoria_ling_circuit set open_until = clock_timestamp() - interval '1 second' where organization_id = org;
  probe := public.acquire_monitoria_ling_permit(org);
  if probe->>'decision' <> 'probe' then raise exception 'probe missing'; end if;
  if public.acquire_monitoria_ling_permit(org)->>'decision' <> 'probe_inflight' then raise exception 'second probe'; end if;
  if public.settle_monitoria_ling_permit(gen_random_uuid(), (probe->>'permit_id')::uuid, true) then raise exception 'cross org settlement'; end if;
  perform public.settle_monitoria_ling_permit(org, (probe->>'permit_id')::uuid, false);
  if public.acquire_monitoria_ling_permit(org)->>'decision' <> 'cooldown' then raise exception 'failed probe'; end if;
  update private.monitoria_ling_circuit set open_until = clock_timestamp() - interval '1 second' where organization_id = org;
  probe := public.acquire_monitoria_ling_permit(org);
  update private.monitoria_ling_circuit set probe_expires_at = clock_timestamp() - interval '1 second' where organization_id = org;
  if public.acquire_monitoria_ling_permit(org)->>'decision' <> 'cooldown' then raise exception 'expired probe'; end if;
  if public.settle_monitoria_ling_permit(org, (probe->>'permit_id')::uuid, true) then raise exception 'expired generation'; end if;
  update private.monitoria_ling_circuit set open_until = clock_timestamp() - interval '1 second' where organization_id = org;
  probe := public.acquire_monitoria_ling_permit(org);
  perform public.settle_monitoria_ling_permit(org, (probe->>'permit_id')::uuid, true);
  permit := public.acquire_monitoria_ling_permit(org);
  if permit->>'decision' <> 'closed' then raise exception 'successful recovery'; end if;
  perform public.settle_monitoria_ling_permit(org, (permit->>'permit_id')::uuid, false);
  update private.monitoria_ling_circuit set consecutive_failures = 2,
    first_failure_at = clock_timestamp() - interval '8 minutes', last_failure_at = clock_timestamp() - interval '4 minutes' where organization_id = org;
  permit := public.acquire_monitoria_ling_permit(org);
  perform public.settle_monitoria_ling_permit(org, (permit->>'permit_id')::uuid, false);
  select * into strict state from private.monitoria_ling_circuit where organization_id = org;
  if state.consecutive_failures <> 1 or state.open_until is not null then raise exception 'failure window'; end if;
  permit := public.acquire_monitoria_ling_permit(org);
  perform public.settle_monitoria_ling_permit(org, (permit->>'permit_id')::uuid, true);
  select * into strict state from private.monitoria_ling_circuit where organization_id = org;
  if state.consecutive_failures <> 0 or state.first_failure_at is not null then raise exception 'success reset'; end if;
  if has_function_privilege('anon', 'public.acquire_monitoria_ling_permit(uuid)', 'EXECUTE')
    or has_function_privilege('authenticated', 'public.settle_monitoria_ling_permit(uuid,uuid,boolean)', 'EXECUTE')
    or has_function_privilege('authenticated', 'public.acquire_monitoria_ling_permit(uuid)', 'EXECUTE')
    or has_function_privilege('anon', 'public.settle_monitoria_ling_permit(uuid,uuid,boolean)', 'EXECUTE')
    then raise exception 'public RPC privilege'; end if;
  if not has_function_privilege('service_role', 'public.acquire_monitoria_ling_permit(uuid)', 'EXECUTE')
    or not has_function_privilege('service_role', 'public.settle_monitoria_ling_permit(uuid,uuid,boolean)', 'EXECUTE')
    then raise exception 'service RPC privilege'; end if;
  if has_table_privilege('authenticated','private.monitoria_ling_circuit','SELECT')
    or has_table_privilege('anon','private.monitoria_ling_permits','SELECT') then raise exception 'public table privilege'; end if;
end;
$$;
select 'ling_circuit_regressions_passed' as result;
rollback;
