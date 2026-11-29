begin;

create table public.vip_mosaic_pilots (
  organization_id uuid primary key references public.organizations(id) on delete cascade,
  project_id uuid not null references public.vip_projects(id) on delete cascade,
  enabled boolean not null default false,
  camera_limit smallint not null check (camera_limit in (12, 24, 64)),
  starts_at timestamptz not null,
  ends_at timestamptz not null check (ends_at > starts_at),
  budget_usd numeric(14,8) not null check (budget_usd > 0)
);

create table public.vip_mosaic_groups (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.vip_mosaic_pilots(organization_id) on delete cascade,
  agent_id uuid not null references public.agents(id) on delete cascade,
  revision uuid not null,
  active boolean not null default false,
  unique (organization_id, id)
);

create table public.vip_mosaic_tiles (
  organization_id uuid not null,
  group_id uuid not null,
  camera_id uuid not null references public.cameras(id) on delete cascade,
  position smallint not null check (position between 1 and 24),
  primary key (group_id, position),
  unique (organization_id, camera_id),
  foreign key (organization_id, group_id) references public.vip_mosaic_groups(organization_id, id) on delete cascade
);

create table public.vip_mosaic_batches (
  id uuid primary key,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  group_id uuid not null,
  revision uuid not null,
  camera_ids uuid[] not null check (cardinality(camera_ids) between 1 and 24),
  reserved_usd numeric(14,8) not null check (reserved_usd > 0),
  actual_usd numeric(14,8) check (actual_usd >= 0),
  usage_event_id bigint unique references public.usage_events(id) on delete set null,
  provider text,
  provider_response_id text,
  created_at timestamptz not null default now(),
  foreign key (organization_id, group_id) references public.vip_mosaic_groups(organization_id, id) deferrable initially deferred,
  unique (provider, provider_response_id)
);

create index vip_mosaic_groups_agent on public.vip_mosaic_groups(agent_id);
create index vip_mosaic_tiles_group_scope on public.vip_mosaic_tiles(organization_id, group_id);
create index vip_mosaic_tiles_camera on public.vip_mosaic_tiles(camera_id);
create index vip_mosaic_batches_pilot_usage on public.vip_mosaic_batches(organization_id, created_at);
create index vip_mosaic_batches_group on public.vip_mosaic_batches(organization_id, group_id);

alter table public.vip_mosaic_pilots enable row level security;
alter table public.vip_mosaic_groups enable row level security;
alter table public.vip_mosaic_tiles enable row level security;
alter table public.vip_mosaic_batches enable row level security;
revoke all on public.vip_mosaic_pilots, public.vip_mosaic_groups, public.vip_mosaic_tiles, public.vip_mosaic_batches from public, anon, authenticated;
grant select, insert, update, delete on public.vip_mosaic_pilots, public.vip_mosaic_groups, public.vip_mosaic_tiles, public.vip_mosaic_batches to service_role;

-- Called after proof of installation. Recheck all memberships before holding
-- budget. A true result grants permission for exactly one provider dispatch.
create function public.reserve_vip_mosaic_batch(
  p_id uuid, p_organization_id uuid, p_group uuid, p_agent uuid, p_revision uuid,
  p_camera_ids uuid[], p_reserved_usd numeric
) returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  pilot public.vip_mosaic_pilots%rowtype;
  used numeric;
begin
  if p_camera_ids is null or cardinality(p_camera_ids) not between 1 and 24 or
     (select count(distinct camera_id) from unnest(p_camera_ids) as t(camera_id)) <> cardinality(p_camera_ids) or
     p_reserved_usd is null or p_reserved_usd <= 0 or p_reserved_usd::text = 'NaN' then return false; end if;

  select p.* into pilot
  from public.vip_mosaic_pilots p
  join public.vip_projects project on project.id = p.project_id and project.organization_id = p.organization_id
  where p.organization_id = p_organization_id and project.status in ('trial_running', 'active')
    and p.enabled and now() >= p.starts_at and now() < p.ends_at
  for update of p;
  if not found then return false; end if;

  if not exists (
    select 1 from public.vip_mosaic_groups g join public.agents a on a.id = g.agent_id
    where g.id = p_group and g.organization_id = p_organization_id and g.active
      and g.agent_id = p_agent and g.revision = p_revision and a.organization_id = p_organization_id and a.status <> 'disabled'
  ) then return false; end if;

  if (select count(*) from public.vip_mosaic_tiles where organization_id = p_organization_id) > pilot.camera_limit then return false; end if;

  if (
    select count(*) from public.vip_mosaic_tiles t
    join public.cameras c on c.id = t.camera_id and c.organization_id = t.organization_id and c.status <> 'disabled'
    join public.agents a on a.id = p_agent and a.site_id = c.site_id
    join public.agent_cameras ac on ac.camera_id = c.id and ac.agent_id = p_agent and ac.enabled
    where t.organization_id = p_organization_id and t.group_id = p_group and t.camera_id = any(p_camera_ids)
      and exists (
        select 1 from public.camera_entitlements e
        where e.camera_id = c.id and e.organization_id = p_organization_id
          and e.monitoring_allowed and e.plan_code = 'intensive'
          and (
            (e.access_source = 'vip_contract' and exists (
              select 1 from public.vip_project_cameras link where link.camera_id = c.id
                and link.project_id = pilot.project_id and link.organization_id = p_organization_id and link.status = 'active'
            ))
            or (e.access_source = 'trial' and exists (
              select 1 from public.trial_runs trial join public.trial_run_cameras participant on participant.trial_run_id = trial.id
              where trial.id = e.trial_run_id and trial.vip_project_id = pilot.project_id and trial.organization_id = p_organization_id
                and trial.status = 'running' and trial.capture_started_at <= now() and trial.capture_ends_at > now()
                and participant.camera_id = c.id and participant.organization_id = p_organization_id and participant.status <> 'removed'
            ))
          )
      )
  ) <> cardinality(p_camera_ids) then return false; end if;

  select coalesce(sum(coalesce(actual_usd, reserved_usd)), 0) into used
    from public.vip_mosaic_batches where organization_id = p_organization_id and created_at >= pilot.starts_at;
  if used + p_reserved_usd > pilot.budget_usd then return false; end if;

  insert into public.vip_mosaic_batches(id, organization_id, group_id, revision, camera_ids, reserved_usd)
    values (p_id, p_organization_id, p_group, p_revision, p_camera_ids, p_reserved_usd)
    on conflict (id) do nothing;
  return found;
