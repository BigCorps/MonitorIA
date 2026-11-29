begin;

-- The Agent retains the JPEGs and clips until acknowledgment. Store only the
-- signed request's identity and the final validated results in this table.
create table public.vip_mosaic_submissions (
  id uuid primary key,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  agent_id uuid not null references public.agents(id) on delete cascade,
  group_id uuid not null references public.vip_mosaic_groups(id) on delete cascade,
  revision uuid not null,
  key_id text not null check (key_id ~ '^[a-f0-9]{64}$'),
  request_sha256 text not null check (request_sha256 ~ '^[a-f0-9]{64}$'),
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  results jsonb,
  check (results is null or completed_at is not null)
);

create table public.vip_mosaic_submission_events (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  event_id uuid not null,
  submission_id uuid not null references public.vip_mosaic_submissions(id) on delete cascade,
  camera_id uuid not null references public.cameras(id) on delete cascade,
  started_at timestamptz not null,
  ended_at timestamptz not null,
  check (ended_at > started_at and ended_at - started_at <= interval '310 seconds'),
  primary key (organization_id, event_id),
  unique (submission_id, camera_id)
);

create index vip_mosaic_submissions_org_time on public.vip_mosaic_submissions(organization_id, created_at);
create index vip_mosaic_submissions_result_age on public.vip_mosaic_submissions(completed_at) where results is not null;
alter table public.vip_mosaic_submissions enable row level security;
alter table public.vip_mosaic_submission_events enable row level security;
revoke all on public.vip_mosaic_submissions, public.vip_mosaic_submission_events from public, anon, authenticated;
grant select, insert, update, delete on public.vip_mosaic_submissions, public.vip_mosaic_submission_events to service_role;

create function public.stage_vip_mosaic_submission(
  p_agent_id uuid, p_key_id text, p_nonce text, p_timestamp_ms bigint,
  p_id uuid, p_group_id uuid, p_revision uuid, p_request_sha256 text,
  p_event_ids uuid[], p_camera_ids uuid[], p_started_ats timestamptz[], p_ended_ats timestamptz[]
) returns jsonb language plpgsql security invoker set search_path = ''
set lock_timeout = '3s' set statement_timeout = '10s' as $$
declare
  configuration jsonb;
  org uuid;
  saved public.vip_mosaic_submissions%rowtype;
