-- Current-stack PDV sequence queue. OFF by default; no scheduler/activation.
begin;
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
 values('pdv-temporal-frames','pdv-temporal-frames',false,262144,array['image/jpeg','image/png'])
 on conflict(id) do nothing;
do $check$ begin if exists(select 1 from storage.buckets where id='pdv-temporal-frames' and public) then raise exception 'pdv_temporal_bucket_must_be_private';end if;end $check$;
-- A restrictive policy protects this bucket even if legacy broad policies exist.
create policy pdv_temporal_service_only on storage.objects as restrictive for all to anon,authenticated using(bucket_id <> 'pdv-temporal-frames') with check(bucket_id <> 'pdv-temporal-frames');
create table public.pdv_temporal_gates(organization_id uuid primary key references public.organizations(id) on delete cascade,enabled boolean not null default false);
create table public.pdv_temporal_sessions(
 organization_id uuid not null references public.organizations(id) on delete cascade,
 session_id uuid not null,camera_id uuid not null references public.cameras(id) on delete cascade,
 digest text not null check(digest ~ '^[a-f0-9]{64}$'),
 sequence jsonb not null check(jsonb_typeof(sequence)='object' and octet_length(sequence::text)<=131072),
 frames jsonb not null check(jsonb_typeof(frames)='array' and jsonb_array_length(frames) between 2 and 64 and octet_length(frames::text)<=65536),
 state text not null default 'pending' check(state in ('pending','leased','done','exhausted')),
 attempts int not null default 0 check(attempts between 0 and 3),lease_token uuid,leased_until timestamptz,
 retry_after timestamptz not null default '-infinity',expires_at timestamptz not null default now()+interval '24 hours',
 visual jsonb check(visual is null or (jsonb_typeof(visual)='object' and octet_length(visual::text)<=524288)),
 usage_unknown boolean not null default false,created_at timestamptz not null default now(),updated_at timestamptz not null default now(),
 primary key(organization_id,session_id),check((state='leased')=(lease_token is not null and leased_until is not null)),check((state='done')=(visual is not null))
);
create index pdv_temporal_pending_idx on public.pdv_temporal_sessions(organization_id,state,created_at);
alter table public.pdv_temporal_gates enable row level security;alter table public.pdv_temporal_sessions enable row level security;
revoke all on public.pdv_temporal_gates,public.pdv_temporal_sessions from public,anon,authenticated;
grant select,insert,update,delete on public.pdv_temporal_gates,public.pdv_temporal_sessions to service_role;
create function public.pdv_temporal_register(p_org uuid,p_session uuid,p_camera uuid,p_digest text,p_sequence jsonb,p_frames jsonb)
returns boolean language plpgsql security invoker set search_path='' as $fn$
declare existing text;
begin
 if p_org is null or p_session is null or p_camera is null or p_digest is null or p_digest !~ '^[a-f0-9]{64}$' or jsonb_typeof(p_sequence) is distinct from 'object' or jsonb_typeof(p_frames) is distinct from 'array' then return false;end if;
 if p_sequence->>'organizationId' is distinct from p_org::text or p_sequence->>'sessionId' is distinct from p_session::text or p_sequence->>'cameraId' is distinct from p_camera::text or jsonb_array_length(p_frames) not between 2 and 64 then return false;end if;
 if exists(select 1 from jsonb_object_keys(p_sequence) k where k not in ('version','organizationId','cameraId','sessionId','zoneId','branchId','terminalId','startedAt','endedAt','clock','coverage','frames')) then return false;end if;
 if jsonb_typeof(p_sequence->'frames') is distinct from 'array' or jsonb_array_length(p_sequence->'frames')<>jsonb_array_length(p_frames) then return false;end if;
 if exists(select 1 from jsonb_array_elements(p_frames) f where jsonb_typeof(f)<>'object' or f->>'sha256' is null or f->>'sha256' !~ '^[a-f0-9]{64}$' or f->>'evidenceId' is null or f->>'storagePath' is distinct from p_org::text||'/'||p_session::text||'/'||(f->>'evidenceId')||'/'||(f->>'sha256')||'.jpg') then return false;end if;
 if exists(select 1 from jsonb_array_elements(p_frames) with ordinality f(v,n) join jsonb_array_elements(p_sequence->'frames') with ordinality r(v,n) using(n) where f.v->>'evidenceId' is distinct from r.v->>'evidenceId') then return false;end if;
 perform 1 from public.pdv_temporal_gates where organization_id=p_org and enabled for update;if not found then return false;end if;
 if not exists(select 1 from public.pdv_temporal_upload_reservations r where r.organization_id=p_org and r.session_id=p_session and r.digest=p_digest and r.frames=p_frames and r.created_at>clock_timestamp()-interval '24 hours' and r.byte_size=(select sum((f->>'byteSize')::bigint) from jsonb_array_elements(p_frames) f)) then return false;end if;
 if not exists(select 1 from public.cameras c join public.pdv_legal_camera_bindings b on b.camera_id=c.id and b.organization_id=c.organization_id
  where c.id=p_camera and c.organization_id=p_org and b.status='draft' and b.branch_code=p_sequence->>'branchId' and b.terminal_id=p_sequence->>'terminalId' and b.zone_id::text=p_sequence->>'zoneId') then return false;end if;
 select digest into existing from public.pdv_temporal_sessions where organization_id=p_org and session_id=p_session;
 if found then return existing=p_digest;end if;
 update public.pdv_temporal_sessions set state='exhausted',lease_token=null,leased_until=null,updated_at=clock_timestamp() where organization_id=p_org and state in ('pending','leased') and expires_at<=clock_timestamp();
 if (select count(*) from public.pdv_temporal_sessions where organization_id=p_org and state in ('pending','leased'))>=100 then return false;end if;
 insert into public.pdv_temporal_sessions(organization_id,session_id,camera_id,digest,sequence,frames) values(p_org,p_session,p_camera,p_digest,p_sequence,p_frames);return true;
