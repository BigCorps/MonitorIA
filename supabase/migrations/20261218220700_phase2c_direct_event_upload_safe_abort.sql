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