begin
  if p_id is null or p_group_id is null or p_revision is null or p_request_sha256 is null or
      p_request_sha256 !~ '^[a-f0-9]{64}$' or p_event_ids is null or p_camera_ids is null or
      cardinality(p_event_ids) not between 1 and 12 or cardinality(p_camera_ids) <> cardinality(p_event_ids) or
      p_started_ats is null or p_ended_ats is null or cardinality(p_started_ats) <> cardinality(p_event_ids) or
      cardinality(p_ended_ats) <> cardinality(p_event_ids) or
      exists (select 1 from unnest(p_started_ats, p_ended_ats) t(s,e)
        where s is null or e is null or e <= s or e - s > interval '310 seconds' or e > clock_timestamp() + interval '90 seconds') or
      (select count(distinct id) from unnest(p_event_ids) as e(id)) <> cardinality(p_event_ids) or
      (select count(distinct id) from unnest(p_camera_ids) as c(id)) <> cardinality(p_camera_ids) then
    return null;
  end if;

  -- Serialize idempotency and rate accounting with other groups in this pilot.
  select p.organization_id into org from public.vip_mosaic_pilots p
    join public.agents a on a.organization_id = p.organization_id
    join public.agent_installation_keys k on k.agent_id = a.id and k.key_id = p_key_id
    join public.sites s on s.id = a.site_id and s.organization_id = p.organization_id
    where a.id = p_agent_id and a.agent_token_hash is null and a.status <> 'disabled'
      and s.vip_mosaic_reserved_at is not null
      and exists (
        select 1 from public.vip_mosaic_pairing_codes pc where pc.redeemed_agent_id = a.id
          and pc.organization_id = a.organization_id and pc.site_id = a.site_id
      )
    for update of p;
  if not found then return null; end if;

  configuration := public.read_vip_mosaic_configuration(p_agent_id, p_key_id, p_nonce, p_timestamp_ms);
  if configuration is null or not exists (
    select 1 from jsonb_array_elements(configuration->'groups') g
    where g->>'id' = p_group_id::text and g->>'revision' = p_revision::text
      and g->'cameraIds' @> to_jsonb(p_camera_ids)
  ) or (select count(*) from jsonb_array_elements(configuration->'cameras') c
          where (c->>'id')::uuid = any(p_camera_ids)) <> cardinality(p_camera_ids) then
    return null;
  end if;

  select * into saved from public.vip_mosaic_submissions where id = p_id;
  if found then
    if saved.organization_id <> org or saved.agent_id <> p_agent_id or saved.key_id <> p_key_id then return null; end if;
    if saved.group_id <> p_group_id or saved.revision <> p_revision or saved.request_sha256 <> p_request_sha256 then
      return jsonb_build_object('state', 'conflict');
    end if;
    if saved.completed_at is not null then
      return jsonb_build_object('state', 'completed');
    end if;
    if exists (
      select 1 from public.vip_mosaic_batches b where b.id = p_id
        and (provider_response_id is not null or created_at < clock_timestamp() - interval '3 minutes')
    ) then return jsonb_build_object('state', 'needs_review'); end if;
    if exists (select 1 from public.vip_mosaic_batches where id = p_id) then
      return jsonb_build_object('state', 'awaiting_result');
    end if;
    return jsonb_build_object('state', 'ready', 'organizationId', org);
  end if;

  if (select count(*) from public.vip_mosaic_submissions where organization_id = org and created_at > now() - interval '1 minute') >= 128 then
    return jsonb_build_object('state', 'limit');
  end if;
  if exists (
    select 1 from public.vip_mosaic_submission_events where organization_id = org and event_id = any(p_event_ids)
  ) then return jsonb_build_object('state', 'conflict'); end if;

  insert into public.vip_mosaic_submissions(id, organization_id, agent_id, group_id, revision, key_id, request_sha256)
    values (p_id, org, p_agent_id, p_group_id, p_revision, p_key_id, p_request_sha256)
    on conflict (id) do nothing;
  if not found then return null; end if;
  insert into public.vip_mosaic_submission_events(organization_id, event_id, submission_id, camera_id, started_at, ended_at)
    select org, event_id, p_id, camera_id, started_at, ended_at
    from unnest(p_event_ids, p_camera_ids, p_started_ats, p_ended_ats) as items(event_id, camera_id, started_at, ended_at);
  return jsonb_build_object('state', 'ready', 'organizationId', org);
end;
$$;

-- Recheck the enrolled key immediately before obtaining the paid reservation.
create function public.reserve_vip_mosaic_submission(
  p_id uuid, p_organization_id uuid, p_group_id uuid, p_agent_id uuid, p_revision uuid,
  p_key_id text, p_camera_ids uuid[], p_reserved_usd numeric
) returns boolean language plpgsql security invoker set search_path = ''
set lock_timeout = '3s' set statement_timeout = '10s' as $$
begin
  perform 1 from public.agents a
    join public.agent_installation_keys k on k.agent_id = a.id and k.key_id = p_key_id
    join public.sites s on s.id = a.site_id and s.organization_id = a.organization_id
    join public.vip_mosaic_submissions d on d.id = p_id and d.organization_id = a.organization_id and d.agent_id = a.id
    where a.id = p_agent_id and a.organization_id = p_organization_id and a.agent_token_hash is null
      and a.status <> 'disabled' and s.vip_mosaic_reserved_at is not null
      and d.group_id = p_group_id and d.revision = p_revision and d.key_id = p_key_id and d.completed_at is null
    for share of a,k,s;
  if not found or not exists (
    select 1 from public.vip_mosaic_submission_events e where submission_id = p_id
    having count(*) = cardinality(p_camera_ids) and array_agg(e.camera_id) @> p_camera_ids
  ) then return false; end if;
  return public.reserve_vip_mosaic_batch(p_id,p_organization_id,p_group_id,p_agent_id,p_revision,p_camera_ids,p_reserved_usd);