end $fn$;
create function public.pdv_temporal_load(p_org uuid,p_session uuid,p_digest text)
returns jsonb language sql security invoker set search_path='' as $fn$
 select s.visual from public.pdv_temporal_sessions s join public.pdv_temporal_gates g on g.organization_id=s.organization_id and g.enabled
 where s.organization_id=p_org and s.session_id=p_session and s.digest=p_digest and s.state='done' and s.expires_at>clock_timestamp();
$fn$;
create function public.pdv_temporal_claim(p_org uuid,p_session uuid,p_digest text)
returns table(token uuid,deadline timestamptz) language plpgsql security invoker set search_path='' as $fn$
declare s record;n timestamptz;
begin
 perform 1 from public.pdv_temporal_gates where organization_id=p_org and enabled for update;if not found then return;end if;
 select * into s from public.pdv_temporal_sessions where organization_id=p_org and session_id=p_session and digest=p_digest for update;
 n:=clock_timestamp();if not found then return;end if;
 if s.state in ('done','exhausted') or s.expires_at<=n or s.retry_after>n or (s.state='leased' and s.leased_until>n) then return;end if;
 if exists(select 1 from public.pdv_temporal_sessions where organization_id=p_org and session_id<>p_session and state='leased' and leased_until>n) then return;end if;
 if s.attempts>=3 then update public.pdv_temporal_sessions set state='exhausted',lease_token=null,leased_until=null,usage_unknown=true where organization_id=p_org and session_id=p_session;return;end if;
 return query update public.pdv_temporal_sessions set state='leased',lease_token=gen_random_uuid(),leased_until=least(n+interval '90 seconds',expires_at),attempts=attempts+1,usage_unknown=usage_unknown or state='leased',updated_at=n
 where organization_id=p_org and session_id=p_session returning lease_token,leased_until;
end $fn$;
create function public.pdv_temporal_commit(p_org uuid,p_session uuid,p_digest text,p_token uuid,p_visual jsonb)
returns boolean language plpgsql security invoker set search_path='' as $fn$
declare s record;
begin
 select * into s from public.pdv_temporal_sessions where organization_id=p_org and session_id=p_session and digest=p_digest for update;
 if not found or s.state<>'leased' or s.lease_token is distinct from p_token or s.leased_until<=clock_timestamp() or s.expires_at<=clock_timestamp() then return false;end if;
 if not exists(select 1 from public.pdv_temporal_gates where organization_id=p_org and enabled) then return false;end if;
 if jsonb_typeof(p_visual) is distinct from 'object' or p_visual->'version' is distinct from '1'::jsonb or p_visual->>'digest' is distinct from p_digest or p_visual->'sequence' is distinct from s.sequence or jsonb_typeof(p_visual->'analysis') is distinct from 'object' then return false;end if;
 if exists(select 1 from jsonb_object_keys(p_visual) k where k not in ('version','digest','sequence','analysis','zoneContext')) then return false;end if;
 if jsonb_typeof(p_visual->'zoneContext') is distinct from 'object' then return false;end if;
 if exists(select 1 from jsonb_object_keys(p_visual->'zoneContext') k where k not in ('version','profileId','zoneId','polygonHash')) then return false;end if;
 if p_visual->'zoneContext'->'version' is distinct from '1'::jsonb or p_visual->'zoneContext'->>'zoneId' is distinct from s.sequence->>'zoneId'
 or p_visual->'zoneContext'->>'profileId' is null or p_visual->'zoneContext'->>'profileId' !~ '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$'
 or p_visual->'zoneContext'->>'polygonHash' is null or p_visual->'zoneContext'->>'polygonHash' !~ '^[a-f0-9]{64}$' then return false;end if;
 if exists(select 1 from jsonb_object_keys(p_visual->'analysis') k where k not in ('status','result','reason','usage')) or (p_visual->'analysis'->>'status' is null or p_visual->'analysis'->>'status' not in ('completed','inconclusive')) then return false;end if;
 if jsonb_typeof(p_visual->'analysis'->'usage') is distinct from 'object' then return false;end if;
 if exists(select 1 from jsonb_object_keys(p_visual->'analysis'->'usage') k where k not in ('status','provider','model','responseId','inputTokens','cachedInputTokens','outputTokens','latencyMs','providerCalls','estimatedCostUsd')) then return false;end if;
 if p_visual->'analysis'->'usage'->>'provider' is distinct from 'deepinfra' or (p_visual->'analysis'->'usage'->>'status' is null or p_visual->'analysis'->'usage'->>'status' not in ('known','unknown')) then return false;end if;
 update public.pdv_temporal_sessions set state='done',visual=p_visual,lease_token=null,leased_until=null,updated_at=clock_timestamp() where organization_id=p_org and session_id=p_session;return true;
