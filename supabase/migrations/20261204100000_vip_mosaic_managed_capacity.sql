begin;
set local lock_timeout = '3s';
set local statement_timeout = '60s';

-- The existing assisted trial and plan contracts are independent of this policy.
create table public.vip_mosaic_managed_policies (
  organization_id uuid primary key references public.vip_mosaic_pilots(organization_id) on delete cascade,
  project_id uuid not null unique references public.vip_projects(id) on delete cascade,
  agent_id uuid references public.agents(id) on delete restrict,
  mode text not null check (mode in ('homologation','contract')),
  state text not null check (state in ('draft','active','paused','ended')),
  camera_limit smallint not null check (camera_limit between 1 and 64),
  group_camera_limit smallint not null check (group_camera_limit between 1 and camera_limit),
  group_limit smallint not null check (group_limit between 1 and 3),
  duration_minutes integer not null check (duration_minutes between 1 and 10080),
  budget_usd numeric(14,8) not null check (budget_usd > 0 and budget_usd <> 'NaN'::numeric),
  window_start timestamptz not null,
  window_end timestamptz not null check (window_end > window_start),
  activated_at timestamptz,
  accounting_from timestamptz not null,
  revision uuid not null default gen_random_uuid(),
  updated_at timestamptz not null default clock_timestamp()
);
alter table public.vip_mosaic_managed_policies enable row level security;
revoke all on public.vip_mosaic_managed_policies from public, anon, authenticated;
grant select, insert, update on public.vip_mosaic_managed_policies to service_role;

create function public.save_vip_mosaic_managed_policy(p_org uuid,p_expected uuid,p_settings jsonb)
returns uuid language plpgsql security invoker set search_path=''
set lock_timeout='3s' set statement_timeout='10s' as $$
declare
  pilot public.vip_mosaic_pilots%rowtype;
  old public.vip_mosaic_managed_policies%rowtype;
  agent uuid := (p_settings->>'agentId')::uuid;
  start_at timestamptz := (p_settings->>'windowStart')::timestamptz;
  end_at timestamptz := (p_settings->>'windowEnd')::timestamptz;
  wanted text := p_settings->>'state';
  kind text := p_settings->>'mode';
  change uuid;
  can_convert boolean;
begin
  select * into pilot from public.vip_mosaic_pilots where organization_id=p_org for update;
  if not found or pilot.setup_site_id is null then return null; end if;
  if not exists (select 1 from public.vip_projects v where v.id=pilot.project_id and v.organization_id=p_org
      and v.status not in ('cancelled','trial_completed','proposal','payment_pending')) then return null; end if;
  if agent is not null and not exists (
    select 1 from public.agents a join public.agent_installation_keys k on k.agent_id=a.id
    join public.sites s on s.id=a.site_id and s.organization_id=p_org and s.vip_mosaic_reserved_at is not null
    where a.id=agent and a.organization_id=p_org and a.site_id=pilot.setup_site_id and a.status<>'disabled' and a.agent_token_hash is null
    and exists (select 1 from public.vip_mosaic_pairing_codes c where c.redeemed_agent_id=a.id and c.organization_id=p_org and c.site_id=a.site_id)
  ) then return null; end if;
  select * into old from public.vip_mosaic_managed_policies where organization_id=p_org;
  can_convert := old.mode='homologation' and kind='contract' and exists (
    select 1 from public.vip_projects v where v.id=pilot.project_id and v.organization_id=p_org and v.status='active');
  if old.revision is distinct from p_expected or old.state='ended' and wanted<>'ended' and not can_convert then return null; end if;
  if old.activated_at is not null and kind is distinct from old.mode and not can_convert then return null; end if;
  insert into public.vip_mosaic_managed_policies(organization_id,project_id,agent_id,mode,state,camera_limit,group_camera_limit,
    group_limit,duration_minutes,budget_usd,window_start,window_end,activated_at,accounting_from)
  values (p_org,pilot.project_id,agent,kind,wanted,(p_settings->>'cameraLimit')::smallint,(p_settings->>'groupCameraLimit')::smallint,
    (p_settings->>'groupLimit')::smallint,(p_settings->>'durationMinutes')::integer,(p_settings->>'budgetUsd')::numeric,start_at,end_at,
    coalesce(case when not can_convert then old.activated_at end,case when wanted='active' then greatest(clock_timestamp(),start_at) end),coalesce(old.accounting_from,pilot.starts_at))
  on conflict (organization_id) do update set agent_id=excluded.agent_id,mode=excluded.mode,state=excluded.state,camera_limit=excluded.camera_limit,
    group_camera_limit=excluded.group_camera_limit,group_limit=excluded.group_limit,duration_minutes=excluded.duration_minutes,
    budget_usd=excluded.budget_usd,window_start=excluded.window_start,window_end=excluded.window_end,activated_at=excluded.activated_at,
    revision=gen_random_uuid(),updated_at=clock_timestamp()
  where vip_mosaic_managed_policies.revision=p_expected and vip_mosaic_managed_policies.project_id=pilot.project_id
  returning revision into change;
  return change;
