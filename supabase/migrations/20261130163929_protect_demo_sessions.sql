create table public.protect_demo_sessions (
  organization_id uuid not null,
  site_id uuid not null,
  installation_id uuid not null,
  session_id uuid not null unique,
  attempts smallint not null check (attempts between 1 and 3),
  expires_at timestamptz not null,
  completed boolean not null default false,
  finished_at timestamptz,
  primary key (organization_id, site_id),
  foreign key (organization_id, site_id) references public.sites (organization_id, id) on delete cascade
);
alter table public.protect_demo_sessions enable row level security;
revoke all on public.protect_demo_sessions from public, anon, authenticated;
grant select, insert, update on public.protect_demo_sessions to service_role;

create function public.protect_manage_demo_session(
  p_token_hash text, p_action text, p_device uuid, p_session uuid, p_completed boolean
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  installation public.protect_installations%rowtype;
  current_demo public.protect_demo_sessions%rowtype;
  started timestamptz;
begin
  select * into installation from public.protect_installations
    where token_hash = p_token_hash and revoked_at is null for update;
  if not found then return jsonb_build_object('result','unauthorized'); end if;

  select * into current_demo from public.protect_demo_sessions
    where organization_id = installation.organization_id and site_id = installation.site_id for update;
  started := clock_timestamp();
  if p_action = 'finish' then
    if current_demo.session_id is distinct from p_session or current_demo.installation_id is distinct from installation.id then
      return jsonb_build_object('result','demo_unknown'); end if;
    if current_demo.finished_at is not null then return jsonb_build_object('result','ended'); end if;
    if current_demo.expires_at <= started then return jsonb_build_object('result','demo_expired'); end if;
    update public.protect_demo_sessions
      set completed = coalesce(p_completed, false), finished_at = started,
          expires_at = least(expires_at, started + interval '20 seconds')
      where session_id = p_session and installation_id = installation.id;
    return jsonb_build_object('result','ended');
  end if;
  if p_action is distinct from 'start' or p_session is null then return jsonb_build_object('result','unavailable'); end if;
  if exists (select 1 from public.protect_subscriptions s
    where s.organization_id = installation.organization_id and s.site_id = installation.site_id and s.paid_until > started)
    then return jsonb_build_object('result','subscription_active'); end if;
  if not exists (select 1 from public.protect_devices d where
    d.organization_id = installation.organization_id and d.site_id = installation.site_id and
    d.installation_id = installation.id and d.device_id = p_device and d.removed_at is null)
    then return jsonb_build_object('result','device_pending'); end if;
  if current_demo.session_id = p_session then
    if current_demo.installation_id = installation.id and current_demo.finished_at is null and current_demo.expires_at > started then
      return jsonb_build_object('result','started','session_id',current_demo.session_id,
        'duration_seconds',ceil(extract(epoch from (current_demo.expires_at-started)))::int,
        'attempts_remaining',3-current_demo.attempts);
    end if;
    return jsonb_build_object('result','demo_expired');
  end if;
  if current_demo.completed or current_demo.attempts >= 3 then return jsonb_build_object('result','demo_used'); end if;
  if current_demo.expires_at > started then return jsonb_build_object('result','demo_busy'); end if;

  -- Preserve the legacy ledger and block the old client from opening another demo.
  insert into public.protect_site_demonstrations(organization_id, site_id, started_at)
    values (installation.organization_id, installation.site_id, started) on conflict do nothing;
  insert into public.protect_demo_sessions as active(organization_id, site_id, installation_id, session_id, attempts, expires_at)
    values (installation.organization_id, installation.site_id, installation.id, p_session, 1, started + interval '5 minutes')
    on conflict (organization_id, site_id) do update set
      installation_id = excluded.installation_id, session_id = excluded.session_id,
      attempts = active.attempts + 1, expires_at = excluded.expires_at, finished_at = null
    where not active.completed and active.attempts < 3 and active.expires_at <= started
    returning * into current_demo;
  if not found then return jsonb_build_object('result','demo_busy'); end if;
  return jsonb_build_object('result','started','session_id',current_demo.session_id,
    'duration_seconds',300,'attempts_remaining',3-current_demo.attempts);
end;
$$;
revoke all on function public.protect_manage_demo_session(text,text,uuid,uuid,boolean) from public, anon, authenticated;
grant execute on function public.protect_manage_demo_session(text,text,uuid,uuid,boolean) to service_role;
