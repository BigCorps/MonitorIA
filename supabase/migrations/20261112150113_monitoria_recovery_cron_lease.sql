-- Limite de simultaneidade distribuido para o cron de recuperacao de acontecimentos.
-- Trava duravel com expiracao: se a function cair, o proximo cron retoma sem
-- remover recibos. O token evita que uma execucao antiga solte a trava nova.
create table if not exists public.monitoria_cron_leases (
  name text primary key check (name = 'event-recovery'),
  lease_id uuid not null,
  expires_at timestamptz not null,
  updated_at timestamptz not null default now()
);
alter table public.monitoria_cron_leases enable row level security;
revoke all on public.monitoria_cron_leases from public, anon, authenticated;
grant select, insert, update, delete on public.monitoria_cron_leases to service_role;

create or replace function public.acquire_monitoria_cron_lease(
  p_name text, p_lease_id uuid, p_ttl_seconds integer
) returns boolean language plpgsql security invoker
set search_path = public
as $$
declare v_acquired boolean;
begin
  if p_name is distinct from 'event-recovery' or p_lease_id is null
     or p_ttl_seconds is null or p_ttl_seconds not between 60 and 360 then
    return false;
  end if;

  insert into public.monitoria_cron_leases (name, lease_id, expires_at, updated_at)
    values (p_name, p_lease_id, now() + make_interval(secs => p_ttl_seconds), now())
  on conflict (name) do update
    set lease_id = excluded.lease_id,
        expires_at = excluded.expires_at,
        updated_at = now()
    where public.monitoria_cron_leases.expires_at <= now()
  returning true into v_acquired;
  return coalesce(v_acquired, false);
end;
$$;
revoke all on function public.acquire_monitoria_cron_lease(text, uuid, integer) from public, anon, authenticated;
grant execute on function public.acquire_monitoria_cron_lease(text, uuid, integer) to service_role;

create or replace function public.release_monitoria_cron_lease(
  p_name text, p_lease_id uuid
) returns boolean language plpgsql security invoker
set search_path = public
as $$
declare v_released boolean;
begin
  if p_name is distinct from 'event-recovery' or p_lease_id is null then return false; end if;
  delete from public.monitoria_cron_leases
    where name = p_name and lease_id = p_lease_id
    returning true into v_released;
  return coalesce(v_released, false);
end;
$$;
revoke all on function public.release_monitoria_cron_lease(text, uuid) from public, anon, authenticated;
grant execute on function public.release_monitoria_cron_lease(text, uuid) to service_role;

-- Justica entre organizacoes: primeiro o evento mais antigo de cada empresa,
-- depois o segundo e assim por diante, sem confundir clientes.
create or replace function public.select_monitoria_recovery_candidates(
  p_stale_before timestamptz, p_limit integer
) returns table (id uuid, organization_id uuid)
language sql stable security invoker
set search_path = public
as $$
  with eligible as (
    select e.id, e.organization_id, e.created_at,
      row_number() over (
        partition by e.organization_id order by e.created_at, e.id
      ) as tenant_lane
    from public.event_ingestions e
    where p_stale_before is not null
      and p_limit between 1 and 32
      and e.evidence_ready_at is not null
      and (
        (e.status = 'queued' and e.updated_at <= p_stale_before)
        or (e.status = 'retry' and e.next_retry_at <= now())
        or (e.status = 'processing' and e.processing_lease_expires_at <= now())
      )
  )
  select e.id, e.organization_id
    from eligible e
    order by e.tenant_lane, e.created_at, e.id
    limit greatest(0, least(coalesce(p_limit, 0), 32));
$$;
revoke all on function public.select_monitoria_recovery_candidates(timestamptz, integer) from public, anon, authenticated;
grant execute on function public.select_monitoria_recovery_candidates(timestamptz, integer) to service_role;