end
$$;
revoke all on function public.save_vip_mosaic_managed_policy(uuid,uuid,jsonb) from public, anon, authenticated;
grant execute on function public.save_vip_mosaic_managed_policy(uuid,uuid,jsonb) to service_role;

create function private.vip_mosaic_runtime_limits(p_org uuid,p_agent uuid)
returns table(managed boolean,revision uuid,mode text,state text,camera_limit integer,group_camera_limit integer,group_limit integer,
  duration_minutes integer,budget_usd numeric,accounting_from timestamptz,active_from timestamptz,active_until timestamptz,
  setup_allowed boolean,operational_allowed boolean)
language sql stable security invoker set search_path='' as $$
  select h.organization_id is not null,h.revision,h.mode,
    coalesce(h.state,'legacy'),coalesce(h.camera_limit,p.camera_limit)::integer,coalesce(h.group_camera_limit,24)::integer,
    coalesce(h.group_limit,64)::integer,h.duration_minutes,coalesce(h.budget_usd,p.budget_usd),coalesce(h.accounting_from,p.starts_at),
    greatest(h.window_start,h.activated_at),case when h.mode='contract' then h.window_end
      when h.activated_at is not null then least(h.window_end,h.activated_at+make_interval(mins=>h.duration_minutes)) end,
    coalesce(p.enabled and case when h.organization_id is not null then
      h.project_id=v.id and a.site_id=p.setup_site_id and (h.agent_id is null or h.agent_id=a.id)
        and h.state<>'ended' and now()<h.window_end and v.status in ('installing','calibrating','ready_for_trial','trial_running','active')
      else now()>=p.starts_at and now()<p.ends_at and (v.status in ('trial_running','active')
           or (v.status='installing' and p.setup_site_id=a.site_id)) end,false),
    coalesce(p.enabled and case when h.organization_id is not null then
      h.project_id=v.id and a.site_id=p.setup_site_id and (h.agent_id is null or h.agent_id=a.id)
        and h.state='active' and h.activated_at is not null and now()>=greatest(h.window_start,h.activated_at)
        and now()<h.window_end and (h.mode='contract' or now()<h.activated_at+make_interval(mins=>h.duration_minutes))
        and ((h.mode='homologation' and v.status in ('installing','calibrating','ready_for_trial','trial_running'))
          or (h.mode='contract' and v.status='active'))
      else v.status in ('trial_running','active') and now()>=p.starts_at and now()<p.ends_at end,false)
  from public.vip_mosaic_pilots p
  join public.vip_projects v on v.id=p.project_id and v.organization_id=p.organization_id
  join public.agents a on a.id=p_agent and a.organization_id=p.organization_id and a.status<>'disabled' and a.agent_token_hash is null
  join public.sites s on s.id=a.site_id and s.organization_id=p.organization_id and s.vip_mosaic_reserved_at is not null
  left join public.vip_mosaic_managed_policies h on h.organization_id=p.organization_id
  where p.organization_id=p_org
$$;
revoke all on function private.vip_mosaic_runtime_limits(uuid,uuid) from public, anon, authenticated;
grant execute on function private.vip_mosaic_runtime_limits(uuid,uuid) to service_role;

create function private.vip_mosaic_capacity_ok(p_org uuid,p_agent uuid)
returns boolean language sql stable security invoker set search_path='' as $$
  select coalesce((select
    (select count(*) from public.vip_mosaic_tiles where organization_id=p_org)<=l.camera_limit and
    (select count(*) from public.vip_mosaic_groups where organization_id=p_org and agent_id=p_agent and active)<=l.group_limit and
    not exists(select 1 from public.vip_mosaic_groups g join public.vip_mosaic_tiles t on t.group_id=g.id and t.organization_id=p_org
      where g.organization_id=p_org and g.agent_id=p_agent and g.active group by g.id having count(*)>l.group_camera_limit)
    from private.vip_mosaic_runtime_limits(p_org,p_agent) l),false)
$$;
revoke all on function private.vip_mosaic_capacity_ok(uuid,uuid) from public, anon, authenticated;
grant execute on function private.vip_mosaic_capacity_ok(uuid,uuid) to service_role;

-- Existing contract grants and legacy trial participants retain their semantics.
-- Managed homologation is restricted to its dedicated site and time window.
create function private.vip_mosaic_authorized_camera(p_org uuid,p_agent uuid,p_project uuid,p_camera uuid,
  p_from timestamptz default null,p_until timestamptz default null)
