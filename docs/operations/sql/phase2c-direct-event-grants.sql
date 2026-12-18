-- Candidate DDL; apply only after isolated validation and assign managed migration version.
-- Staging is a new private bucket. No changes to existing bucket policies, plans or grants.
insert into storage.buckets (id,name,public,file_size_limit,allowed_mime_types)
values ('event-keyframe-staging','event-keyframe-staging',false,2097152,array['image/jpeg'])
on conflict (id) do nothing;
-- A restrictive PUBLIC policy denies this bucket to arbitrary non-service DB roles,
-- even if another permissive Storage policy is added later. Storage's trusted
-- signed-upload endpoint uses its privileged trusted context; prove in staging.
create policy event_keyframe_staging_service_only on storage.objects as restrictive
for all to public
using (bucket_id <> 'event-keyframe-staging' or current_user in ('service_role','postgres','supabase_storage_admin'))
with check (bucket_id <> 'event-keyframe-staging' or current_user in ('service_role','postgres','supabase_storage_admin'));

-- No cascading parent FK: deleting/disconnecting an Agent must NOT erase the
-- inventory used to clean still-valid upload capabilities after their expiry.
create table public.event_direct_upload_grants (
 id uuid primary key default gen_random_uuid(),
 organization_id uuid not null, camera_id uuid not null, agent_id uuid not null,
 event_id uuid not null, admission_job_id uuid not null unique default gen_random_uuid(),
 manifest jsonb not null,
 frame_count integer not null check(frame_count between 1 and 4),
 created_at timestamptz not null default statement_timestamp(),
 confirm_until timestamptz not null,
 cleanup_after timestamptz not null,
 confirm_started_at timestamptz,
 aborted_at timestamptz,
 acknowledged_at timestamptz,
 unique(camera_id,event_id),
 check(jsonb_typeof(manifest)='object' and octet_length(manifest::text)<=65536),
 check(confirm_until > created_at and cleanup_after >= confirm_until + interval '2 hours'),
 check(not (aborted_at is not null and acknowledged_at is not null))
);
create index event_direct_grants_agent_cleanup_idx on public.event_direct_upload_grants(agent_id,cleanup_after);
create index event_direct_grants_cleanup_idx on public.event_direct_upload_grants(cleanup_after,id);
alter table public.event_direct_upload_grants enable row level security;
revoke all on public.event_direct_upload_grants from public,anon,authenticated;
grant select,insert,update,delete on public.event_direct_upload_grants to service_role;

-- The hosted Storage capability probe is a separate fail-closed gate.
create table public.event_direct_upload_storage_probe (
 id boolean primary key default true check(id),
 version integer not null check(version=1),
 verified_at timestamptz
);
insert into public.event_direct_upload_storage_probe(id,version) values(true,1);
alter table public.event_direct_upload_storage_probe enable row level security;
revoke all on public.event_direct_upload_storage_probe from public,anon,authenticated;
grant select,update on public.event_direct_upload_storage_probe to service_role;

create function public.event_direct_upload_scope_v1(p_org uuid,p_camera uuid,p_agent uuid)
returns boolean language sql stable security invoker set search_path='' as $$
 select exists(select 1 from public.event_direct_upload_storage_probe where id and version=1 and verified_at is not null)
 and exists(select 1 from public.agents a
 join public.agent_cameras ac on ac.agent_id=a.id and ac.enabled
 join public.cameras c on c.id=ac.camera_id and c.organization_id=a.organization_id and c.site_id=a.site_id
 join public.camera_entitlements e on e.camera_id=c.id and e.organization_id=c.organization_id
 where a.id=p_agent and a.organization_id=p_org and c.id=p_camera
 and a.platform='linux' and a.status<>'disabled' and c.status in ('online','offline') and e.monitoring_allowed);
