-- Additive, service-only reconciliation v2. No activation, AI, worker or seed.
-- Requires the existing temporal/reconciliation tables; historical SQL is intact.
begin;
set local lock_timeout='2s';
set local statement_timeout='10s';
-- Fail before creating anything if an OFF-by-default prerequisite was skipped.
-- In production on 2026-10-30 the temporal queue exists but the visual queue,
-- its calibration layer and deterministic reconciliation layer are absent.
-- This is a guard, never a shortcut or implicit activation.
do $prerequisites$
declare missing text;
begin
 select string_agg(item, ', ' order by item) into missing from (
  values
   ('public.pdv_visual_pilot_gates',to_regclass('public.pdv_visual_pilot_gates') is not null),
   ('public.pdv_visual_jobs',to_regclass('public.pdv_visual_jobs') is not null),
   ('public.pdv_visual_job_specs',to_regclass('public.pdv_visual_job_specs') is not null),
   ('public.pdv_visual_job_results',to_regclass('public.pdv_visual_job_results') is not null),
   ('public.pdv_visual_calibrations',to_regclass('public.pdv_visual_calibrations') is not null),
   ('public.pdv_visual_evidence_timings',to_regclass('public.pdv_visual_evidence_timings') is not null),
   ('public.pdv_temporal_sessions',to_regclass('public.pdv_temporal_sessions') is not null),
   ('public.pdv_temporal_timing_proofs',to_regclass('public.pdv_temporal_timing_proofs') is not null),
   ('public.pdv_temporal_reconciliations',to_regclass('public.pdv_temporal_reconciliations') is not null),
   ('public.pdv_temporal_reconciliation_context(uuid,uuid)',to_regprocedure('public.pdv_temporal_reconciliation_context(uuid,uuid)') is not null),
   ('public.pdv_temporal_timing_context(uuid,uuid)',to_regprocedure('public.pdv_temporal_timing_context(uuid,uuid)') is not null),
   ('public.pdv_temporal_load_reconciliation(uuid,uuid)',to_regprocedure('public.pdv_temporal_load_reconciliation(uuid,uuid)') is not null),
   ('public.pdv_temporal_commit_reconciliation(uuid,uuid,text,jsonb)',to_regprocedure('public.pdv_temporal_commit_reconciliation(uuid,uuid,text,jsonb)') is not null),
   ('public.pdv_temporal_sessions.reconciliation',exists(
     select 1 from information_schema.columns where table_schema='public'
       and table_name='pdv_temporal_sessions' and column_name='reconciliation')),
   ('public.pdv_temporal_sessions.reconciliation_after',exists(
     select 1 from information_schema.columns where table_schema='public'
       and table_name='pdv_temporal_sessions' and column_name='reconciliation_after'))
 ) as required(item,present) where not present;
 if missing is not null then
  raise exception using
   errcode='P0001',
   message='pdv_cross_zone_missing_prerequisite_schema',
   detail=missing,
   hint='On an isolated schema-faithful clone, validate and apply visual_queue_off, visual_retry_off, visual_storage_off, visual_calibration_off, and temporal_reconciliation_off in order. The temporal_sessions_off migration is already applied in production under a different migration version: do NOT reapply it.';
 end if;
