-- Draft for validation before applying the production migration.
-- Keep the existing PDV Legal receipt FK semantics, and add an exact local
-- module receipt/terminal binding instead of writing synthetic fiscal rows.
begin;
alter table public.agent_pdv_modules add constraint agent_pdv_modules_clip_scope_unique unique(id,organization_id,agent_id,branch_code);
alter table public.agent_pdv_receipts add constraint agent_pdv_receipts_clip_scope_unique unique(module_id,sale_id,terminal_id);
alter table public.agent_pdv_terminals add constraint agent_pdv_terminals_clip_scope_unique unique(module_id,terminal_id,camera_id,zone_id);
alter table public.pdv_sale_clips add column local_module_id uuid;
alter table public.pdv_sale_clips add column legacy_organization_id uuid generated always as
 (case when local_module_id is null then organization_id else null end) stored;
alter table public.pdv_sale_clips add constraint pdv_sale_clips_legacy_receipt_fkey foreign key(legacy_organization_id,branch_code,terminal_id,sale_id)
 references public.pdv_legal_sale_records(organization_id,branch_code,terminal_id,sale_id) on delete cascade;
alter table public.pdv_sale_clips add constraint pdv_sale_clips_local_module_fkey foreign key(local_module_id,organization_id,agent_id,branch_code)
 references public.agent_pdv_modules(id,organization_id,agent_id,branch_code) on delete cascade;
alter table public.pdv_sale_clips add constraint pdv_sale_clips_local_receipt_fkey foreign key(local_module_id,sale_id,terminal_id)
 references public.agent_pdv_receipts(module_id,sale_id,terminal_id) on delete cascade;
alter table public.pdv_sale_clips add constraint pdv_sale_clips_local_binding_fkey foreign key(local_module_id,terminal_id,camera_id,zone_id)
 references public.agent_pdv_terminals(module_id,terminal_id,camera_id,zone_id) on delete cascade;
-- This initial pilot preserves the existing legacy unique key and conflict
-- target. A collision across modules is rejected, never reassigns evidence.
-- Before supporting multiple local modules with duplicate branch/register/
-- sale IDs in one tenant, migrate the unique key and all writers together.
alter table public.pdv_sale_clips drop constraint pdv_sale_clips_organization_id_branch_code_terminal_id_sal_fkey;
commit;