end;
$$;

-- Keep a receipt for the full call, including provider responses that fail
-- per-camera validation. An unknown charge retains the budget hold.
create function public.record_vip_mosaic_receipt(
  p_id uuid, p_organization_id uuid, p_provider text, p_model text, p_response text,
  p_input integer, p_cached integer, p_output integer, p_reasoning integer,
  p_latency_ms integer, p_actual_usd numeric
) returns bigint language plpgsql security invoker set search_path = '' as $$
declare
  batch public.vip_mosaic_batches%rowtype;
  receipt_id bigint;
begin
  if nullif(btrim(p_provider), '') is null or nullif(btrim(p_model), '') is null or
     nullif(btrim(p_response), '') is null or p_input is null or p_cached is null or p_output is null or
     p_reasoning is null or p_latency_ms is null or least(p_input, p_cached, p_output, p_reasoning, p_latency_ms) < 0 or
     p_cached > p_input or (p_actual_usd is not null and (p_actual_usd < 0 or p_actual_usd::text = 'NaN')) then
    raise exception 'invalid mosaic receipt';
  end if;
  select * into batch from public.vip_mosaic_batches
    where id = p_id and organization_id = p_organization_id for update;
  if not found then return null; end if;
  if batch.provider_response_id is not null then
    if batch.provider = p_provider and batch.provider_response_id = p_response then return batch.usage_event_id; end if;
    raise exception 'mosaic batch already recorded';
  end if;

  insert into public.usage_events (organization_id, provider, model, input_tokens, cached_input_tokens,
    output_tokens, reasoning_tokens, estimated_cost_usd, analysis_plan_code, metadata)
  values (p_organization_id, p_provider, p_model, p_input, p_cached, p_output, p_reasoning, p_actual_usd, 'intensive',
    jsonb_build_object('purpose','vip_mosaic','batch_id',p_id,'group_id',batch.group_id,
      'camera_ids',batch.camera_ids,'response_id',p_response,'latency_ms',p_latency_ms,
      'billed_amount_known',p_actual_usd is not null))
  returning id into receipt_id;

  update public.vip_mosaic_batches set usage_event_id = receipt_id, actual_usd = p_actual_usd,
    provider = p_provider, provider_response_id = p_response where id = p_id;
  return receipt_id;
end;
$$;

revoke all on function public.reserve_vip_mosaic_batch(uuid,uuid,uuid,uuid,uuid,uuid[],numeric) from public, anon, authenticated;
revoke all on function public.record_vip_mosaic_receipt(uuid,uuid,text,text,text,integer,integer,integer,integer,integer,numeric) from public, anon, authenticated;
grant execute on function public.reserve_vip_mosaic_batch(uuid,uuid,uuid,uuid,uuid,uuid[],numeric) to service_role;
grant execute on function public.record_vip_mosaic_receipt(uuid,uuid,text,text,text,integer,integer,integer,integer,integer,numeric) to service_role;

create view public.vip_mosaic_pilot_overview with (security_invoker = true) as
select p.organization_id, p.project_id, p.enabled, p.camera_limit, p.starts_at, p.ends_at, p.budget_usd,
  groups.configured_groups, tiles.configured_cameras,
  ledger.calls_recorded, ledger.unknown_cost_calls, ledger.measured_usd, ledger.held_usd
from public.vip_mosaic_pilots p
cross join lateral (
  select count(*) as configured_groups from public.vip_mosaic_groups g where g.organization_id = p.organization_id and g.active
) groups
cross join lateral (
  select count(*) as configured_cameras from public.vip_mosaic_tiles t where t.organization_id = p.organization_id
) tiles
cross join lateral (
  select count(*) filter (where b.provider_response_id is not null) as calls_recorded,
    count(*) filter (where b.provider_response_id is not null and b.actual_usd is null) as unknown_cost_calls,
    coalesce(sum(b.actual_usd), 0) as measured_usd,
    coalesce(sum(b.reserved_usd) filter (where b.actual_usd is null), 0) as held_usd
  from public.vip_mosaic_batches b where b.organization_id = p.organization_id and b.created_at >= p.starts_at
) ledger;
revoke all on public.vip_mosaic_pilot_overview from public, anon, authenticated;
grant select on public.vip_mosaic_pilot_overview to service_role;

commit;
