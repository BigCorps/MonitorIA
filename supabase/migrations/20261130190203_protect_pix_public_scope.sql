alter table private.protect_release_workspace
  add column pix_general_enabled boolean not null default false;

create or replace function public.protect_release_pix_settings()
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_monitoria_service_role();
  return (select pg_catalog.jsonb_build_object(
    'organization_id', organization_id,
    'enabled', pix_enabled,
    'credits_enabled', pix_credits_enabled,
    'general_enabled', pix_general_enabled
  ) from private.protect_release_workspace where singleton);
end;
$$;
