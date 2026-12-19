-- Stage 1 of PDV multi-installation rollout (#378).
-- Keep the original unique constraint until all writers AND readers are
-- deployed and verified. NULL represents the official provider, not a wildcard.
begin;
set local lock_timeout = '2s';
set local statement_timeout = '30s';
alter table public.pdv_sale_clips
  add constraint pdv_sale_clips_module_receipt_part_key
  unique nulls not distinct
    (organization_id, branch_code, terminal_id, sale_id, part_index, local_module_id);
commit;
