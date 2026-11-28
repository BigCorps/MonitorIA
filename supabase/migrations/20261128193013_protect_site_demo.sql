create table public.protect_site_demonstrations (
  organization_id uuid not null,
  site_id uuid not null,
  started_at timestamptz not null,
  primary key (organization_id, site_id),
  foreign key (organization_id, site_id) references public.sites (organization_id, id) on delete cascade
);

alter table public.protect_site_demonstrations enable row level security;
revoke all on public.protect_site_demonstrations from public, anon, authenticated;
grant select, insert on public.protect_site_demonstrations to service_role;

create function public.protect_begin_site_demo(p_token_hash text, p_device uuid)
returns text language plpgsql security invoker set search_path = '' as $$
declare
  installation public.protect_installations%rowtype;
begin
  select * into installation from public.protect_installations
    where token_hash = p_token_hash and revoked_at is null for share;
  if not found then return 'unauthorized'; end if;

  if exists (select 1 from public.protect_subscriptions s
    where s.organization_id = installation.organization_id and s.site_id = installation.site_id
      and s.paid_until > statement_timestamp()) then return 'subscription_active'; end if;

  if not exists (select 1 from public.protect_devices d
    where d.organization_id = installation.organization_id and d.site_id = installation.site_id
      and d.installation_id = installation.id and d.device_id = p_device and d.removed_at is null)
    then return 'device_pending'; end if;

  insert into public.protect_site_demonstrations(organization_id, site_id, started_at)
    values (installation.organization_id, installation.site_id, clock_timestamp())
    on conflict do nothing;
  if not found then return 'demo_used'; end if;
  return 'started';
end;
$$;

revoke all on function public.protect_begin_site_demo(text, uuid) from public, anon, authenticated;
grant execute on function public.protect_begin_site_demo(text, uuid) to service_role;
