-- Preparation only: existing per-organization gates remain OFF. No activation.
begin;
create table public.pdv_visual_job_specs (
 job_id uuid primary key references public.pdv_visual_jobs(id) on delete cascade,
 organization_id uuid not null references public.organizations(id) on delete cascade,
 spec jsonb not null check(jsonb_typeof(spec)='object' and octet_length(spec::text)<=2097152),
 created_at timestamptz not null default now()
);
create table public.pdv_visual_job_results (
 job_id uuid primary key references public.pdv_visual_jobs(id) on delete cascade,
 organization_id uuid not null references public.organizations(id) on delete cascade,
 result jsonb not null check(jsonb_typeof(result)='object' and octet_length(result::text)<=262144),
 created_at timestamptz not null default now()
);
create index pdv_visual_results_org_idx on public.pdv_visual_job_results(organization_id,created_at desc);
alter table public.pdv_visual_job_specs enable row level security;
alter table public.pdv_visual_job_results enable row level security;
revoke all on public.pdv_visual_job_specs,public.pdv_visual_job_results from public,anon,authenticated;
grant select,insert,delete on public.pdv_visual_job_specs,public.pdv_visual_job_results to service_role;

create function public.pdv_visual_enqueue_spec(p_org uuid,p_session uuid,p_camera uuid,p_revision integer,p_digest text,p_deadline timestamptz,p_spec jsonb)
returns uuid language plpgsql security invoker set search_path='' as $fn$
declare selected uuid; prior jsonb;
begin
 if p_spec is null or jsonb_typeof(p_spec)<>'object' or octet_length(p_spec::text)>2097152
  or p_spec->>'organizationId' is distinct from p_org::text or p_spec->>'sessionId' is distinct from p_session::text
  or p_spec->>'cameraId' is distinct from p_camera::text or p_spec ? 'deadline' then return null; end if;
 if exists(select 1 from jsonb_object_keys(p_spec) k where k not in ('version','organizationId','sessionId','cameraId','zoneId','branchId','terminalId','authorizationReference','startedAt','endedAt','clockOffsetSeconds','clockUncertaintyMs','unitsComparable','sessionWindowComplete','sessions','zone','direction','clips','sales')) then return null; end if;
 if jsonb_typeof(p_spec->'clips') is distinct from 'array' then return null; end if;
 if jsonb_array_length(p_spec->'clips') not between 1 and 12 then return null; end if;
 if exists(select 1 from jsonb_array_elements(p_spec->'clips') c where jsonb_typeof(c)<>'object' or c->'timingVerified' is distinct from 'true'::jsonb or c->>'assetId' is null or c->>'sha256' is null or c->>'sha256' !~ '^[a-f0-9]{64}$' or c->>'clipStartedAt' is null) then return null; end if;
 if exists(select 1 from jsonb_array_elements(p_spec->'clips') c cross join lateral jsonb_object_keys(c) k where k not in ('assetId','sha256','clipStartedAt','timingVerified')) then return null; end if;
 selected:=public.pdv_visual_enqueue(p_org,p_session,p_camera,p_revision,p_digest,p_deadline);
 if selected is null then return null; end if;
 select s.spec into prior from public.pdv_visual_job_specs s where s.job_id=selected and s.organization_id=p_org;
 if found then
  if prior is distinct from p_spec then return null; end if;
 else
  insert into public.pdv_visual_job_specs(job_id,organization_id,spec) values(selected,p_org,p_spec);
 end if;
 return selected;
end $fn$;

create function public.pdv_visual_load_spec(p_org uuid,p_job uuid,p_token uuid)
returns jsonb language sql security invoker set search_path='' as $fn$
 select s.spec from public.pdv_visual_job_specs s join public.pdv_visual_jobs j on j.id=s.job_id and j.organization_id=s.organization_id
 join public.pdv_visual_pilot_gates g on g.organization_id=j.organization_id and g.enabled
 where j.organization_id=p_org and j.id=p_job and j.state='leased' and j.lease_token=p_token
 and j.leased_until>clock_timestamp() and j.deadline>clock_timestamp();
$fn$;

