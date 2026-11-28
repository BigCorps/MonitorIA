create table private.protect_release_workspace (
  singleton boolean primary key default true check (singleton),
  organization_id uuid not null,
  email_sha256 text not null check (email_sha256 ~ '^[a-f0-9]{64}$'),
  admission_until timestamptz not null,
  pix_enabled boolean not null default false,
  pix_credits_enabled boolean not null default false,
  check (not pix_credits_enabled or pix_enabled)
);

alter table private.protect_release_workspace enable row level security;
revoke all on private.protect_release_workspace from public, anon, authenticated, service_role;

create function public.protect_prepare_release_workspace(p_actor uuid, p_site_name text, p_expected_org uuid)
returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  v_name text := pg_catalog.btrim(p_site_name);
  v_org uuid;
begin
  perform private.require_monitoria_service_role();
  if p_actor is null or v_name is null or pg_catalog.char_length(v_name) not between 2 and 160 then
    raise exception 'protect_invalid_workspace';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('protect-workspace:' || p_actor::text, 0));
  select c.organization_id into v_org
  from private.protect_release_workspace c
  join auth.users u on u.id = p_actor and u.email_confirmed_at is not null
    and pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(pg_catalog.lower(pg_catalog.btrim(u.email)), 'UTF8')), 'hex') = c.email_sha256
  where c.singleton and c.organization_id = p_expected_org and c.admission_until > pg_catalog.now() for update of c;

  if not found then raise exception 'protect_release_workspace_unavailable' using errcode = '42501'; end if;
  if exists (select 1 from public.organization_members where user_id = p_actor) then
    if exists (select 1 from public.organization_members where user_id = p_actor and organization_id = v_org) then return false; end if;
    raise exception 'protect_release_workspace_unavailable' using errcode = '42501';
  end if;

  insert into public.organizations (id, name, slug, created_by)
  values (v_org, v_name, 'protect-' || v_org::text, p_actor);
  insert into public.sites (organization_id, name) values (v_org, v_name);
  return true;
end;
$$;

create function public.protect_release_pix_settings()
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_monitoria_service_role();
  return (select pg_catalog.jsonb_build_object('organization_id', organization_id, 'credits_enabled', pix_credits_enabled)
    from private.protect_release_workspace where singleton and pix_enabled);
end;
$$;

revoke all on function public.protect_prepare_release_workspace(uuid, text, uuid), public.protect_release_pix_settings() from public, anon, authenticated;
grant execute on function public.protect_prepare_release_workspace(uuid, text, uuid), public.protect_release_pix_settings() to service_role;
