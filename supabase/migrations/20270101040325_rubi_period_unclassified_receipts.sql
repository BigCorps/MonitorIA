-- Deploy the Rubi reader with explicit unknown-channel handling first.
set local lock_timeout='2s';

-- Refuse to overwrite a newer receipt reader or an unexpected privilege model.
do $guard$
begin
 if not exists(
   select 1 from pg_catalog.pg_proc p
    where p.oid=pg_catalog.to_regprocedure('private.rubi_period_receipt_options(uuid,uuid,text,uuid,date)')
     and not p.prosecdef and p.prorettype='jsonb'::regtype
     and pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p.prosrc,'UTF8')),'hex')
         ='3054a7ec511bada4c2947057988f86d6bd458403000510614138b88da09d1e3c'
 ) then
   raise exception 'rubi_receipt_options_changed';
 end if;
end
$guard$;

create or replace function private.rubi_period_receipt_options(
 p_org uuid,p_module uuid,p_terminal text,p_session uuid,p_day date
) returns jsonb
language plpgsql security invoker set search_path='' set timezone='UTC'
as $options$
declare
 choices jsonb;
begin
 if p_day<date '2026-12-30' or p_day>=(now() at time zone 'America/Sao_Paulo')::date then return '[]'::jsonb; end if;
 with candidates as materialized (
  select f.local_date,f.review_channel,f.sale_id,f.fact,r.revision,r.receipt,r.sale_received_at,m.branch_code,
   (f.fact->>'sourceTransactionAt')::timestamptz as reported
  from public.agent_pdv_modules m
  join public.onii_daily_facts f on f.module_id=m.id
  left join public.agent_pdv_receipts r on r.module_id=m.id and r.sale_id=f.sale_id and r.terminal_id=p_terminal
  where m.id=p_module and m.organization_id=p_org and m.enabled and not m.paused and m.provider='onii'
   and f.local_date between greatest(date '2026-12-30',p_day-1) and p_day
   and f.fact->>'status'='Sucesso'
   -- Only app orders may predate the visit. Unknown is an explicit channel,
   -- never inferred from payment method. Keep the full basket checks below.
   and (f.review_channel='ecommerce' or (f.local_date=p_day and (
    f.review_channel='tef' or (
     f.review_channel='unknown' and m.config->>'kind'='onii_daily_file_v1'
     and m.config->'oniiVisitReview' @> '{"version":1,"enabled":true}'::jsonb
     -- Validate the visit again inside the private reader. An opaque session
     -- identifier alone must not qualify an unclassified payment.
     and exists (
      select 1 from public.operational_sessions visit
      where visit.id=p_session and visit.organization_id=m.organization_id and visit.site_id=m.site_id
       and visit.status in ('completed','closed_by_inactivity') and visit.session_type in ('visitor_stay','customer_service')
       and visit.ended_at>visit.started_at
       and (visit.started_at at time zone 'America/Sao_Paulo')::date=p_day
       and (visit.ended_at at time zone 'America/Sao_Paulo')::date=p_day
     )
     and r.receipt->'hasPaymentRecord'='true'::jsonb and r.receipt->'isReversed'='false'::jsonb
     and r.receipt->>'cancelledUnits'='0.000' and f.fact->>'paidCents' ~ '^[1-9][0-9]{0,13}$'
    )
   )))
   and (f.fact->>'sourceTransactionAt')::timestamptz>=greatest(m.activated_at,m.sales_visible_from)
   and (r.receipt->>'isReversed') is distinct from 'true'
   and coalesce(r.receipt->>'cancelledUnits','0.000')='0.000'
  limit 1000
 ), detailed as (
  select c.*,
   encode(sha256(convert_to(jsonb_build_array('rubi-owner-v1',p_module,lower(c.sale_id))::text,'UTF8')),'hex') as owner_ref,
   encode(sha256(convert_to(jsonb_build_array('rubi-choice-v1',p_module,p_terminal,p_session,c.local_date,
    c.sale_id,c.review_channel,c.fact,c.revision,c.receipt)::text,'UTF8')),'hex') as choice_key,
   b.lines,b.valid,b.whole,b.milli
  from candidates c
  cross join lateral (
   select jsonb_agg(jsonb_build_object('name',x.line->>'name','quantityMilli',x.line->>'quantityMilli',
     'occurrences',x.line->'occurrences') order by x.pos) as lines,
    bool_and(coalesce(
     jsonb_typeof(x.line->'name')='string' and char_length(x.line->>'name') between 1 and 200
     and btrim(x.line->>'name')<>'' and x.line->>'name' !~ '[[:cntrl:]]'
     and jsonb_typeof(x.line->'quantityMilli')='string' and x.line->>'quantityMilli' ~ '^[1-9][0-9]{0,11}$'
     and jsonb_typeof(x.line->'occurrences')='number' and x.line->>'occurrences' ~ '^([1-9][0-9]{0,3}|10000)$',false)) as valid,
    bool_and((x.line->>'quantityMilli')::numeric % 1000=0) as whole,
    sum((x.line->>'quantityMilli')::numeric*(x.line->>'occurrences')::numeric) as milli
   from jsonb_array_elements(case when jsonb_typeof(c.fact->'items')='array' and
    jsonb_array_length(c.fact->'items') between 1 and 200 then c.fact->'items' else '[]'::jsonb end)
    with ordinality as x(line,pos)
  ) b
 ), eligible as (
  select d.*,
   coalesce(
    d.sale_id ~ '^[A-Fa-f0-9]{24}$' and d.sale_id=d.fact->>'sourceSaleId'
    and d.reported=d.sale_received_at and (d.reported at time zone 'America/Sao_Paulo')::date=d.local_date
    and d.revision>0 and d.receipt->>'saleId'=d.sale_id and d.receipt->>'source'='onii'
    and d.receipt->>'terminalId'=p_terminal and d.receipt->>'branchCode'=d.branch_code
    and d.receipt->>'timestampKind'='transaction_reported_gmt_minus_3'
    and d.receipt->>'sourceTransactionAt'=d.fact->>'sourceTransactionAt'
    and d.receipt->'hasPaymentRecord'='true'::jsonb and d.receipt->'isReversed'='false'::jsonb
    and d.receipt->>'cancelledUnits'='0.000' and d.receipt->>'registeredUnits' ~ '^[0-9]{1,11}[.][0-9]{3}$'
    and d.receipt->>'totalAmount' ~ '^[0-9]{1,12}[.][0-9]{2}$'
    and d.fact->>'paidCents' ~ '^(0|[1-9][0-9]{0,13})$'
    and d.fact->>'paidQuantityMilli' ~ '^[1-9][0-9]{0,13}$'
    and d.fact->>'paidQuantityMilli'=d.fact->>'attemptedQuantityMilli'
    and (d.receipt->>'totalAmount')::numeric*100=(d.fact->>'paidCents')::numeric
    and (d.receipt->>'registeredUnits')::numeric*1000=d.milli
    and d.milli=(d.fact->>'paidQuantityMilli')::numeric and d.valid,false) as ok
  from detailed d
 )
 select case when count(*) between 1 and 999 and count(distinct e.owner_ref)=count(*) and bool_and(e.ok)
  then jsonb_agg(jsonb_build_object(
   'key',e.choice_key,'channel',e.review_channel,'at',e.reported,'paidCents',e.fact->>'paidCents',
   'paidQuantityMilli',e.fact->>'paidQuantityMilli','items',e.lines,
   'claimed',coalesce(h.expires_at>clock_timestamp() and k.session_id<>p_session,false),
   'owner',e.owner_ref,'whole',e.whole) order by e.reported,e.choice_key)
  end into choices
 from eligible e
 left join private.rubi_period_receipt_claims k on k.module_id=p_module and k.receipt_ref=e.owner_ref
 left join private.rubi_period_human_reviews h on (h.session_id,h.module_id,h.version)=(k.session_id,k.module_id,k.version);
 if choices is null or octet_length(choices::text)>1048576 then return '[]'::jsonb; end if;
 return choices;
exception when data_exception then
 -- Never send an incomplete basket or lose ordinary manual review on malformed data.
 return '[]'::jsonb;
end $options$;
revoke all on function private.rubi_period_receipt_options(uuid,uuid,text,uuid,date) from public,anon,authenticated;
grant execute on function private.rubi_period_receipt_options(uuid,uuid,text,uuid,date) to service_role;
