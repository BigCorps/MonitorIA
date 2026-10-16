-- Gate OFF: estrutura de claim/lease para evitar workers simultâneos e stale writes.
-- Não aplicar em produção. Não registra cron, não ativa API, não envia avisos.
begin;

alter table public.pdv_legal_sync_checkpoints
  drop constraint if exists pdv_legal_sync_checkpoints_status_check;
alter table public.pdv_legal_sync_checkpoints
  add constraint pdv_legal_sync_checkpoints_status_check
  check (status in ('paused','enabled'));

alter table public.pdv_legal_sync_batches
  drop constraint if exists pdv_legal_sync_batches_state_check;
alter table public.pdv_legal_sync_batches
  add constraint pdv_legal_sync_batches_state_check
  check (state in ('prepared','leased','retry_wait','committed','exhausted'));

alter table public.pdv_legal_sync_batches
  add column if not exists lease_token uuid,
  add column if not exists leased_until timestamptz,
  add column if not exists attempt_count integer not null default 0
    check (attempt_count between 0 and 4),
  add column if not exists retry_after timestamptz not null default '-infinity'::timestamptz,
  add column if not exists failure_code text null
    check (failure_code in ('provider_unavailable','rate_limited','token_expired','invalid_payload','manual_review'));

alter table public.pdv_legal_sync_batches
  add constraint pdv_legal_sync_batches_lease_consistency
  check (
    (state = 'leased' and lease_token is not null and leased_until is not null)
    or
    (state <> 'leased' and lease_token is null and leased_until is null)
  );

-- Segurança por filial: nunca dois lotes simultâneos da mesma organização+filial.
create unique index if not exists pdv_legal_one_lease_per_branch_idx
  on public.pdv_legal_sync_batches(organization_id,branch_code)
  where state='leased';

create or replace function public.pdv_legal_claim_batch(
  p_organization_id uuid, p_branch_code text, p_lease_seconds integer default 90
) returns table(out_batch_id uuid,out_lease_token uuid,out_window_from timestamptz,
                out_window_to timestamptz,out_attempt_count integer)
language plpgsql security invoker set search_path = ''
as $pdv$
declare
  run_status text;
  chosen_id uuid;
  oldest record;
  now_at timestamptz;
begin
  if p_organization_id is null or p_branch_code is null or
     length(p_branch_code) not between 1 and 30 or
     p_lease_seconds not between 30 and 300 then
    return;
  end if;
  -- Serializa pedidos na MESMA filial, sem manter lock durante HTTP.
  select cp.status into run_status
  from public.pdv_legal_sync_checkpoints cp
  where cp.organization_id=p_organization_id and cp.branch_code=p_branch_code
  for update;
  if run_status is distinct from 'enabled' or not exists (
    select 1 from public.pdv_legal_connections c
    where c.organization_id=p_organization_id and c.status='paused'
  ) or not exists (
    select 1 from public.pdv_legal_read_budgets budget
    where budget.organization_id=p_organization_id and budget.enabled=true
  ) then return; end if;

  now_at := clock_timestamp();
  if exists (
    select 1 from public.pdv_legal_sync_batches b
    where b.organization_id=p_organization_id and b.branch_code=p_branch_code
      and b.state='leased' and b.leased_until > now_at
  ) then return; end if;

  -- Nunca pular o lote mais antigo não concluído. Isso impediria reparar
  -- uma lacuna após offline/429 e poderia avançar o checkpoint indevidamente.
  select b.id,b.state,b.attempt_count,b.retry_after,b.leased_until
    into oldest
  from public.pdv_legal_sync_batches b
  where b.organization_id=p_organization_id and b.branch_code=p_branch_code
    and b.state <> 'committed'
  order by b.window_from, b.created_at, b.id
  for update limit 1;
  if not found then return; end if;

  if oldest.state='exhausted' then return; end if;
  if oldest.attempt_count >= 4 then
    if oldest.state='leased' and oldest.leased_until > now_at then return; end if;
    update public.pdv_legal_sync_batches b
      set state='exhausted',lease_token=null,leased_until=null,
          failure_code='manual_review'
      where b.id=oldest.id and b.organization_id=p_organization_id;
    return;
  end if;
  if oldest.state='leased' and oldest.leased_until > now_at then return; end if;
  if oldest.state='retry_wait' and oldest.retry_after > now_at then return; end if;
  chosen_id := oldest.id;

  return query
    update public.pdv_legal_sync_batches b
       set state='leased', lease_token=gen_random_uuid(),
           leased_until=clock_timestamp()+ (p_lease_seconds * interval '1 second'),
           attempt_count=b.attempt_count+1, failure_code=null
     where b.id=chosen_id and b.organization_id=p_organization_id
     returning b.id,b.lease_token,b.window_from,b.window_to,b.attempt_count;
