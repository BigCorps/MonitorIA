-- Pending only. No authorization/gate/cron/AI activation. Depends on Android authorization and temporal storage migrations.
begin;
-- Exactly one PDV camera per installation pilot; NULL never opts an ordinary device in.
alter table public.android_agent_project_authorizations add column pdv_camera_id uuid references public.cameras(id) on delete set null;
alter table public.android_agent_project_authorizations add constraint android_pdv_camera_in_scope check(pdv_camera_id is null or pdv_camera_id=any(camera_ids));
create unique index android_pdv_one_live_camera_per_org on public.android_agent_project_authorizations(organization_id) where enabled and pdv_camera_id is not null;
create table public.android_pdv_sequence_receipts(
 organization_id uuid not null references public.organizations(id) on delete cascade,
 sequence_id uuid not null,agent_id uuid not null references public.agents(id) on delete cascade,
 camera_id uuid not null references public.cameras(id) on delete cascade,
 capture_session_id uuid not null references public.capture_sessions(id) on delete cascade,
 stream_id uuid not null,scope_revision text not null check(scope_revision ~ '^[a-f0-9]{64}$'),window_index bigint not null check(window_index between 0 and 100000000),
 body_sha256 text not null check(body_sha256 ~ '^[a-f0-9]{64}$'),context jsonb not null check(jsonb_typeof(context)='object' and octet_length(context::text)<=16384),
 accepted_at timestamptz not null default clock_timestamp(),expires_at timestamptz not null default clock_timestamp()+interval '24 hours',
 primary key(organization_id,sequence_id),unique(organization_id,agent_id,stream_id,window_index),
 foreign key(organization_id,sequence_id) references public.pdv_temporal_sessions(organization_id,session_id) on delete cascade
);
alter table public.android_pdv_sequence_receipts enable row level security;
revoke all on public.android_pdv_sequence_receipts from public,anon,authenticated;
grant select,insert,delete on public.android_pdv_sequence_receipts to service_role;
create function public.android_pdv_commit_receipt(p_org uuid,p_agent uuid,p_camera uuid,p_capture uuid,p_sequence uuid,p_body_sha text,p_context jsonb)
returns boolean language plpgsql security invoker set search_path='' as $fn$
declare prior public.android_pdv_sequence_receipts%rowtype;s record;
begin
 if p_body_sha is null or p_body_sha !~ '^[a-f0-9]{64}$' or jsonb_typeof(p_context) is distinct from 'object' or octet_length(p_context::text)>16384 then return false;end if;
 if p_context->>'captureSessionId' is distinct from p_capture::text or p_context->>'streamId' is null or p_context->>'scopeRevision' is null or p_context->>'windowIndex' is null then return false;end if;
 if exists(select 1 from jsonb_object_keys(p_context) k where k not in ('sourceTiming','captureSessionId','streamId','scopeRevision','windowIndex','previousSequenceId','monotonicStartMs','monotonicEndMs','closeReason','captureGapReason','continuousFromPrevious')) then return false;end if;
 -- Re-ACK reads an immutable committed receipt, never reopens capture or inference.
 select * into prior from public.android_pdv_sequence_receipts where organization_id=p_org and sequence_id=p_sequence;
 if found then return prior.agent_id=p_agent and prior.camera_id=p_camera and prior.capture_session_id=p_capture and prior.body_sha256=p_body_sha and prior.context=p_context;end if;
 perform 1 from public.pdv_temporal_gates where organization_id=p_org and enabled for share;if not found then return false;end if;
 select q.sequence,c.site_id into s from public.pdv_temporal_sessions q join public.cameras c on c.id=q.camera_id and c.organization_id=q.organization_id
 join public.agents a on a.id=p_agent and a.organization_id=q.organization_id and a.site_id=c.site_id and a.android_private and a.status<>'disabled'
 join public.capture_sessions cs on cs.id=p_capture and cs.agent_id=a.id and cs.organization_id=q.organization_id and cs.camera_id=q.camera_id
 join public.agent_cameras ac on ac.agent_id=a.id and ac.camera_id=c.id and ac.enabled
 join public.agent_installation_keys ik on ik.agent_id=a.id and ik.installation_platform='android'
 join public.android_agent_project_authorizations ap on ap.id=ik.android_authorization_id and ap.organization_id=q.organization_id and ap.site_id=c.site_id and ap.enabled and ap.expires_at>clock_timestamp() and c.id=any(ap.camera_ids) and ap.pdv_camera_id=c.id
 where q.organization_id=p_org and q.session_id=p_sequence and q.camera_id=p_camera and q.expires_at>clock_timestamp()
 and (q.sequence->>'startedAt')::timestamptz>=cs.started_at-interval '90 seconds'
 and (cs.ended_at is null or (q.sequence->>'endedAt')::timestamptz<=cs.ended_at+interval '90 seconds');
 if not found or s.sequence->'coverage'->'sessionComplete' is distinct from 'false'::jsonb then return false;end if;
 insert into public.android_pdv_sequence_receipts(organization_id,sequence_id,agent_id,camera_id,capture_session_id,stream_id,scope_revision,window_index,body_sha256,context)
 values(p_org,p_sequence,p_agent,p_camera,p_capture,(p_context->>'streamId')::uuid,p_context->>'scopeRevision',(p_context->>'windowIndex')::bigint,p_body_sha,p_context)
 on conflict do nothing;
 -- Fresh READ COMMITTED statement sees a winner that held the unique index.
 select * into prior from public.android_pdv_sequence_receipts where organization_id=p_org and sequence_id=p_sequence;
 return found and prior.agent_id=p_agent and prior.camera_id=p_camera and prior.capture_session_id=p_capture and prior.body_sha256=p_body_sha and prior.context=p_context;
