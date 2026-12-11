create table public.pdv_legal_official_branches (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  branch_code text not null check (branch_code ~ '^[1-9][0-9]{0,9}$'),
  site_id uuid not null references public.sites(id) on delete restrict,
  authorization_reference text not null check (length(authorization_reference) between 8 and 250),
  terminal_ids text[] not null check (cardinality(terminal_ids) between 1 and 20 and array_position(terminal_ids, null) is null and array_to_string(terminal_ids, ',') ~ '^[A-F0-9]{12}(,[A-F0-9]{12})*$'),
  verified_time_zone text not null default 'America/Sao_Paulo',
  status text not null default 'approved' check (status in ('approved','enabled','paused')),
  credential_ciphertext text check (credential_ciphertext is null or length(credential_ciphertext) between 20 and 5000),
  configured_by uuid references auth.users(id) on delete set null,
  validated_at timestamptz,
  last_attempt_at timestamptz,
  updated_at timestamptz not null default now(),
  primary key (organization_id, branch_code),
  check (status <> 'enabled' or (credential_ciphertext is not null and validated_at is not null))
);
alter table public.pdv_legal_official_branches enable row level security;
revoke all on public.pdv_legal_official_branches from public, anon, authenticated, service_role;
grant select, insert, update, delete on public.pdv_legal_official_branches to service_role;
create index pdv_legal_official_branches_schedule_idx on public.pdv_legal_official_branches (last_attempt_at asc nulls first, organization_id, branch_code) where status='enabled';
