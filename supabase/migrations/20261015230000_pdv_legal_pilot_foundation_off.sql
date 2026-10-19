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
-- Mapeamento opcional da área de conferência; fica em rascunho, sem capturar
-- nem gerar mensagens enquanto não houver gate de ativação.
create table if not exists public.pdv_legal_camera_bindings (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  camera_id uuid not null references public.cameras(id) on delete cascade,
  branch_code text not null check (length(branch_code) between 1 and 30),
  terminal_id text not null check (length(terminal_id) between 1 and 60),
  zone_id uuid not null references public.camera_zones(id) on delete restrict,
  status text not null default 'draft' check (status = 'draft'),
  configured_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, camera_id)
);
-- Não permitir associar câmeras ou zonas de outro cliente; protege mesmo
-- contra um futuro erro de servidor que use service_role.
create or replace function private.validate_pdv_legal_camera_binding()
returns trigger language plpgsql set search_path = '' as $$
begin
  if not exists (
    select 1 from public.cameras c
    where c.id = new.camera_id and c.organization_id = new.organization_id
  ) then raise exception 'pdv_camera_scope_invalid'; end if;
  if not exists (
    select 1 from public.camera_zones z
    join public.camera_profiles p on p.id = z.camera_profile_id
    where z.id = new.zone_id and p.camera_id = new.camera_id
      and p.organization_id = new.organization_id and p.is_active = true
  ) then raise exception 'pdv_zone_scope_invalid'; end if;
  if not exists (
    select 1 from public.pdv_legal_connections conn
    where conn.organization_id = new.organization_id and conn.status = 'paused'
  ) then raise exception 'pdv_connection_not_configured'; end if;
  return new;
end $$;
revoke all on function private.validate_pdv_legal_camera_binding() from public, anon, authenticated;
grant execute on function private.validate_pdv_legal_camera_binding() to service_role;
drop trigger if exists trg_validate_pdv_legal_camera_binding on public.pdv_legal_camera_bindings;
create trigger trg_validate_pdv_legal_camera_binding
before insert or update on public.pdv_legal_camera_bindings
for each row execute function private.validate_pdv_legal_camera_binding();
alter table public.pdv_legal_camera_bindings enable row level security;
revoke all on table public.pdv_legal_camera_bindings from public, anon, authenticated;
grant all on table public.pdv_legal_camera_bindings to service_role;
create index if not exists pdv_legal_camera_bindings_camera_idx
on public.pdv_legal_camera_bindings(camera_id);
commit;