end $prerequisites$;
create index if not exists pdv_temporal_cross_zone_idx on public.pdv_temporal_sessions(organization_id,camera_id,expires_at,session_id);
create or replace function public.pdv_temporal_reconciliation_context_v2(p_org uuid,p_session uuid)
returns jsonb language plpgsql security invoker set search_path='' as $fn$
declare s record; base jsonb; bindings jsonb; profiles jsonb; zones jsonb; peers jsonb; value jsonb;
begin
 base:=public.pdv_temporal_reconciliation_context(p_org,p_session);if base is null then return null;end if;
 select * into s from public.pdv_temporal_sessions where organization_id=p_org and session_id=p_session;
 select coalesce(jsonb_agg(jsonb_build_object('id',b.id,'organizationId',b.organization_id,'cameraId',b.camera_id,'zoneId',b.zone_id,'branchId',b.branch_code,'terminalId',upper(b.terminal_id),'status',b.status) order by b.id),'[]'::jsonb)
 into bindings from public.pdv_legal_camera_bindings b where b.organization_id=p_org and b.camera_id=s.camera_id;
 if jsonb_array_length(bindings) not between 1 and 4 or not exists(select 1 from jsonb_array_elements(bindings) b where b->>'zoneId'=s.sequence->>'zoneId' and b->>'branchId'=s.sequence->>'branchId' and b->>'terminalId'=s.sequence->>'terminalId' and b->>'status'='draft') then return null;end if;
 select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'active',p.is_active) order by p.id),'[]'::jsonb) into profiles from public.camera_profiles p where p.organization_id=p_org and p.camera_id=s.camera_id;
 select coalesce(jsonb_agg(jsonb_build_object('id',z.id,'profileId',z.camera_profile_id,'type',z.zone_type,'polygon',z.polygon) order by z.id),'[]'::jsonb) into zones from public.camera_zones z join public.camera_profiles p on p.id=z.camera_profile_id and p.organization_id=z.organization_id where z.organization_id=p_org and p.camera_id=s.camera_id;
 if jsonb_array_length(profiles)>100 or jsonb_array_length(zones)>200 then return null;end if;
 select coalesce(jsonb_agg(v order by v->'sequence'->>'sessionId'),'[]'::jsonb) into peers from (
  select jsonb_build_object('sequence',p.sequence,'frames',p.frames,'timing',public.pdv_temporal_timing_context(p_org,p.session_id),
   'zone',(select jsonb_build_object('profileId',cp.id,'zoneId',z.id,'polygon',z.polygon) from public.camera_zones z join public.camera_profiles cp on cp.id=z.camera_profile_id and cp.organization_id=z.organization_id and cp.is_active where z.organization_id=p_org and cp.camera_id=s.camera_id and z.id::text=p.sequence->>'zoneId')) v
  from public.pdv_temporal_sessions p where p.organization_id=p_org and p.camera_id=s.camera_id and p.session_id<>p_session and p.expires_at>clock_timestamp() and p.sequence->>'branchId'=s.sequence->>'branchId' and p.sequence->>'zoneId'<>s.sequence->>'zoneId' order by p.session_id limit 9
 ) bounded;
 if jsonb_array_length(peers)>8 then return null;end if;
 value:=base||jsonb_build_object('crossZone',jsonb_build_object('version',1,'snapshot','atomic','multipleBindings',jsonb_array_length(bindings)>1,'bindings',bindings,'profiles',profiles,'zones',zones,'peers',peers));
 if octet_length(value::text)>1048576 then return null;end if;
 return value;
end $fn$;
create or replace function public.pdv_temporal_load_reconciliation_v2(p_org uuid,p_session uuid)
returns jsonb language sql security invoker set search_path='' as $fn$
 select case when c is null then null else jsonb_build_object('fingerprint',md5(c::text),'context',c) end from (select public.pdv_temporal_reconciliation_context_v2(p_org,p_session) c) q;
$fn$;
create or replace function public.pdv_temporal_commit_reconciliation_v2(p_org uuid,p_session uuid,p_context_digest text,p_result jsonb)
returns boolean language plpgsql security invoker set search_path='' set lock_timeout='2s' as $fn$
declare s record; camera uuid; current_context jsonb; revision integer;
begin
 perform 1 from public.pdv_temporal_gates where organization_id=p_org and enabled for update;if not found then return false;end if;
 select camera_id into camera from public.pdv_temporal_sessions where organization_id=p_org and session_id=p_session;if camera is null then return false;end if;
 -- Parent FOR UPDATE fences FK-backed inserts; child row locks fence edits.
 -- Stable order is shared by all v2 commits. Never lock another tenant.
 perform 1 from public.cameras where organization_id=p_org and id=camera for update;if not found then return false;end if;
 perform 1 from public.camera_profiles where organization_id=p_org and camera_id=camera order by id for update;
 perform 1 from public.camera_zones where organization_id=p_org and camera_profile_id in(select id from public.camera_profiles where organization_id=p_org and camera_id=camera) order by id for update;
 perform 1 from public.pdv_legal_camera_bindings where organization_id=p_org and camera_id=camera order by id for update;
 perform 1 from public.pdv_temporal_sessions where organization_id=p_org and camera_id=camera order by session_id for update;
 perform 1 from public.pdv_temporal_timing_proofs where organization_id=p_org and session_id in(select session_id from public.pdv_temporal_sessions where organization_id=p_org and camera_id=camera) order by id for update;
 perform 1 from public.pdv_visual_calibrations where organization_id=p_org and camera_id=camera order by id for update;
 select * into s from public.pdv_temporal_sessions where organization_id=p_org and session_id=p_session;
 current_context:=public.pdv_temporal_reconciliation_context_v2(p_org,p_session);
 if current_context is null or md5(current_context::text) is distinct from p_context_digest then return false;end if;
 if jsonb_typeof(p_result) is distinct from 'object' or p_result->'version' is distinct from '1'::jsonb or p_result->>'status' is null or p_result->>'status' not in ('waiting_sale','inconclusive') or p_result->>'reason' is null or p_result->>'reason' not in ('clock_unverified','coverage','vision_unavailable','ambiguous','quantity_semantics','sale_missing','sale_unfinished','model_not_homologated','invalid_context','zone_changed','abandoned','visual_uncertainty') or p_result->>'sessionId' is distinct from p_session::text or p_result->>'visualDigest' is distinct from s.digest then return false;end if;
 if exists(select 1 from jsonb_object_keys(p_result) k where k not in ('version','sessionId','visualDigest','status','reason','candidateSaleKey','registeredUnits','observedUnits','difference','checkedAt','partialTrackCount','citedMovementCount')) then return false;end if;
 -- This release provides no approved cross-zone identity proof. Atomicity is
 -- necessary, but never sufficient to certify shared-object commercial counts.
 if (current_context->'crossZone'->>'multipleBindings')::boolean and (p_result->>'reason' is distinct from 'ambiguous' or p_result->'candidateSaleKey' is distinct from 'null'::jsonb or p_result->'registeredUnits' is distinct from 'null'::jsonb or p_result->'observedUnits' is distinct from 'null'::jsonb or p_result->'difference' is distinct from 'null'::jsonb) then return false;end if;
 revision:=s.reconciliation_revision+case when s.reconciliation_digest is distinct from p_context_digest then 1 else 0 end;
 if s.reconciliation_digest is distinct from p_context_digest then insert into public.pdv_temporal_reconciliations(organization_id,session_id,revision,input_digest,result) values(p_org,p_session,revision,p_context_digest,p_result);end if;
 update public.pdv_temporal_sessions set reconciliation=p_result,reconciliation_digest=p_context_digest,reconciliation_revision=revision,reconciliation_after=clock_timestamp()+interval '60 seconds' where organization_id=p_org and session_id=p_session;
 return true;
