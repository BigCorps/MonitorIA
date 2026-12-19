-- Apply only after the module-scoped writers/readers and policy consumers
-- are qualified, deployed and verified; the second fiscal module is paused.
-- Keep the replacement uniqueness constraint, including the official NULL lane.
-- No sale or evidence row is changed. Do not use CASCADE.
begin;
set local lock_timeout = '2s';
set local statement_timeout = '15s';
do $check$
begin
 if not exists (
   select 1 from pg_constraint c
   join pg_index i on i.indexrelid=c.conindid
   where c.conrelid='public.pdv_sale_clips'::regclass
     and c.conname='pdv_sale_clips_module_receipt_part_key'
     and c.contype='u' and c.convalidated and i.indisvalid and i.indisready
     and pg_get_constraintdef(c.oid)='UNIQUE NULLS NOT DISTINCT (organization_id, branch_code, terminal_id, sale_id, part_index, local_module_id)'
 ) or not exists (
   select 1 from pg_constraint c
   where c.conrelid='public.pdv_sale_clips'::regclass
     and c.conname='pdv_sale_clips_organization_id_branch_code_terminal_id_sale_key'
     and c.contype='u' and c.convalidated
     and pg_get_constraintdef(c.oid)='UNIQUE (organization_id, branch_code, terminal_id, sale_id, part_index)'
 ) then
   raise exception 'pdv_clip_identity_migration_precondition_failed';
 end if;
end $check$;
alter table public.pdv_sale_clips
 drop constraint pdv_sale_clips_organization_id_branch_code_terminal_id_sale_key;
commit;
