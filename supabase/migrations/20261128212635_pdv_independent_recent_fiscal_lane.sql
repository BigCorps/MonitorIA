BEGIN;
ALTER TABLE public.pdv_legal_sync_batches ADD COLUMN sync_lane text NOT NULL DEFAULT 'history'
  CHECK (sync_lane IN ('history','recent'));
ALTER TABLE public.pdv_legal_sync_checkpoints ADD COLUMN last_recent_successful_at timestamptz;
CREATE INDEX pdv_legal_sync_batches_lane_created_idx ON public.pdv_legal_sync_batches
  (organization_id,branch_code,sync_lane,created_at DESC);
CREATE OR REPLACE FUNCTION public.pdv_legal_claim_batch(p_organization_id uuid, p_branch_code text, p_lease_seconds integer DEFAULT 90)
 RETURNS TABLE(out_batch_id uuid, out_lease_token uuid, out_window_from timestamp with time zone, out_window_to timestamp with time zone, out_attempt_count integer)
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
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
    and b.sync_lane='history' and b.state <> 'committed'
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
$function$;

CREATE OR REPLACE FUNCTION public.pdv_legal_commit_prepared_batch(p_organization_id uuid, p_branch_code text, p_batch_id uuid, p_lease_token uuid, p_sales jsonb, p_items jsonb)
 RETURNS integer
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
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

  select id, window_to, sync_lane into batch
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
       or coalesce(jsonb_typeof(item->'product_name'),'null') not in ('null','string')
       or coalesce(length(item->>'product_name'),0)>150
       or (item->>'moved_at' is not null and
          (item->>'moved_at') !~ '([zZ]|[+-][0-9]{2}:[0-9]{2})$')
       or (item->>'cancelled_at' is not null and
          (item->>'cancelled_at') !~ '([zZ]|[+-][0-9]{2}:[0-9]{2})$')
    then raise exception 'pdv_batch_item_scope_or_time_invalid'; end if;
    insert into public.pdv_legal_sale_items(
      organization_id,branch_code,terminal_id,sale_id,line_position,
      product_code,sale_reference,product_name,quantity,is_cancelled,moved_at,cancelled_at
    ) values (
      p_organization_id,p_branch_code,item->>'terminal_id',item->>'sale_id',
      (item->>'line_position')::integer,
      item->>'product_code',item->>'sale_reference',item->>'product_name',
      (item->>'quantity')::numeric,(item->>'is_cancelled')::boolean,
      (item->>'moved_at')::timestamptz,(item->>'cancelled_at')::timestamptz
    );
  end loop;

  if batch.sync_lane='recent' then
    update public.pdv_legal_sync_checkpoints
       set last_recent_successful_at=greatest(last_recent_successful_at,batch.window_to),
           updated_at=clock_timestamp()
     where organization_id=p_organization_id and branch_code=p_branch_code;
    if not found then raise exception 'pdv_batch_checkpoint_missing'; end if;
  else
  insert into public.pdv_legal_sync_checkpoints(
    organization_id,branch_code,status,last_successful_at
  ) values (p_organization_id,p_branch_code,'paused',batch.window_to)
  on conflict (organization_id,branch_code) do update
  set last_successful_at = greatest(
        public.pdv_legal_sync_checkpoints.last_successful_at,
        excluded.last_successful_at
      ),
      updated_at=clock_timestamp();
  end if;

  update public.pdv_legal_sync_batches
  set state='committed', lease_token=null, leased_until=null
  where id = p_batch_id and organization_id=p_organization_id
    and lease_token=p_lease_token;
  return count_sales;
end;
$function$;

CREATE OR REPLACE FUNCTION public.pdv_legal_claim_recent_batch(
  p_organization_id uuid,p_branch_code text,p_lease_seconds integer DEFAULT 90)
