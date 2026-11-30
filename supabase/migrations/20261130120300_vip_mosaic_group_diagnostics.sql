create table public.vip_mosaic_group_diagnostics (
  group_id uuid primary key references public.vip_mosaic_groups(id) on delete cascade,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  revision uuid not null,
  received_at timestamptz not null default clock_timestamp(),
  report jsonb not null check (jsonb_typeof(report) = 'object' and octet_length(report::text) <= 12288)
);
alter table public.vip_mosaic_group_diagnostics enable row level security;
revoke all on public.vip_mosaic_group_diagnostics from public, anon, authenticated;
grant select, insert, update on public.vip_mosaic_group_diagnostics to service_role;
