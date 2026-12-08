-- Allow assisted pilots to exclude pre-validation receipts from customer-facing views without deleting source records.
ALTER TABLE public.agent_pdv_modules ADD COLUMN IF NOT EXISTS sales_visible_from timestamptz;
CREATE OR REPLACE FUNCTION public.agent_pdv_recent_sales(p_org uuid, p_cameras uuid[], p_from timestamp with time zone, p_to timestamp with time zone)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
 select coalesce(jsonb_agg(q.payload order by q.sale_received_at desc,q.module_id,q.sale_id),'[]'::jsonb)
 from (
   select r.sale_received_at,r.module_id,r.sale_id,
     jsonb_build_object('scope',jsonb_build_object('id',m.id,'provider',m.provider,'branch_code',m.branch_code),
       'row',jsonb_build_object('module_id',r.module_id,'sale_id',r.sale_id,'terminal_id',r.terminal_id,
         'revision',r.revision,'receipt',r.receipt),
       'binding',jsonb_build_object('module_id',t.module_id,'terminal_id',t.terminal_id,'camera_id',t.camera_id,'zone_id',t.zone_id)) as payload
   from public.agent_pdv_modules m
   join public.agent_pdv_receipts r on r.module_id=m.id
   join public.agent_pdv_terminals t on t.module_id=m.id and t.terminal_id=r.terminal_id
   join public.cameras c on c.id=t.camera_id and c.organization_id=m.organization_id and c.site_id=m.site_id
   where m.organization_id=p_org and m.enabled and m.activated_at is not null
     and cardinality(p_cameras) between 1 and 500 and c.id=any(p_cameras)
     and p_from<p_to and r.sale_received_at>=p_from and r.sale_received_at<p_to
     and (m.sales_visible_from is null or r.sale_received_at>=m.sales_visible_from)
   order by r.sale_received_at desc,r.module_id,r.sale_id limit 51
 ) q
$function$
;
REVOKE ALL ON FUNCTION public.agent_pdv_recent_sales(uuid,uuid[],timestamptz,timestamptz) FROM public,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.agent_pdv_recent_sales(uuid,uuid[],timestamptz,timestamptz) TO service_role;