end;
$pdv$;

create or replace function public.pdv_legal_renew_batch_lease(
  p_organization_id uuid, p_batch_id uuid, p_lease_token uuid,
  p_lease_seconds integer default 90
) returns boolean
language plpgsql security invoker set search_path = ''
as $pdv$
begin
  if p_organization_id is null or p_batch_id is null or p_lease_token is null
     or p_lease_seconds not between 30 and 300 then return false; end if;
  update public.pdv_legal_sync_batches b
    set leased_until=clock_timestamp()+p_lease_seconds * interval '1 second'
    where b.id=p_batch_id and b.organization_id=p_organization_id
      and b.state='leased' and b.lease_token=p_lease_token
      and b.leased_until > clock_timestamp();
  return found;
end;
$pdv$;

create or replace function public.pdv_legal_release_failed_batch(
  p_organization_id uuid, p_batch_id uuid, p_lease_token uuid,
  p_failure_code text, p_delay_seconds integer default 60
) returns boolean
language plpgsql security invoker set search_path = ''
as $pdv$
begin
  if p_organization_id is null or p_batch_id is null or p_lease_token is null
     or p_failure_code not in ('provider_unavailable','rate_limited','token_expired','invalid_payload','manual_review')
     or p_delay_seconds not between 30 and 3600 then return false; end if;
  update public.pdv_legal_sync_batches b
    set state=case when p_failure_code in ('invalid_payload','manual_review','token_expired') or attempt_count >= 4 then 'exhausted' else 'retry_wait' end,
        lease_token=null, leased_until=null,
        failure_code=p_failure_code,
        retry_after=clock_timestamp() + p_delay_seconds * interval '1 second'
    where b.id=p_batch_id and b.organization_id=p_organization_id
      and b.state='leased' and b.lease_token=p_lease_token
      and b.leased_until > clock_timestamp();
  return found;
end;
$pdv$;

-- O RPC antigo não verificava o token do lease. Removê-lo evita bypass.
drop function public.pdv_legal_commit_prepared_batch(uuid,text,uuid,jsonb,jsonb);

create or replace function public.pdv_legal_commit_prepared_batch(
  p_organization_id uuid, p_branch_code text, p_batch_id uuid,
  p_lease_token uuid, p_sales jsonb, p_items jsonb
) returns integer
language plpgsql security invoker set search_path = ''
as $pdv$
declare
  batch record;
  sale jsonb;
  item jsonb;
  count_sales integer := 0;