returns table(trial_run_id uuid) language sql stable security invoker set search_path='' as $$
  select null::uuid from private.vip_mosaic_runtime_limits(p_org,p_agent) l
    join public.cameras c on c.id=p_camera and c.organization_id=p_org and c.status<>'disabled'
    join public.agents a on a.id=p_agent and a.site_id=c.site_id and a.organization_id=p_org
    where exists(select from public.vip_mosaic_pilots p where p.organization_id=p_org and p.project_id=p_project)
      and l.managed and l.mode='homologation' and l.operational_allowed
      and (p_from is null or p_from>=l.active_from) and (p_until is null or p_until<=l.active_until)
  union all
  select case when e.access_source='trial' then e.trial_run_id else null end
    from private.vip_mosaic_runtime_limits(p_org,p_agent) l
    join public.camera_entitlements e on e.camera_id=p_camera and e.organization_id=p_org and e.monitoring_allowed and e.plan_code='intensive'
    where exists(select from public.vip_mosaic_pilots p where p.organization_id=p_org and p.project_id=p_project)
      and l.operational_allowed and (not l.managed or l.mode='contract' and
      (p_from is null or p_from>=l.active_from) and (p_until is null or p_until<=l.active_until))
      and ((e.access_source='vip_contract' and exists (
        select 1 from public.vip_project_cameras pc where pc.project_id=p_project and pc.organization_id=p_org
          and pc.camera_id=p_camera and pc.status='active'
      )) or (not l.managed and e.access_source='trial' and exists (
        select 1 from public.trial_runs tr join public.trial_run_cameras tc on tc.trial_run_id=tr.id
        where tr.id=e.trial_run_id and tr.organization_id=p_org and tr.vip_project_id=p_project and tr.status='running'
          and tr.capture_started_at<=now() and tr.capture_ends_at>now()
          and (p_from is null or p_from>=tr.capture_started_at) and (p_until is null or p_until<=tr.capture_ends_at)
          and tc.organization_id=p_org and tc.camera_id=p_camera and tc.status<>'removed'
      )))
  limit 1
$$;
revoke all on function private.vip_mosaic_authorized_camera(uuid,uuid,uuid,uuid,timestamptz,timestamptz) from public, anon, authenticated;
grant execute on function private.vip_mosaic_authorized_camera(uuid,uuid,uuid,uuid,timestamptz,timestamptz) to service_role;

create function public.read_vip_mosaic_managed_policy(p_agent uuid)
returns jsonb language sql stable security invoker set search_path='' as $$
  select jsonb_build_object('revision',l.revision,'mode',l.mode,'state',l.state,'cameraLimit',l.camera_limit,
    'groupCameraLimit',l.group_camera_limit,'groupLimit',l.group_limit,'durationMinutes',l.duration_minutes,
    'activeUntil',l.active_until,'allowed',l.operational_allowed and private.vip_mosaic_capacity_ok(a.organization_id,a.id))
  from public.agents a cross join lateral private.vip_mosaic_runtime_limits(a.organization_id,a.id) l
  where a.id=p_agent and l.managed
$$;
revoke all on function public.read_vip_mosaic_managed_policy(uuid) from public, anon, authenticated;
grant execute on function public.read_vip_mosaic_managed_policy(uuid) to service_role;

alter table public.vip_mosaic_tiles drop constraint vip_mosaic_tiles_position_check,
  add constraint vip_mosaic_tiles_position_check check (position between 1 and 64);
alter table public.vip_mosaic_group_diagnostics drop constraint vip_mosaic_group_diagnostics_report_check,
  add constraint vip_mosaic_group_diagnostics_report_check check (jsonb_typeof(report)='object' and octet_length(report::text)<=40960);


create or replace function public.pair_vip_mosaic_installation(
  p_code_hash text, p_agent_id uuid, p_key_id text, p_public_key_pem text
) returns boolean language plpgsql security invoker set search_path = ''
set lock_timeout = '3s' set statement_timeout = '10s' as $$
declare
  grant_row public.vip_mosaic_pairing_codes%rowtype;
begin
  if p_key_id is null or p_key_id !~ '^[a-f0-9]{64}$' or p_agent_id is null or
    p_public_key_pem is null or length(p_public_key_pem) not between 80 and 1024 then return false; end if;
  select c.* into grant_row from public.vip_mosaic_pairing_codes c where c.code_hash = p_code_hash for update;
  if not found then return false; end if;

  perform 1 from public.sites s where s.id = grant_row.site_id and s.organization_id = grant_row.organization_id for update;
  if not found or grant_row.expires_at <= clock_timestamp() then return false; end if;
  perform 1 from public.vip_mosaic_pilots p
    join public.vip_projects project on project.id = p.project_id and project.organization_id = p.organization_id
    left join public.vip_mosaic_managed_policies h on h.organization_id=p.organization_id
    where p.organization_id=grant_row.organization_id and p.enabled and (
      h.organization_id is not null and h.project_id=project.id and p.setup_site_id=grant_row.site_id
        and (h.agent_id is null or h.agent_id=p_agent_id) and h.state<>'ended' and clock_timestamp()<h.window_end
        and project.status in ('installing','calibrating','ready_for_trial','trial_running','active')
      or h.organization_id is null and clock_timestamp()>=p.starts_at and clock_timestamp()<p.ends_at
        and (project.status in ('trial_running','active') or project.status='installing' and p.setup_site_id=grant_row.site_id)
    ) for share of p;
  if not found then return false; end if;

  if grant_row.redeemed_agent_id is not null then
    return grant_row.redeemed_agent_id = p_agent_id and exists (
      select 1 from public.agents a join public.agent_installation_keys k on k.agent_id = a.id
      where a.id = p_agent_id and a.agent_token_hash is null
        and a.organization_id = grant_row.organization_id and a.site_id = grant_row.site_id and a.status <> 'disabled'
        and k.key_id = p_key_id and k.public_key_pem = p_public_key_pem
    );
  end if;

  if exists (
    select 1 from public.agents a where a.site_id = grant_row.site_id and a.status <> 'disabled'
  ) or exists (
    select 1 from public.agent_pairing_codes c where c.site_id = grant_row.site_id and c.expires_at > now()
      and c.used_at is null and c.revoked_at is null
  ) or exists (
    select 1 from public.cameras c join public.agent_cameras ac on ac.camera_id = c.id and ac.enabled
    where c.site_id = grant_row.site_id
  ) then return false; end if;

  -- No bearer token is minted in agents. The legacy authenticator never
  -- accepts this installation; future VIP requests must prove the bound key.
  update public.sites set vip_mosaic_reserved_at = coalesce(vip_mosaic_reserved_at, now())
    where id = grant_row.site_id and organization_id = grant_row.organization_id;
  insert into public.agents(id, organization_id, site_id, name, status, version, platform, architecture)
    values (p_agent_id, grant_row.organization_id, grant_row.site_id,
      'MonitorIA VIP Mosaico', 'pending', '1.0.0-beta.1', 'windows-vip-mosaic', 'x64');
  insert into public.agent_installation_keys(agent_id, key_id, public_key_pem)
    values (p_agent_id, p_key_id, p_public_key_pem);
  update public.vip_mosaic_pairing_codes set redeemed_agent_id = p_agent_id where code_hash = grant_row.code_hash;
  return true;
