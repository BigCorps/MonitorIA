-- Exact hourly counts for activated local PDV modules, independent of the 50-row display cap.
begin;
create function public.agent_pdv_hourly_sales(p_org uuid,p_cameras uuid[],p_from timestamptz,p_to timestamptz)
returns jsonb language sql stable security invoker set search_path='' as $hourly$
 with scope as (
   select m.id as module_id,t.terminal_id,m.sales_visible_from
   from public.agent_pdv_modules m
   join public.agent_pdv_terminals t on t.module_id=m.id
   join public.cameras c on c.id=t.camera_id and c.organization_id=m.organization_id and c.site_id=m.site_id
   where m.organization_id=p_org and m.enabled and m.activated_at is not null
     and cardinality(p_cameras) between 1 and 500 and c.id=any(p_cameras)
     and p_from<p_to and p_to<=p_from+interval '24 hours'
 ), counts as (
   select floor(extract(epoch from (r.sale_received_at-p_from))/3600)::int as slot,count(*) as sales
   from scope s join public.agent_pdv_receipts r on r.module_id=s.module_id and r.terminal_id=s.terminal_id
   where r.sale_received_at>=p_from and r.sale_received_at<p_to
     and (s.sales_visible_from is null or r.sale_received_at>=s.sales_visible_from)
   group by 1
 )
 select jsonb_build_object('connected',exists(select 1 from scope),'hours',
   coalesce((select jsonb_agg(jsonb_build_object('slot',slot,'sales',sales) order by slot) from counts),'[]'::jsonb))
$hourly$;
revoke all on function public.agent_pdv_hourly_sales(uuid,uuid[],timestamptz,timestamptz) from public,anon,authenticated;
grant execute on function public.agent_pdv_hourly_sales(uuid,uuid[],timestamptz,timestamptz) to service_role;
commit;