create function public.pdv_visual_commit_result(p_org uuid,p_job uuid,p_token uuid,p_result jsonb)
returns boolean language plpgsql security invoker set search_path='' as $fn$
declare s jsonb; job record; expected jsonb; actual jsonb;
begin
 if p_result is null or jsonb_typeof(p_result)<>'object' or octet_length(p_result::text)>262144 then return false; end if;
 select j.* into job from public.pdv_visual_jobs j where j.id=p_job and j.organization_id=p_org for update;
 if not found or job.state<>'leased' or job.lease_token is distinct from p_token or job.leased_until<=clock_timestamp() or job.deadline<=clock_timestamp() then return false; end if;
 s:=public.pdv_visual_load_spec(p_org,p_job,p_token);
 if s is null then return false; end if;
 if p_result->>'status' is distinct from 'inconclusive' or p_result->>'validation' is distinct from 'experimental_not_homologated'
 or p_result->>'skuIdentification' is distinct from 'none' or p_result->>'organizationId' is distinct from p_org::text
 or p_result->>'sessionId' is distinct from job.session_id::text or p_result->>'cameraId' is distinct from job.camera_id::text
 or p_result->>'zoneId' is distinct from s->>'zoneId' or p_result->>'branchId' is distinct from s->>'branchId'
 or p_result->>'terminalId' is distinct from s->>'terminalId' or jsonb_typeof(p_result->'evidenceIds') is distinct from 'array'
 or p_result->>'reason' is null or p_result->>'reason' not in ('video_gap','video_invalid','video_missing_frames','clock_uncertainty','model_not_homologated','processing_failed','deadline','session_budget','invalid_result') then return false; end if;
 if exists(select 1 from jsonb_object_keys(p_result) k where k not in ('version','organizationId','sessionId','cameraId','zoneId','branchId','terminalId','evidenceIds','status','validation','skuIdentification','reason','metrics')) then return false; end if;
 select jsonb_agg(v->>'assetId' order by v->>'assetId') into expected from jsonb_array_elements(s->'clips') v;
 select jsonb_agg(v order by v) into actual from jsonb_array_elements_text(p_result->'evidenceIds') v;
 if expected is distinct from actual then return false; end if;
 if jsonb_typeof(p_result->'metrics') is distinct from 'object' or p_result->'metrics'->'providerCalls' is distinct from '0'::jsonb
 or p_result->'metrics'->'providerCostUsd' is distinct from '0'::jsonb or p_result->'metrics'->'computeCostUsd' is distinct from 'null'::jsonb then return false; end if;
 if exists(select 1 from jsonb_object_keys(p_result->'metrics') k where k not in ('frames','providerCalls','providerCostUsd','computeCostUsd','wallMs','cpuMs')) then return false; end if;
 if p_result->'version' is distinct from '1'::jsonb then return false; end if;
 if p_result->'metrics'->'frames' is distinct from 'null'::jsonb then
  if jsonb_typeof(p_result->'metrics'->'frames') is distinct from 'number' then return false; end if;
  if (p_result->'metrics'->>'frames')::numeric not between 0 and 12000 or trunc((p_result->'metrics'->>'frames')::numeric)<>(p_result->'metrics'->>'frames')::numeric then return false; end if;
 end if;
 if p_result->'metrics' ? 'wallMs' then
  if jsonb_typeof(p_result->'metrics'->'wallMs') is distinct from 'number' then return false; end if;
  if (p_result->'metrics'->>'wallMs')::numeric not between 0 and 360000 then return false; end if;
 end if;
 if p_result->'metrics' ? 'cpuMs' then
  if jsonb_typeof(p_result->'metrics'->'cpuMs') is distinct from 'number' then return false; end if;
  if (p_result->'metrics'->>'cpuMs')::numeric not between 0 and 720000 then return false; end if;
 end if;
 -- Only the closed reason catalogue is stored in the queue's legacy status field.
 update public.pdv_visual_jobs set state='done',lease_token=null,leased_until=null,
 result_reason=case when p_result->>'reason' in ('video_gap','clock_uncertainty','model_not_homologated','deadline') then p_result->>'reason' else 'processing_failed' end,updated_at=clock_timestamp() where id=p_job;
 insert into public.pdv_visual_job_results(job_id,organization_id,result) values(p_job,p_org,p_result);
 return true;
end $fn$;
revoke all on function public.pdv_visual_enqueue_spec(uuid,uuid,uuid,integer,text,timestamptz,jsonb) from public,anon,authenticated;
revoke all on function public.pdv_visual_load_spec(uuid,uuid,uuid) from public,anon,authenticated;
revoke all on function public.pdv_visual_commit_result(uuid,uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.pdv_visual_enqueue_spec(uuid,uuid,uuid,integer,text,timestamptz,jsonb) to service_role;
grant execute on function public.pdv_visual_load_spec(uuid,uuid,uuid) to service_role;
grant execute on function public.pdv_visual_commit_result(uuid,uuid,uuid,jsonb) to service_role;
commit;