end $fn$;
create function public.pdv_temporal_fail(p_org uuid,p_session uuid,p_digest text,p_token uuid)
returns boolean language plpgsql security invoker set search_path='' as $fn$
begin
 update public.pdv_temporal_sessions set state=case when attempts>=3 then 'exhausted' else 'pending' end,lease_token=null,leased_until=null,usage_unknown=true,retry_after=clock_timestamp()+make_interval(secs=>2*attempts),updated_at=clock_timestamp()
 where organization_id=p_org and session_id=p_session and digest=p_digest and state='leased' and lease_token=p_token and leased_until>clock_timestamp();return found;
end $fn$;
revoke all on function public.pdv_temporal_register(uuid,uuid,uuid,text,jsonb,jsonb),public.pdv_temporal_load(uuid,uuid,text),public.pdv_temporal_claim(uuid,uuid,text),public.pdv_temporal_commit(uuid,uuid,text,uuid,jsonb),public.pdv_temporal_fail(uuid,uuid,text,uuid) from public,anon,authenticated;
grant execute on function public.pdv_temporal_register(uuid,uuid,uuid,text,jsonb,jsonb),public.pdv_temporal_load(uuid,uuid,text),public.pdv_temporal_claim(uuid,uuid,text),public.pdv_temporal_commit(uuid,uuid,text,uuid,jsonb),public.pdv_temporal_fail(uuid,uuid,text,uuid) to service_role;

create table public.pdv_temporal_upload_reservations(
 organization_id uuid not null references public.organizations(id) on delete cascade,session_id uuid not null,
 digest text not null check(digest ~ '^[a-f0-9]{64}$'),frames jsonb not null check(jsonb_typeof(frames)='array' and octet_length(frames::text)<=65536),byte_size bigint not null check(byte_size between 1 and 2560000),
 created_at timestamptz not null default now(),frames_deleted_at timestamptz,primary key(organization_id,session_id)
);
create index pdv_temporal_upload_daily_idx on public.pdv_temporal_upload_reservations(organization_id,created_at);
alter table public.pdv_temporal_upload_reservations enable row level security;
revoke all on public.pdv_temporal_upload_reservations from public,anon,authenticated;
grant select,insert on public.pdv_temporal_upload_reservations to service_role;
grant update(frames_deleted_at) on public.pdv_temporal_upload_reservations to service_role;
create function public.pdv_temporal_reserve_upload(p_org uuid,p_session uuid,p_digest text,p_bytes bigint,p_frames jsonb)
returns boolean language plpgsql security invoker set search_path='' as $fn$
declare prior record;n timestamptz;
begin
 if p_org is null or p_session is null or p_digest is null or p_digest !~ '^[a-f0-9]{64}$' or p_bytes is null or p_bytes not between 1 and 2560000 or jsonb_typeof(p_frames) is distinct from 'array' or octet_length(p_frames::text)>65536 then return false;end if;
 perform 1 from public.pdv_temporal_gates where organization_id=p_org and enabled for update;if not found then return false;end if;n:=clock_timestamp();
 select * into prior from public.pdv_temporal_upload_reservations where organization_id=p_org and session_id=p_session;
 if found then return prior.created_at>n-interval '24 hours' and prior.digest=p_digest and prior.byte_size=p_bytes and prior.frames=p_frames;end if;
 if (select count(*) from public.pdv_temporal_upload_reservations where organization_id=p_org and created_at>=n-interval '24 hours')>=500
 or (select coalesce(sum(byte_size),0)+p_bytes from public.pdv_temporal_upload_reservations where organization_id=p_org and created_at>=n-interval '24 hours')>524288000 then return false;end if;
 insert into public.pdv_temporal_upload_reservations(organization_id,session_id,digest,byte_size,frames) values(p_org,p_session,p_digest,p_bytes,p_frames);return true;
end $fn$;
revoke all on function public.pdv_temporal_reserve_upload(uuid,uuid,text,bigint,jsonb) from public,anon,authenticated;
grant execute on function public.pdv_temporal_reserve_upload(uuid,uuid,text,bigint,jsonb) to service_role;

commit;
