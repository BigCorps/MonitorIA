create table private.protect_onboarding_profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  organization_id uuid references public.organizations(id) on delete set null,
  camera_setup_started_at timestamptz
);
alter table private.protect_onboarding_profiles enable row level security;
revoke all on private.protect_onboarding_profiles from public, anon, authenticated, service_role;

create table private.protect_signup_requests (
  nonce uuid primary key,
  email_sha256 text not null,
  expires_at timestamptz not null
);
alter table private.protect_signup_requests enable row level security;
revoke all on private.protect_signup_requests from public, anon, authenticated, service_role;
create index protect_signup_requests_expiry_idx on private.protect_signup_requests(expires_at);

create function public.protect_reserve_signup(p_email text, p_nonce uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_monitoria_service_role();
  delete from private.protect_signup_requests where expires_at < now();
  insert into private.protect_signup_requests(nonce,email_sha256,expires_at)
  values (p_nonce, encode(sha256(convert_to(lower(p_email),'UTF8')),'hex'), now() + interval '15 minutes');
end;
$$;

create function private.protect_capture_signup()
returns trigger language plpgsql security definer set search_path = '' as $$
declare nonce_text text := new.raw_user_meta_data ->> 'protect_signup_nonce';
begin
  if nonce_text is null or nonce_text !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then return new; end if;
  delete from private.protect_signup_requests r
  where r.nonce = nonce_text::uuid and r.expires_at > now()
    and r.email_sha256 = encode(sha256(convert_to(lower(new.email),'UTF8')),'hex');
  if not found then return new; end if;
  insert into private.protect_onboarding_profiles(user_id)
  values (new.id) on conflict do nothing;
  return new;
end;
$$;
revoke all on function private.protect_capture_signup() from public, anon, authenticated, service_role;
create trigger protect_capture_signup after insert on auth.users
for each row when (new.raw_user_meta_data ? 'protect_signup_nonce') execute function private.protect_capture_signup();

create function public.protect_entry_context()
returns text language plpgsql stable security definer set search_path = '' as $$
declare actor uuid := auth.uid(); profile private.protect_onboarding_profiles; org uuid;
begin
  select p.* into profile from private.protect_onboarding_profiles p
  join auth.users u on u.id = p.user_id and u.email_confirmed_at is not null
  where p.user_id = actor;
  if not found or profile.camera_setup_started_at is not null then return null; end if;

  select o.id into org
  from public.organization_members m join public.organizations o on o.id = m.organization_id
  where m.user_id = actor and (o.id = profile.organization_id or
    (profile.organization_id is null and o.created_by = actor and o.slug = 'protect-' || o.id::text))
  limit 1;
  if org is null then
    if not exists(select 1 from public.organization_members m where m.user_id = actor) then return 'setup'; end if;
    return null;
  end if;
  if exists(select 1 from public.organization_members m where m.user_id = actor and m.organization_id <> org)
    or exists(select 1 from public.cameras c where c.organization_id = org)
    or exists(select 1 from public.vip_projects v where v.organization_id = org and v.status <> 'cancelled')
  then return null; end if;
  return 'central';
end;
$$;

create function public.protect_start_camera_setup(p_org uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
declare actor uuid := auth.uid();
begin
  if actor is null or not public.current_session_meets_mfa_policy()
    or not private.has_org_role(p_org, array['owner','admin']::public.organization_role[])
    or public.protect_entry_context() is distinct from 'central'
  then return false; end if;
  update private.protect_onboarding_profiles i
  set camera_setup_started_at = now(), organization_id = p_org
  where i.user_id = actor and (i.organization_id = p_org or
    (i.organization_id is null and exists(select 1 from public.organizations o
      where o.id = p_org and o.created_by = actor and o.slug = 'protect-' || o.id::text)));
  return found;
end;
$$;

create function public.protect_begin_workspace(p_actor uuid, p_site_name text, p_expected_org uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare org uuid;
begin
  perform private.require_monitoria_service_role();
  if p_expected_org is null then
    perform public.protect_prepare_workspace(p_actor, p_site_name);
  else
    perform public.protect_prepare_release_workspace(p_actor, p_site_name, p_expected_org);
  end if;
  select o.id into org from public.organizations o
  join public.organization_members m on m.organization_id = o.id and m.user_id = p_actor
  where o.created_by = p_actor and o.slug = 'protect-' || o.id::text
    and (p_expected_org is null or o.id = p_expected_org);
  if not found then raise exception 'protect_workspace_unavailable'; end if;
  insert into private.protect_onboarding_profiles(user_id, organization_id)
  values (p_actor, org) on conflict (user_id) do update
  set organization_id = excluded.organization_id
  where protect_onboarding_profiles.organization_id is null;
end;
$$;

revoke all on function public.protect_reserve_signup(text, uuid), public.protect_entry_context(), public.protect_start_camera_setup(uuid),
  public.protect_begin_workspace(uuid, text, uuid) from public, anon, authenticated;
grant execute on function public.protect_reserve_signup(text, uuid), public.protect_begin_workspace(uuid, text, uuid) to service_role;
grant execute on function public.protect_entry_context(), public.protect_start_camera_setup(uuid) to authenticated;
