-- Current-stack deterministic sale rechecks. No approvals or activation inserted.
begin;
create table public.pdv_temporal_timing_proofs (
 id uuid primary key default gen_random_uuid(),
 organization_id uuid not null,session_id uuid not null,
 digest text not null check(digest ~ '^[a-f0-9]{64}$'),
 calibration_id uuid not null references public.pdv_visual_calibrations(id),
 zone_context jsonb not null check(jsonb_typeof(zone_context)='object'),
 first_frame_at timestamptz not null,
 frame_timings jsonb not null check(jsonb_typeof(frame_timings)='array' and jsonb_array_length(frame_timings) between 2 and 64 and octet_length(frame_timings::text)<=32768),
 uncertainty_ms numeric not null check(uncertainty_ms between 0 and 1000),
 source text not null default 'observed_calibrated_pts' check(source='observed_calibrated_pts'),
 session_complete_verified boolean not null default false,coverage_reference text check(coverage_reference ~ '^[A-Za-z0-9:_-]{1,120}$'),
 units_comparable boolean not null default false,units_reference text check(units_reference ~ '^[A-Za-z0-9:_-]{1,120}$'),
 approved boolean not null default false,approval_reference text check(approval_reference ~ '^[A-Za-z0-9:_-]{1,120}$'),revoked_at timestamptz,
 created_at timestamptz not null default now(),
 foreign key(organization_id,session_id) references public.pdv_temporal_sessions(organization_id,session_id) on delete cascade,
 check(not approved or approval_reference is not null),check(not units_comparable or units_reference is not null),check(not session_complete_verified or coverage_reference is not null)
);
create unique index pdv_temporal_timing_approved_idx on public.pdv_temporal_timing_proofs(organization_id,session_id) where approved and revoked_at is null;
alter table public.pdv_temporal_timing_proofs enable row level security;
revoke all on public.pdv_temporal_timing_proofs from public,anon,authenticated;
grant select,insert,delete on public.pdv_temporal_timing_proofs to service_role;
grant update(approved,approval_reference,revoked_at) on public.pdv_temporal_timing_proofs to service_role;
alter table public.pdv_temporal_sessions add column reconciliation jsonb check(reconciliation is null or (jsonb_typeof(reconciliation)='object' and octet_length(reconciliation::text)<=16384)),add column reconciliation_digest text,add column reconciliation_revision integer not null default 0,add column reconciliation_after timestamptz not null default '-infinity';
create index pdv_temporal_recheck_idx on public.pdv_temporal_sessions(organization_id,reconciliation_after) where state='done';
create table public.pdv_temporal_reconciliations (
 organization_id uuid not null,session_id uuid not null,revision integer not null check(revision>0),input_digest text not null check(input_digest ~ '^[a-f0-9]{32}$'),result jsonb not null check(jsonb_typeof(result)='object' and octet_length(result::text)<=16384),created_at timestamptz not null default now(),
 primary key(organization_id,session_id,revision),foreign key(organization_id,session_id) references public.pdv_temporal_sessions(organization_id,session_id) on delete cascade
);
alter table public.pdv_temporal_reconciliations enable row level security;
revoke all on public.pdv_temporal_reconciliations from public,anon,authenticated;
grant select,insert on public.pdv_temporal_reconciliations to service_role;
create function public.pdv_temporal_timing_context(p_org uuid,p_session uuid) returns jsonb language sql security invoker set search_path='' as $fn$
 select jsonb_build_object('proof',to_jsonb(t),'calibration',to_jsonb(c)) from public.pdv_temporal_timing_proofs t
 left join public.pdv_visual_calibrations c on c.id=t.calibration_id and c.organization_id=t.organization_id
 where t.organization_id=p_org and t.session_id=p_session and t.approved and t.revoked_at is null limit 1;
