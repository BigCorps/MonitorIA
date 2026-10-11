-- Follow-up to the pending Gates 2/3 migration. No enablement/scheduling/backfill.
-- Review/apply only these explicitly approved files, never an indiscriminate db push.
begin;

-- Same membership + MCP predicate as is_org_member, evaluated once per statement.
-- Private DEFINER can inspect membership only for the current authenticated UID.
create function private.assistant_accessible_orgs_v3()
returns uuid[] language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(m.organization_id), '{}'::uuid[])
  from public.organization_members m
  where (select auth.uid()) is not null and m.user_id=(select auth.uid())
    and private.mcp_org_granted(m.organization_id);
$$;
revoke all on function private.assistant_accessible_orgs_v3() from public,anon,service_role;
grant execute on function private.assistant_accessible_orgs_v3() to authenticated;

-- Only SELECT membership policies change; MFA restrictive policies are untouched.
-- Fail closed if the expected policies have drifted since the inspected catalog.
do $$
declare t text; p text; q text;
begin
  foreach t in array array['events','event_embeddings','cameras','sites'] loop
    p=t||'_select_member';
    select pg_get_expr(polqual,polrelid) into q from pg_policy
      where polrelid=('public.'||t)::regclass and polname=p and polcmd='r'
        and polpermissive and polroles=array['authenticated'::regrole::oid];
    if q is distinct from 'private.is_org_member(organization_id)' then
      raise exception 'assistant_membership_policy_drift: %',t;
    end if;
    execute format('alter policy %I on public.%I using (organization_id = any ((select private.assistant_accessible_orgs_v3())::uuid[]))',p,t);
  end loop;
end; $$;

create function public.assistant_search_access_v3(p_organization_id uuid)
returns boolean language sql stable security invoker set search_path = '' as $$
  select (select auth.uid()) is not null and private.is_org_member(p_organization_id)
    and public.current_session_meets_mfa_policy();
$$;
revoke all on function public.assistant_search_access_v3(uuid) from public,anon,service_role;
grant execute on function public.assistant_search_access_v3(uuid) to authenticated;

-- Direct Storage API reads must not bypass the app's MFA/retention broker.
-- Operation-aware helpers belong to Storage; fail closed on an incompatible
-- platform rather than install guessed provider functions in production.
do $$ begin
  if to_regprocedure('storage.allow_any_operation(text[])') is null then
    raise exception 'assistant_storage_operation_helper_required';
  end if;
end; $$;
create policy monitoria_assets_session_retention_v3 on storage.objects
as restrictive for select to authenticated using (
  bucket_id <> all(array['analysis-frames','event-keyframes','preserved-clips'])
  or (
    (select public.current_session_meets_mfa_policy())
    -- User sessions may read/list, but only the authorized server broker may
    -- sign. Otherwise a caller could request a token lasting past retention.
    and storage.allow_any_operation(array['object.list','object.list_v2',
      'object.get_authenticated','object.get_authenticated_info',
      'object.head_authenticated_info','object.info_authenticated',
      'render.image_authenticated'])
    and exists (
      select 1 from public.storage_assets a
      where a.bucket=objects.bucket_id and a.storage_path=objects.name
        and a.status='ready' and a.deleted_at is null
        and (a.expires_at is null or a.expires_at>now())
        and (a.event_id is null or exists (
          select 1 from public.events e where e.id=a.event_id
            and e.organization_id=a.organization_id
            and e.deleted_at is null and e.expires_at>now()
        ))
    )
  )
);

-- Counts registered person observations, NEVER identities or semantic top-k.
create function public.assistant_people_appearances_v3(p_organization_id uuid,p_from timestamptz,p_to timestamptz,
  p_camera_id uuid default null,p_site_id uuid default null,p_zone_id uuid default null,
  p_after_confirmed_closing boolean default null,p_event_types text[] default null)
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
begin
  if not public.assistant_search_access_v3(p_organization_id) then
    raise exception 'not_authorized' using errcode='42501'; end if;
  if p_from is null or p_to is null or p_to<=p_from then raise exception 'invalid_period'; end if;
  return (select jsonb_build_object('totalAppearances',count(*),'totalEvents',count(distinct e.id),'totalIsExact',true)
    from public.events e join public.event_people p on p.event_id=e.id and p.organization_id=p_organization_id
    where e.organization_id=p_organization_id and e.deleted_at is null and e.expires_at>now()
      and e.human_verdict is distinct from 'irrelevant' and e.started_at>=p_from and e.started_at<p_to
      and (p_camera_id is null or e.camera_id=p_camera_id) and (p_site_id is null or e.site_id=p_site_id)
      and (p_zone_id is null or p_zone_id=any(e.zone_ids))
      and (p_after_confirmed_closing is null or e.after_confirmed_closing=p_after_confirmed_closing)
      and (p_event_types is null or coalesce(e.corrected_event_type,e.primary_event_type)=any(p_event_types)));
