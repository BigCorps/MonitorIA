create function public.protect_pix_order_equipment_ready(p_org uuid, p_order uuid)
returns boolean language sql stable security invoker set search_path = '' as $$
  select exists (
    select 1 from public.protect_order_sites
    where organization_id = p_org and order_id = p_order
  ) and not exists (
    select 1 from public.protect_order_sites line
    where line.organization_id = p_org and line.order_id = p_order
      and not exists (
        select 1 from public.protect_subscriptions s
        where s.organization_id = line.organization_id and s.site_id = line.site_id
      ) and not exists (
        select 1 from public.protect_devices d
        join public.protect_installations i on i.id = d.installation_id
          and i.organization_id = d.organization_id and i.site_id = d.site_id
        where d.organization_id = line.organization_id and d.site_id = line.site_id
          and d.removed_at is null and i.revoked_at is null
      )
  )
$$;
revoke all on function public.protect_pix_order_equipment_ready(uuid,uuid) from public, anon, authenticated;
grant execute on function public.protect_pix_order_equipment_ready(uuid,uuid) to service_role;
