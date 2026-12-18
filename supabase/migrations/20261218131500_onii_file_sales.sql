CREATE OR REPLACE FUNCTION public.agent_pdv_sales_page(p_org uuid, p_cameras uuid[], p_from timestamp with time zone, p_to timestamp with time zone, p_terminal text, p_fiscal text, p_limit integer, p_cursor_at timestamp with time zone, p_cursor_module uuid, p_cursor_sale text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
 with scoped as materialized (
  select r.sale_received_at,r.module_id,r.sale_id,r.terminal_id,r.revision,r.receipt,m.provider,m.branch_code,t.camera_id,t.zone_id
  from public.agent_pdv_modules m
  join public.agent_pdv_receipts r on r.module_id=m.id
  join public.agent_pdv_terminals t on t.module_id=m.id and t.terminal_id=r.terminal_id
  join public.cameras c on c.id=t.camera_id and c.organization_id=m.organization_id and c.site_id=m.site_id
  where m.organization_id=p_org and m.enabled and m.activated_at is not null
    and cardinality(p_cameras) between 1 and 500 and c.id=any(p_cameras)
    and p_from<p_to and r.sale_received_at>=p_from and r.sale_received_at<p_to
    and (m.sales_visible_from is null or r.sale_received_at>=m.sales_visible_from)
    and m.provider in ('syndata','onii')
    and (p_terminal='' or r.terminal_id=p_terminal)
    and case p_fiscal
      when 'all' then true
      when 'cancelled' then case when r.receipt->>'cancelledUnits' ~ '^[0-9]{1,11}[.][0-9]{3}$' then (r.receipt->>'cancelledUnits')::numeric>0 else false end
      when 'reversed' then r.receipt->>'isReversed'='true'
      when 'regular' then r.receipt->>'isReversed'='false' and r.receipt->>'cancelledUnits'='0.000'
      else false end
 ), anchor as (
   select sale_received_at,module_id,sale_id from scoped
   where module_id=p_cursor_module and sale_id=p_cursor_sale
   and date_trunc('milliseconds',sale_received_at)=p_cursor_at
 ), selected as (
   select s.* from scoped s
   where (p_cursor_at is null and p_cursor_module is null and p_cursor_sale is null)
      or exists(select 1 from anchor a where (s.sale_received_at,s.module_id,s.sale_id)<(a.sale_received_at,a.module_id,a.sale_id))
   order by s.sale_received_at desc,s.module_id desc,s.sale_id desc
   limit least(greatest(coalesce(p_limit,0),0),5000)+1
 )
 select case when p_limit not between 1 and 5000 or p_limit is null
    or p_fiscal not in ('all','cancelled','reversed','regular')
    or (p_cursor_at is not null or p_cursor_module is not null or p_cursor_sale is not null) and not exists(select 1 from anchor)
   then null else jsonb_build_object(
    'total',(select count(*) from scoped),
    'rows',coalesce((select jsonb_agg(jsonb_build_object(
      'scope',jsonb_build_object('id',s.module_id,'provider',s.provider,'branch_code',s.branch_code),
      'row',jsonb_build_object('module_id',s.module_id,'sale_id',s.sale_id,'terminal_id',s.terminal_id,'revision',s.revision,'receipt',s.receipt),
      'binding',jsonb_build_object('module_id',s.module_id,'terminal_id',s.terminal_id,'camera_id',s.camera_id,'zone_id',s.zone_id)
    ) order by s.sale_received_at desc,s.module_id desc,s.sale_id desc) from selected s),'[]'::jsonb)
   ) end
$function$
;
CREATE OR REPLACE FUNCTION public.agent_pdv_sales_page_v2(p_org uuid, p_cameras uuid[], p_from timestamp with time zone, p_to timestamp with time zone, p_terminal text, p_fiscal text, p_limit integer, p_cursor_at timestamp with time zone, p_cursor_module uuid, p_cursor_sale text, p_review text, p_direction text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
 with fiscal as materialized (
  select r.sale_received_at,r.module_id,r.sale_id,r.terminal_id,r.revision,r.receipt,m.provider,m.branch_code,t.camera_id,t.zone_id
  from public.agent_pdv_modules m
  join public.agent_pdv_receipts r on r.module_id=m.id
  join public.agent_pdv_terminals t on t.module_id=m.id and t.terminal_id=r.terminal_id
  join public.cameras c on c.id=t.camera_id and c.organization_id=m.organization_id and c.site_id=m.site_id
  where m.organization_id=p_org and m.enabled and m.activated_at is not null
    and cardinality(p_cameras) between 1 and 500 and c.id=any(p_cameras)
    and p_from<p_to and r.sale_received_at>=p_from and r.sale_received_at<p_to
    and (m.sales_visible_from is null or r.sale_received_at>=m.sales_visible_from)
    and m.provider in ('syndata','onii')
    and (p_terminal='' or r.terminal_id=p_terminal)
    and case p_fiscal
      when 'all' then true
      when 'cancelled' then case when r.receipt->>'cancelledUnits' ~ '^[0-9]{1,11}[.][0-9]{3}$' then (r.receipt->>'cancelledUnits')::numeric>0 else false end
      when 'reversed' then r.receipt->>'isReversed'='true'
      when 'regular' then r.receipt->>'isReversed'='false' and r.receipt->>'cancelledUnits'='0.000'
      else false end
 ), decisions as materialized (
   select f.*,case when p_review='difference' then public.pdv_local_visual_resolution_v1(p_org,f.module_id,f.terminal_id,f.sale_id) end as decision
   from fiscal f
 ), scoped as materialized (
   select f.*, e.possible_items,e.limited
   from decisions f
   left join lateral (
    select (f.decision->>'possibleItems')::numeric::integer possible_items,coalesce((f.decision->>'limited')::boolean,true) limited
    where p_review='difference' and not coalesce((f.decision->>'thirdPending')::boolean,false)
   ) e on true
   where p_review='all' or (
    p_review='difference' and f.receipt->>'hasPaymentRecord'='true' and f.receipt->>'isReversed'='false'
    and e.possible_items between 1 and 100
    and not exists(select 1 from jsonb_array_elements(case when jsonb_typeof(f.receipt->'fiscalDetails'->'items')='array' then f.receipt->'fiscalDetails'->'items' else '[]'::jsonb end) i where upper(btrim(coalesce(i->>'unit','')))<>'UN')
    and case when f.receipt->>'registeredUnits' ~ '^[0-9]{1,11}[.]000$'
      and f.receipt->>'cancelledUnits' ~ '^[0-9]{1,11}[.][0-9]{3}$'
      then (f.receipt->>'registeredUnits')::numeric between 0 and 1000
         and (f.receipt->>'registeredUnits')::numeric<>e.possible_items
      else false end
   )
 ), anchor as (
   select sale_received_at,module_id,sale_id from scoped
   where module_id=p_cursor_module and sale_id=p_cursor_sale
   and date_trunc('milliseconds',sale_received_at)=p_cursor_at
 ), selected as (
   select s.* from scoped s
   where (p_cursor_at is null and p_cursor_module is null and p_cursor_sale is null)
      or exists(select 1 from anchor a where
       (p_direction='older' and (s.sale_received_at,s.module_id,s.sale_id)<(a.sale_received_at,a.module_id,a.sale_id))
       or (p_direction='newer' and (s.sale_received_at,s.module_id,s.sale_id)>(a.sale_received_at,a.module_id,a.sale_id)))
   order by
     case when p_direction='older' then s.sale_received_at end desc,
     case when p_direction='older' then s.module_id end desc,
     case when p_direction='older' then s.sale_id end desc,
     case when p_direction='newer' then s.sale_received_at end asc,
     case when p_direction='newer' then s.module_id end asc,
     case when p_direction='newer' then s.sale_id end asc
   limit least(greatest(coalesce(p_limit,0),0),5000)+1
 )
 select case when p_limit not between 1 and 5000 or p_limit is null
    or p_fiscal not in ('all','cancelled','reversed','regular')
    or p_review is null or p_review not in ('all','difference') or p_direction is null or p_direction not in ('older','newer')
    or (p_cursor_at is not null or p_cursor_module is not null or p_cursor_sale is not null) and not exists(select 1 from anchor)
   then null else jsonb_build_object(
    'total',(select count(*) from scoped),
    'rows',coalesce((select jsonb_agg(jsonb_build_object(
      'scope',jsonb_build_object('id',s.module_id,'provider',s.provider,'branch_code',s.branch_code),
      'row',jsonb_build_object('module_id',s.module_id,'sale_id',s.sale_id,'terminal_id',s.terminal_id,'revision',s.revision,'receipt',s.receipt),
      'binding',jsonb_build_object('module_id',s.module_id,'terminal_id',s.terminal_id,'camera_id',s.camera_id,'zone_id',s.zone_id),
      'estimate',case when p_review='difference' then jsonb_build_object('possibleItems',s.possible_items,'limited',s.limited) else null end
    ) order by
     case when p_direction='older' then s.sale_received_at end desc,
     case when p_direction='older' then s.module_id end desc,
     case when p_direction='older' then s.sale_id end desc,
     case when p_direction='newer' then s.sale_received_at end asc,
     case when p_direction='newer' then s.module_id end asc,
     case when p_direction='newer' then s.sale_id end asc) from selected s),'[]'::jsonb)
   ) end
$function$
;
-- File-only scopes must never mint an Agent PDV credential.
create or replace function public.agent_pdv_enroll(p_agent uuid,p_org uuid,p_site uuid,p_hash text,p_module uuid)
returns uuid language sql security invoker set search_path='' as $$
 update public.agent_pdv_modules m set token_hash=p_hash,updated_at=now()
 from public.agents a
 where m.agent_id=p_agent and a.id=m.agent_id and a.status<>'disabled'
 and a.organization_id=p_org and a.site_id=p_site and m.organization_id=p_org and m.site_id=p_site and m.enabled
 and m.provider<>'onii' and m.id=p_module and (m.token_hash is null or m.token_hash=p_hash)
 returning m.id
$$;
alter table public.agent_pdv_modules add constraint onii_file_no_agent_token check(provider <> 'onii' or token_hash is null);
create table public.onii_daily_facts (
 module_id uuid not null references public.agent_pdv_modules(id) on delete cascade,
 local_date date not null,
 sale_id text not null check(sale_id ~ '^[a-fA-F0-9]{24}$'),
 fact jsonb not null,
 imported_at timestamptz not null default now(),
 primary key(module_id,sale_id)
);
create index onii_daily_facts_module_day on public.onii_daily_facts(module_id,local_date);
alter table public.onii_daily_facts enable row level security;
revoke all on public.onii_daily_facts from public,anon,authenticated;
grant select,insert on public.onii_daily_facts to service_role;
create function public.import_onii_daily_sales(p_org uuid,p_module uuid,p_user uuid,p_date date,p_rows jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare m public.agent_pdv_modules%rowtype;
 t public.agent_pdv_terminals%rowtype;
 entry jsonb; fact jsonb; rec jsonb; sid text; old jsonb;
 anchor timestamptz; published int:=0; added int:=0; existing int:=0; unpaid int:=0; out_of_scope int:=0;
 period_start timestamptz; period_end timestamptz;
begin
 if not exists(select 1 from public.organization_members where organization_id=p_org and user_id=p_user and role in ('owner','admin')) then raise exception 'onii_forbidden'; end if;
 select * into m from public.agent_pdv_modules where id=p_module and organization_id=p_org and provider='onii' and enabled and not paused and activated_at is not null and token_hash is null and config->>'kind'='onii_daily_file_v1' for update;
 if not found then raise exception 'onii_unavailable'; end if;
 if (select count(*) from public.agent_pdv_terminals where module_id=m.id)<>1 then raise exception 'onii_binding_invalid'; end if;
 select * into t from public.agent_pdv_terminals where module_id=m.id;
 select e.period_starts_at,e.period_ends_at into period_start,period_end
 from public.cameras c join public.camera_entitlements e on e.camera_id=c.id and e.organization_id=p_org
 join public.camera_zones z on z.id=t.zone_id and z.organization_id=p_org and z.zone_type='service'
 join public.camera_profiles cp on cp.id=z.camera_profile_id and cp.camera_id=c.id and cp.organization_id=p_org and cp.is_active
 join public.agent_cameras ac on ac.camera_id=c.id and ac.agent_id=m.agent_id and ac.enabled
 join public.agents a on a.id=ac.agent_id and a.organization_id=p_org and a.site_id=m.site_id and a.status<>'disabled'
 where c.id=t.camera_id and c.organization_id=p_org and c.site_id=m.site_id and c.pairing_status='paired'
 and e.monitoring_allowed and e.plan_code='intensive' and e.clip_enabled;
 if not found or period_start is null or period_end is null then raise exception 'onii_binding_unavailable'; end if;
 if exists(select 1 from public.agent_pdv_terminals ot join public.agent_pdv_modules om on om.id=ot.module_id where ot.camera_id=t.camera_id and om.id<>m.id and om.enabled and om.activated_at is not null) then raise exception 'onii_competing_binding'; end if;
 if exists(select 1 from public.pdv_legal_camera_bindings b where b.organization_id=p_org and b.camera_id=t.camera_id ) then raise exception 'onii_competing_binding'; end if;
 if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) not between 1 and 10000 or p_date is null or p_date >= (now() at time zone 'America/Sao_Paulo')::date then raise exception 'onii_invalid_day'; end if;
 if (select count(distinct x->'fact'->>'sourceSaleId') from jsonb_array_elements(p_rows) x)<>jsonb_array_length(p_rows) then raise exception 'onii_duplicate_id'; end if;
 if exists(select 1 from public.onii_daily_facts f where f.module_id=m.id and f.local_date=p_date and not exists(select 1 from jsonb_array_elements(p_rows) x where x->'fact'->>'sourceSaleId'=f.sale_id)) then raise exception 'onii_snapshot_missing'; end if;
 for entry in select value from jsonb_array_elements(p_rows) loop
  fact:=entry->'fact'; rec:=entry->'receipt'; sid:=fact->>'sourceSaleId'; anchor:=(fact->>'sourceTransactionAt')::timestamptz;
  if sid is null or sid !~ '^[a-fA-F0-9]{24}$' or anchor is null or (anchor at time zone 'America/Sao_Paulo')::date<>p_date
   or jsonb_typeof(fact) is distinct from 'object' or coalesce(fact->>'status','') not in ('Sucesso','Cancelada','Recusada','Pendente') then raise exception 'onii_invalid_fact'; end if;
  select f.fact into old from public.onii_daily_facts f where f.module_id=m.id and f.sale_id=sid;
  if found then
   if old<>fact then raise exception 'onii_snapshot_conflict'; end if;
   existing:=existing+1;
  else
   insert into public.onii_daily_facts(module_id,local_date,sale_id,fact) values(m.id,p_date,sid,fact); added:=added+1;
  end if;
  if fact->>'status'<>'Sucesso' then
   if rec is distinct from 'null'::jsonb then raise exception 'onii_unpaid_receipt'; end if;
   unpaid:=unpaid+1; continue;
  end if;
  if anchor<greatest(m.activated_at,m.sales_visible_from) or not (
    (anchor>=period_start and anchor<period_end)
    or coalesce((anchor>=(m.config->>'courtesyStart')::timestamptz and anchor<(m.config->>'courtesyEnd')::timestamptz),false)
    or exists(select 1 from public.billing_invoice_items i join public.billing_invoices b on b.id=i.invoice_id and b.organization_id=i.organization_id
     where i.organization_id=p_org and i.camera_id=t.camera_id and i.plan_code='intensive' and b.status='paid' and b.paid_at is not null
       and anchor>=i.service_start and anchor<i.service_end)
   ) then out_of_scope:=out_of_scope+1; continue; end if;
  if (rec->>'source',rec->>'saleId',rec->>'terminalId',rec->>'branchCode',rec->>'sourceTransactionAt',rec->>'timestampKind',rec->>'hasPaymentRecord')
   is distinct from ('onii',sid,t.terminal_id,m.branch_code,fact->>'sourceTransactionAt','transaction_reported_gmt_minus_3','true') or jsonb_typeof(rec) is distinct from 'object' or rec->'receivedAt' is distinct from 'null'::jsonb or rec->'openedAt' is distinct from 'null'::jsonb or rec->>'isReversed' is distinct from 'false' then raise exception 'onii_invalid_receipt'; end if;
  if exists(select 1 from public.agent_pdv_receipts r where r.module_id=m.id and r.sale_id=sid and (r.receipt<>rec or r.sale_received_at<>anchor)) then raise exception 'onii_receipt_conflict'; end if;
  insert into public.agent_pdv_receipts(module_id,sale_id,terminal_id,revision,receipt,sale_received_at)
   values(m.id,sid,t.terminal_id,1,rec,anchor) on conflict(module_id,sale_id) do nothing;
  if found then published:=published+1; end if;
 end loop;
 return jsonb_build_object('added',added,'existing',existing,'published',published,'unpaid',unpaid,'outsideScope',out_of_scope);
end $$;
revoke all on function public.import_onii_daily_sales(uuid,uuid,uuid,date,jsonb) from public,anon,authenticated;
grant execute on function public.import_onii_daily_sales(uuid,uuid,uuid,date,jsonb) to service_role;
