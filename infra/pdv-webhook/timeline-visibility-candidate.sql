-- CANDIDATE ONLY: requires operational-schema-candidate.sql.
-- Existing activated module, tenant, site, camera, terminal, dates, fiscal
-- filters, immutable cursor, and evidence completeness rules are unchanged.
-- Keep historical projected receipts visible after credential expiry/pause.
-- Only the authorized webhook binding is admitted to the shared timeline.
begin;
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
    and (m.provider='syndata' or (m.provider='mini_marketing'
      and exists(select 1 from public.pdv_webhook_integrations_v1 w
        where w.module_id=m.id and w.terminal_id=t.terminal_id)))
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
$function$;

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
    and (m.provider='syndata' or (m.provider='mini_marketing'
      and exists(select 1 from public.pdv_webhook_integrations_v1 w
        where w.module_id=m.id and w.terminal_id=t.terminal_id)))
    and (p_terminal='' or r.terminal_id=p_terminal)
    and case p_fiscal
      when 'all' then true
      when 'cancelled' then case when r.receipt->>'cancelledUnits' ~ '^[0-9]{1,11}[.][0-9]{3}$' then (r.receipt->>'cancelledUnits')::numeric>0 else false end
      when 'reversed' then r.receipt->>'isReversed'='true'
      when 'regular' then r.receipt->>'isReversed'='false' and r.receipt->>'cancelledUnits'='0.000'
      else false end
 ), scoped as materialized (
   select f.*, e.possible_items,e.limited
   from fiscal f
   left join lateral (
    select greatest(
      coalesce(max(cl.analysis_counter_visible_items) filter(where cl.analysis_counter_visible_items between 1 and 100),0),
      case when count(*)=1 then coalesce(max(cl.analysis_probable_items) filter(where cl.analysis_probable_items between 1 and 100),0) else 0 end
    ) as possible_items,
    (count(*)<>1 or bool_or(cl.analysis_count_limited is distinct from false)
      or count(*) filter(where cl.analysis_counter_visible_items between 1 and 100)>0) as limited
    from public.pdv_sale_clips cl
    where p_review='difference' and cl.organization_id=p_org and cl.local_module_id=f.module_id
      and cl.branch_code=f.branch_code and cl.terminal_id=f.terminal_id and cl.sale_id=f.sale_id
      and cl.camera_id=f.camera_id and cl.zone_id=f.zone_id
    having count(*) between 1 and 8
       and min(cl.part_count)=count(*) and max(cl.part_count)=count(*)
       and count(distinct cl.part_index)=count(*) and min(cl.part_index)=0 and max(cl.part_index)=count(*)-1
       and bool_and(cl.status='ready' and cl.analysis_state='analyzed' and cl.expires_at>now())
   ) e on true
   where p_review='all' or (
    p_review='difference' and f.receipt->>'hasPaymentRecord'='true' and f.receipt->>'isReversed'='false'
    and e.possible_items between 1 and 100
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
$function$;
revoke all on function public.agent_pdv_sales_page(uuid,uuid[],timestamptz,timestamptz,text,text,integer,timestamptz,uuid,text) from public,anon,authenticated;
grant execute on function public.agent_pdv_sales_page(uuid,uuid[],timestamptz,timestamptz,text,text,integer,timestamptz,uuid,text) to service_role;
revoke all on function public.agent_pdv_sales_page_v2(uuid,uuid[],timestamptz,timestamptz,text,text,integer,timestamptz,uuid,text,text,text) from public,anon,authenticated;
grant execute on function public.agent_pdv_sales_page_v2(uuid,uuid[],timestamptz,timestamptz,text,text,integer,timestamptz,uuid,text,text,text) to service_role;
commit;
