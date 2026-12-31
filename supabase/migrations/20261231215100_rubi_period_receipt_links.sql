-- Manual, period-wide evidence only. The existing review history keeps an
-- immutable snapshot of the chosen opaque references, counts, actor and source.
-- No change to any fiscal fact, payment, event verdict, model or visit authority.
set local lock_timeout='2s';

alter table private.rubi_period_human_reviews
 add column receipt_links text[] not null default '{}'::text[],
 add column units_comparable boolean not null default false,
 add constraint rubi_period_linked_units check (
  (cardinality(receipt_links)=0 and not units_comparable) or
  (cardinality(receipt_links) between 1 and 32 and visual_units is not null and decision in ('checked','recheck'))
 );

-- Only current ownership is mutable. The PK prevents double consumption even
-- in a race between different periods or report dates. The FK carries forward
-- the existing event/session deletion cascades and bounded retention policy.
create table private.rubi_period_receipt_claims (
 module_id uuid not null,
 receipt_ref text not null check (receipt_ref ~ '^[a-f0-9]{64}$'),
 session_id uuid not null,
 version integer not null,
 primary key(module_id,receipt_ref),
 foreign key(session_id,module_id,version)
  references private.rubi_period_human_reviews(session_id,module_id,version) on delete cascade
);
create index rubi_period_receipt_owner on private.rubi_period_receipt_claims(session_id,module_id,version);
alter table private.rubi_period_receipt_claims enable row level security;
revoke all on private.rubi_period_receipt_claims from public,anon,authenticated,service_role;
grant select,insert,delete on private.rubi_period_receipt_claims to service_role;

