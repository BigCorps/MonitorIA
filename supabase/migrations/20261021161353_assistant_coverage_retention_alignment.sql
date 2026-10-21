-- Alinhar a disponibilidade declarada com a mesma retenção de evidências do RAG.
-- Não recupera acontecimentos expirados nem altera o prazo de retenção.
-- Uma falha técnica de acesso nunca deve ser interpretada como zero acontecimentos.

create or replace function public.assistant_coverage_summary_v2(
  p_organization_id uuid,
  p_from timestamptz,
  p_to timestamptz,
  p_camera_id uuid default null,
  p_site_id uuid default null
)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $function$
  with scoped as (
    select c.id, c.name, c.site_id, s.name as site_name, c.source_kind,
           c.health_intelligence_enabled, c.last_seen_at
    from public.cameras c
    join public.sites s
      on s.id = c.site_id and s.organization_id = p_organization_id
    where c.organization_id = p_organization_id
      and (p_camera_id is null or c.id = p_camera_id)
      and (p_site_id is null or c.site_id = p_site_id)
  ), stats as (
    select sc.*,
      (select count(*) from public.events e
       where e.organization_id = p_organization_id
         and e.camera_id = sc.id
         and e.started_at >= p_from and e.started_at < p_to
         and e.deleted_at is null and e.expires_at > now()) as event_count,
      (select min(e.started_at) from public.events e
       where e.organization_id = p_organization_id
         and e.camera_id = sc.id
         and e.started_at >= p_from and e.started_at < p_to
         and e.deleted_at is null and e.expires_at > now()) as first_event_at,
      (select max(e.started_at) from public.events e
       where e.organization_id = p_organization_id
         and e.camera_id = sc.id
         and e.started_at >= p_from and e.started_at < p_to
         and e.deleted_at is null and e.expires_at > now()) as last_event_at,
      (select count(*) from public.camera_health_observations h
       where h.organization_id = p_organization_id
         and h.camera_id = sc.id
         and h.captured_at >= p_from and h.captured_at < p_to) as health_observation_count,
      (select max(h.captured_at) from public.camera_health_observations h
       where h.organization_id = p_organization_id
         and h.camera_id = sc.id
         and h.captured_at >= p_from and h.captured_at < p_to) as last_health_observation_at
    from scoped sc
  )
  select case
    when not private.is_org_member(p_organization_id) then jsonb_build_object('error','not_authorized')
    else jsonb_build_object(
      'dataState', case
        when (select count(*) from stats) = 0 then 'NO_COVERAGE'
        when coalesce((select sum(event_count + health_observation_count) from stats), 0) = 0 then 'NO_COVERAGE'
        when exists(select 1 from stats where event_count = 0 and health_observation_count = 0)
          and exists(select 1 from stats where event_count > 0 or health_observation_count > 0) then 'PARTIAL_COVERAGE'
        when p_to >= now() - interval '1 hour'
          and exists(select 1 from stats where source_kind = 'live_camera' and last_seen_at < now() - interval '30 minutes') then 'STALE_DATA'
        else 'VALID_DATA'
      end,
      'cameraCount', (select count(*) from stats),
      'eventCount', coalesce((select sum(event_count) from stats), 0),
      'healthObservationCount', coalesce((select sum(health_observation_count) from stats), 0),
      'cameras', coalesce((select jsonb_agg(jsonb_build_object(
        'cameraId', id,
        'cameraName', name,
        'siteId', site_id,
        'siteName', site_name,
        'sourceKind', source_kind,
        'eventCount', event_count,
        'firstEventAt', first_event_at,
        'lastEventAt', last_event_at,
        'healthObservationCount', health_observation_count,
        'lastHealthObservationAt', last_health_observation_at,
        'healthEnabled', health_intelligence_enabled,
        'lastSeenAt', last_seen_at,
        'state', case
          when event_count = 0 and health_observation_count = 0 then 'NO_COVERAGE'
          when source_kind = 'live_camera' and p_to >= now() - interval '1 hour'
            and last_seen_at < now() - interval '30 minutes' then 'STALE_DATA'
          else 'VALID_DATA'
        end
      ) order by name) from stats), '[]'::jsonb)
    )
  end;
$function$;


revoke all on function public.assistant_coverage_summary_v2(uuid,timestamptz,timestamptz,uuid,uuid) from public, anon;
grant execute on function public.assistant_coverage_summary_v2(uuid,timestamptz,timestamptz,uuid,uuid) to authenticated, service_role;
