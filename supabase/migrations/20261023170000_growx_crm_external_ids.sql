-- Mapeamento estável do CRM externo; integração permanece desligada até a GrowX confirmar o fornecedor.
create table if not exists public.marketing_crm_external_ids (
  id uuid primary key default gen_random_uuid(),
  destination text not null default 'growx_crm'
    check (destination = 'growx_crm'),
  source_type text not null,
  source_id uuid not null,
  external_id text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(destination, source_type, source_id),
  unique(destination, source_type, external_id)
);
alter table public.marketing_crm_external_ids enable row level security;
revoke all on public.marketing_crm_external_ids from anon, authenticated;
grant select, insert, update, delete on public.marketing_crm_external_ids to service_role;
-- Nunca criar chaves de API externas ou agendadores habilitados nesta etapa.