-- A choice requires the imported success AND the corresponding current,
-- regular receipt on the approved terminal. A prior-day app order is eligible
-- for review from Dec 30 onward. No comparison with the time of the visit.
-- A session-bound key changes with its exact fact/receipt. A separate private
-- reference remains stable across corrections for exclusive ownership.
create function private.rubi_period_receipt_options(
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
   and (f.local_date=p_day or f.review_channel='ecommerce')
   and f.review_channel in ('tef','ecommerce') and f.fact->>'status'='Sucesso'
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

-- Keep a single validation and write path for all three RPC generations.
create function private.rubi_period_linked_review_core(
 p_org uuid,p_site uuid,p_general uuid,p_checkout uuid,p_module uuid,p_terminal text,p_profile uuid,
 p_actor uuid,p_session uuid,p_day date,p_start timestamptz,p_end timestamptz,p_scope text,
 p_expected text,p_version integer,p_decision text,p_units integer,p_taken integer,p_returned integer,p_links text[],p_comparable boolean,p_api integer
) returns jsonb
language plpgsql security invoker set search_path='' set timezone='UTC' set lock_timeout='1500ms'
as $review$
declare
 s public.operational_sessions%rowtype;
 prev private.rubi_period_human_reviews%rowtype;
 save boolean:=p_decision is not null;
 total integer; visible integer; anchor uuid; expiry timestamptz;
 facts text; evidence text; revision text; reviewer text; module_revision bigint;
 current_version integer:=0; unchanged boolean:=false;
 opts jsonb:='[]'::jsonb;
 selected_links text[]:='{}'::text[];
 selected_refs text[];
 occupied boolean;
 all_whole boolean;
begin
 if p_scope is null or p_scope !~ '^[0-9a-f]{64}$' or p_day is null
    or p_day >= (now() at time zone 'America/Sao_Paulo')::date or p_general=p_checkout
    or p_start is null or p_end is null or p_end<=p_start or p_end>now()
    or (p_start at time zone 'America/Sao_Paulo')::date<>p_day
    or (p_end at time zone 'America/Sao_Paulo')::date<>p_day
    or p_start+interval '168 hours'<=clock_timestamp() then return null; end if;
 if p_api is null or p_api not in (1,2,3) or p_comparable is null
    or ((p_api=1 or not save) and (p_taken is not null or p_returned is not null))
    or (not save and (p_links is not null or p_comparable))
    then return null; end if;
 if save then
  if p_links is null or cardinality(p_links)>32
   or (cardinality(p_links)=0 and p_comparable)
   or (cardinality(p_links)>0 and (p_api<>3 or p_units is null or p_decision not in ('checked','recheck')
     or array_ndims(p_links)<>1 or exists(select 1 from unnest(p_links) as v where v is null or v !~ '^[a-f0-9]{64}$')))
   then return null; end if;
  selected_links:=array(select distinct k from unnest(p_links) as k order by k);
  if cardinality(selected_links)<>cardinality(p_links) then return null; end if;
 end if;
 if save and (p_decision not in ('checked','recheck','unclear','reopened')
    or p_expected is null or p_expected !~ '^[0-9a-f]{64}$' or p_version is null or p_version<0
    or (p_decision not in ('checked','recheck') and num_nonnulls(p_units,p_taken,p_returned)>0)
    or p_units not between 0 and 9999 or p_taken not between 0 and 9999 or p_returned not between 0 and 9999)
    then return null; end if;
 -- Same member rule as review_monitoria_event. Server-only invoker receives
 -- the verified Auth principal, never an ID from the action form.
 if not exists(select 1 from public.organization_members where organization_id=p_org and user_id=p_actor)
 then return null; end if;
 if save then
  -- Serialize with the existing daily importer, which takes FOR UPDATE on
  -- this exact module. Never lock a different tenant or hold locks on view.
  perform 1 from public.agent_pdv_modules where id=p_module and organization_id=p_org and site_id=p_site for share;
  if not found then return null; end if;
  perform 1 from public.operational_sessions where id=p_session and organization_id=p_org
   and site_id=p_site and camera_id=p_general for update;
  if not found then return null; end if;
  perform 1 from public.operational_session_events c join public.events e on c.event_id=e.id
   where c.session_id=p_session and c.organization_id=p_org and e.organization_id=p_org
   and e.site_id=p_site and e.camera_id=p_general order by e.id for share of c,e;
  if not found then return null; end if;
 end if;
 select m.revision into module_revision from public.agent_pdv_modules m
 join public.agent_pdv_terminals t on t.module_id=m.id and t.terminal_id=p_terminal and t.camera_id=p_checkout
 where m.id=p_module and m.organization_id=p_org and m.site_id=p_site and m.provider='onii'
 and m.enabled and not m.paused and m.activated_at<=p_start and (m.sales_visible_from is null or m.sales_visible_from<=p_start) and m.config->>'kind'='onii_daily_file_v1'
 and m.config->'oniiVisitReview' @> '{"version":1,"enabled":true}'::jsonb;
 if not found then return null; end if;
 select * into s from public.operational_sessions where id=p_session and organization_id=p_org and site_id=p_site
  and camera_id=p_general and started_at=p_start and ended_at=p_end and chapter_count between 1 and 128
  and status in ('completed','closed_by_inactivity') and session_type in ('visitor_stay','customer_service');
 if not found then return null; end if;
 select count(*), (array_agg(e.id order by e.expires_at,e.id))[1],least(min(e.expires_at),p_start+interval '168 hours'),
  encode(sha256(convert_to(jsonb_agg(jsonb_build_array(c.id,c.event_id,c.chapter_order,c.chapter_type,e.profile_version,
   e.started_at,e.ended_at,e.human_verdict,e.corrected_event_type,e.updated_at) order by c.chapter_order,c.id)::text,'UTF8')),'hex')
 into visible,anchor,expiry,evidence
 from public.operational_session_events c join public.events e on c.event_id=e.id and e.operational_session_id=c.session_id
 where c.organization_id=p_org and c.session_id=p_session and e.organization_id=p_org and e.site_id=p_site
 and e.camera_id=p_general and e.profile_id=p_profile and e.deleted_at is null and e.expires_at>clock_timestamp()
 and e.human_verdict is distinct from 'irrelevant';
 if visible<>s.chapter_count or anchor is null or expiry<=clock_timestamp() then return null; end if;
 -- Include every row and the actual receipt revision, not just the latest
 -- import timestamp or number of orders. No fact or sale ID is stored or returned.
 select count(*),encode(sha256(convert_to(string_agg(encode(sha256(convert_to(
   jsonb_build_array(f.sale_id,f.review_channel,f.fact,r.revision,r.receipt)::text,'UTF8')),'hex'),'' order by f.sale_id),'UTF8')),'hex')
 into total,facts from public.onii_daily_facts f left join public.agent_pdv_receipts r
 on r.module_id=f.module_id and r.sale_id=f.sale_id and r.terminal_id=p_terminal
 where f.module_id=p_module and f.local_date=p_day;
 if total<1 or total>=1000 or facts is null then return null; end if;
 revision:=encode(sha256(convert_to(jsonb_build_array('rubi-period-human-v1',p_scope,p_org,p_site,p_general,p_checkout,
  p_module,module_revision,p_terminal,p_day,p_session,s.status,s.session_type,s.started_at,s.ended_at,s.chapter_count,
  s.updated_at,evidence,facts)::text,'UTF8')),'hex');
 reviewer:=encode(sha256(convert_to(p_org::text||':'||p_session::text||':'||p_actor::text,'UTF8')),'hex');
 select * into prev from private.rubi_period_human_reviews h
 where h.session_id=p_session and h.organization_id=p_org and h.module_id=p_module
 order by h.version desc limit 1;
 if found then
  current_version:=prev.version;
  unchanged:=prev.source_revision=revision and prev.expires_at>clock_timestamp();
 end if;
 -- Receipt availability is separate from the source revision. A different
 -- period claiming a receipt must never invalidate unrelated decisions.
 if save and (p_expected<>revision or (p_api<3 and cardinality(prev.receipt_links)>0))
  then return jsonb_build_object('state','conflict'); end if;
 if (p_api=3 and (not save or cardinality(selected_links)>0)) or (unchanged and cardinality(prev.receipt_links)>0) then
  opts:=private.rubi_period_receipt_options(p_org,p_module,p_terminal,p_session,p_day);
 end if;
 if unchanged and cardinality(prev.receipt_links)>0 then
  -- A corrected prior-day app receipt invalidates its selection even when
  -- the current day's report has not changed. Keep its claim until the owner
  -- explicitly reconfirms, releases or reopens, or the retention period ends.
  unchanged:=(select count(*)=cardinality(prev.receipt_links)
   from jsonb_array_elements(opts) as x
   join private.rubi_period_receipt_claims k on k.module_id=p_module and k.session_id=p_session
     and k.version=current_version and k.receipt_ref=x->>'owner'
   where x->>'key'=any(prev.receipt_links));
 end if;
 if save then
  if cardinality(selected_links)>0 then
   select array_agg(x->>'owner' order by x->>'owner'),bool_or((x->>'claimed')::boolean),bool_and((x->>'whole')::boolean)
    into selected_refs,occupied,all_whole
   from jsonb_array_elements(opts) as x where x->>'key'=any(selected_links);
   if cardinality(selected_refs) is distinct from cardinality(selected_links)
    then return jsonb_build_object('state','conflict'); end if;
   if occupied then return jsonb_build_object('state','claimed'); end if;
   if p_comparable and not all_whole then return null; end if;
  end if;
  -- A v1 form cannot show or confirm movement totals. Keep ordinary edits on
  -- legacy records, but make a stale client reload instead of erasing counts.
  if p_api=1 and unchanged and (prev.taken_units is not null or prev.returned_units is not null)
     then return jsonb_build_object('state','conflict'); end if;
  if unchanged and prev.actor_ref=reviewer and prev.decision=p_decision and prev.visual_units is not distinct from p_units
     and prev.taken_units is not distinct from p_taken and prev.returned_units is not distinct from p_returned
     and prev.receipt_links=selected_links and prev.units_comparable=p_comparable
     and p_version in (current_version,current_version-1) then return jsonb_build_object('state','saved'); end if;
  if p_version<>current_version or (p_decision='reopened' and (not unchanged or prev.decision='reopened'))
    then return jsonb_build_object('state','conflict'); end if;
  if expiry<=clock_timestamp() or not exists(select 1 from public.organization_members where organization_id=p_org and user_id=p_actor)
   then return null; end if;
  begin
   insert into private.rubi_period_human_reviews(session_id,version,organization_id,module_id,local_date,source_revision,
     retention_event,actor_ref,decision,visual_units,taken_units,returned_units,receipt_links,units_comparable,expires_at)
    values(p_session,current_version+1,p_org,p_module,p_day,revision,anchor,reviewer,p_decision,p_units,p_taken,p_returned,
     selected_links,p_comparable,expiry)
    on conflict do nothing;
   if not found then return jsonb_build_object('state','conflict'); end if;
   delete from private.rubi_period_receipt_claims k where k.session_id=p_session and k.module_id=p_module;
   if cardinality(selected_links)>0 then
    delete from private.rubi_period_receipt_claims k using private.rubi_period_human_reviews h
     where k.module_id=p_module and k.receipt_ref=any(selected_refs)
       and (k.session_id,k.module_id,k.version)=(h.session_id,h.module_id,h.version)
       and h.expires_at<=clock_timestamp();
    insert into private.rubi_period_receipt_claims(module_id,receipt_ref,session_id,version)
     select p_module,v,p_session,current_version+1 from unnest(selected_refs) as v order by v;
   end if;
  exception when unique_violation then
   -- Concurrent winner. Roll back this entire edit, including any releases.
   return jsonb_build_object('state','claimed');
  end;
  -- Bounded expiry cleanup piggybacks on real writes. Source deletion also
  -- cascades when nobody visits the UI. No new job; reads never write.
  delete from private.rubi_period_human_reviews h where (h.session_id,h.module_id,h.version) in
   (select d.session_id,d.module_id,d.version from private.rubi_period_human_reviews d where d.organization_id=p_org
    and d.module_id=p_module and d.expires_at<=now() order by d.expires_at limit 64);
  return jsonb_build_object('state','saved');
 end if;
 return jsonb_build_object('state','ready','source',revision,'version',current_version,'changed',current_version>0 and not unchanged,
  'decision',case when unchanged then prev.decision end,'units',case when unchanged then prev.visual_units end,
  'taken',case when unchanged then prev.taken_units end,'returned',case when unchanged then prev.returned_units end,
  'recordedAt',case when unchanged then prev.recorded_at end,
  'links',case when unchanged then prev.receipt_links else '{}'::text[] end,
  'comparable',unchanged and prev.units_comparable,
  'choices',coalesce((select jsonb_agg(x - 'owner' - 'whole' order by n)
    from jsonb_array_elements(opts) with ordinality as choice(x,n)),'[]'::jsonb));
end $review$;
revoke all on function private.rubi_period_linked_review_core(uuid,uuid,uuid,uuid,uuid,text,uuid,uuid,uuid,date,timestamptz,timestamptz,text,text,integer,text,integer,integer,integer,text[],boolean,integer) from public,anon,authenticated;
grant execute on function private.rubi_period_linked_review_core(uuid,uuid,uuid,uuid,uuid,text,uuid,uuid,uuid,date,timestamptz,timestamptz,text,text,integer,text,integer,integer,integer,text[],boolean,integer) to service_role;

-- The public v1 and v2 signatures and their strict JSON projections remain
-- unchanged. The legacy client cannot remove even an invalidated link.
create or replace function private.rubi_period_human_review_core(
 p_org uuid,p_site uuid,p_general uuid,p_checkout uuid,p_module uuid,p_terminal text,p_profile uuid,
 p_actor uuid,p_session uuid,p_day date,p_start timestamptz,p_end timestamptz,p_scope text,
 p_expected text,p_version integer,p_decision text,p_units integer,p_taken integer,p_returned integer,p_legacy boolean
) returns jsonb
language sql security invoker set search_path=''
as $rpc$
 select private.rubi_period_linked_review_core(
   p_org,p_site,p_general,p_checkout,p_module,p_terminal,p_profile,p_actor,p_session,p_day,p_start,p_end,
   p_scope,p_expected,p_version,p_decision,p_units,p_taken,p_returned,
   case when p_decision is not null then '{}'::text[] end,false,
   case when p_legacy then 1 when not p_legacy then 2 end) - 'links' - 'comparable' - 'choices'
$rpc$;
revoke all on function private.rubi_period_human_review_core(uuid,uuid,uuid,uuid,uuid,text,uuid,uuid,uuid,date,timestamptz,timestamptz,text,text,integer,text,integer,integer,integer,boolean) from public,anon,authenticated;
grant execute on function private.rubi_period_human_review_core(uuid,uuid,uuid,uuid,uuid,text,uuid,uuid,uuid,date,timestamptz,timestamptz,text,text,integer,text,integer,integer,integer,boolean) to service_role;

-- NULL means read. An empty array on write is an explicit decision to hold
-- no receipt. Nonempty keys are the reviewer's attestation of a verified
-- checkout receipt or an observed app pickup, never a time-based auto-link.
create function public.rubi_period_human_review_v3(
 p_org uuid,p_site uuid,p_general uuid,p_checkout uuid,p_module uuid,p_terminal text,p_profile uuid,
 p_actor uuid,p_session uuid,p_day date,p_start timestamptz,p_end timestamptz,p_scope text,
 p_expected text,p_version integer,p_decision text,p_units integer,p_taken integer,p_returned integer,p_links text[],p_comparable boolean
) returns jsonb
language sql security invoker set search_path=''
as $rpc$
 select private.rubi_period_linked_review_core(
   p_org,p_site,p_general,p_checkout,p_module,p_terminal,p_profile,p_actor,p_session,p_day,p_start,p_end,
   p_scope,p_expected,p_version,p_decision,p_units,p_taken,p_returned,p_links,p_comparable,3)
$rpc$;
revoke all on function public.rubi_period_human_review_v3(uuid,uuid,uuid,uuid,uuid,text,uuid,uuid,uuid,date,timestamptz,timestamptz,text,text,integer,text,integer,integer,integer,text[],boolean) from public,anon,authenticated;
grant execute on function public.rubi_period_human_review_v3(uuid,uuid,uuid,uuid,uuid,text,uuid,uuid,uuid,date,timestamptz,timestamptz,text,text,integer,text,integer,integer,integer,text[],boolean) to service_role;
