-- READ ONLY. Intended for production schema inspection before planning a clone.
-- No DDL, DML, RPC activation, customer data or secrets.
-- Run with psql -X -v ON_ERROR_STOP=1 -f, or the Supabase SQL editor.
with required(name, source_migration, available) as (
 values
 ('pdv_visual_pilot_gates','20261027190220_pdv_visual_queue_off.sql',to_regclass('public.pdv_visual_pilot_gates') is not null),
 ('pdv_visual_jobs','20261027190220_pdv_visual_queue_off.sql',to_regclass('public.pdv_visual_jobs') is not null),
 ('pdv_visual_job_specs','20261028010751_pdv_visual_storage_off.sql',to_regclass('public.pdv_visual_job_specs') is not null),
 ('pdv_visual_job_results','20261028010751_pdv_visual_storage_off.sql',to_regclass('public.pdv_visual_job_results') is not null),
 ('pdv_visual_calibrations','20261028013121_pdv_visual_calibration_off.sql',to_regclass('public.pdv_visual_calibrations') is not null),
 ('pdv_visual_evidence_timings','20261028013121_pdv_visual_calibration_off.sql',to_regclass('public.pdv_visual_evidence_timings') is not null),
 ('pdv_temporal_sessions','20261028134816_pdv_temporal_sessions_off.sql',to_regclass('public.pdv_temporal_sessions') is not null),
 ('pdv_temporal_upload_reservations','20261028134816_pdv_temporal_sessions_off.sql',to_regclass('public.pdv_temporal_upload_reservations') is not null),
 ('pdv_temporal_timing_proofs','20261028190243_pdv_temporal_reconciliation_off.sql',to_regclass('public.pdv_temporal_timing_proofs') is not null),
 ('pdv_temporal_reconciliations','20261028190243_pdv_temporal_reconciliation_off.sql',to_regclass('public.pdv_temporal_reconciliations') is not null),
 ('pdv_temporal_reconciliation_context(uuid,uuid)','20261028190243_pdv_temporal_reconciliation_off.sql',to_regprocedure('public.pdv_temporal_reconciliation_context(uuid,uuid)') is not null),
 ('pdv_temporal_timing_context(uuid,uuid)','20261028190243_pdv_temporal_reconciliation_off.sql',to_regprocedure('public.pdv_temporal_timing_context(uuid,uuid)') is not null),
 ('pdv_temporal_load_reconciliation(uuid,uuid)','20261028190243_pdv_temporal_reconciliation_off.sql',to_regprocedure('public.pdv_temporal_load_reconciliation(uuid,uuid)') is not null),
 ('pdv_temporal_commit_reconciliation(uuid,uuid,text,jsonb)','20261028190243_pdv_temporal_reconciliation_off.sql',to_regprocedure('public.pdv_temporal_commit_reconciliation(uuid,uuid,text,jsonb)') is not null),
 ('pdv_temporal_sessions.reconciliation','20261028190243_pdv_temporal_reconciliation_off.sql',exists (select 1 from information_schema.columns where table_schema='public' and table_name='pdv_temporal_sessions' and column_name='reconciliation')),
 ('pdv_temporal_sessions.reconciliation_after','20261028190243_pdv_temporal_reconciliation_off.sql',exists (select 1 from information_schema.columns where table_schema='public' and table_name='pdv_temporal_sessions' and column_name='reconciliation_after'))
)
select name,source_migration,case when available then 'present' else 'MISSING' end as state
from required
order by available,name;

-- Should return false until specifically approved after real-image calibration.
select organization_id,enabled from public.pdv_temporal_gates
order by organization_id;
