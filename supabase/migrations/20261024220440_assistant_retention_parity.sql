-- Pesquisa IA: unify event retention between exact search, hourly chart summary and coverage.

-- Based on the live function definitions on 2026-10-24. No table or grant changes.

-- Exact signatures, tenant checks, SECURITY DEFINER, RLS and search_path are retained.

-- Apply to production only after approval and validation.

begin;

CREATE OR REPLACE FUNCTION public.assistant_period_summary(p_organization_id uuid, p_from timestamp with time zone, p_to timestamp with time zone, p_camera_id uuid DEFAULT NULL::uuid, p_site_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_timezone text;
  v_result jsonb;
begin
  if not private.is_org_member(p_organization_id) then
    raise exception 'not_authorized';
  end if;

  if p_from >= p_to then
    raise exception 'invalid_period';
  end if;

  select coalesce(
    (
      select site.timezone
      from public.sites site
      where site.organization_id = p_organization_id
        and site.id = p_site_id
      limit 1
    ),
    (
      select site.timezone
      from public.sites site
      where site.organization_id = p_organization_id
      order by site.created_at
      limit 1
    ),
    'America/Sao_Paulo'::text
  ) into v_timezone;

  with base as (
    select
      event.*,
      coalesce(event.corrected_event_type, event.primary_event_type)
        as effective_event_type,
      (event.human_verdict = 'incorrect') as has_human_type_correction
    from public.events event
    where event.organization_id = p_organization_id
      and event.deleted_at is null
      and event.expires_at > now()
      and event.human_verdict is distinct from 'irrelevant'
      and event.started_at >= p_from
      and event.started_at < p_to
      and (p_camera_id is null or event.camera_id = p_camera_id)
      and (p_site_id is null or event.site_id = p_site_id)
  ),
  people as (
    select person.*
    from public.event_people person
    join base on base.id = person.event_id
  ),
  vehicles as (
    select vehicle.*
    from public.event_vehicles vehicle
    join base on base.id = vehicle.event_id
  ),
  totals as (
    select
      count(*)::bigint as total_events,
      count(*) filter (where base.requires_review)::bigint as review_required,
      count(*) filter (where base.human_reviewed_at is not null)::bigint
        as reviewed_events,
      round(coalesce(avg(base.confidence), 0)::numeric, 4)
        as average_confidence,
      round(
        coalesce(avg(date_part('epoch', base.ended_at - base.started_at)), 0)::numeric,
        2
      ) as average_duration_seconds,
      count(*) filter (
        where base.effective_event_type = 'person_entered'
          or (
            not base.has_human_type_correction
            and base.analyzed_payload
              @? '$.observations[*] ? (@.type == "person_entered")'
          )
      )::bigint as entry_events,
      count(*) filter (
        where base.effective_event_type = 'person_exited'
          or (
            not base.has_human_type_correction
            and base.analyzed_payload
              @? '$.observations[*] ? (@.type == "person_exited")'
          )
      )::bigint as exit_events,
      count(*) filter (
        where (
          lower(base.headline)
            ~ '(atendimento|cliente.{0,50}balc|balc.{0,50}cliente|pagamento|documento|assinatura)'
          or lower(base.summary)
            ~ '(interag|atend|oper|manuse|apoia|entreg|receb|pag|assin|escrev).{0,100}(balc|terminal)'
          or lower(base.summary)
            ~ '(balc|terminal).{0,100}(interag|atend|oper|manuse|apoia|entreg|receb|pag|assin|escrev)'
          or lower(array_to_string(base.tags, ' '))
            ~ '(customer_interaction|counter_interaction|terminal_interaction|interaction_at_counter|interaction_counter|interacao_no_balcao|interação_balcão|balcão_interação)'
        )
      )::bigint as probable_service_interactions,
      count(*) filter (
        where lower(
          base.headline || ' ' || base.summary || ' '
          || array_to_string(base.tags, ' ')
        ) ~ '(entrega|entregador|delivery|pacote|encomenda|retirada de pacote)'
          or exists (
            select 1
            from people p
            where p.event_id = base.id
              and p.role = 'delivery_person'
          )
      )::bigint as delivery_related_events,
      count(*) filter (
        where base.effective_event_type in (
            'object_appeared', 'object_moved', 'object_removed'
          )
          or (
            not base.has_human_type_correction
            and base.analyzed_payload
              @? '$.objects[*] ? (@.state == "appeared" || @.state == "moved" || @.state == "removed")'
          )
      )::bigint as object_change_events
    from base
  ),
  people_totals as (
    select
      count(*)::bigint as people_appearances,
      count(*) filter (where role = 'customer')::bigint as customer_appearances,
      count(*) filter (where role = 'staff')::bigint as staff_appearances,
      count(*) filter (where role = 'delivery_person')::bigint as delivery_person_appearances,
      count(*) filter (where role = 'visitor')::bigint as visitor_appearances,
      count(*) filter (where role = 'unknown')::bigint as unknown_appearances,
      round(coalesce(avg(role_confidence), 0)::numeric, 4) as average_role_confidence
    from people
  ),
  vehicle_totals as (
    select
      count(*)::bigint as vehicle_appearances,
      count(distinct event_id)::bigint as vehicle_events
    from vehicles
  ),
  types as (
    select coalesce(
      jsonb_object_agg(grouped.event_type, grouped.quantity),
      '{}'::jsonb
    ) as value
    from (
      select base.effective_event_type as event_type, count(*)::bigint as quantity
      from base
      group by 1
      order by 2 desc, 1
    ) grouped
  ),
  roles as (
    select coalesce(
      jsonb_object_agg(grouped.role, grouped.quantity),
      '{}'::jsonb
    ) as value
    from (
      select people.role, count(*)::bigint as quantity
      from people
      group by people.role
      order by 2 desc, 1
    ) grouped
  ),
  hours as (
    select coalesce(
      jsonb_agg(
        jsonb_build_object('hour', grouped.hour_of_day, 'events', grouped.quantity)
        order by grouped.hour_of_day
      ),
      '[]'::jsonb
    ) as value
    from (
      select
        date_part('hour', base.started_at at time zone v_timezone)::integer as hour_of_day,
        count(*)::bigint as quantity
      from base
      group by 1
    ) grouped
  ),
  day_hours as (
    select coalesce(
      jsonb_agg(
        jsonb_build_object('date', grouped.event_date, 'hours', grouped.hours)
        order by grouped.event_date
      ),
      '[]'::jsonb
    ) as value
    from (
      select
        daily.event_date,
        jsonb_agg(
          jsonb_build_object('hour', daily.hour_of_day, 'events', daily.quantity)
          order by daily.hour_of_day
        ) as hours
      from (
        select
          (base.started_at at time zone v_timezone)::date as event_date,
          date_part('hour', base.started_at at time zone v_timezone)::integer as hour_of_day,
          count(*)::bigint as quantity
        from base
        group by 1, 2
      ) daily
      group by daily.event_date
    ) grouped
  ),
  cameras as (
    select coalesce(
      jsonb_agg(
        jsonb_build_object(
          'cameraId', grouped.camera_id,
          'cameraName', grouped.camera_name,
          'siteId', grouped.site_id,
          'siteName', grouped.site_name,
          'events', grouped.quantity,
          'averageConfidence', grouped.average_confidence
        )
        order by grouped.quantity desc, grouped.camera_name
      ),
      '[]'::jsonb
    ) as value
    from (
      select
        base.camera_id,
        camera.name as camera_name,
        base.site_id,
        site.name as site_name,
        count(*)::bigint as quantity,
        round(coalesce(avg(base.confidence), 0)::numeric, 4) as average_confidence
      from base
      join public.cameras camera
        on camera.id = base.camera_id
       and camera.organization_id = p_organization_id
      join public.sites site
        on site.id = base.site_id
       and site.organization_id = p_organization_id
      group by base.camera_id, camera.name, base.site_id, site.name
    ) grouped
  ),
  sites as (
    select coalesce(
      jsonb_agg(
        jsonb_build_object(
          'siteId', grouped.site_id,
          'siteName', grouped.site_name,
          'events', grouped.quantity,
          'averageConfidence', grouped.average_confidence
        )
        order by grouped.quantity desc, grouped.site_name
      ),
      '[]'::jsonb
    ) as value
    from (
      select
        base.site_id,
        site.name as site_name,
        count(*)::bigint as quantity,
        round(coalesce(avg(base.confidence), 0)::numeric, 4) as average_confidence
      from base
      join public.sites site
        on site.id = base.site_id
       and site.organization_id = p_organization_id
      group by base.site_id, site.name
    ) grouped
  ),
  evidence as (
    select coalesce(
      jsonb_agg(
        jsonb_build_object(
          'id', selected.id,
          'startedAt', selected.started_at,
          'headline', selected.headline,
          'summary', selected.summary,
          'eventType', selected.effective_event_type,
          'confidence', selected.confidence
        )
        order by selected.started_at desc
      ),
      '[]'::jsonb
    ) as value
    from (
      select base.*
      from base
      order by base.started_at desc
      limit 12
    ) selected
  )
  select jsonb_build_object(
    'period', jsonb_build_object('from', p_from, 'to', p_to, 'timezone', v_timezone),
    'totalEvents', totals.total_events,
    'reviewRequired', totals.review_required,
    'reviewedEvents', totals.reviewed_events,
    'averageConfidence', totals.average_confidence,
    'averageDurationSeconds', totals.average_duration_seconds,
    'entryEvents', totals.entry_events,
    'exitEvents', totals.exit_events,
    'probableServiceInteractions', totals.probable_service_interactions,
    'deliveryRelatedEvents', totals.delivery_related_events,
    'objectChangeEvents', totals.object_change_events,
    'peopleAppearances', people_totals.people_appearances,
    'customerAppearances', people_totals.customer_appearances,
    'staffAppearances', people_totals.staff_appearances,
    'deliveryPersonAppearances', people_totals.delivery_person_appearances,
    'visitorAppearances', people_totals.visitor_appearances,
    'unknownAppearances', people_totals.unknown_appearances,
    'averageRoleConfidence', people_totals.average_role_confidence,
    'vehicleAppearances', vehicle_totals.vehicle_appearances,
    'vehicleEvents', vehicle_totals.vehicle_events,
    'byType', types.value,
    'byRole', roles.value,
    'byHour', hours.value,
    'byDayHour', day_hours.value,
    'byCamera', cameras.value,
    'bySite', sites.value,
    'evidence', evidence.value,
    'definitions', jsonb_build_object(
      'peopleAppearances',
        'Aparições estruturadas; a mesma pessoa pode aparecer em mais de um acontecimento.',
      'customerAppearances',
        'Aparições estimadas na função cliente, não clientes únicos.',
      'probableServiceInteractions',
        'Acontecimentos com sinais visuais de atendimento; não confirma venda ou pagamento.',
      'deliveryRelatedEvents',
        'Acontecimentos com entregador, entrega, retirada ou pacote observável.',
      'vehicleAppearances',
        'Registros de veículos em acontecimentos; não veículos únicos.',
      'byCamera',
        'Contagem de eventos registrados por câmera no período; não é medição física contínua de movimento.'
    )
  ) into v_result
  from totals
  cross join people_totals
  cross join vehicle_totals
  cross join types
  cross join roles
  cross join hours
  cross join day_hours
  cross join cameras
  cross join sites
  cross join evidence;

  return v_result;
end;
$function$;

CREATE OR REPLACE FUNCTION public.assistant_structured_event_search_v3(p_organization_id uuid, p_from timestamp with time zone, p_to timestamp with time zone, p_camera_id uuid DEFAULT NULL::uuid, p_site_id uuid DEFAULT NULL::uuid, p_zone_id uuid DEFAULT NULL::uuid, p_event_types text[] DEFAULT NULL::text[], p_after_confirmed_closing boolean DEFAULT NULL::boolean, p_requires_review boolean DEFAULT NULL::boolean, p_apparent_age_group text DEFAULT NULL::text, p_limit integer DEFAULT 12)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  with rows as (
    select e.id, e.started_at, e.ended_at, e.primary_event_type, e.headline, e.summary,
           e.confidence, e.requires_review, e.after_confirmed_closing,
           e.zone_ids, e.tags, e.camera_id, c.name as camera_name,
           e.site_id, s.name as site_name
    from public.events e
    join public.cameras c on c.id=e.camera_id and c.organization_id=p_organization_id
    join public.sites s on s.id=e.site_id and s.organization_id=p_organization_id
    where e.organization_id=p_organization_id
      and e.started_at>=p_from and e.started_at<p_to
      and e.deleted_at is null
      and e.expires_at > now()
      and (p_camera_id is null or e.camera_id=p_camera_id)
      and (p_site_id is null or e.site_id=p_site_id)
      and (p_zone_id is null or p_zone_id = any(coalesce(e.zone_ids, array[]::uuid[])))
      and (p_event_types is null or e.primary_event_type = any(p_event_types))
      and (p_after_confirmed_closing is null or e.after_confirmed_closing=p_after_confirmed_closing)
      and (p_requires_review is null or e.requires_review=p_requires_review)
      and (
        p_apparent_age_group is null
        or (
          p_apparent_age_group in ('child','adult')
          and exists (
            select 1
            from jsonb_array_elements(coalesce(e.analyzed_payload->'people','[]'::jsonb)) person
            where person->>'apparentAgeGroup'=p_apparent_age_group
              and case
                when coalesce(person->>'apparentAgeGroupConfidence','') ~ '^[0-9]+([.][0-9]+)?$'
                  then (person->>'apparentAgeGroupConfidence')::numeric
                else 0
              end >= 0.60
          )
        )
      )
    order by e.started_at desc
  )
  select case
    when not private.is_org_member(p_organization_id) then jsonb_build_object('error','not_authorized')
    else jsonb_build_object(
      'total', (select count(*) from rows),
      'events', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', id,
          'startedAt', started_at,
          'endedAt', ended_at,
          'eventType', primary_event_type,
          'headline', headline,
          'summary', summary,
          'confidence', confidence,
          'requiresReview', requires_review,
          'afterConfirmedClosing', after_confirmed_closing,
          'zoneIds', coalesce(to_jsonb(zone_ids), '[]'::jsonb),
          'tags', coalesce(to_jsonb(tags), '[]'::jsonb),
          'cameraId', camera_id,
          'cameraName', camera_name,
          'siteId', site_id,
          'siteName', site_name
        ) order by started_at desc)
        from (select * from rows limit greatest(1,least(coalesce(p_limit,12),50))) limited
      ), '[]'::jsonb)
    )
  end;
$function$;

commit;

