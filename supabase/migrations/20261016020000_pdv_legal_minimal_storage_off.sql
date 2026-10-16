-- Preparação de armazenamento minimizado; não ativa integrações nem job.
-- Depende da migration preparatória 20261015230000 (que continua não aplicada).
begin;

-- Nenhuma política pública: leitura/escrita somente via service_role do backend.
create table if not exists public.pdv_legal_sync_checkpoints (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  branch_code text not null check (length(branch_code) between 1 and 30),
  status text not null default 'paused' check (status = 'paused'),
  last_successful_at timestamptz null,
  updated_at timestamptz not null default now(),
  primary key (organization_id, branch_code)
);

-- Lotes apenas preparados. O status não permite início automático nesta versão.
create table if not exists public.pdv_legal_sync_batches (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  branch_code text not null check (length(branch_code) between 1 and 30),
  window_from timestamptz not null,
  window_to timestamptz not null,
  state text not null default 'prepared' check (state = 'prepared'),
  created_at timestamptz not null default now(),
  check (window_to > window_from),
  unique (organization_id, branch_code, window_from, window_to)
);

-- Cupom sem payload original, nome, endereço, CPF ou dados de cartão.
-- Não inferir status pago a partir de "isCancelado" da venda.
create table if not exists public.pdv_legal_sale_records (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  branch_code text not null check (length(branch_code) between 1 and 30),
  terminal_id text not null check (length(terminal_id) between 1 and 60),
  sale_id text not null check (length(sale_id) between 1 and 120),
  opened_at timestamptz null,
  received_at timestamptz null,
  reversed_at timestamptz null,
  has_item_cancellation boolean not null default false,
  is_reversed boolean not null default false,
  has_payment_record boolean not null default false,
  total_amount numeric(16,2) null,
  cancelled_amount numeric(16,2) null,
  registered_units numeric(14,3) not null check (registered_units >= 0),
  cancelled_units numeric(14,3) not null check (cancelled_units >= 0),
  synced_at timestamptz not null default now(),
  primary key (organization_id, branch_code, terminal_id, sale_id),
  check (total_amount is null or total_amount >= 0),
  check (cancelled_amount is null or cancelled_amount >= 0)
);
create index if not exists pdv_legal_sale_by_received
  on public.pdv_legal_sale_records(organization_id, branch_code, received_at desc);

-- Itens da venda: posição estável fornecida pelo iterador do cupom detalhado.
-- Não armazenar texto livre do motivo/usuário, descrição de cliente ou numCartao.
create table if not exists public.pdv_legal_sale_items (
  organization_id uuid not null,
  branch_code text not null,
  terminal_id text not null,
  sale_id text not null,
  line_position integer not null check (line_position >= 0),
  product_code text null check (length(product_code) <= 120),
  sale_reference text null check (length(sale_reference) <= 120),
  quantity numeric(14,3) not null check (quantity >= 0),
  is_cancelled boolean not null default false,
  moved_at timestamptz null,
  cancelled_at timestamptz null,
  primary key (organization_id, branch_code, terminal_id, sale_id, line_position),
  foreign key (organization_id, branch_code, terminal_id, sale_id)
    references public.pdv_legal_sale_records(organization_id, branch_code, terminal_id, sale_id)
    on delete cascade
);
create index if not exists pdv_legal_items_by_movement
  on public.pdv_legal_sale_items(organization_id, branch_code, moved_at desc);

-- Estas relações são privadas apesar de estarem no schema exposto (public).
alter table public.pdv_legal_sync_checkpoints enable row level security;
alter table public.pdv_legal_sync_batches enable row level security;
alter table public.pdv_legal_sale_records enable row level security;
alter table public.pdv_legal_sale_items enable row level security;
revoke all on public.pdv_legal_sync_checkpoints from public, anon, authenticated;
revoke all on public.pdv_legal_sync_batches from public, anon, authenticated;
revoke all on public.pdv_legal_sale_records from public, anon, authenticated;
revoke all on public.pdv_legal_sale_items from public, anon, authenticated;
grant all on public.pdv_legal_sync_checkpoints to service_role;
grant all on public.pdv_legal_sync_batches to service_role;
grant all on public.pdv_legal_sale_records to service_role;
grant all on public.pdv_legal_sale_items to service_role;
commit;
