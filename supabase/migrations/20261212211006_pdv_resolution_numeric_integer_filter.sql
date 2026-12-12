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
    and m.provider='syndata'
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
    select (d.decision->>'possibleItems')::numeric::integer possible_items,coalesce((d.decision->>'limited')::boolean,true) limited
    from (select public.pdv_local_visual_resolution_v1(p_org,f.module_id,f.terminal_id,f.sale_id) decision) d
    where p_review='difference' and not coalesce((d.decision->>'thirdPending')::boolean,false)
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
$function$;
