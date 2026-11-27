create table public.agent_rtmp_setups (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null references public.agents(id) on delete cascade,
  camera_id uuid references public.cameras(id) on delete cascade,
  created_by uuid not null references auth.users(id) on delete cascade,
  expires_at timestamptz not null default (now() + interval '10 minutes'),
  state text not null default 'pending' check (state in (
    'pending','waiting','ready','confirm','connected','revoke','revoked','superseded','failed'
  )),
  browser_key text check (char_length(browser_key) = 87),
  agent_key text check (char_length(agent_key) = 87),
  envelope text check (char_length(envelope) <= 220000),
  failure text check (failure in ('private_network','firewall','receiver','restart','binding')),
  network_changed boolean not null default false
);
alter table public.agent_rtmp_setups enable row level security;
revoke all on public.agent_rtmp_setups from public, anon, authenticated;
grant select, insert, update, delete on public.agent_rtmp_setups to service_role;
create unique index agent_rtmp_setups_pending on public.agent_rtmp_setups(agent_id)
  where state in ('pending','waiting','ready','confirm');
create index agent_rtmp_setups_agent on public.agent_rtmp_setups(agent_id, state);
create index agent_rtmp_setups_camera on public.agent_rtmp_setups(camera_id);

create function public.reserve_rtmp_camera(p_session uuid, p_agent uuid, p_plan jsonb)
returns uuid language plpgsql security invoker set search_path = '' as $$
declare
  setup public.agent_rtmp_setups%rowtype;
  installation public.agents%rowtype;
begin
  select * into installation from public.agents where id = p_agent and status <> 'disabled' for update;
  if not found then return null; end if;
  select * into setup from public.agent_rtmp_setups
    where id = p_session and agent_id = p_agent and state = 'confirm' and expires_at > now() for update;
  if not found then return null; end if;
  if setup.camera_id is not null then
    if exists (
      select 1 from public.agent_cameras ac join public.cameras c on c.id = ac.camera_id
      where ac.agent_id = p_agent and ac.enabled and c.id = setup.camera_id
        and c.organization_id = installation.organization_id and c.site_id = installation.site_id
        and c.status <> 'disabled'
    ) then return setup.camera_id; end if;
    return null;
  end if;
  if (select count(*) from public.agent_cameras where agent_id = p_agent and enabled) >= 32 then return null; end if;

  insert into public.cameras (
    id, organization_id, site_id, name, description, status, pairing_status, paired_at,
    analysis_plan_code, monitoring_goals, monitoring_schedule, capture_interval_seconds,
    consolidation_interval_seconds, motion_start_threshold, motion_continue_threshold,
    event_close_after_seconds, motion_start_consecutive_frames, motion_end_consecutive_frames,
    motion_cooldown_seconds, motion_adaptive_enabled, motion_overlay_mask
  ) values (
    setup.id, installation.organization_id, installation.site_id, 'Câmera sem senha',
    'Conectada por transmissão local', 'pending', 'paired', now(),
    'basic', '[]', '{"mode":"always"}', (p_plan->>'captureIntervalSeconds')::integer,
    (p_plan->>'consolidationIntervalSeconds')::integer, (p_plan->>'motionStartThreshold')::numeric,
    (p_plan->>'motionContinueThreshold')::numeric, (p_plan->>'eventCloseAfterSeconds')::integer,
    (p_plan->>'motionStartConsecutiveFrames')::integer, (p_plan->>'motionEndConsecutiveFrames')::integer,
    (p_plan->>'motionCooldownSeconds')::integer, true, 'auto'
  );
  insert into public.agent_cameras(agent_id,camera_id,enabled) values (p_agent, setup.id, true);
  update public.agent_rtmp_setups set camera_id = setup.id where id = setup.id;
  return setup.id;
end;
$$;
revoke all on function public.reserve_rtmp_camera(uuid,uuid,jsonb) from public, anon, authenticated;
grant execute on function public.reserve_rtmp_camera(uuid,uuid,jsonb) to service_role;