end; $$;
revoke all on function public.assistant_people_appearances_v3(uuid,timestamptz,timestamptz,uuid,uuid,uuid,boolean,text[]) from public,anon,service_role;
grant execute on function public.assistant_people_appearances_v3(uuid,timestamptz,timestamptz,uuid,uuid,uuid,boolean,text[]) to authenticated;

alter table private.assistant_embedding_control_v3 add column organization_ids uuid[] not null default '{}';
-- Empty allowlist AND existing OFF controls remain safe deployment defaults.

create or replace function private.assistant_embedding_event_changed_v3()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.deleted_at is not null or new.expires_at <= now() then
    delete from public.event_embeddings where event_id=new.id;
    delete from private.assistant_embedding_jobs_v3 where event_id=new.id;
    return new;
  end if;
  if tg_op='UPDATE' and old.assistant_embedding_hash is not distinct from new.assistant_embedding_hash
    and old.organization_id is not distinct from new.organization_id
    and old.expires_at is not distinct from new.expires_at
    and old.deleted_at is not distinct from new.deleted_at then return new; end if;
  delete from public.event_embeddings where event_id=new.id;
  if exists(select 1 from private.assistant_embedding_control_v3 where singleton and enabled and new.organization_id=any(organization_ids)) then
    insert into private.assistant_embedding_jobs_v3(event_id,organization_id,source_hash)
      values(new.id,new.organization_id,new.assistant_embedding_hash)
    on conflict(event_id) do update set organization_id=excluded.organization_id,
      source_hash=excluded.source_hash,status='queued',attempts=0,next_retry_at=now(),lease_token=null,lease_expires_at=null;
  else
    delete from private.assistant_embedding_jobs_v3 where event_id=new.id;
  end if;
  return new;
end; $$;

create or replace function public.assistant_claim_embedding_jobs_v3(p_limit integer default 16)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare v_control private.assistant_embedding_control_v3%rowtype; v_job record; v_rows jsonb='[]'; v_reserve integer;
begin
  select * into v_control from private.assistant_embedding_control_v3 where singleton for update;
  if not v_control.enabled then return v_rows; end if;
  if v_control.budget_day <> current_date then
    update private.assistant_embedding_control_v3 set budget_day=current_date,reserved_tokens=0 where singleton;
    v_control.reserved_tokens=0;
  end if;
  -- Invalid/expired sources are never submitted, even before retention cron runs.
  delete from public.event_embeddings b where not exists(select 1 from public.events e
    where e.id=b.event_id and e.deleted_at is null and e.expires_at>now());
  delete from private.assistant_embedding_jobs_v3 q where not exists(select 1 from public.events e
    where e.id=q.event_id and e.deleted_at is null and e.expires_at>now());
  update private.assistant_embedding_jobs_v3 set status='failed',lease_token=null,lease_expires_at=null
    where status='processing' and lease_expires_at<=now() and attempts>=3;
  for v_job in
    select q.event_id,e.organization_id,e.assistant_embedding_hash,e.assistant_embedding_text
    from private.assistant_embedding_jobs_v3 q join public.events e on e.id=q.event_id
    where e.deleted_at is null and e.expires_at>now() and e.organization_id=any(v_control.organization_ids) and q.source_hash=e.assistant_embedding_hash
      and q.attempts<3 and ((q.status in ('queued','retry') and q.next_retry_at<=now())
      or (q.status='processing' and q.lease_expires_at<=now()))
    order by q.next_retry_at,q.event_id limit greatest(1,least(coalesce(p_limit,16),16))
    for update of q skip locked
  loop
    v_reserve=octet_length(v_job.assistant_embedding_text); -- conservative token upper bound
    exit when v_control.reserved_tokens+v_reserve>v_control.daily_token_limit;
    v_control.reserved_tokens=v_control.reserved_tokens+v_reserve;
    update private.assistant_embedding_jobs_v3 set status='processing',attempts=attempts+1,
      lease_token=gen_random_uuid(),lease_expires_at=now()+interval '90 seconds'
      where event_id=v_job.event_id;
    v_rows=v_rows || jsonb_build_array(jsonb_build_object('eventId',v_job.event_id,
      'organizationId',v_job.organization_id,'sourceHash',v_job.assistant_embedding_hash,
      'text',v_job.assistant_embedding_text,'leaseToken',(select lease_token from private.assistant_embedding_jobs_v3 where event_id=v_job.event_id)));
  end loop;
  update private.assistant_embedding_control_v3 set reserved_tokens=v_control.reserved_tokens where singleton;
  return v_rows;