end;
$$;

create or replace function public.register_vip_mosaic_group(
  p_agent_id uuid, p_key_id text, p_nonce text, p_timestamp_ms bigint,
  p_group_id uuid, p_revision uuid, p_previous_revision uuid, p_camera_ids uuid[]
) returns boolean language plpgsql security invoker set search_path = ''
set lock_timeout = '3s' set statement_timeout = '10s' as $$
declare
  installation public.agents%rowtype;
  pilot public.vip_mosaic_pilots%rowtype;
  previous_group public.vip_mosaic_groups%rowtype;
  other_camera_count integer;
  limits record;
begin
  if p_group_id is null or p_revision is null or p_camera_ids is null or cardinality(p_camera_ids) not between 1 and 64 or
     (select count(distinct x) from unnest(p_camera_ids) as t(x)) <> cardinality(p_camera_ids) then return false; end if;

  select a.* into installation
  from public.agents a join public.agent_installation_keys k on k.agent_id = a.id
  join public.sites s on s.id = a.site_id and s.organization_id = a.organization_id
  where a.id = p_agent_id and k.key_id = p_key_id and a.agent_token_hash is null and a.status <> 'disabled'
    and s.vip_mosaic_reserved_at is not null
    and exists (select 1 from public.vip_mosaic_pairing_codes pc where pc.redeemed_agent_id = a.id
      and pc.organization_id = a.organization_id and pc.site_id = a.site_id)
  for share of a,k,s;
  if not found then return false; end if;

  select p.* into pilot from public.vip_mosaic_pilots p
  where p.organization_id=installation.organization_id for update of p;
  select * into limits from private.vip_mosaic_runtime_limits(installation.organization_id,installation.id);
  if not found or not limits.setup_allowed or cardinality(p_camera_ids)>limits.group_camera_limit then return false; end if;
  if p_timestamp_ms is null or abs(extract(epoch from clock_timestamp()) * 1000 - p_timestamp_ms) > 90000 then return false; end if;
  insert into public.agent_installation_nonces(agent_id, nonce, timestamp_ms)
    values (installation.id, p_nonce, p_timestamp_ms) on conflict do nothing;
  if not found then return false; end if;

  if (
    select count(*) from public.cameras c where c.id = any(p_camera_ids) and c.organization_id = installation.organization_id
      and c.site_id = installation.site_id and c.status <> 'disabled'
      and (limits.managed and (limits.mode='homologation' or not limits.operational_allowed)
        or not limits.managed and pilot.setup_site_id=installation.site_id and exists (
          select 1 from public.vip_projects v where v.id=pilot.project_id and v.status='installing'
        ) or exists (select 1 from private.vip_mosaic_authorized_camera(
          installation.organization_id,installation.id,pilot.project_id,c.id)))
      and not exists (select 1 from public.agent_cameras ac where ac.camera_id = c.id and ac.enabled and ac.agent_id <> installation.id)
  ) <> cardinality(p_camera_ids) then return false; end if;

  select * into previous_group from public.vip_mosaic_groups where id = p_group_id for update;
  if found and (previous_group.organization_id <> installation.organization_id or previous_group.agent_id <> installation.id) then
    return false;
  end if;
  if previous_group.revision = p_revision then
    return previous_group.active and p_camera_ids = (
      select array_agg(camera_id order by position) from public.vip_mosaic_tiles where group_id = p_group_id
    );
  end if;
  if p_previous_revision is distinct from previous_group.revision or exists (
    select 1 from public.vip_mosaic_group_revisions history where history.group_id=p_group_id and history.revision=p_revision
  ) then return false; end if;

  select count(*) into other_camera_count from public.vip_mosaic_tiles t
    where t.organization_id = installation.organization_id and t.group_id <> p_group_id;
  if (select count(*) from public.vip_mosaic_groups g where g.agent_id=installation.id
      and g.organization_id=installation.organization_id and g.active and g.id<>p_group_id)>=limits.group_limit then return false; end if;
  if other_camera_count + cardinality(p_camera_ids) > (case when not limits.managed and pilot.setup_site_id is not null then least(6,limits.camera_limit) else limits.camera_limit end) or exists (
    select 1 from public.vip_mosaic_tiles t where t.organization_id = installation.organization_id
      and t.group_id <> p_group_id and t.camera_id = any(p_camera_ids)
  ) then return false; end if;

  if previous_group.id is null then
    insert into public.vip_mosaic_groups(id,organization_id,agent_id,revision,active)
      values (p_group_id,installation.organization_id,installation.id,p_revision,true)
      on conflict (id) do nothing;
    if not found then return false; end if;
  else
    update public.vip_mosaic_groups set revision=p_revision, active=true where id=p_group_id;
    update public.agent_cameras l set enabled=false from public.vip_mosaic_tiles t
      where t.group_id = p_group_id and l.agent_id = installation.id and l.camera_id = t.camera_id
        and l.camera_id <> all(p_camera_ids);
    delete from public.vip_mosaic_tiles where group_id=p_group_id;
  end if;
  insert into public.vip_mosaic_group_revisions(group_id,revision) values (p_group_id,p_revision);
  insert into public.agent_cameras(agent_id,camera_id,enabled)
    select installation.id,x,true from unnest(p_camera_ids) as t(x)
    on conflict (agent_id,camera_id) do update set enabled=true;
  insert into public.vip_mosaic_tiles(organization_id,group_id,camera_id,position)
    select installation.organization_id,p_group_id,camera_id,position
    from unnest(p_camera_ids) with ordinality as t(camera_id,position);
  return true;