end $fn$;
create or replace function public.pdv_temporal_commit_reconciliation(p_org uuid,p_session uuid,p_context_digest text,p_result jsonb) returns boolean language plpgsql security invoker set search_path='' set lock_timeout='2s' as $fn$
declare s record;current_context jsonb;revision integer;selected_camera uuid;
begin
 perform 1 from public.pdv_temporal_gates where organization_id=p_org and enabled for update;if not found then return false;end if;
 -- Legacy callers cannot bypass the new multi-zone restriction during rollout.
 select camera_id into selected_camera from public.pdv_temporal_sessions where organization_id=p_org and session_id=p_session;
 perform 1 from public.cameras where organization_id=p_org and id=selected_camera for update;if not found then return false;end if;
 perform 1 from public.pdv_legal_camera_bindings where organization_id=p_org and camera_id=selected_camera order by id for update;
 perform 1 from public.pdv_temporal_sessions where organization_id=p_org and camera_id=selected_camera order by session_id for update;
 if (select count(*) from public.pdv_legal_camera_bindings where organization_id=p_org and camera_id=selected_camera)>1 or exists(select 1 from public.pdv_temporal_sessions p join public.pdv_temporal_sessions current on current.organization_id=p.organization_id and current.camera_id=p.camera_id and current.session_id=p_session where p.organization_id=p_org and p.session_id<>p_session and p.expires_at>clock_timestamp() and p.sequence->>'zoneId'<>current.sequence->>'zoneId') then return false;end if;

 select * into s from public.pdv_temporal_sessions where organization_id=p_org and session_id=p_session for update;if not found then return false;end if;
 current_context:=public.pdv_temporal_reconciliation_context(p_org,p_session);
 if current_context is null or md5(current_context::text) is distinct from p_context_digest then return false;end if;
 if jsonb_typeof(p_result) is distinct from 'object' or p_result->'version' is distinct from '1'::jsonb or p_result->>'status' is null or p_result->>'status' not in ('waiting_sale','inconclusive') or p_result->>'reason' is null or p_result->>'reason' not in ('clock_unverified','coverage','vision_unavailable','ambiguous','quantity_semantics','sale_missing','sale_unfinished','model_not_homologated','invalid_context','zone_changed','abandoned','visual_uncertainty') or p_result->>'sessionId' is distinct from p_session::text or p_result->>'visualDigest' is distinct from s.digest then return false;end if;
 if exists(select 1 from jsonb_object_keys(p_result) k where k not in ('version','sessionId','visualDigest','status','reason','candidateSaleKey','registeredUnits','observedUnits','difference','checkedAt','partialTrackCount','citedMovementCount')) then return false;end if;
 revision:=s.reconciliation_revision+case when s.reconciliation_digest is distinct from p_context_digest then 1 else 0 end;
 if s.reconciliation_digest is distinct from p_context_digest then insert into public.pdv_temporal_reconciliations(organization_id,session_id,revision,input_digest,result) values(p_org,p_session,revision,p_context_digest,p_result);end if;
 update public.pdv_temporal_sessions set reconciliation=p_result,reconciliation_digest=p_context_digest,reconciliation_revision=revision,reconciliation_after=clock_timestamp()+interval '60 seconds' where organization_id=p_org and session_id=p_session;return true;
