-- DRAFT for disposable Postgres validation only. Run after sales-file-staging-draft.sql.
-- An Onii transaction timestamp is a matching anchor, not a paid receipt timestamp.
-- Preserve normalized source facts separately from the existing fiscal projection.
begin;
create table public.sales_file_source_receipts (
 module_id uuid not null,
 organization_id uuid not null,
 source_kind text not null check(source_kind='onii_daily_v1'),
 identity text not null check(identity ~ '^onii:[0-9a-f]{64}$'),
 source_sale_id text not null check(length(source_sale_id) between 1 and 120),
 branch_code text not null check(length(branch_code) between 1 and 30),
 terminal_id text not null check(length(terminal_id) between 1 and 60),
 local_date date not null,
 source_transaction_at timestamptz not null check(isfinite(source_transaction_at) and source_transaction_at=date_trunc('milliseconds',source_transaction_at)),
 module_revision bigint not null,
 profile_revision bigint not null,
 binding jsonb not null check(jsonb_typeof(binding)='object'),
 facts jsonb not null check(jsonb_typeof(facts)='object'),
 created_at timestamptz not null default now(),
 primary key(module_id,identity),
 unique(module_id,branch_code,terminal_id,source_sale_id),
 foreign key(module_id,organization_id) references public.sales_file_modules(id,organization_id) on delete cascade,
 foreign key(module_id,organization_id,module_revision,profile_revision) references public.sales_file_module_revisions(module_id,organization_id,module_revision,profile_revision),
 check(local_date=(source_transaction_at at time zone interval '-03:00')::date),
 check(facts->>'identity' is not distinct from identity),
 check(facts->>'sourceSaleId' is not distinct from source_sale_id)
);
create index sales_file_source_receipts_day_idx on public.sales_file_source_receipts(organization_id,module_id,local_date);
alter table public.sales_file_source_receipts enable row level security;
revoke all on public.sales_file_source_receipts from public,anon,authenticated,service_role;
grant select,insert on public.sales_file_source_receipts to service_role;

create function public.sales_file_commit_onii_snapshot(
 p_actor uuid,p_org uuid,p_module uuid,p_module_revision bigint,p_profile_revision bigint,p_binding jsonb,p_snapshot jsonb
) returns jsonb language plpgsql security invoker set search_path=pg_catalog as $$
declare ctx jsonb; p jsonb; x jsonb; it jsonb; prior public.sales_file_source_receipts%rowtype;
 day date; at_value timestamptz; n integer; duplicates integer:=0; conflicts integer:=0; missing integer:=0; inserted integer:=0;
 qty numeric; amount numeric; item_qty numeric; item_price numeric; item_total numeric; occurrences numeric; row_count numeric:=0;