end; $$;

create or replace function public.assistant_finish_embedding_job_v3(p_event_id uuid,p_lease_token uuid,p_source_hash text,p_embedding extensions.vector default null)
returns boolean language plpgsql security invoker set search_path = '' as $$
declare v_event public.events%rowtype; v_job private.assistant_embedding_jobs_v3%rowtype;
begin
  if not exists(select 1 from private.assistant_embedding_control_v3 c join private.assistant_embedding_jobs_v3 j on j.organization_id=any(c.organization_ids)
    where c.singleton and c.enabled and j.event_id=p_event_id) then return false; end if;
  -- Lock ordering agrees with event update triggers; no stale overwrite after edits.
  select * into v_event from public.events where id=p_event_id for update;
  -- Recheck after any source-lock wait, then hold a shared control lock until
  -- commit. A stop/removal committed during that wait prevents publishing.
  perform 1 from private.assistant_embedding_control_v3
    where singleton and enabled and v_event.organization_id=any(organization_ids) for share;
  if not found then return false; end if;
  if not found then return false; end if;
  select * into v_job from private.assistant_embedding_jobs_v3 where event_id=p_event_id for update;
  if not found or v_job.status<>'processing' or v_job.lease_token is distinct from p_lease_token
    or v_job.lease_expires_at<=now() or v_job.source_hash<>p_source_hash
    or v_event.assistant_embedding_hash<>p_source_hash or v_event.deleted_at is not null
    or v_event.expires_at<=now() then return false; end if;
  if p_embedding is null then
    update private.assistant_embedding_jobs_v3 set status=case when attempts>=3 then 'failed' else 'retry' end,
      next_retry_at=now()+make_interval(secs=>least(3600,30*power(2,attempts)::integer)),lease_token=null,lease_expires_at=null
      where event_id=p_event_id;
    return false;
  end if;
  if extensions.vector_dims(p_embedding)<>768 then raise exception 'embedding_dimensions_invalid'; end if;
  insert into public.event_embeddings(event_id,organization_id,model,dimensions,embedding,source_hash,text_version,source_updated_at,expires_at)
    values(p_event_id,v_event.organization_id,'text-embedding-3-small',768,p_embedding,p_source_hash,2,v_event.updated_at,v_event.expires_at)
  on conflict(event_id) do update set organization_id=excluded.organization_id,model=excluded.model,dimensions=excluded.dimensions,
    embedding=excluded.embedding,source_hash=excluded.source_hash,text_version=excluded.text_version,
    source_updated_at=excluded.source_updated_at,expires_at=excluded.expires_at,created_at=now();
  update private.assistant_embedding_jobs_v3 set status='done',lease_token=null,lease_expires_at=null where event_id=p_event_id;
  return true;
end; $$;

create or replace function public.assistant_enqueue_embedding_backfill_v3(p_organization_id uuid,p_from timestamptz,p_to timestamptz,p_limit integer default 100)
returns integer language plpgsql security invoker set search_path = '' as $$
declare v_count integer;
begin
  if not exists(select 1 from private.assistant_embedding_control_v3 where singleton and enabled and backfill_enabled and p_organization_id=any(organization_ids)) then
    raise exception 'embedding_backfill_disabled'; end if;
  if p_from is null or p_to is null or p_to<=p_from then raise exception 'invalid_period'; end if;
  insert into private.assistant_embedding_jobs_v3(event_id,organization_id,source_hash)
    select e.id,e.organization_id,e.assistant_embedding_hash from public.events e
    where e.organization_id=p_organization_id and e.started_at>=p_from and e.started_at<p_to
      and e.deleted_at is null and e.expires_at>now()
      and not exists(select 1 from private.assistant_embedding_jobs_v3 q where q.event_id=e.id)
      and not exists(select 1 from public.event_embeddings b where b.event_id=e.id and b.source_hash=e.assistant_embedding_hash and b.text_version=2)
    order by e.started_at,e.id limit greatest(1,least(coalesce(p_limit,100),100)) on conflict do nothing;
  get diagnostics v_count=row_count; return v_count;
