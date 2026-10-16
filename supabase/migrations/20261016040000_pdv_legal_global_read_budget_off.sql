-- GATE OFF. Não aplicar automaticamente em qualquer Supabase/Preview.
-- Orçamento por ORGANIZAÇÃO/conta credenciada, compartilhado pelas filiais.
-- A existência desta estrutura NÃO libera autenticação ou consultas externas.
begin;
create table if not exists public.pdv_legal_read_budgets (
  organization_id uuid primary key references public.organizations(id) on delete cascade,
  enabled boolean not null default false,
  min_interval_ms integer not null default 1000
    check (min_interval_ms between 500 and 10000),
  next_allowed_at timestamptz not null default '-infinity'::timestamptz,
  updated_at timestamptz not null default now()
);
alter table public.pdv_legal_read_budgets enable row level security;
revoke all on public.pdv_legal_read_budgets from public, anon, authenticated;
grant all on public.pdv_legal_read_budgets to service_role;

-- Este RPC roda no contexto de service_role (SECURITY INVOKER).
-- SELECT FOR UPDATE serializa servidores concorrentes no mesmo orçamento.
-- Sem linha explicitamente habilitada ou sem conexão, retorna false (fail closed).
-- NÃO habilitar a tabela em produção sem autorização e limite oficial.
create or replace function public.pdv_legal_try_reserve_read_slot(p_organization_id uuid)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $pdv$
declare
  budget record;
  instant timestamptz;
begin
  if p_organization_id is null or not exists (
    select 1 from public.pdv_legal_connections c
    where c.organization_id = p_organization_id
  ) then
    return false;
  end if;

  select b.enabled, b.min_interval_ms, b.next_allowed_at
    into budget
    from public.pdv_legal_read_budgets b
    where b.organization_id = p_organization_id
    for update;
  if not found or not budget.enabled then
    return false;
  end if;

  instant := clock_timestamp();
  if instant < budget.next_allowed_at then
    return false;
  end if;

  update public.pdv_legal_read_budgets b
  set next_allowed_at = instant + (budget.min_interval_ms * interval '1 millisecond'),
      updated_at = instant
  where b.organization_id = p_organization_id;
  return true;
end;
$pdv$;
revoke all on function public.pdv_legal_try_reserve_read_slot(uuid)
  from public, anon, authenticated;
grant execute on function public.pdv_legal_try_reserve_read_slot(uuid) to service_role;
commit;
