-- Opt-in production gallery worker, empty on install. The existing
-- pdv-sale-gallery cron remains the canonical fallback and owns eligibility.
-- No receipt/analysis/capture/retention changes; no historical reprocessing.
create table public.phase2d_gallery_workers (
 fingerprint text primary key check(fingerprint ~ '^[a-f0-9]{64}$'),
 enabled boolean not null default false,
 last_request_ms bigint not null default 0 check(last_request_ms >= 0),
 authorized_at timestamptz not null default statement_timestamp()
);
create table public.phase2d_gallery_scopes (
 organization_id uuid not null, camera_id uuid not null, agent_id uuid not null,
 worker_fingerprint text not null references public.phase2d_gallery_workers(fingerprint),
 enabled boolean not null default false, revoked_at timestamptz,
 primary key(organization_id,camera_id,agent_id),
 check(not enabled or revoked_at is null)
);
create table public.phase2d_gallery_jobs (
 id uuid primary key default gen_random_uuid(),
 clip_id uuid not null references public.pdv_sale_clips(id) on delete cascade,
 worker_fingerprint text not null references public.phase2d_gallery_workers(fingerprint),
 snapshot jsonb not null check(jsonb_typeof(snapshot)='object' and octet_length(snapshot::text)<=6000),
 source_sha text not null check(source_sha ~ '^[a-f0-9]{64}$'),
 created_at timestamptz not null,
 deadline timestamptz not null check(deadline>created_at and deadline<=created_at+interval '4 minutes'),
 state text not null default 'pending' check(state in ('pending','leased','delivered','completing','completed')),
 lease_id uuid unique,
 url_until timestamptz,
 unique(clip_id)
);
create index phase2d_gallery_jobs_worker_pending_idx on public.phase2d_gallery_jobs(worker_fingerprint,created_at) where state='pending';
create index phase2d_gallery_jobs_worker_active_idx on public.phase2d_gallery_jobs(worker_fingerprint,deadline) where state in ('leased','delivered','completing');
alter table public.phase2d_gallery_workers enable row level security;
alter table public.phase2d_gallery_scopes enable row level security;
alter table public.phase2d_gallery_jobs enable row level security;
revoke all on public.phase2d_gallery_workers,public.phase2d_gallery_scopes,public.phase2d_gallery_jobs from public,anon,authenticated,service_role;
grant select,insert,update on public.phase2d_gallery_workers,public.phase2d_gallery_scopes to service_role;
grant select,insert,update on public.phase2d_gallery_jobs to service_role;

-- All identity and object data originates in the database, never the worker.
-- No MP4 is read by SQL. Canonical fiscal authorization is additionally
-- required by the server before signing and before publishing JPEGs.
create function private.phase2d_gallery_production_snapshot(p_clip uuid,p_worker text)
returns jsonb language sql volatile security invoker set search_path='' set timezone='UTC' as $$
 select jsonb_build_object('clipId',c.id,'organizationId',c.organization_id,'cameraId',c.camera_id,'agentId',c.agent_id,
  'zoneId',c.zone_id,'localModuleId',c.local_module_id,'branchCode',c.branch_code,'terminalId',c.terminal_id,'saleId',c.sale_id,
  'partIndex',c.part_index,'partCount',c.part_count,'sha256',c.content_sha256,'byteSize',c.byte_size,
  'requestedStartAt',c.requested_start_at,'requestedEndAt',c.requested_end_at,'actualDurationSeconds',c.actual_duration_seconds,
  'readyAt',c.ready_at,'retryAt',c.display_gallery_retry_at,'sourceUntil',c.expires_at,
  'authorityUntil',case e.access_source when 'trial' then e.capture_ends_at when 'grace_period' then e.grace_ends_at else e.period_ends_at end,
  'objectVersion',o.version,'objectUpdatedAt',o.updated_at,'etag','"'||trim(both '"' from o.metadata->>'eTag')||'"')
 from public.pdv_sale_clips c
 join public.phase2d_gallery_scopes s on s.organization_id=c.organization_id and s.camera_id=c.camera_id and s.agent_id=c.agent_id
 join public.phase2d_gallery_workers w on w.fingerprint=s.worker_fingerprint
 join public.cameras cam on cam.id=c.camera_id and cam.organization_id=c.organization_id and cam.pairing_status='paired'
 join public.agents a on a.id=c.agent_id and a.organization_id=c.organization_id and a.site_id=cam.site_id and a.status<>'disabled'
 join public.agent_cameras ac on ac.agent_id=a.id and ac.camera_id=cam.id and ac.enabled
 join public.camera_entitlements e on e.camera_id=c.camera_id and e.organization_id=c.organization_id
 join storage.objects o on o.bucket_id='pdv-sale-clips' and o.name=c.organization_id::text||'/'||c.camera_id::text||'/'||c.id::text||'.mp4'
 join storage.buckets b on b.id=o.bucket_id and b.public is false
 where c.id=p_clip and s.worker_fingerprint=p_worker and s.enabled and s.revoked_at is null and w.enabled
 and c.legacy_organization_id is null and c.status='ready' and c.display_gallery is null and c.claim_token is null and c.lease_expires_at is null
 and c.content_sha256 ~ '^[a-f0-9]{64}$' and c.byte_size between 10000 and 16777216
 and c.actual_duration_seconds between 1 and 200 and c.requested_end_at-c.requested_start_at between interval '1 second' and interval '180 seconds'
 and c.requested_end_at<=statement_timestamp() and c.expires_at>statement_timestamp()
 and e.monitoring_allowed and e.clip_enabled and e.plan_code='intensive'
 and (case e.access_source when 'trial' then e.capture_ends_at when 'grace_period' then e.grace_ends_at else e.period_ends_at end)>statement_timestamp()
 and o.version is not null and o.updated_at<=c.ready_at and o.metadata->>'size'=c.byte_size::text and lower(o.metadata->>'mimetype')='video/mp4'
 and o.metadata->>'eTag' ~ '^"?[a-fA-F0-9]{32}(-[0-9]+)?"?$'
