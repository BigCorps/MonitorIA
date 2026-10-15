-- Gate PREPARATÓRIO. Não aplicar sem autorização específica.
-- Nenhuma credencial nem sincronização é ativada por esta migration.
begin;
create table if not exists public.pdv_legal_connections (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null unique references public.organizations(id) on delete cascade,
  credential_ciphertext text not null check (length(credential_ciphertext) between 20 and 5000),
  authorization_reference text not null check (length(authorization_reference) between 8 and 250),
  status text not null default 'paused' check (status = 'paused'),
  configured_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
comment on table public.pdv_legal_connections is
  'Credencial do fornecedor cifrada no servidor, sem consulta/ativação automática nesta fase.';
create index if not exists pdv_legal_connections_org_idx on public.pdv_legal_connections(organization_id);
alter table public.pdv_legal_connections enable row level security;
revoke all on table public.pdv_legal_connections from public, anon, authenticated;
grant all on table public.pdv_legal_connections to service_role;
commit;