RETURNS TABLE(out_batch_id uuid,out_lease_token uuid,out_window_from timestamptz,out_window_to timestamptz,out_attempt_count integer)
LANGUAGE plpgsql SET search_path TO '' AS $function$
DECLARE
  cp record;
  previous record;
  now_at timestamptz;
  from_at timestamptz;
  to_at timestamptz;
  new_id uuid;
BEGIN
  IF p_organization_id IS NULL OR p_branch_code IS NULL
    OR length(p_branch_code) NOT BETWEEN 1 AND 30 OR p_lease_seconds NOT BETWEEN 30 AND 300 THEN RETURN; END IF;
  SELECT c.status,c.activation_started_at,c.last_successful_at INTO cp
    FROM public.pdv_legal_sync_checkpoints c
   WHERE c.organization_id=p_organization_id AND c.branch_code=p_branch_code FOR UPDATE;
  IF NOT FOUND OR cp.status IS DISTINCT FROM 'enabled' OR cp.activation_started_at IS NULL
     OR NOT EXISTS(SELECT 1 FROM public.pdv_legal_connections c
       WHERE c.organization_id=p_organization_id AND c.status='paused')
     OR NOT EXISTS(SELECT 1 FROM public.pdv_legal_read_budgets b
       WHERE b.organization_id=p_organization_id AND b.enabled=true) THEN RETURN; END IF;
  now_at:=clock_timestamp();
  IF coalesce(cp.last_successful_at,cp.activation_started_at)>=now_at-interval '10 minutes' THEN RETURN; END IF;
  -- Mutual exclusion across both lanes, preserving fencing and the shared rate budget.
  IF EXISTS(SELECT 1 FROM public.pdv_legal_sync_batches b
     WHERE b.organization_id=p_organization_id AND b.branch_code=p_branch_code
       AND b.state='leased' AND b.leased_until>now_at) THEN RETURN; END IF;
  SELECT b.state,b.created_at,b.retry_after,b.failure_code INTO previous
    FROM public.pdv_legal_sync_batches b
   WHERE b.organization_id=p_organization_id AND b.branch_code=p_branch_code AND b.sync_lane='recent'
   ORDER BY b.created_at DESC,b.id DESC LIMIT 1;
  IF FOUND AND previous.state<>'committed' AND
    (previous.retry_after>now_at OR previous.created_at>now_at-
      CASE WHEN previous.failure_code IN ('token_expired','invalid_payload','manual_review')
           THEN interval '30 minutes' ELSE interval '5 minutes' END) THEN RETURN; END IF;
  to_at:=date_trunc('minute',now_at)-interval '1 minute';
  from_at:=greatest(cp.activation_started_at,to_at-interval '6 minutes');
  IF to_at<=from_at THEN RETURN; END IF;
  -- Old recent attempts are audit records, not the contiguous recovery cursor.
  UPDATE public.pdv_legal_sync_batches b SET state='exhausted',
    lease_token=NULL,leased_until=NULL,failure_code=coalesce(b.failure_code,'manual_review')
   WHERE b.organization_id=p_organization_id AND b.branch_code=p_branch_code
     AND b.sync_lane='recent' AND b.state IN ('prepared','retry_wait','leased');
  INSERT INTO public.pdv_legal_sync_batches(organization_id,branch_code,window_from,window_to,sync_lane,state,lease_token,leased_until,attempt_count)
    VALUES(p_organization_id,p_branch_code,from_at,to_at,'recent','leased',gen_random_uuid(),
      now_at+p_lease_seconds*interval '1 second',1)
    ON CONFLICT (organization_id,branch_code,window_from,window_to) DO NOTHING
    RETURNING id INTO new_id;
  IF new_id IS NULL THEN RETURN; END IF;
  RETURN QUERY SELECT b.id,b.lease_token,b.window_from,b.window_to,b.attempt_count
    FROM public.pdv_legal_sync_batches b WHERE b.id=new_id;
END;
$function$;
REVOKE ALL ON FUNCTION public.pdv_legal_claim_recent_batch(uuid,text,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.pdv_legal_claim_recent_batch(uuid,text,integer) TO service_role;
COMMIT;
