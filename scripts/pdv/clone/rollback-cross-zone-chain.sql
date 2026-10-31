-- Reverts EXACTLY the six-file cross-zone chain (visual_queue_off, visual_retry_off, visual_storage_off,
-- visual_calibration_off, temporal_reconciliation_off, cross_zone_atomic_context_off) and nothing else.
-- pdv_temporal_sessions_off (production version 20261030182204) is NOT touched.
-- Refuses to run if any table created by the chain holds rows: export them first, then set
--   set local pdv.rollback_discard_chain_rows = 'confirmed';
-- inside the same transaction to acknowledge the loss explicitly. Validated on the faithful clone
-- (scripts/test-pdv-cross-zone-chain-faithful.py::test_13). Requires operator authorization in production.
begin;
set local lock_timeout = '2s';
set local statement_timeout = '30s';
do $guard$
declare n bigint := 0; t text;
begin
 foreach t in array array['pdv_visual_pilot_gates','pdv_visual_jobs','pdv_visual_job_specs','pdv_visual_job_results',
   'pdv_visual_calibrations','pdv_visual_evidence_timings','pdv_temporal_timing_proofs','pdv_temporal_reconciliations'] loop
  if to_regclass('public.'||t) is not null then execute format('select count(*) from public.%I', t) into strict n; end if;
  if n > 0 and coalesce(current_setting('pdv.rollback_discard_chain_rows', true), '') <> 'confirmed' then
   raise exception using errcode='P0001', message='pdv_chain_rollback_would_discard_rows', detail=t||' has '||n||' rows';
  end if;
 end loop;
 if exists (select 1 from public.pdv_temporal_sessions where reconciliation is not null)
    and coalesce(current_setting('pdv.rollback_discard_chain_rows', true), '') <> 'confirmed' then
  raise exception using errcode='P0001', message='pdv_chain_rollback_would_discard_rows', detail='pdv_temporal_sessions.reconciliation';
 end if;
end $guard$;
-- 20261031015437 (v2 protocol, fiscal invalidation)
drop trigger if exists trg_pdv_legal_sale_records_insert_temporal_v2 on public.pdv_legal_sale_records;
drop trigger if exists trg_pdv_legal_sale_records_update_temporal_v2 on public.pdv_legal_sale_records;
drop trigger if exists trg_pdv_legal_sale_records_delete_temporal_v2 on public.pdv_legal_sale_records;
drop trigger if exists trg_pdv_legal_sale_items_insert_temporal_v2 on public.pdv_legal_sale_items;
drop trigger if exists trg_pdv_legal_sale_items_update_temporal_v2 on public.pdv_legal_sale_items;
drop trigger if exists trg_pdv_legal_sale_items_delete_temporal_v2 on public.pdv_legal_sale_items;
drop function if exists private.invalidate_pdv_temporal_fiscal_v2();
drop function if exists public.pdv_temporal_commit_reconciliation_v2(uuid,uuid,text,jsonb);
drop function if exists public.pdv_temporal_load_reconciliation_v2(uuid,uuid);
drop function if exists public.pdv_temporal_reconciliation_context_v2(uuid,uuid);
drop index if exists public.pdv_temporal_cross_zone_idx;
-- 20261028190243 (deterministic reconciliation v1)
drop function if exists public.pdv_temporal_load_reconciliation(uuid,uuid);
drop function if exists public.pdv_temporal_commit_reconciliation(uuid,uuid,text,jsonb);
drop function if exists public.pdv_temporal_reconciliation_context(uuid,uuid);
drop function if exists public.pdv_temporal_timing_context(uuid,uuid);
drop table if exists public.pdv_temporal_reconciliations;
drop table if exists public.pdv_temporal_timing_proofs;
drop index if exists public.pdv_temporal_recheck_idx;
alter table public.pdv_temporal_sessions
 drop column if exists reconciliation, drop column if exists reconciliation_digest,
 drop column if exists reconciliation_revision, drop column if exists reconciliation_after;
-- 20261028013121 (calibration)
drop function if exists public.pdv_visual_load_calibration(uuid,uuid,uuid,text,text,uuid[]);
drop table if exists public.pdv_visual_evidence_timings;
drop table if exists public.pdv_visual_calibrations;
-- 20261028010751 (specs/results)
drop function if exists public.pdv_visual_commit_result(uuid,uuid,uuid,jsonb);
drop function if exists public.pdv_visual_load_spec(uuid,uuid,uuid);
drop function if exists public.pdv_visual_enqueue_spec(uuid,uuid,uuid,integer,text,timestamptz,jsonb);
drop table if exists public.pdv_visual_job_results;
drop table if exists public.pdv_visual_job_specs;
-- 20261027194524 + 20261027190220 (visual queue)
drop function if exists public.pdv_visual_retry(uuid,uuid,uuid);
drop function if exists public.pdv_visual_finish(uuid,uuid,uuid,text);
drop function if exists public.pdv_visual_claim(uuid,integer);
drop function if exists public.pdv_visual_enqueue(uuid,uuid,uuid,integer,text,timestamptz);
drop table if exists public.pdv_visual_jobs;
drop table if exists public.pdv_visual_pilot_gates;
commit;