begin
  if p_organization_id is null or p_batch_id is null or p_lease_token is null or
      p_branch_code is null or length(p_branch_code) not between 1 and 30 or
      jsonb_typeof(p_sales) is distinct from 'array' or
      jsonb_typeof(p_items) is distinct from 'array' or
      jsonb_array_length(p_sales) > 500 or
      jsonb_array_length(p_items) > 3000 then
    raise exception 'pdv_batch_input_invalid';
  end if;

  select id, window_to into batch
  from public.pdv_legal_sync_batches
  where id = p_batch_id and organization_id = p_organization_id
    and branch_code = p_branch_code and state = 'leased'
    and lease_token = p_lease_token and leased_until > clock_timestamp()
  for update;
  if not found then raise exception 'pdv_batch_lease_invalid'; end if;

  -- A mesma venda pode reaparecer em janelas sobrepostas: substituir itens
  -- junto com o cabeçalho dentro da MESMA transação, sem deixar itens antigos.
  for sale in select value from jsonb_array_elements(p_sales) as e(value) loop
    if sale->>'organization_id' is distinct from p_organization_id::text
      or sale->>'branch_code' is distinct from p_branch_code
      or coalesce(length(sale->>'terminal_id'),0) not between 1 and 60
      or coalesce(length(sale->>'sale_id'),0) not between 1 and 120
      or (sale->>'opened_at' is not null and
            (sale->>'opened_at') !~ '([zZ]|[+-][0-9]{2}:[0-9]{2})$')
      or (sale->>'received_at' is not null and
            (sale->>'received_at') !~ '([zZ]|[+-][0-9]{2}:[0-9]{2})$')
      or (sale->>'reversed_at' is not null and
            (sale->>'reversed_at') !~ '([zZ]|[+-][0-9]{2}:[0-9]{2})$')
    then raise exception 'pdv_batch_sale_scope_or_time_invalid'; end if;

    insert into public.pdv_legal_sale_records(
      organization_id, branch_code, terminal_id, sale_id,
      opened_at, received_at, reversed_at, has_item_cancellation,
      is_reversed, has_payment_record, total_amount, cancelled_amount,
      registered_units, cancelled_units, synced_at
    ) values (
      p_organization_id, p_branch_code, sale->>'terminal_id', sale->>'sale_id',
      (sale->>'opened_at')::timestamptz,
      (sale->>'received_at')::timestamptz,
      (sale->>'reversed_at')::timestamptz,
      (sale->>'has_item_cancellation')::boolean,
      (sale->>'is_reversed')::boolean,
      (sale->>'has_payment_record')::boolean,
      (sale->>'total_amount')::numeric,
      (sale->>'cancelled_amount')::numeric,
      (sale->>'registered_units')::numeric,
      (sale->>'cancelled_units')::numeric,
      clock_timestamp()
    )
    on conflict (organization_id, branch_code, terminal_id, sale_id)
    do update set
      opened_at=excluded.opened_at, received_at=excluded.received_at,
      reversed_at=excluded.reversed_at,
      has_item_cancellation=excluded.has_item_cancellation,
      is_reversed=excluded.is_reversed,
      has_payment_record=excluded.has_payment_record,
      total_amount=excluded.total_amount,
      cancelled_amount=excluded.cancelled_amount,
      registered_units=excluded.registered_units,
      cancelled_units=excluded.cancelled_units,
      synced_at=excluded.synced_at;

    delete from public.pdv_legal_sale_items
    where organization_id=p_organization_id and branch_code=p_branch_code
      and terminal_id=sale->>'terminal_id' and sale_id=sale->>'sale_id';
    count_sales := count_sales + 1;
  end loop;

  for item in select value from jsonb_array_elements(p_items) as e(value) loop
    if item->>'organization_id' is distinct from p_organization_id::text
       or item->>'branch_code' is distinct from p_branch_code
       or not exists (
         select 1 from jsonb_array_elements(p_sales) as s(value)
         where s.value->>'terminal_id' = item->>'terminal_id'
           and s.value->>'sale_id' = item->>'sale_id'
       )
       or (item->>'moved_at' is not null and
          (item->>'moved_at') !~ '([zZ]|[+-][0-9]{2}:[0-9]{2})$')
       or (item->>'cancelled_at' is not null and
          (item->>'cancelled_at') !~ '([zZ]|[+-][0-9]{2}:[0-9]{2})$')
    then raise exception 'pdv_batch_item_scope_or_time_invalid'; end if;
    insert into public.pdv_legal_sale_items(
      organization_id,branch_code,terminal_id,sale_id,line_position,
      product_code,sale_reference,quantity,is_cancelled,moved_at,cancelled_at
    ) values (
      p_organization_id,p_branch_code,item->>'terminal_id',item->>'sale_id',
      (item->>'line_position')::integer,
      item->>'product_code',item->>'sale_reference',
      (item->>'quantity')::numeric,(item->>'is_cancelled')::boolean,
      (item->>'moved_at')::timestamptz,(item->>'cancelled_at')::timestamptz
    );
  end loop;

  insert into public.pdv_legal_sync_checkpoints(
    organization_id,branch_code,status,last_successful_at
  ) values (p_organization_id,p_branch_code,'paused',batch.window_to)
  on conflict (organization_id,branch_code) do update
  set last_successful_at = greatest(
        public.pdv_legal_sync_checkpoints.last_successful_at,
        excluded.last_successful_at
      ),
      updated_at=clock_timestamp();

  update public.pdv_legal_sync_batches
  set state='committed', lease_token=null, leased_until=null
  where id = p_batch_id and organization_id=p_organization_id
    and lease_token=p_lease_token;
  return count_sales;
end;
$pdv$;

revoke all on function public.pdv_legal_commit_prepared_batch(uuid,text,uuid,uuid,jsonb,jsonb)
 from public, anon, authenticated;
grant execute on function public.pdv_legal_commit_prepared_batch(uuid,text,uuid,uuid,jsonb,jsonb)
 to service_role;

-- As funções são API interna do service_role (sem exposição ao cliente).
revoke all on function public.pdv_legal_claim_batch(uuid,text,integer)
  from public, anon, authenticated;
revoke all on function public.pdv_legal_renew_batch_lease(uuid,uuid,uuid,integer)
  from public, anon, authenticated;
revoke all on function public.pdv_legal_release_failed_batch(uuid,uuid,uuid,text,integer)
  from public, anon, authenticated;
grant execute on function public.pdv_legal_claim_batch(uuid,text,integer) to service_role;
grant execute on function public.pdv_legal_renew_batch_lease(uuid,uuid,uuid,integer) to service_role;
grant execute on function public.pdv_legal_release_failed_batch(uuid,uuid,uuid,text,integer)
  to service_role;
commit;
