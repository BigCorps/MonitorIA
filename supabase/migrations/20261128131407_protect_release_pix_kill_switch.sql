create or replace function public.protect_release_pix_settings()
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_monitoria_service_role();
  return (select pg_catalog.jsonb_build_object('organization_id', organization_id, 'enabled', pix_enabled, 'credits_enabled', pix_credits_enabled)
    from private.protect_release_workspace where singleton);
end;
$$;

revoke all on function public.protect_release_pix_settings() from public, anon, authenticated;
grant execute on function public.protect_release_pix_settings() to service_role;