end; $$;


-- Repair the observed canonical summary: event_vehicles already has vehicle_instance_id.
-- Explicit projection avoids duplicate CTE columns; same counts, retained tenant scope, MFA.
create or replace function public.assistant_calibrated_activity_summary_v1(
  p_organization_id uuid,
  p_from timestamptz,
  p_to timestamptz,
  p_camera_id uuid default null,
  p_site_id uuid default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_result jsonb;
begin
  if not public.assistant_search_access_v3(p_organization_id) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  with selected_events as (
    select event.id, event.started_at, event.ended_at
    from public.events event
    where event.organization_id = p_organization_id
      and event.deleted_at is null
      and event.expires_at > now()
      and event.started_at >= p_from
      and event.started_at < p_to
      and (p_camera_id is null or event.camera_id = p_camera_id)
      and (p_site_id is null or event.site_id = p_site_id)
  ),
  selected_people as (
    select person.operational_role, person.engaged_at_counter, link.person_instance_id
    from public.event_people person
    join selected_events event on event.id = person.event_id
    left join public.event_person_memory_links link
      on link.event_person_id = person.id and link.organization_id = p_organization_id
    where person.organization_id = p_organization_id
  ),
  selected_vehicles as (
    select link.vehicle_instance_id
    from public.event_vehicles vehicle
    join selected_events event on event.id = vehicle.event_id
    left join public.event_vehicle_memory_links link
      on link.event_vehicle_id = vehicle.id and link.organization_id = p_organization_id
    where vehicle.organization_id = p_organization_id
  )
  select jsonb_build_object(
    'eventCount', (select count(*) from selected_events),
    'staffAppearances', (
      select count(*) from selected_people
      where operational_role = 'staff'
    ),
    'probableDistinctStaff', (
      select count(distinct person_instance_id) from selected_people
      where operational_role = 'staff'
        and person_instance_id is not null
    ),
    'qualifiedCustomerAppearances', (
      select count(*) from selected_people
      where operational_role in ('customer','delivery_person')
        and engaged_at_counter
    ),
    'qualifiedCustomerVisits', (
      select count(distinct person_instance_id) from selected_people
      where operational_role in ('customer','delivery_person')
        and engaged_at_counter
        and person_instance_id is not null
    ),
    'outsideOrPasserAppearances', (
      select count(*) from selected_people
      where operational_role = 'visitor'
        and not engaged_at_counter
    ),
    'rawVehicleAppearances', (select count(*) from selected_vehicles),
    'probableDistinctParkedVehicles', (
      select count(distinct vehicle_instance_id) from selected_vehicles
      where vehicle_instance_id is not null
    ),
    'visualStateObservations', (
      select count(*)
      from public.visual_state_observations observation
      join selected_events event on event.id = observation.event_id
      where observation.organization_id = p_organization_id
    ),
    'firstObservedAt', (select min(started_at) from selected_events),
    'lastObservedAt', (select max(ended_at) from selected_events),
    'countingRules', jsonb_build_array(
      'Aparições repetidas não são somadas como novos funcionários.',
      'Cliente qualificado precisa alcançar o balcão com sinal visual de atendimento.',
      'Pessoas na rua, simples passagens e visitas ao estabelecimento vizinho ficam fora da contagem de clientes.',
      'Veículos estacionados compatíveis são agrupados sem usar placa.'
    )
  ) into v_result;

  return v_result;
end;
$$;

revoke all on function public.assistant_calibrated_activity_summary_v1(
  uuid, timestamptz, timestamptz, uuid, uuid
) from public, anon;
grant execute on function public.assistant_calibrated_activity_summary_v1(
  uuid, timestamptz, timestamptz, uuid, uuid
) to authenticated, service_role;

commit;