end;
$$;

create or replace function public.read_vip_mosaic_configuration(
  p_agent_id uuid, p_key_id text, p_nonce text, p_timestamp_ms bigint
) returns jsonb language plpgsql security invoker set search_path = ''
set lock_timeout = '3s' set statement_timeout = '10s' as $$
declare
  result jsonb;
begin
  if p_timestamp_ms is null or abs(extract(epoch from clock_timestamp()) * 1000 - p_timestamp_ms) > 90000 then
    return null;
  end if;
  with scope as materialized (
    select a.id as agent_id, a.organization_id, a.site_id, p.project_id, l.camera_limit, l.managed, case when l.managed then not (l.operational_allowed and
      private.vip_mosaic_capacity_ok(a.organization_id,a.id)) else project.status='installing' end as setup_only
    from public.agents a
    join public.agent_installation_keys k on k.agent_id = a.id
    join public.sites s on s.id = a.site_id and s.organization_id = a.organization_id
    join public.vip_mosaic_pilots p on p.organization_id = a.organization_id
    join public.vip_projects project on project.id = p.project_id and project.organization_id = p.organization_id
    cross join lateral private.vip_mosaic_runtime_limits(a.organization_id,a.id) l
    where a.id = p_agent_id and k.key_id = p_key_id and a.agent_token_hash is null and a.status <> 'disabled'
      and s.vip_mosaic_reserved_at is not null and l.setup_allowed
      and exists (
        select 1 from public.vip_mosaic_pairing_codes pc where pc.redeemed_agent_id = a.id
          and pc.organization_id = a.organization_id and pc.site_id = a.site_id
      )
  ), claimed as (
    insert into public.agent_installation_nonces(agent_id, nonce, timestamp_ms)
      select agent_id, p_nonce, p_timestamp_ms from scope on conflict do nothing returning agent_id
  ), eligible as materialized (
    select c.id, left(c.name, 120) as name
    from public.cameras c cross join scope
    where c.organization_id = scope.organization_id and c.site_id = scope.site_id and c.status <> 'disabled'
      and not exists (
        select 1 from public.agent_cameras ac
        where ac.camera_id = c.id and ac.enabled and ac.agent_id <> p_agent_id
      )
      and (scope.setup_only or exists (
        select 1 from private.vip_mosaic_authorized_camera(scope.organization_id,p_agent_id,scope.project_id,c.id)
      ))
    order by exists (
      select from public.vip_mosaic_tiles t join public.vip_mosaic_groups g on g.id=t.group_id
      where t.camera_id=c.id and t.organization_id=c.organization_id and g.agent_id=p_agent_id and g.active
    ) desc,c.id
    limit case when (select managed from scope) then 64 else 65 end
  ), registered as (
    select g.id, g.revision, array_agg(t.camera_id order by t.position) as cameras
    from public.vip_mosaic_groups g
    join public.vip_mosaic_tiles t on t.group_id = g.id and t.organization_id = g.organization_id
    cross join scope
    where g.organization_id = scope.organization_id and g.agent_id = p_agent_id and g.active
    group by g.id, g.revision
  )
  select jsonb_build_object(
    'cameraLimit', scope.camera_limit,
    'setupOnly', scope.setup_only,
    'policy', public.read_vip_mosaic_managed_policy(p_agent_id),
    'cameras', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', name) order by name, id) from eligible), '[]'::jsonb),
    'groups', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'revision', revision, 'cameraIds', cameras) order by id)
      from registered), '[]'::jsonb)
  ) into result
  from scope join claimed on claimed.agent_id = scope.agent_id
  where (select count(*) from eligible) <= 64;
  return result;
