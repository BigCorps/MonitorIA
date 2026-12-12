create or replace function public.pdv_official_checkout_zone_versions(p_org uuid,p_camera uuid,p_branch text,p_terminal text,p_current_zone uuid)
returns table(zone_id uuid) language sql stable security invoker set search_path='' as $$
 select h.zone_id from public.pdv_legal_official_zone_history h
 join public.pdv_legal_camera_bindings b on b.id=h.binding_id and b.organization_id=h.organization_id and b.camera_id=h.camera_id and b.branch_code=h.branch_code and b.terminal_id=h.terminal_id
 join public.cameras c on c.id=b.camera_id and c.organization_id=b.organization_id
 left join public.pdv_legal_official_branches ob on ob.organization_id=b.organization_id and ob.branch_code=b.branch_code
 join public.camera_zones z on z.id=h.zone_id and z.organization_id=b.organization_id
 join public.camera_profiles p on p.id=z.camera_profile_id and p.camera_id=b.camera_id and p.organization_id=b.organization_id
 where b.organization_id=p_org and b.camera_id=p_camera and b.branch_code=p_branch and b.terminal_id=p_terminal and b.zone_id=p_current_zone and b.status='draft'
 and ((ob.branch_code is not null and ob.status='enabled' and ob.capture_enabled and b.terminal_id=any(ob.terminal_ids) and c.site_id=ob.site_id)
 or (ob.branch_code is null and exists(select 1 from public.pdv_legal_connections conn where conn.organization_id=b.organization_id and conn.status='paused')))
$$;
revoke all on function public.pdv_official_checkout_zone_versions(uuid,uuid,text,text,uuid) from public,anon,authenticated;
grant execute on function public.pdv_official_checkout_zone_versions(uuid,uuid,text,text,uuid) to service_role;
