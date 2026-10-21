-- Customer appearances come from the same structured analyzed payload shown
-- in the event timeline, not only from optional person-memory links.
-- Counts are visual observations, never unique identities or paid orders.
create or replace function public.assistant_customer_appearances_v1(
  p_organization_id uuid,
  p_from timestamptz,
  p_to timestamptz,
  p_camera_id uuid default null,
  p_site_id uuid default null
)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $function$
  with permitted as (
    select public.assistant_search_access_v3(p_organization_id) as allowed
  ), scoped as (
    select e.id, e.analyzed_payload
    from public.events e
    where (select allowed from permitted)
      and e.organization_id = p_organization_id
      and e.deleted_at is null
      and e.expires_at > now()
      and e.human_verdict is distinct from 'irrelevant'
      and p_from is not null and p_to is not null and p_from < p_to
      and e.started_at >= p_from and e.started_at < p_to
      and (p_camera_id is null or e.camera_id = p_camera_id)
      and (p_site_id is null or e.site_id = p_site_id)
  ), observations as (
    select s.id, p->>'role' as role
    from scoped s
    cross join lateral jsonb_array_elements(
      case when jsonb_typeof(s.analyzed_payload->'people') = 'array'
        then s.analyzed_payload->'people' else '[]'::jsonb end
    ) p
  )
  select case when not (select allowed from permitted) then
    jsonb_build_object('error', 'not_authorized')
  else jsonb_build_object(
    'customerAppearances', (select count(*) from observations where role = 'customer'),
    'eventsWithCustomers', (select count(distinct id) from observations where role = 'customer'),
    'totalEvents', (select count(*) from scoped),
    'countIsExact', true,
    'definition', 'Observações visuais de pessoas com papel provável de cliente. A mesma pessoa pode aparecer em múltiplos acontecimentos; não representa clientes únicos nem vendas.'
  ) end;
$function$;

revoke all on function public.assistant_customer_appearances_v1(uuid,timestamptz,timestamptz,uuid,uuid) from public, anon;
grant execute on function public.assistant_customer_appearances_v1(uuid,timestamptz,timestamptz,uuid,uuid) to authenticated, service_role;
