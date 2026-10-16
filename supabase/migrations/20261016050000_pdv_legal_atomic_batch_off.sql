-- GATE OFF: função transacional preparada, sem cron, worker ou chamadas externas.
-- Não aplicar em produção sem autorização de migration separada.
begin;
alter table public.pdv_legal_sync_batches
  drop constraint if exists pdv_legal_sync_batches_state_check;
alter table public.pdv_legal_sync_batches
  add constraint pdv_legal_sync_batches_state_check
  check (state in ('prepared','committed'));

create or replace function public.pdv_legal_commit_prepared_batch(
  p_organization_id uuid, p_branch_code text, p_batch_id uuid,
  p_sales jsonb, p_items jsonb
) returns integer
language plpgsql security invoker set search_path = ''
as $pdv$
declare
  batch record;
  sale jsonb;
  item jsonb;
  count_sales integer := 0;
begin
  if p_organization_id is null or p_batch_id is null or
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
    and branch_code = p_branch_code and state = 'prepared'
  for update;
  if not found then raise exception 'pdv_batch_not_prepared'; end if;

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
  set state='committed'
  where id = p_batch_id and organization_id=p_organization_id;
  return count_sales;
end;
$pdv$;

revoke all on function public.pdv_legal_commit_prepared_batch(uuid,text,uuid,jsonb,jsonb)
 from public, anon, authenticated;
grant execute on function public.pdv_legal_commit_prepared_batch(uuid,text,uuid,jsonb,jsonb)
 to service_role;
commit;
