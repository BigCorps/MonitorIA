create function public.protect_prepare_workspace(p_actor uuid, p_site_name text)
returns boolean
language plpgsql
set search_path = ''
as $$
declare
  v_name text := pg_catalog.btrim(p_site_name);
  v_org uuid := pg_catalog.gen_random_uuid();
begin
  if p_actor is null or v_name is null or pg_catalog.char_length(v_name) not between 2 and 160 then
    raise exception 'protect_invalid_workspace';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('protect-workspace:' || p_actor::text, 0));
  if exists (select 1 from public.organization_members where user_id = p_actor) then
    return false;
  end if;

  insert into public.organizations (id, name, slug, created_by)
  values (v_org, v_name, 'protect-' || v_org::text, p_actor);
  insert into public.sites (organization_id, name)
  values (v_org, v_name);
  return true;
end;
$$;

revoke all on function public.protect_prepare_workspace(uuid, text) from public, anon, authenticated;
grant execute on function public.protect_prepare_workspace(uuid, text) to service_role;