end;
$$;

create or replace function private.vip_mosaic_setup_preview_allowed(p_agent_id uuid, p_organization_id uuid)
returns boolean language sql stable security invoker set search_path = '' as $$
  select exists (
    select from public.agents a
    cross join lateral private.vip_mosaic_runtime_limits(a.organization_id,a.id) l
    join public.sites s on s.id=a.site_id and s.organization_id=a.organization_id
    where a.id=p_agent_id and a.organization_id=p_organization_id and a.status <> 'disabled' and a.agent_token_hash is null
      and s.vip_mosaic_reserved_at is not null and l.setup_allowed
      and exists (select 1 from public.vip_mosaic_pairing_codes c where c.redeemed_agent_id=a.id
        and c.organization_id=a.organization_id and c.site_id=a.site_id)
  );
$$;

create or replace function private.vip_mosaic_onboarding_scope(p_org uuid)
returns table (site_id uuid, agent_id uuid, camera_limit integer, commercial_allowed boolean)
language sql stable security invoker set search_path='' as $$
  select s.id, installed.id, coalesce(h.group_camera_limit,least(p.camera_limit, coalesce(t.max_cameras,p.camera_limit))),
    case when h.organization_id is not null then coalesce(l.operational_allowed,false) else coalesce(v.status='active' or (v.status='trial_running' and t.status='running'
      and t.capture_started_at<=now() and t.capture_ends_at>now()),false) end
  from public.vip_mosaic_pilots p
  join public.vip_projects v on v.id=p.project_id and v.organization_id=p.organization_id
  join public.sites s on s.id=p.setup_site_id and s.organization_id=p.organization_id
  left join public.vip_mosaic_managed_policies h on h.organization_id=p.organization_id and h.project_id=v.id
  left join public.trial_runs t on t.vip_project_id=v.id and t.organization_id=p.organization_id
  left join lateral (
    select a.id from public.agents a
    join public.agent_installation_keys k on k.agent_id=a.id
    where a.site_id=s.id and a.organization_id=p_org and a.agent_token_hash is null and a.status<>'disabled'
      and (h.agent_id is null or h.agent_id=a.id)
      and s.vip_mosaic_reserved_at is not null
      and exists (select 1 from public.vip_mosaic_pairing_codes c where c.site_id=s.id
        and c.organization_id=p_org and c.redeemed_agent_id=a.id)
    order by a.id limit 1
  ) installed on true
  left join lateral private.vip_mosaic_runtime_limits(p.organization_id,installed.id) l on true
  where p.organization_id=p_org and p.enabled and (h.organization_id is not null or p.starts_at<=now() and p.ends_at>now())
    and v.status in ('installing','calibrating','ready_for_trial','trial_running','active')
$$;

create or replace function public.reserve_vip_mosaic_batch(
  p_id uuid, p_organization_id uuid, p_group uuid, p_agent uuid, p_revision uuid,
  p_camera_ids uuid[], p_reserved_usd numeric
) returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  pilot public.vip_mosaic_pilots%rowtype;
  used numeric;
  limits record;
begin
  if p_camera_ids is null or cardinality(p_camera_ids) not between 1 and 24 or
     (select count(distinct camera_id) from unnest(p_camera_ids) as t(camera_id)) <> cardinality(p_camera_ids) or
     p_reserved_usd is null or p_reserved_usd <= 0 or p_reserved_usd::text = 'NaN' then return false; end if;

  select p.* into pilot
  from public.vip_mosaic_pilots p
  where p.organization_id=p_organization_id for update of p;
  if not found then return false; end if;
  select * into limits from private.vip_mosaic_runtime_limits(p_organization_id,p_agent);
  if not found or not limits.operational_allowed or not private.vip_mosaic_capacity_ok(p_organization_id,p_agent) then return false; end if;

  if not exists (
    select 1 from public.vip_mosaic_groups g join public.agents a on a.id = g.agent_id
    where g.id = p_group and g.organization_id = p_organization_id and g.active
      and g.agent_id = p_agent and g.revision = p_revision and a.organization_id = p_organization_id and a.status <> 'disabled'
  ) then return false; end if;

  if (
    select count(*) from public.vip_mosaic_tiles t
    join public.cameras c on c.id = t.camera_id and c.organization_id = t.organization_id and c.status <> 'disabled'
    join public.agents a on a.id = p_agent and a.site_id = c.site_id
    join public.agent_cameras ac on ac.camera_id = c.id and ac.agent_id = p_agent and ac.enabled
    where t.organization_id = p_organization_id and t.group_id = p_group and t.camera_id = any(p_camera_ids)
      and exists (select 1 from private.vip_mosaic_authorized_camera(p_organization_id,p_agent,pilot.project_id,c.id))
  ) <> cardinality(p_camera_ids) then return false; end if;

  select coalesce(sum(coalesce(actual_usd, reserved_usd)), 0) into used
    from public.vip_mosaic_batches where organization_id = p_organization_id and created_at >= limits.accounting_from;
  if used + p_reserved_usd > limits.budget_usd then return false; end if;

  insert into public.vip_mosaic_batches(id, organization_id, group_id, revision, camera_ids, reserved_usd)
    values (p_id, p_organization_id, p_group, p_revision, p_camera_ids, p_reserved_usd)
    on conflict (id) do nothing;
  return found;
