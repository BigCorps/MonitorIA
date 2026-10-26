-- VIP Ling event-primary health only. No images, keys or model output.
create table private.monitoria_ling_circuit (
  organization_id uuid primary key references public.organizations(id) on delete cascade,
  generation bigint not null default 0,
  consecutive_failures integer not null default 0 check (consecutive_failures >= 0),
  first_failure_at timestamptz,
  last_failure_at timestamptz,
  open_until timestamptz,
  probe_id uuid,
  probe_expires_at timestamptz,
  updated_at timestamptz not null default now()
);
create table private.monitoria_ling_permits (
  id uuid primary key,
  organization_id uuid not null references private.monitoria_ling_circuit(organization_id) on delete cascade,
  generation bigint not null,
  is_probe boolean not null,
  expires_at timestamptz not null
);
create index monitoria_ling_permits_org_expiry_idx on private.monitoria_ling_permits(organization_id, expires_at);
alter table private.monitoria_ling_circuit enable row level security;
alter table private.monitoria_ling_permits enable row level security;
revoke all on private.monitoria_ling_circuit, private.monitoria_ling_permits from public, anon, authenticated;

create function public.acquire_monitoria_ling_permit(p_organization_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v private.monitoria_ling_circuit%rowtype;
  t timestamptz := clock_timestamp();
  token uuid := gen_random_uuid();
  probe boolean := false;
begin
  insert into private.monitoria_ling_circuit(organization_id) values (p_organization_id) on conflict do nothing;
  select * into strict v from private.monitoria_ling_circuit where organization_id = p_organization_id for update;
  t := clock_timestamp();
  delete from private.monitoria_ling_permits where organization_id = p_organization_id and expires_at <= t;
  if v.probe_id is not null then
    if v.probe_expires_at > t then
      return jsonb_build_object('allowed', false, 'decision', 'probe_inflight', 'permit_id', null);
    end if;
    -- A worker disappeared: do not immediately launch a herd of new probes.
    update private.monitoria_ling_circuit set probe_id = null, probe_expires_at = null,
      generation = generation + 1, open_until = t + interval '2 minutes', updated_at = t
      where organization_id = p_organization_id;
    return jsonb_build_object('allowed', false, 'decision', 'cooldown', 'permit_id', null);
  end if;
  if v.open_until > t then
    return jsonb_build_object('allowed', false, 'decision', 'cooldown', 'permit_id', null);
  end if;
  if v.open_until is not null then
    probe := true;
    update private.monitoria_ling_circuit set probe_id = token, probe_expires_at = t + interval '210 seconds', updated_at = t
      where organization_id = p_organization_id;
  end if;
  insert into private.monitoria_ling_permits values (token, p_organization_id, v.generation, probe, t + interval '210 seconds');
  return jsonb_build_object('allowed', true, 'decision', case when probe then 'probe' else 'closed' end, 'permit_id', token);
end;
$$;

create function public.settle_monitoria_ling_permit(p_organization_id uuid, p_permit_id uuid, p_success boolean)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  v private.monitoria_ling_circuit%rowtype;
  p private.monitoria_ling_permits%rowtype;
  t timestamptz := clock_timestamp();
  failures integer;
begin
  if p_success is null then raise exception 'success_required'; end if;
  -- Same locking order as acquire. Consuming the permit makes settlement idempotent.
  select * into v from private.monitoria_ling_circuit where organization_id = p_organization_id for update;
  if not found then return false; end if;
  t := clock_timestamp();
  delete from private.monitoria_ling_permits where id = p_permit_id and organization_id = p_organization_id returning * into p;
  if not found or p.generation <> v.generation or p.expires_at <= t then return false; end if;
  if p.is_probe then
    if v.probe_id is distinct from p.id then return false; end if;
    update private.monitoria_ling_circuit set generation = generation + 1,
      consecutive_failures = case when p_success then 0 else 3 end,
      first_failure_at = case when p_success then null else t end,
      last_failure_at = case when p_success then null else t end,
      open_until = case when p_success then null else t + interval '2 minutes' end,
      probe_id = null, probe_expires_at = null, updated_at = t where organization_id = p_organization_id;
  elsif v.open_until is null then
    failures := case when p_success then 0 when v.first_failure_at > t - interval '5 minutes' then v.consecutive_failures + 1 else 1 end;
    update private.monitoria_ling_circuit set consecutive_failures = failures,
      first_failure_at = case when p_success then null when failures = 1 then t else v.first_failure_at end,
      last_failure_at = case when p_success then null else t end,
      open_until = case when failures >= 3 then t + interval '2 minutes' else null end,
      generation = generation + case when failures >= 3 then 1 else 0 end,
      updated_at = t where organization_id = p_organization_id;
  end if;
  return true;
end;
$$;
revoke all on function public.acquire_monitoria_ling_permit(uuid) from public, anon, authenticated;
revoke all on function public.settle_monitoria_ling_permit(uuid, uuid, boolean) from public, anon, authenticated;
grant execute on function public.acquire_monitoria_ling_permit(uuid) to service_role;
grant execute on function public.settle_monitoria_ling_permit(uuid, uuid, boolean) to service_role;