$$;
revoke all on function private.phase2d_gallery_production_snapshot(uuid,text) from public,anon,authenticated,service_role;
grant execute on function private.phase2d_gallery_production_snapshot(uuid,text) to service_role;

-- A job is offered once per clip. The existing cron retries
-- normally when the 4-minute reservation expires, even after VM loss.
create function public.enqueue_phase2d_gallery_v1(p_clip uuid,p_org uuid,p_camera uuid,p_agent uuid,p_sha text,p_retry timestamptz)
returns boolean language plpgsql security invoker set search_path='' set timezone='UTC' set lock_timeout='100ms' as $$
declare c public.pdv_sale_clips%rowtype; worker text; snap jsonb; n timestamptz:=clock_timestamp(); due timestamptz;
begin
 select s.worker_fingerprint into worker from public.phase2d_gallery_scopes s join public.phase2d_gallery_workers w on w.fingerprint=s.worker_fingerprint
 where s.organization_id=p_org and s.camera_id=p_camera and s.agent_id=p_agent and s.enabled and s.revoked_at is null and w.enabled
 and w.last_request_ms between (extract(epoch from n-interval '3 minutes')*1000)::bigint and (extract(epoch from n+interval '30 seconds')*1000)::bigint;
 if not found then return false; end if;
 select * into c from public.pdv_sale_clips where id=p_clip and organization_id=p_org and camera_id=p_camera and agent_id=p_agent and content_sha256=p_sha
 and display_gallery_retry_at=p_retry and display_gallery_retry_at<=n and expires_at>n+interval '5 minutes' for update nowait;
 if not found or exists(select 1 from public.phase2d_gallery_jobs where clip_id=p_clip) then return false; end if;
 snap:=private.phase2d_gallery_production_snapshot(p_clip,worker);
 if snap is null or (snap->>'authorityUntil')::timestamptz<=n+interval '5 minutes' then return false; end if;
 due:=n+interval '4 minutes';
 update public.pdv_sale_clips set display_gallery_retry_at=due where id=p_clip;
 snap:=private.phase2d_gallery_production_snapshot(p_clip,worker);
 if snap is null then raise exception 'scope_changed'; end if;
 insert into public.phase2d_gallery_jobs(clip_id,worker_fingerprint,snapshot,source_sha,created_at,deadline)
 values(p_clip,worker,snap,p_sha,n,due);
 return true;
exception when lock_not_available or unique_violation or raise_exception then return false;
end;
$$;
revoke all on function public.enqueue_phase2d_gallery_v1(uuid,uuid,uuid,uuid,text,timestamptz) from public,anon,authenticated,service_role;
grant execute on function public.enqueue_phase2d_gallery_v1(uuid,uuid,uuid,uuid,text,timestamptz) to service_role;