$fn$;
create function public.pdv_temporal_reconciliation_context(p_org uuid,p_session uuid) returns jsonb language plpgsql security invoker set search_path='' as $fn$
declare s record;z record;t jsonb;peers jsonb;sales jsonb;first_at timestamptz;last_at timestamptz;offset_seconds numeric;
begin
 if not exists(select 1 from public.pdv_temporal_gates where organization_id=p_org and enabled) then return null;end if;
 select * into s from public.pdv_temporal_sessions where organization_id=p_org and session_id=p_session and state='done' and expires_at>clock_timestamp();if not found then return null;end if;
 select cz.id,cz.polygon,cp.id profile_id into z from public.camera_zones cz join public.camera_profiles cp on cp.id=cz.camera_profile_id and cp.organization_id=cz.organization_id and cp.is_active
 where cz.organization_id=p_org and cz.id::text=s.sequence->>'zoneId' and cp.camera_id=s.camera_id;if not found then return null;end if;
 t:=public.pdv_temporal_timing_context(p_org,p_session);
 select coalesce(jsonb_agg(v order by v->'sequence'->>'sessionId'),'[]'::jsonb) into peers from (
 select jsonb_build_object('sequence',p.sequence,'frames',p.frames,'timing',public.pdv_temporal_timing_context(p_org,p.session_id)) v
 from public.pdv_temporal_sessions p where p.organization_id=p_org and p.session_id<>p_session and p.expires_at>clock_timestamp()
 and p.sequence->>'branchId'=s.sequence->>'branchId' and p.sequence->>'terminalId'=s.sequence->>'terminalId' order by p.session_id limit 501) p;
 sales:='[]'::jsonb;
 if t is not null then
  first_at:=(t->'proof'->>'first_frame_at')::timestamptz;
  offset_seconds:=(t->'calibration'->>'clock_offset_seconds')::numeric;
  last_at:=first_at+((s.sequence->>'endedAt')::timestamptz-(s.sequence->>'startedAt')::timestamptz);
  -- Bound item expansion before building a JSON snapshot.
  if (select count(*) from (select 1 from public.pdv_legal_sale_items i join public.pdv_legal_sale_records r on r.organization_id=i.organization_id and r.branch_code=i.branch_code and r.terminal_id=i.terminal_id and r.sale_id=i.sale_id
   where r.organization_id=p_org and r.branch_code=s.sequence->>'branchId' and r.terminal_id=s.sequence->>'terminalId'
   and (r.opened_at is null or r.opened_at<=last_at+make_interval(secs=>offset_seconds::double precision)+interval '60 seconds')
   and (r.received_at is null or r.received_at>=first_at+make_interval(secs=>offset_seconds::double precision)-interval '60 seconds') limit 12501) bounded)>12500 then return null;end if;
  select coalesce(jsonb_agg(v order by v->'record'->>'sale_id'),'[]'::jsonb) into sales from (
   select jsonb_build_object('record',to_jsonb(r)-'synced_at'-'organization_id','items',coalesce((select jsonb_agg(to_jsonb(i)-'organization_id' order by i.line_position) from public.pdv_legal_sale_items i where i.organization_id=p_org and i.branch_code=r.branch_code and i.terminal_id=r.terminal_id and i.sale_id=r.sale_id),'[]'::jsonb)) v
   from public.pdv_legal_sale_records r where r.organization_id=p_org and r.branch_code=s.sequence->>'branchId' and r.terminal_id=s.sequence->>'terminalId'
   and (r.opened_at is null or r.opened_at<=last_at+make_interval(secs=>offset_seconds::double precision)+interval '60 seconds')
   and (r.received_at is null or r.received_at>=first_at+make_interval(secs=>offset_seconds::double precision)-interval '60 seconds')
   order by r.sale_id limit 501) r;
 end if;
 return jsonb_build_object('version',1,'sessionId',s.session_id,'visualDigest',s.digest,'visual',s.visual,'sequence',s.sequence,'frames',s.frames,'timing',t,'zone',jsonb_build_object('profileId',z.profile_id,'zoneId',z.id,'polygon',z.polygon),'peers',peers,'sales',sales);
end $fn$;
create function public.pdv_temporal_commit_reconciliation(p_org uuid,p_session uuid,p_context_digest text,p_result jsonb) returns boolean language plpgsql security invoker set search_path='' as $fn$
declare s record;current_context jsonb;revision integer;
begin
 perform 1 from public.pdv_temporal_gates where organization_id=p_org and enabled for update;if not found then return false;end if;
 select * into s from public.pdv_temporal_sessions where organization_id=p_org and session_id=p_session for update;if not found then return false;end if;
 current_context:=public.pdv_temporal_reconciliation_context(p_org,p_session);
 if current_context is null or md5(current_context::text) is distinct from p_context_digest then return false;end if;
 if jsonb_typeof(p_result) is distinct from 'object' or p_result->'version' is distinct from '1'::jsonb or p_result->>'status' is null or p_result->>'status' not in ('waiting_sale','inconclusive') or p_result->>'reason' is null or p_result->>'reason' not in ('clock_unverified','coverage','vision_unavailable','ambiguous','quantity_semantics','sale_missing','sale_unfinished','model_not_homologated','invalid_context','zone_changed','abandoned','visual_uncertainty') or p_result->>'sessionId' is distinct from p_session::text or p_result->>'visualDigest' is distinct from s.digest then return false;end if;
 if exists(select 1 from jsonb_object_keys(p_result) k where k not in ('version','sessionId','visualDigest','status','reason','candidateSaleKey','registeredUnits','observedUnits','difference','checkedAt','partialTrackCount','citedMovementCount')) then return false;end if;
 revision:=s.reconciliation_revision+case when s.reconciliation_digest is distinct from p_context_digest then 1 else 0 end;
 if s.reconciliation_digest is distinct from p_context_digest then insert into public.pdv_temporal_reconciliations(organization_id,session_id,revision,input_digest,result) values(p_org,p_session,revision,p_context_digest,p_result);end if;
 update public.pdv_temporal_sessions set reconciliation=p_result,reconciliation_digest=p_context_digest,reconciliation_revision=revision,reconciliation_after=clock_timestamp()+interval '60 seconds' where organization_id=p_org and session_id=p_session;return true;
end $fn$;
-- Return fingerprint computed over the canonical database JSON; concurrent sale,
-- proof, zone or peer-session edits invalidate an in-flight result at commit.
create function public.pdv_temporal_load_reconciliation(p_org uuid,p_session uuid) returns jsonb language sql security invoker set search_path='' as $fn$
 select case when c is null then null else jsonb_build_object('fingerprint',md5(c::text),'context',c) end from (select public.pdv_temporal_reconciliation_context(p_org,p_session) c) q;
$fn$;
revoke all on function public.pdv_temporal_timing_context(uuid,uuid),public.pdv_temporal_reconciliation_context(uuid,uuid),public.pdv_temporal_load_reconciliation(uuid,uuid),public.pdv_temporal_commit_reconciliation(uuid,uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.pdv_temporal_timing_context(uuid,uuid),public.pdv_temporal_reconciliation_context(uuid,uuid),public.pdv_temporal_load_reconciliation(uuid,uuid),public.pdv_temporal_commit_reconciliation(uuid,uuid,text,jsonb) to service_role;
commit;