end;
$$;

revoke all on function public.reserve_vip_mosaic_submission(uuid,uuid,uuid,uuid,uuid,text,uuid[],numeric) from public, anon, authenticated;
grant execute on function public.reserve_vip_mosaic_submission(uuid,uuid,uuid,uuid,uuid,text,uuid[],numeric) to service_role;

-- Keep successful results and their single grouped receipt in one commit.
create function public.finish_vip_mosaic_submission(
  p_id uuid, p_organization_id uuid, p_results jsonb,
  p_provider text, p_model text, p_response text, p_input integer, p_cached integer,
  p_output integer, p_reasoning integer, p_latency_ms integer, p_actual_usd numeric
) returns boolean language plpgsql security invoker set search_path = ''
set lock_timeout = '3s' set statement_timeout = '10s' as $$
declare
  saved public.vip_mosaic_submissions%rowtype;
  size integer;
  authorized boolean;
begin
  select * into saved from public.vip_mosaic_submissions
    where id = p_id and organization_id = p_organization_id for update;
  if not found then return false; end if;
  if saved.completed_at is not null then return saved.results = p_results; end if;
  if p_results is null or jsonb_typeof(p_results) <> 'array' or octet_length(p_results::text) > 512000 then return false; end if;
  size := jsonb_array_length(p_results);
  if size not between 1 and 12 or size <> (select count(*) from public.vip_mosaic_submission_events where submission_id = p_id)
    or size <> (select count(distinct item->>'eventId') from jsonb_array_elements(p_results) item)
    or exists (
      select 1 from jsonb_array_elements(p_results) item where not exists (
        select 1 from public.vip_mosaic_submission_events e where e.submission_id = p_id
          and e.event_id::text = item->>'eventId' and e.camera_id::text = item->>'cameraId'
      )
    ) then return false;
  end if;
  if not exists (
    select 1 from public.vip_mosaic_batches b where b.id = p_id and b.organization_id = saved.organization_id
      and b.group_id = saved.group_id and b.revision = saved.revision
      and b.camera_ids @> (select array_agg(camera_id) from public.vip_mosaic_submission_events where submission_id = p_id)
      and cardinality(b.camera_ids) = size
  ) then return false; end if;

  if public.record_vip_mosaic_receipt(p_id, p_organization_id, p_provider, p_model, p_response,
    p_input, p_cached, p_output, p_reasoning, p_latency_ms, p_actual_usd) is null then return false; end if;

  -- Retain the real provider receipt even if consent or rights were revoked
  -- while the model was running. Discard the generated descriptions in that case.
  with scope as materialized (
    select a.site_id, p.project_id
    from public.vip_mosaic_groups g
  join public.agents a on a.id = g.agent_id and a.organization_id = g.organization_id
  join public.agent_installation_keys k on k.agent_id = a.id and k.key_id = saved.key_id
  join public.sites s on s.id = a.site_id and s.organization_id = a.organization_id
  join public.vip_mosaic_pilots p on p.organization_id = g.organization_id
  join public.vip_projects v on v.id = p.project_id and v.organization_id = p.organization_id
  where g.id = saved.group_id and g.organization_id = saved.organization_id and g.agent_id = saved.agent_id
    and g.revision = saved.revision and g.active and a.agent_token_hash is null and a.status <> 'disabled'
    and s.vip_mosaic_reserved_at is not null and p.enabled and clock_timestamp() >= p.starts_at and clock_timestamp() < p.ends_at
    and v.status in ('trial_running', 'active')
  )
  select (
    select count(*) from public.vip_mosaic_submission_events e
    join public.vip_mosaic_tiles t on t.group_id = saved.group_id and t.organization_id = e.organization_id and t.camera_id = e.camera_id
    join public.cameras c on c.id = e.camera_id and c.organization_id = e.organization_id and c.status <> 'disabled'
    join public.agent_cameras ac on ac.camera_id = c.id and ac.agent_id = saved.agent_id and ac.enabled
    cross join scope
    where e.submission_id = p_id and c.site_id = scope.site_id and exists (
      select 1 from public.camera_entitlements ce where ce.camera_id = c.id and ce.organization_id = c.organization_id
        and ce.monitoring_allowed and ce.plan_code = 'intensive' and (
          (ce.access_source = 'vip_contract' and exists (
            select 1 from public.vip_project_cameras pc where pc.project_id = scope.project_id
              and pc.organization_id = c.organization_id and pc.camera_id = c.id and pc.status = 'active'
          )) or (ce.access_source = 'trial' and exists (
            select 1 from public.trial_runs tr join public.trial_run_cameras tc on tc.trial_run_id = tr.id
            where tr.id = ce.trial_run_id and tr.organization_id = c.organization_id and tr.vip_project_id = scope.project_id
              and tr.status = 'running' and tr.capture_started_at <= clock_timestamp() and tr.capture_ends_at > clock_timestamp()
              and tc.organization_id = c.organization_id and tc.camera_id = c.id and tc.status <> 'removed'
          ))
        )
    )
  ) = size into authorized;
  if not authorized then return false; end if;
  update public.vip_mosaic_submissions set results = p_results, completed_at = now() where id = p_id;
  return true;