-- Monotonic signed request time, including idle polls: replay cannot claim a
-- second job or enter the write path again. One active task per worker.
create function public.request_phase2d_gallery_v1(p_action text,p_worker text,p_time_ms bigint,p_nonce uuid,p_job uuid,p_lease uuid)
returns jsonb language plpgsql security invoker set search_path='' set timezone='UTC' set lock_timeout='100ms' as $$
declare j public.phase2d_gallery_jobs%rowtype; n timestamptz:=clock_timestamp(); ms bigint; fresh jsonb;
begin
 ms:=(extract(epoch from n)*1000)::bigint;
 if p_action is null or p_action not in ('claim','begin') or p_nonce is null or p_time_ms<ms-30000 or p_time_ms>ms+30000 then return null; end if;
 update public.phase2d_gallery_workers set last_request_ms=p_time_ms where fingerprint=p_worker and enabled and last_request_ms<p_time_ms;
 if not found then return null; end if;
 if p_action='claim' then
  if exists(select 1 from public.phase2d_gallery_jobs where worker_fingerprint=p_worker and state in ('leased','delivered','completing') and deadline>n) then
   return jsonb_build_object('state','idle');
  end if;
  select * into j from public.phase2d_gallery_jobs where worker_fingerprint=p_worker and state='pending' and deadline>n+interval '100 seconds'
   order by created_at,id limit 1 for update skip locked;
  if not found then return jsonb_build_object('state','idle'); end if;
 else
  select * into j from public.phase2d_gallery_jobs where id=p_job and worker_fingerprint=p_worker and lease_id=p_lease
   and state='delivered' and deadline>n+interval '35 seconds' for update nowait;
  if not found then return null; end if;
 end if;
 fresh:=private.phase2d_gallery_production_snapshot(j.clip_id,p_worker);
 if fresh is null or fresh<>j.snapshot then return null; end if;
 if p_action='claim' then
  update public.phase2d_gallery_jobs set state='leased',lease_id=p_nonce where id=j.id returning * into j;
 else
  update public.phase2d_gallery_jobs set state='completing' where id=j.id returning * into j;
 end if;
 return jsonb_build_object('id',j.id,'leaseId',j.lease_id,'state',j.state,'deadline',j.deadline,'snapshot',j.snapshot);
exception when lock_not_available or unique_violation then return null;
end;
$$;
revoke all on function public.request_phase2d_gallery_v1(text,text,bigint,uuid,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.request_phase2d_gallery_v1(text,text,bigint,uuid,uuid,uuid) to service_role;

-- Only the already-authenticated service adapter invokes this after canonical
-- authorization. No worker-supplied paths, identifiers or gallery byte writes.
create function public.advance_phase2d_gallery_v1(p_action text,p_worker text,p_job uuid,p_lease uuid,p_url_until timestamptz,p_gallery jsonb)
returns boolean language plpgsql security invoker set search_path='' set timezone='UTC' set lock_timeout='100ms' as $$
declare j public.phase2d_gallery_jobs%rowtype; c public.pdv_sale_clips%rowtype; n timestamptz; fresh jsonb;
begin
 select * into j from public.phase2d_gallery_jobs where id=p_job and worker_fingerprint=p_worker and lease_id=p_lease for update nowait;
 if not found then return false; end if;
 select * into c from public.pdv_sale_clips where id=j.clip_id for update nowait;
 if not found then return false; end if;
 perform 1 from public.phase2d_gallery_scopes where organization_id=c.organization_id and camera_id=c.camera_id and agent_id=c.agent_id and worker_fingerprint=p_worker and enabled and revoked_at is null for share nowait;
 if not found then return false; end if;
 perform 1 from public.phase2d_gallery_workers where fingerprint=p_worker and enabled for share nowait;
 if not found then return false; end if;
 n:=clock_timestamp();
 fresh:=private.phase2d_gallery_production_snapshot(j.clip_id,p_worker);
 if j.deadline<=n or fresh is null or fresh<>j.snapshot then return false; end if;
 if p_action='seal' and j.state='leased' and p_url_until>n and p_url_until<=least(n+interval '60 seconds',j.deadline,(fresh->>'sourceUntil')::timestamptz,(fresh->>'authorityUntil')::timestamptz) then
  update public.phase2d_gallery_jobs set state='delivered',url_until=p_url_until where id=j.id;
  return true;
 elsif p_action='write' and j.state='completing' and j.deadline>n+interval '25 seconds' then
  return true;
 elsif p_action='save' and j.state='completing' and jsonb_typeof(p_gallery)='object' and octet_length(p_gallery::text)<=2048
   and p_gallery->>'version'='2' and p_gallery->>'jobId'=j.id::text and p_gallery->>'videoSha256'=j.source_sha and jsonb_typeof(p_gallery->'frames')='array' and jsonb_array_length(p_gallery->'frames')=3 then
  update public.pdv_sale_clips set display_gallery=p_gallery where id=c.id and display_gallery is null and display_gallery_retry_at=j.deadline;
  if not found then return false; end if;
  update public.phase2d_gallery_jobs set state='completed' where id=j.id;
  return true;
 end if;
 return false;
exception when lock_not_available then return false;
end;
$$;
revoke all on function public.advance_phase2d_gallery_v1(text,text,uuid,uuid,timestamptz,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.advance_phase2d_gallery_v1(text,text,uuid,uuid,timestamptz,jsonb) to service_role;