end;
$$;

create or replace function public.stage_vip_mosaic_submission(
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
  if configuration is null or configuration->>'setupOnly'='true' or not exists (
    select 1 from jsonb_array_elements(configuration->'groups') g
    where g->>'id' = p_group_id::text and g->>'revision' = p_revision::text
      and g->'cameraIds' @> to_jsonb(p_camera_ids)
  ) or (select count(*) from jsonb_array_elements(configuration->'cameras') c
          where (c->>'id')::uuid = any(p_camera_ids)) <> cardinality(p_camera_ids) then
    return null;
  end if;

  if exists (
    select 1 from private.vip_mosaic_runtime_limits(org,p_agent_id) l
    cross join unnest(p_started_ats,p_ended_ats) as t(s,e)
    where l.managed and (s<l.active_from or e>l.active_until)
  ) then return null; end if;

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

create or replace function public.finish_vip_mosaic_submission(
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
  cross join lateral private.vip_mosaic_runtime_limits(g.organization_id,a.id) l
  where g.id = saved.group_id and g.organization_id = saved.organization_id and g.agent_id = saved.agent_id
    and g.revision = saved.revision and g.active and a.agent_token_hash is null and a.status <> 'disabled'
    and s.vip_mosaic_reserved_at is not null and l.operational_allowed
    and private.vip_mosaic_capacity_ok(g.organization_id,a.id)
  )
  select (
    select count(*) from public.vip_mosaic_submission_events e
    join public.vip_mosaic_tiles t on t.group_id = saved.group_id and t.organization_id = e.organization_id and t.camera_id = e.camera_id
    join public.cameras c on c.id = e.camera_id and c.organization_id = e.organization_id and c.status <> 'disabled'
    join public.agent_cameras ac on ac.camera_id = c.id and ac.agent_id = saved.agent_id and ac.enabled
    cross join scope
    where e.submission_id=p_id and c.site_id=scope.site_id and exists (
      select 1 from private.vip_mosaic_authorized_camera(c.organization_id,saved.agent_id,scope.project_id,c.id)
    ) and not exists (
      select 1 from private.vip_mosaic_runtime_limits(c.organization_id,saved.agent_id) l
      where l.managed and (e.started_at<l.active_from or e.ended_at>l.active_until)
    )
  ) = size into authorized;
  if not authorized then return false; end if;
  update public.vip_mosaic_submissions set results = p_results, completed_at = now() where id = p_id;
  return true;
end;
$$;

create or replace function private.vip_mosaic_publication_scope(p_agent uuid, p_key text, p_batch uuid, p_event uuid)
returns table(organization_id uuid, camera_id uuid, trial_run_id uuid)
language sql stable security invoker set search_path = '' as $$
  select d.organization_id, e.camera_id,
    access.trial_run_id
  from public.vip_mosaic_submissions d
  join public.vip_mosaic_submission_events e on e.submission_id = d.id and e.organization_id = d.organization_id
  join public.vip_mosaic_groups g on g.id = d.group_id and g.organization_id = d.organization_id
    and g.revision = d.revision and g.agent_id = d.agent_id and g.active
  join public.vip_mosaic_tiles t on t.group_id = g.id and t.organization_id = g.organization_id and t.camera_id = e.camera_id
  join public.agents a on a.id = d.agent_id and a.organization_id = d.organization_id and a.status <> 'disabled' and a.agent_token_hash is null
  join public.agent_installation_keys k on k.agent_id = a.id and k.key_id = d.key_id
  join public.sites s on s.id = a.site_id and s.organization_id = a.organization_id and s.vip_mosaic_reserved_at is not null
  join public.cameras c on c.id = e.camera_id and c.organization_id = d.organization_id and c.site_id = s.id and c.status <> 'disabled'
  join public.agent_cameras ac on ac.agent_id = a.id and ac.camera_id = c.id and ac.enabled
  join public.vip_mosaic_pilots p on p.organization_id=d.organization_id
  cross join lateral private.vip_mosaic_authorized_camera(d.organization_id,a.id,p.project_id,c.id,e.started_at,e.ended_at) access
  where d.id = p_batch and e.event_id = p_event and d.agent_id = p_agent and d.key_id = p_key and d.completed_at is not null
    and private.vip_mosaic_capacity_ok(d.organization_id,a.id);
$$;

create or replace function private.vip_mosaic_operational_event_allowed(p_event uuid)
returns boolean language sql stable security invoker set search_path = '' as $$
  select exists (
    select 1 from public.events e
    join public.vip_mosaic_submission_events se on se.published_event_id=e.id
      and se.organization_id=e.organization_id and se.camera_id=e.camera_id
    join public.vip_mosaic_submissions d on d.id=se.submission_id and d.organization_id=e.organization_id
    join public.agents a on a.id=d.agent_id and a.organization_id=e.organization_id and a.status<>'disabled' and a.agent_token_hash is null
    join public.agent_installation_keys k on k.agent_id=a.id
    join public.vip_mosaic_pilots p on p.organization_id=e.organization_id
    join public.cameras c on c.id=e.camera_id and c.organization_id=e.organization_id and c.site_id=e.site_id and c.status<>'disabled'
      and c.source_kind='live_camera'
    where e.id=p_event and e.deleted_at is null and e.expires_at>now()
    and private.vip_mosaic_capacity_ok(d.organization_id,a.id)
    and exists (select 1 from private.vip_mosaic_authorized_camera(d.organization_id,a.id,p.project_id,c.id))
  );
$$;

-- Retain the legacy RPC for sites not governed by a managed policy.
create or replace function public.start_vip_mosaic_trial(p_organization_id uuid, p_group_id uuid, p_capture_confirmed boolean)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  trial public.trial_runs%rowtype;
  pilot public.vip_mosaic_pilots%rowtype;
  installation_id uuid;
  group_cameras uuid[];
  participants uuid[];
  result jsonb;
begin
  if p_capture_confirmed is distinct from true or (select auth.uid()) is null
    or not private.monitoria_billing_manager(p_organization_id) then
    raise exception 'mosaic_confirmation_required';
  end if;
  select * into trial from public.trial_runs where organization_id = p_organization_id for update;
  if not found or trial.trial_mode <> 'sales_assisted' or trial.duration_minutes <> 60
    or trial.max_cameras <> 6 then raise exception 'mosaic_trial_unavailable'; end if;

  select * into pilot from public.vip_mosaic_pilots
  where organization_id = p_organization_id and project_id = trial.vip_project_id
    and enabled and starts_at <= now() and ends_at >= now() + interval '60 minutes' and budget_usd > 0
  for share;
  if not found or exists(select 1 from public.vip_mosaic_managed_policies h where h.organization_id=p_organization_id)
    then raise exception 'mosaic_trial_unavailable'; end if;

  select g.agent_id into installation_id
  from public.vip_mosaic_groups g
  join public.agents a on a.id = g.agent_id and a.organization_id = g.organization_id
  join public.agent_installation_keys k on k.agent_id = a.id
  join public.sites s on s.id = a.site_id and s.organization_id = g.organization_id
  where g.id = p_group_id and g.organization_id = p_organization_id and g.active
    and a.id::text = trial.metadata->>'mosaicOperationalAgentId'
    and a.site_id = pilot.setup_site_id and s.vip_mosaic_reserved_at is not null
    and a.status <> 'disabled' and a.agent_token_hash is null
  for share of g,a,k,s;
  if not found then raise exception 'mosaic_trial_unavailable'; end if;

  select array_agg(camera_id order by camera_id) into group_cameras
  from public.vip_mosaic_tiles where group_id = p_group_id and organization_id = p_organization_id;
  select array_agg(camera_id order by camera_id) into participants
  from public.trial_run_cameras where trial_run_id = trial.id and organization_id = p_organization_id
    and status <> 'removed';
  if coalesce(cardinality(group_cameras),0) not between 1 and 6
    or group_cameras is distinct from participants then raise exception 'mosaic_group_selection_changed'; end if;

  if exists(select 1 from public.vip_projects where id=pilot.project_id and status='installing') then
    perform public.transition_vip_project(pilot.project_id,'calibrating',(select auth.uid()),null,jsonb_build_object('source','mosaic_capture_confirmation'));
  end if;
  if exists(select 1 from public.vip_projects where id=pilot.project_id and status='calibrating') then
    perform public.transition_vip_project(pilot.project_id,'ready_for_trial',(select auth.uid()),null,jsonb_build_object('source','mosaic_capture_confirmation'));
  end if;

  perform set_config('monitoria.vip_mosaic_start_group',p_group_id::text,true);
  result := public.start_sales_monitoria_trial(p_organization_id);
  perform set_config('monitoria.vip_mosaic_start_group','',true);
  if not coalesce((result->>'duplicate')::boolean,false) then
    insert into public.audit_logs (organization_id, actor_user_id, action, entity_type, entity_id, metadata)
    values (p_organization_id, (select auth.uid()), 'trial.mosaic_capture_confirmed', 'vip_mosaic_group', p_group_id::text,
      jsonb_build_object('agentId',installation_id,'trialId',trial.id));
  end if;
  return result;
end;
$$;

create or replace view public.vip_mosaic_pilot_overview with (security_invoker = true) as
select p.organization_id, p.project_id, p.enabled, coalesce(h.camera_limit,p.camera_limit) as camera_limit, p.starts_at, p.ends_at, coalesce(h.budget_usd,p.budget_usd)::numeric(14,8) as budget_usd,
  groups.configured_groups, tiles.configured_cameras,
  ledger.calls_recorded, ledger.unknown_cost_calls, ledger.measured_usd, ledger.held_usd
from public.vip_mosaic_pilots p
left join public.vip_mosaic_managed_policies h on h.organization_id=p.organization_id and h.project_id=p.project_id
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
  from public.vip_mosaic_batches b where b.organization_id = p.organization_id and b.created_at >= coalesce(h.accounting_from,p.starts_at)
) ledger;

commit;