end;
$$;

-- Grouped results are an intermediate record. Keep the lightweight
-- idempotency rows so deliveries retried after long outages are not re-billed.
create function public.purge_vip_mosaic_submission_drafts()
returns jsonb language plpgsql security invoker set search_path = ''
set lock_timeout = '3s' set statement_timeout = '10s' as $$
declare
  cleared integer;
begin
  with due as (
    select id from public.vip_mosaic_submissions where results is not null and completed_at < now() - interval '24 hours'
      order by completed_at limit 1000 for update skip locked
  )
  update public.vip_mosaic_submissions d set results = null from due where d.id = due.id;
  get diagnostics cleared = row_count;
  return jsonb_build_object('resultsCleared', cleared);
end;
$$;

create view public.vip_mosaic_submission_overview with (security_invoker = true) as
select s.organization_id,
  count(*) filter (where s.completed_at is not null) as analyzed,
  count(*) filter (where s.completed_at is null and b.id is not null and
    (b.provider_response_id is not null or b.created_at < now() - interval '3 minutes')) as needs_review
from public.vip_mosaic_submissions s
left join public.vip_mosaic_batches b on b.id = s.id and b.organization_id = s.organization_id
where s.created_at >= now() - interval '7 days'
group by s.organization_id;

revoke all on public.vip_mosaic_submission_overview from public, anon, authenticated;
grant select on public.vip_mosaic_submission_overview to service_role;

revoke all on function public.purge_vip_mosaic_submission_drafts() from public, anon, authenticated;
grant execute on function public.purge_vip_mosaic_submission_drafts() to service_role;
revoke all on function public.stage_vip_mosaic_submission(uuid,text,text,bigint,uuid,uuid,uuid,text,uuid[],uuid[],timestamptz[],timestamptz[]) from public, anon, authenticated;
grant execute on function public.stage_vip_mosaic_submission(uuid,text,text,bigint,uuid,uuid,uuid,text,uuid[],uuid[],timestamptz[],timestamptz[]) to service_role;
revoke all on function public.finish_vip_mosaic_submission(uuid,uuid,jsonb,text,text,text,integer,integer,integer,integer,integer,numeric) from public, anon, authenticated;
grant execute on function public.finish_vip_mosaic_submission(uuid,uuid,jsonb,text,text,text,integer,integer,integer,integer,integer,numeric) to service_role;

commit;
