-- Select only clips with a terminal temporal result BEFORE applying the batch
-- limit. Pending multipart sessions are handled by the joint-sale worker.
create or replace function public.pdv_sale_snapshot_ready_v1(p_org uuid)
returns table(id uuid,camera_id uuid,zone_id uuid,branch_code text,terminal_id text,local_module_id uuid,sale_id text,analysis_summary text,analysis_probable_items integer)
language sql stable security invoker set search_path to ''
as $function$
 select c.id,c.camera_id,c.zone_id,c.branch_code,c.terminal_id,c.local_module_id,c.sale_id,c.analysis_summary,c.analysis_probable_items
 from public.pdv_sale_clips c
 join public.pdv_temporal_sessions t on t.organization_id=c.organization_id and t.session_id=c.id and t.camera_id=c.camera_id
 where c.organization_id=p_org and c.status='ready' and c.visual_submitted
   and c.analysis_saved_at is null and c.expires_at>now()
   and t.state in ('done','exhausted')
 order by c.created_at,c.id limit 40
$function$;
revoke all on function public.pdv_sale_snapshot_ready_v1(uuid) from public,anon,authenticated;
grant execute on function public.pdv_sale_snapshot_ready_v1(uuid) to service_role;