$$;
revoke all on function public.event_direct_upload_scope_v1(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.event_direct_upload_scope_v1(uuid,uuid,uuid) to service_role;

-- Serialize rate/budget decisions per Agent, not globally. A grant is issued
-- once; repeated prepare falls back to legacy. Charge maximum physical upload
-- bytes (not the client's declaration) for all outstanding grants.
create function public.reserve_event_direct_grant_v1(p_org uuid,p_camera uuid,p_agent uuid,p_event uuid,p_manifest jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare n integer; outstanding integer; frames integer; g public.event_direct_upload_grants%rowtype;
begin
 if not public.event_direct_upload_scope_v1(p_org,p_camera,p_agent) then return null; end if;
 if p_manifest is null or jsonb_typeof(p_manifest)<>'object' or octet_length(p_manifest::text)>65536
 or p_manifest->>'eventId' is distinct from p_event::text
 or jsonb_typeof(p_manifest->'frames') is distinct from 'array' then return null; end if;
 n:=jsonb_array_length(p_manifest->'frames');
 if n not between 1 and 4 then return null; end if;
 if p_manifest->>'sessionId' is not null and not exists(select 1 from public.capture_sessions s
 where s.id::text=p_manifest->>'sessionId' and s.organization_id=p_org and s.camera_id=p_camera and s.agent_id=p_agent) then return null; end if;
 perform pg_advisory_xact_lock(hashtextextended(p_agent::text,182026));
 if exists(select 1 from public.analysis_jobs j where j.camera_id=p_camera and j.agent_event_id=p_event)
 or exists(select 1 from public.event_direct_upload_grants d where d.camera_id=p_camera and d.event_id=p_event) then return null; end if;
 select count(*)::integer, coalesce(sum(frame_count),0)::integer into outstanding,frames
 from public.event_direct_upload_grants where agent_id=p_agent;
 if outstanding>=64 or frames+n>64 then return null; end if;
 insert into public.event_direct_upload_grants(organization_id,camera_id,agent_id,event_id,manifest,frame_count,confirm_until,cleanup_after)
 values(p_org,p_camera,p_agent,p_event,p_manifest,n,statement_timestamp()+interval '10 minutes',statement_timestamp()+interval '3 hours')
 returning * into g;
 return jsonb_build_object('id',g.id,'confirm_until',g.confirm_until,'admission_job_id',g.admission_job_id);
end;
$$;
revoke all on function public.reserve_event_direct_grant_v1(uuid,uuid,uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.reserve_event_direct_grant_v1(uuid,uuid,uuid,uuid,jsonb) to service_role;

-- One confirm writer per grant. The normal unique analysis_jobs(camera_id,
-- agent_event_id) still serializes against any legacy submission.
create function public.claim_event_direct_grant_v1(p_id uuid,p_org uuid,p_camera uuid,p_agent uuid)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare g public.event_direct_upload_grants%rowtype;
begin
 if not public.event_direct_upload_scope_v1(p_org,p_camera,p_agent) then return null; end if;
 update public.event_direct_upload_grants set confirm_started_at=statement_timestamp()
 where id=p_id and organization_id=p_org and camera_id=p_camera and agent_id=p_agent
 and confirm_until>statement_timestamp() and confirm_started_at is null and aborted_at is null
 returning * into g;
 if not found then return null; end if;
 return to_jsonb(g);
end;
$$;
revoke all on function public.claim_event_direct_grant_v1(uuid,uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.claim_event_direct_grant_v1(uuid,uuid,uuid,uuid) to service_role;

-- Only the grant's reserved job may be abandoned. Never delete a legacy job,
-- a ready ingestion, or assets from another scope. Lock the ingestion before
-- checking state, serializing against ready_ordinary_event and web readiness.
-- Stale retries wait six minutes (> 300s web maxDuration) before takeover.
create function public.abort_event_direct_grant_v1(p_id uuid,p_org uuid,p_camera uuid,p_agent uuid,p_stale_only boolean)
returns text language plpgsql security invoker set search_path='' as $$
declare g public.event_direct_upload_grants%rowtype; j public.analysis_jobs%rowtype; e public.event_ingestions%rowtype;
begin
 select * into g from public.event_direct_upload_grants where id=p_id and organization_id=p_org
 and camera_id=p_camera and agent_id=p_agent for update;
 if not found or g.confirm_started_at is null or p_stale_only is null then return 'unavailable'; end if;
 if g.acknowledged_at is not null then return 'durable'; end if;
 if g.aborted_at is not null then return 'aborted'; end if;
 if p_stale_only and g.confirm_started_at>statement_timestamp()-interval '6 minutes' then return 'busy'; end if;
 select * into e from public.event_ingestions where analysis_job_id=g.admission_job_id for update;
 if found and (e.organization_id<>p_org or e.camera_id<>p_camera or e.source_agent_id is distinct from p_agent
 or e.agent_event_id<>g.event_id or e.status<>'receiving' or e.evidence_ready_at is not null) then return 'durable'; end if;
 select * into j from public.analysis_jobs where id=g.admission_job_id for update;
 if not found then return 'no_job'; end if;
 if j.organization_id<>p_org or j.camera_id<>p_camera or j.source_agent_id is distinct from p_agent
 or j.agent_event_id is distinct from g.event_id or j.status::text<>'queued' then return 'durable'; end if;
 if exists(select 1 from public.events ev where ev.analysis_job_id=j.id) then return 'durable'; end if;
 if exists(select 1 from public.storage_assets a where a.analysis_job_id=j.id
 and (a.organization_id<>p_org or a.camera_id is distinct from p_camera or a.event_id is not null or a.bucket<>'event-keyframes'))
 then return 'unavailable'; end if;
 delete from public.storage_assets where analysis_job_id=j.id;
 delete from public.event_ingestions where analysis_job_id=j.id;
 delete from public.analysis_jobs where id=j.id;
 update public.event_direct_upload_grants set aborted_at=statement_timestamp() where id=p_id;
 return 'aborted';
end;
$$;
revoke all on function public.abort_event_direct_grant_v1(uuid,uuid,uuid,uuid,boolean) from public,anon,authenticated;
grant execute on function public.abort_event_direct_grant_v1(uuid,uuid,uuid,uuid,boolean) to service_role;
