-- Candidate only. Never enable an installation in schema DDL.
begin;
set local lock_timeout='2s';
alter table public.event_direct_upload_production_scopes
 add column windows_approved boolean not null default false;
create or replace function public.event_direct_upload_scope_v1(p_org uuid,p_camera uuid,p_agent uuid)
returns boolean language sql stable security invoker set search_path='' as $$
 select exists(select 1 from public.event_direct_upload_storage_probe where id and version=1 and verified_at is not null)
 and exists(select 1 from public.agents a
 join public.agent_cameras ac on ac.agent_id=a.id and ac.enabled
 join public.cameras c on c.id=ac.camera_id and c.organization_id=a.organization_id and c.site_id=a.site_id
 join public.camera_entitlements e on e.camera_id=c.id and e.organization_id=c.organization_id
 where a.id=p_agent and a.organization_id=p_org and c.id=p_camera
 and (a.platform='linux' or (a.platform='win32' and a.version='1.1.0'
  and exists(select 1 from public.event_direct_upload_production_scopes d
   where d.organization_id=p_org and d.camera_id=p_camera and d.agent_id=p_agent
     and d.enabled and d.revoked_at is null and d.windows_approved))) and a.status<>'disabled' and c.status in ('online','offline') and e.monitoring_allowed);
$$;

-- Existing SECURITY INVOKER function; retain service-only ACL.
revoke all on function public.event_direct_upload_scope_v1(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.event_direct_upload_scope_v1(uuid,uuid,uuid) to service_role;
commit;