end $fn$;
revoke all on function public.pdv_temporal_reconciliation_context_v2(uuid,uuid),public.pdv_temporal_load_reconciliation_v2(uuid,uuid),public.pdv_temporal_commit_reconciliation_v2(uuid,uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.pdv_temporal_reconciliation_context_v2(uuid,uuid),public.pdv_temporal_load_reconciliation_v2(uuid,uuid),public.pdv_temporal_commit_reconciliation_v2(uuid,uuid,text,jsonb) to service_role;

-- Fiscal data can change after the optimistic CAS read. Invalidate only the
-- current projection in the SAME writer transaction; audit revisions survive.
-- Transition tables group each statement. Legacy item loops still issue one
-- statement per item; benchmark that path and do not claim a free batch trigger.
create or replace function private.invalidate_pdv_temporal_fiscal_v2()
returns trigger language plpgsql security invoker set search_path='' as $fn$
declare scopes text;
begin
 if tg_op='INSERT' then scopes:='select distinct organization_id,branch_code,terminal_id from new_rows';
 elsif tg_op='DELETE' then scopes:='select distinct organization_id,branch_code,terminal_id from old_rows';
 else scopes:='select organization_id,branch_code,terminal_id from new_rows union select organization_id,branch_code,terminal_id from old_rows';end if;
 -- Lock unconditionally in a separate SPI command. A dirty-field predicate
 -- in the same UPDATE can be pushed before locking and miss an uncommitted
 -- concurrent projection. The next command takes a fresh READ COMMITTED view.
 execute 'with scopes as ('||scopes||') select s.organization_id,s.session_id
 from public.pdv_temporal_sessions s join scopes f on f.organization_id=s.organization_id and f.branch_code=s.sequence->>''branchId'' and upper(f.terminal_id)=s.sequence->>''terminalId''
 where s.state=''done'' and s.expires_at>clock_timestamp()
 order by s.organization_id,s.session_id for update of s';
 execute 'with scopes as ('||scopes||') update public.pdv_temporal_sessions s
 set reconciliation=null,reconciliation_digest=null,reconciliation_after=''-infinity''::timestamptz
 from scopes f where f.organization_id=s.organization_id and f.branch_code=s.sequence->>''branchId'' and upper(f.terminal_id)=s.sequence->>''terminalId''
 and s.state=''done'' and s.expires_at>clock_timestamp()
 and (s.reconciliation is not null or s.reconciliation_digest is not null or s.reconciliation_after<>''-infinity''::timestamptz)';
 return null;
end $fn$;
revoke all on function private.invalidate_pdv_temporal_fiscal_v2() from public,anon,authenticated;
grant execute on function private.invalidate_pdv_temporal_fiscal_v2() to service_role;
drop trigger if exists trg_pdv_legal_sale_records_insert_temporal_v2 on public.pdv_legal_sale_records;
create trigger trg_pdv_legal_sale_records_insert_temporal_v2 after insert on public.pdv_legal_sale_records referencing new table as new_rows for each statement execute function private.invalidate_pdv_temporal_fiscal_v2();
drop trigger if exists trg_pdv_legal_sale_records_update_temporal_v2 on public.pdv_legal_sale_records;
create trigger trg_pdv_legal_sale_records_update_temporal_v2 after update on public.pdv_legal_sale_records referencing old table as old_rows new table as new_rows for each statement execute function private.invalidate_pdv_temporal_fiscal_v2();
drop trigger if exists trg_pdv_legal_sale_records_delete_temporal_v2 on public.pdv_legal_sale_records;
create trigger trg_pdv_legal_sale_records_delete_temporal_v2 after delete on public.pdv_legal_sale_records referencing old table as old_rows for each statement execute function private.invalidate_pdv_temporal_fiscal_v2();
drop trigger if exists trg_pdv_legal_sale_items_insert_temporal_v2 on public.pdv_legal_sale_items;
create trigger trg_pdv_legal_sale_items_insert_temporal_v2 after insert on public.pdv_legal_sale_items referencing new table as new_rows for each statement execute function private.invalidate_pdv_temporal_fiscal_v2();
drop trigger if exists trg_pdv_legal_sale_items_update_temporal_v2 on public.pdv_legal_sale_items;
create trigger trg_pdv_legal_sale_items_update_temporal_v2 after update on public.pdv_legal_sale_items referencing old table as old_rows new table as new_rows for each statement execute function private.invalidate_pdv_temporal_fiscal_v2();
drop trigger if exists trg_pdv_legal_sale_items_delete_temporal_v2 on public.pdv_legal_sale_items;
create trigger trg_pdv_legal_sale_items_delete_temporal_v2 after delete on public.pdv_legal_sale_items referencing old table as old_rows for each statement execute function private.invalidate_pdv_temporal_fiscal_v2();

commit;