begin
 perform 1 from public.sales_file_modules where id=p_module and organization_id=p_org for update;
 if not found then raise exception 'file_import_not_authorized'; end if;
 ctx:=public.sales_file_load_context(p_actor,p_org,p_module);
 p:=ctx->'profile';
 if ctx is null or ctx->>'dailyUploadReady' is distinct from 'true'
  or (ctx->>'moduleRevision')::bigint is distinct from p_module_revision
  or (p->>'revision')::bigint is distinct from p_profile_revision
  or p->>'sourceFormat' is distinct from 'onii_daily_v1'
  or p->>'fileFormat' is distinct from 'xlsx'
  or jsonb_array_length(ctx->'grants')<>1 or ctx->'grants'->0 is distinct from p_binding
  or p_binding->>'branchCode' is distinct from p->>'branchCode' or p_binding->>'terminalId' is distinct from p->>'terminalId'
 then raise exception 'file_import_stale_scope'; end if;
 if coalesce(jsonb_typeof(p_snapshot),'null')<>'object' or p_snapshot-array['version','organizationId','moduleId','branchCode','terminalId','localDate','timestampKind','rows','transactions']<>'{}'::jsonb
  or p_snapshot->>'version' is distinct from '1'
  or p_snapshot->>'organizationId' is distinct from p_org::text or p_snapshot->>'moduleId' is distinct from p_module::text
  or p_snapshot->>'branchCode' is distinct from p_binding->>'branchCode' or p_snapshot->>'terminalId' is distinct from p_binding->>'terminalId'
  or p_snapshot->>'timestampKind' is distinct from 'transaction_reported_gmt_minus_3'
  or coalesce(p_snapshot->>'localDate','') !~ '^\d{4}-\d{2}-\d{2}$'
  or coalesce(jsonb_typeof(p_snapshot->'transactions'),'null')<>'array'
  or coalesce(p_snapshot->>'rows','') !~ '^\d{1,5}$'
  or pg_column_size(p_snapshot)>16000000
 then raise exception 'invalid_onii_snapshot'; end if;
 day:=(p_snapshot->>'localDate')::date;
 n:=jsonb_array_length(p_snapshot->'transactions');
 if n not between 1 and 10000 or (p_snapshot->>'rows')::int not between n and 10000
  or (select count(distinct v->>'identity') from jsonb_array_elements(p_snapshot->'transactions') v)<>n
  or (select count(distinct v->>'sourceSaleId') from jsonb_array_elements(p_snapshot->'transactions') v)<>n
 then raise exception 'invalid_onii_snapshot'; end if;
 -- First validate every transaction, including never-paid attempts. This does
 -- not write fiscal sales, queue jobs, authorize video, or infer missing times.
 for x in select value from jsonb_array_elements(p_snapshot->'transactions') loop
  if coalesce(jsonb_typeof(x),'null')<>'object'
   or x-array['identity','sourceSaleId','sourceTransactionAt','status','reportedCartCents','reportedTotalCents','paidCents','paidQuantityMilli','attemptedQuantityMilli','paymentMethod','reportedPaymentMethod','reportedPrepaidCents','reportedOtherPaymentCents','items','itemCancellationDetails','paymentCompletionAt','cancelledAt','refundedAt']<>'{}'::jsonb
   or coalesce(x->>'identity','') !~ '^onii:[0-9a-f]{64}$'
   or coalesce(length(x->>'sourceSaleId'),0) not between 1 and 120
   or coalesce(x->>'status','') not in ('Sucesso','Cancelada','Recusada')
   or x->>'itemCancellationDetails' is distinct from 'not_reported'
   or x->'paymentCompletionAt' is distinct from 'null'::jsonb or x->'cancelledAt' is distinct from 'null'::jsonb or x->'refundedAt' is distinct from 'null'::jsonb
   or coalesce(x->>'sourceTransactionAt','') !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$'
   or coalesce(x->>'reportedCartCents','') !~ '^\d{1,17}$'
   or coalesce(x->>'reportedTotalCents','') !~ '^\d{1,17}$'
   or coalesce(x->>'reportedPrepaidCents','') !~ '^\d{1,17}$'
   or coalesce(x->>'reportedOtherPaymentCents','') !~ '^\d{1,17}$'
   or coalesce(x->>'attemptedQuantityMilli','') !~ '^\d{1,17}$'
   or coalesce(jsonb_typeof(x->'items'),'null')<>'array'
   or jsonb_array_length(x->'items') not between 1 and 100
  then raise exception 'invalid_onii_transaction'; end if;
  at_value:=(x->>'sourceTransactionAt')::timestamptz;
  if (at_value at time zone interval '-03:00')::date<>day then raise exception 'invalid_onii_day'; end if;
  if x->>'status'='Sucesso' then
   if x->>'paidCents' is distinct from x->>'reportedTotalCents' or x->>'paidQuantityMilli' is distinct from x->>'attemptedQuantityMilli'
    or x->>'paymentMethod' is distinct from x->>'reportedPaymentMethod' or coalesce(x->>'paymentMethod','') not in ('pix','debit','credit','voucher')
    or (x->>'reportedPrepaidCents')::numeric+(x->>'reportedOtherPaymentCents')::numeric<>(x->>'reportedTotalCents')::numeric
    or (x->>'reportedCartCents')::numeric<>(x->>'reportedTotalCents')::numeric
   then raise exception 'invalid_onii_payment'; end if;
  elsif x->'paidCents' is distinct from 'null'::jsonb or x->'paidQuantityMilli' is distinct from 'null'::jsonb or x->'paymentMethod' is distinct from 'null'::jsonb then
   raise exception 'invalid_onii_nonpayment';
  end if;
  qty:=0;amount:=0;
  for it in select value from jsonb_array_elements(x->'items') loop
   if coalesce(jsonb_typeof(it),'null')<>'object'
    or it-array['sku','name','quantityMilli','unitPriceTenThousandths','lineTotalCents','occurrences']<>'{}'::jsonb
    or coalesce(length(it->>'sku'),0) not between 1 and 80 or coalesce(length(it->>'name'),0) not between 1 and 200
    or coalesce(it->>'quantityMilli','') !~ '^\d{1,14}$'
    or coalesce(it->>'unitPriceTenThousandths','') !~ '^\d{1,15}$'
    or coalesce(it->>'lineTotalCents','') !~ '^\d{1,13}$'
    or coalesce(it->>'occurrences','') !~ '^\d{1,5}$'
   then raise exception 'invalid_onii_item'; end if;
   item_qty:=(it->>'quantityMilli')::numeric;item_price:=(it->>'unitPriceTenThousandths')::numeric;item_total:=(it->>'lineTotalCents')::numeric;occurrences:=(it->>'occurrences')::numeric;
   if item_qty<=0 or occurrences not between 1 and 10000 or item_qty*item_price<>item_total*100000 or (occurrences>1 and item_total=0)
   then raise exception 'invalid_onii_item_totals'; end if;
   qty:=qty+item_qty*occurrences;amount:=amount+item_total*occurrences;row_count:=row_count+occurrences;
  end loop;
  if qty<>(x->>'attemptedQuantityMilli')::numeric or amount<>(x->>'reportedCartCents')::numeric then raise exception 'invalid_onii_cart'; end if;
  select * into prior from public.sales_file_source_receipts where module_id=p_module and organization_id=p_org
   and branch_code=p_binding->>'branchCode' and terminal_id=p_binding->>'terminalId' and source_sale_id=x->>'sourceSaleId';
  if found then
   if prior.identity=x->>'identity' and prior.local_date=day and prior.binding=p_binding and prior.facts=x then duplicates:=duplicates+1;
   else conflicts:=conflicts+1; end if;
  elsif exists(select 1 from public.sales_file_source_receipts r where r.module_id=p_module and r.identity=x->>'identity') then conflicts:=conflicts+1;
  end if;
 end loop;
 if row_count<>(p_snapshot->>'rows')::numeric then raise exception 'invalid_onii_row_count'; end if;
 -- Full day cumulative re-export: an absent previous identity is not deletion.
 select count(*) into missing from public.sales_file_source_receipts r
 where r.organization_id=p_org and r.module_id=p_module and r.local_date=day
 and not exists(select 1 from jsonb_array_elements(p_snapshot->'transactions') v where v->>'identity'=r.identity);
 if conflicts>0 or missing>0 then return jsonb_build_object('inserted',0,'duplicates',duplicates,'conflicts',conflicts,'missing',missing,'blocked',n-duplicates-conflicts); end if;
 for x in select value from jsonb_array_elements(p_snapshot->'transactions') loop
  if not exists(select 1 from public.sales_file_source_receipts r where r.module_id=p_module and r.identity=x->>'identity') then
   insert into public.sales_file_source_receipts(module_id,organization_id,source_kind,identity,source_sale_id,branch_code,terminal_id,local_date,source_transaction_at,module_revision,profile_revision,binding,facts)
   values(p_module,p_org,'onii_daily_v1',x->>'identity',x->>'sourceSaleId',p_binding->>'branchCode',p_binding->>'terminalId',day,(x->>'sourceTransactionAt')::timestamptz,p_module_revision,p_profile_revision,p_binding,x);
   inserted:=inserted+1;
  end if;
 end loop;
 return jsonb_build_object('inserted',inserted,'duplicates',duplicates,'conflicts',0,'missing',0,'blocked',0);
end; $$;
revoke all on function public.sales_file_commit_onii_snapshot(uuid,uuid,uuid,bigint,bigint,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.sales_file_commit_onii_snapshot(uuid,uuid,uuid,bigint,bigint,jsonb,jsonb) to service_role;
commit;