end $fn$;
revoke all on function public.android_pdv_commit_receipt(uuid,uuid,uuid,uuid,uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.android_pdv_commit_receipt(uuid,uuid,uuid,uuid,uuid,text,jsonb) to service_role;
-- Atomic registration prevents a rejected Android window from becoming worker-eligible.
create function public.android_pdv_register_sequence(p_org uuid,p_agent uuid,p_camera uuid,p_capture uuid,p_session uuid,p_digest text,p_sequence jsonb,p_frames jsonb,p_body_sha text,p_context jsonb)
returns boolean language plpgsql security invoker set search_path='' as $fn$
begin
 if jsonb_typeof(p_context->'sourceTiming') is distinct from 'object' or p_context->'sourceTiming'->>'status' is distinct from 'reported_unverified' or p_context->'sourceTiming'->>'source' is distinct from 'surface_texture' or jsonb_typeof(p_context->'sourceTiming'->'frames') is distinct from 'array' then return false;end if;
 if jsonb_array_length(p_context->'sourceTiming'->'frames')<>jsonb_array_length(p_frames) then return false;end if;
 if exists(select 1 from jsonb_array_elements(p_context->'sourceTiming'->'frames') with ordinality t(v,n) join jsonb_array_elements(p_frames) with ordinality f(v,n) using(n) where t.v->>'evidenceId' is distinct from f.v->>'evidenceId' or t.v->>'sha256' is distinct from f.v->>'sha256') then return false;end if;
 if not public.pdv_temporal_register(p_org,p_session,p_camera,p_digest,p_sequence,p_frames) then return false;end if;
 if not public.android_pdv_commit_receipt(p_org,p_agent,p_camera,p_capture,p_session,p_body_sha,p_context) then
  raise exception 'android_temporal_receipt_conflict' using errcode='23514';
 end if;
 return true;
end $fn$;
revoke all on function public.android_pdv_register_sequence(uuid,uuid,uuid,uuid,uuid,text,jsonb,jsonb,text,jsonb) from public,anon,authenticated;
grant execute on function public.android_pdv_register_sequence(uuid,uuid,uuid,uuid,uuid,text,jsonb,jsonb,text,jsonb) to service_role;

-- Operational budgets are not a wallet: attempts remain consumed when ACK/usage is unknown.
-- All defaults are ZERO; enabling capture/storage does not authorize paid inference.
alter table public.pdv_temporal_gates add column daily_analysis_limit integer not null default 0 check(daily_analysis_limit between 0 and 1000);
create table public.pdv_temporal_global_budget(id boolean primary key default true check(id),daily_analysis_limit integer not null default 0 check(daily_analysis_limit between 0 and 1000));
insert into public.pdv_temporal_global_budget(id,daily_analysis_limit) values(true,0);
create table public.pdv_temporal_ai_attempts(id uuid primary key default gen_random_uuid(),organization_id uuid not null,session_id uuid not null,claim_token uuid not null unique,reserved_at timestamptz not null default clock_timestamp());
create index pdv_temporal_ai_attempts_window on public.pdv_temporal_ai_attempts(reserved_at,organization_id);
alter table public.pdv_temporal_global_budget enable row level security;alter table public.pdv_temporal_ai_attempts enable row level security;
revoke all on public.pdv_temporal_global_budget,public.pdv_temporal_ai_attempts from public,anon,authenticated;
grant select,insert,update on public.pdv_temporal_global_budget to service_role;
grant select,insert on public.pdv_temporal_ai_attempts to service_role;
create or replace function public.pdv_temporal_claim(p_org uuid,p_session uuid,p_digest text)
returns table(token uuid,deadline timestamptz) language plpgsql security invoker set search_path='' as $fn$
declare s record;n timestamptz;global_limit integer;org_limit integer;permit_token uuid;deadline_value timestamptz;
begin
 select daily_analysis_limit into global_limit from public.pdv_temporal_global_budget where id for update;
 if not found or global_limit<=0 then return;end if;
 select daily_analysis_limit into org_limit from public.pdv_temporal_gates where organization_id=p_org and enabled for update;
 if not found or org_limit<=0 then return;end if;
 select * into s from public.pdv_temporal_sessions where organization_id=p_org and session_id=p_session and digest=p_digest for update;
 n:=clock_timestamp();
 if not found or s.state in ('done','exhausted') or s.expires_at<=n or s.retry_after>n or (s.state='leased' and s.leased_until>n) then return;end if;
 if exists(select 1 from public.pdv_temporal_sessions where organization_id=p_org and session_id<>p_session and state='leased' and leased_until>n) then return;end if;
 if s.attempts>=3 then update public.pdv_temporal_sessions set state='exhausted',lease_token=null,leased_until=null,usage_unknown=true where organization_id=p_org and session_id=p_session;return;end if;
 if (select count(*) from public.pdv_temporal_ai_attempts where reserved_at>n-interval '24 hours')>=global_limit
 or (select count(*) from public.pdv_temporal_ai_attempts where organization_id=p_org and reserved_at>n-interval '24 hours')>=org_limit then return;end if;
 permit_token:=gen_random_uuid();deadline_value:=least(n+interval '90 seconds',s.expires_at);
 update public.pdv_temporal_sessions set state='leased',lease_token=permit_token,leased_until=deadline_value,attempts=attempts+1,usage_unknown=usage_unknown or state='leased',updated_at=n where organization_id=p_org and session_id=p_session;
 insert into public.pdv_temporal_ai_attempts(organization_id,session_id,claim_token,reserved_at) values(p_org,p_session,permit_token,n);
 return query select permit_token,deadline_value;
end $fn$;
commit;
