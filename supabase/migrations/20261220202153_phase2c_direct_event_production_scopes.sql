-- Permanent opt-in, scoped to the exact Linux installation and camera.
-- Empty on installation: no client is activated by this migration.
-- The old bounded pilot and the immutable media/grant contract are unchanged.
create table public.event_direct_upload_production_scopes (
 organization_id uuid not null,
 camera_id uuid not null,
 agent_id uuid not null,
 enabled boolean not null default false,
 authorized_at timestamptz not null default statement_timestamp(),
 revoked_at timestamptz,
 authorization_reason text not null check(length(authorization_reason) between 1 and 240),
 primary key(organization_id,camera_id,agent_id),
 check(not enabled or revoked_at is null)
);
alter table public.event_direct_upload_production_scopes enable row level security;
revoke all on public.event_direct_upload_production_scopes from public,anon,authenticated,service_role;
grant select,insert,update on public.event_direct_upload_production_scopes to service_role;

create function public.event_direct_upload_production_scope_v1(p_org uuid,p_camera uuid,p_agent uuid)
returns boolean language sql stable security invoker set search_path='' as $$
 select exists(select 1 from public.event_direct_upload_production_scopes s
  where s.organization_id=p_org and s.camera_id=p_camera and s.agent_id=p_agent
   and s.enabled and s.revoked_at is null)
 and public.event_direct_upload_scope_v1(p_org,p_camera,p_agent);
$$;
revoke all on function public.event_direct_upload_production_scope_v1(uuid,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.event_direct_upload_production_scope_v1(uuid,uuid,uuid) to service_role;

-- Hold the authorization row against concurrent revocation until the prior
-- atomic reservation/claim finishes. The original RPC checks live entitlement,
-- linkage, Storage proof, quotas, session and idempotency.
create function public.reserve_event_direct_production_grant_v1(p_org uuid,p_camera uuid,p_agent uuid,p_event uuid,p_manifest jsonb)
returns jsonb language plpgsql security invoker set search_path='' set lock_timeout='150ms' as $$
begin
 perform 1 from public.event_direct_upload_production_scopes s
 where s.organization_id=p_org and s.camera_id=p_camera and s.agent_id=p_agent
 and s.enabled and s.revoked_at is null for share nowait;
 if not found then return null; end if;
 return public.reserve_event_direct_grant_v1(p_org,p_camera,p_agent,p_event,p_manifest);
exception when lock_not_available then return null;
end;
$$;
revoke all on function public.reserve_event_direct_production_grant_v1(uuid,uuid,uuid,uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.reserve_event_direct_production_grant_v1(uuid,uuid,uuid,uuid,jsonb) to service_role;

create function public.claim_event_direct_production_grant_v1(p_id uuid,p_org uuid,p_camera uuid,p_agent uuid)
returns jsonb language plpgsql security invoker set search_path='' set lock_timeout='150ms' as $$
begin
 perform 1 from public.event_direct_upload_production_scopes s
 where s.organization_id=p_org and s.camera_id=p_camera and s.agent_id=p_agent
 and s.enabled and s.revoked_at is null for share nowait;
 if not found then return null; end if;
 return public.claim_event_direct_grant_v1(p_id,p_org,p_camera,p_agent);
exception when lock_not_available then return null;
end;
$$;
revoke all on function public.claim_event_direct_production_grant_v1(uuid,uuid,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.claim_event_direct_production_grant_v1(uuid,uuid,uuid,uuid) to service_role;
