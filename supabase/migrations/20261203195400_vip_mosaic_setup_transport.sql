create table public.vip_mosaic_setup_transport (
  agent_id uuid primary key references public.agents(id) on delete cascade,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  last_contact_at timestamptz,
  last_recovery_at timestamptz,
  capture_source uuid,
  diagnostic jsonb,
  request_id uuid,
  requested_at timestamptz,
  preview_id uuid,
  preview_source uuid,
  preview_sha256 text,
  preview_jpeg text check (length(preview_jpeg) <= 349528),
  preview_received_at timestamptz,
  preview_expires_at timestamptz
);
alter table public.vip_mosaic_setup_transport enable row level security;
revoke all on public.vip_mosaic_setup_transport from public, anon, authenticated;
grant select, insert, update on public.vip_mosaic_setup_transport to service_role;
create index vip_mosaic_setup_transport_expiry on public.vip_mosaic_setup_transport(preview_expires_at) where preview_jpeg is not null;
-- Presence uses its own short-lived replay window. Polling a VIP installation
-- must not compete with Standard proofs for the shared retention quota.
create table public.vip_mosaic_setup_nonces (
  agent_id uuid not null references public.agents(id) on delete cascade,
  nonce text not null,
  accepted_at timestamptz not null default clock_timestamp(),
  primary key(agent_id, nonce)
);
alter table public.vip_mosaic_setup_nonces enable row level security;
revoke all on public.vip_mosaic_setup_nonces from public, anon, authenticated;
grant select, insert, delete on public.vip_mosaic_setup_nonces to service_role;
create index vip_mosaic_setup_nonces_agent_expiry on public.vip_mosaic_setup_nonces(agent_id, accepted_at);
create index vip_mosaic_setup_nonces_expiry on public.vip_mosaic_setup_nonces(accepted_at);
create index vip_mosaic_pairing_codes_redeemed_agent_idx on public.vip_mosaic_pairing_codes(redeemed_agent_id)
  where redeemed_agent_id is not null;

create function private.vip_mosaic_setup_preview_allowed(p_agent_id uuid, p_organization_id uuid)
returns boolean language sql stable security invoker set search_path = '' as $$
  select exists (
    select from public.agents a
    join public.vip_mosaic_pilots p on p.organization_id=a.organization_id
    join public.vip_projects v on v.id=p.project_id and v.organization_id=p.organization_id
    join public.sites s on s.id=a.site_id and s.organization_id=a.organization_id
    where a.id=p_agent_id and a.organization_id=p_organization_id and a.status <> 'disabled' and a.agent_token_hash is null
      and s.vip_mosaic_reserved_at is not null and p.enabled and p.starts_at<=now() and p.ends_at>now()
      and (v.status in ('trial_running','active') or (v.status='installing' and p.setup_site_id=a.site_id))
      and exists (select 1 from public.vip_mosaic_pairing_codes c where c.redeemed_agent_id=a.id
        and c.organization_id=a.organization_id and c.site_id=a.site_id)
  );
$$;
revoke all on function private.vip_mosaic_setup_preview_allowed(uuid,uuid) from public, anon, authenticated;
grant execute on function private.vip_mosaic_setup_preview_allowed(uuid,uuid) to service_role;

create function public.exchange_vip_mosaic_setup(
  p_agent uuid, p_key text, p_nonce text, p_timestamp bigint, p_report jsonb, p_preview jsonb
) returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  org uuid;
  allowed boolean;
  current_row public.vip_mosaic_setup_transport%rowtype;
  img_id uuid;
  source_id uuid;
  incoming_request uuid;
  stamp timestamptz;
begin
  if p_timestamp is null or abs(extract(epoch from clock_timestamp())*1000-p_timestamp)>90000 then return null; end if;
  select a.organization_id into org from public.agents a
  join public.agent_installation_keys k on k.agent_id=a.id and k.key_id=p_key
  join public.sites s on s.id=a.site_id and s.organization_id=a.organization_id
  where a.id=p_agent and a.status <> 'disabled' and a.agent_token_hash is null
    and s.vip_mosaic_reserved_at is not null and exists (
      select from public.vip_mosaic_pairing_codes c where c.redeemed_agent_id=a.id
        and c.organization_id=a.organization_id and c.site_id=a.site_id
    ) for share of a,k,s;
  if not found then return null; end if;
  insert into public.vip_mosaic_setup_nonces(agent_id,nonce) values(p_agent,p_nonce)
    on conflict do nothing;
  if not found then return null; end if;
  delete from public.vip_mosaic_setup_nonces where agent_id=p_agent and accepted_at<now()-interval '4 minutes';
  if (p_report is null) = (p_preview is null) then return null; end if;
  insert into public.vip_mosaic_setup_transport(agent_id,organization_id) values(p_agent,org) on conflict do nothing;
  select * into current_row from public.vip_mosaic_setup_transport where agent_id=p_agent and organization_id=org for update;
  if not found then return null; end if;
  allowed := private.vip_mosaic_setup_preview_allowed(p_agent,org);
  if p_report is not null then
    if jsonb_typeof(p_report)<>'object' or octet_length(p_report::text)>4096 then return null; end if;
    update public.vip_mosaic_setup_transport
    set last_contact_at=clock_timestamp(), diagnostic=p_report, capture_source=(p_report->>'source')::uuid,
      last_recovery_at=case when p_report->'recovery'='true'::jsonb then clock_timestamp() else last_recovery_at end,
      preview_jpeg=case when allowed and preview_expires_at>now() and preview_source=(p_report->>'source')::uuid
        then preview_jpeg else null end
    where agent_id=p_agent returning * into current_row;
    return jsonb_build_object('paired',true,'previewAllowed',allowed,
      'requestId',case when allowed and current_row.requested_at>now()-interval '2 minutes' then current_row.request_id else null end,
      'previewId',case when allowed and current_row.preview_jpeg is not null and current_row.preview_expires_at>now()
        then current_row.preview_id else null end);
  end if;

  if not allowed then return jsonb_build_object('denied',true); end if;
  img_id := (p_preview->>'id')::uuid;
  source_id := (p_preview->>'source')::uuid;
  incoming_request := (p_preview->>'requestId')::uuid;
  stamp := to_timestamp((p_preview->>'capturedAtMs')::double precision/1000);
  if source_id is distinct from current_row.capture_source then return jsonb_build_object('denied',true); end if;
  if current_row.preview_id=img_id and current_row.preview_sha256=p_preview->>'sha256'
    and current_row.preview_source=source_id and current_row.preview_jpeg is not null and current_row.preview_expires_at>now() then
    return jsonb_build_object('previewId',img_id,'receivedAt',current_row.preview_received_at);
  end if;
  if stamp is null or stamp<clock_timestamp()-interval '30 seconds' or stamp>clock_timestamp()+interval '5 seconds'
    or source_id is null or img_id is null or p_preview->>'sha256' !~ '^[a-f0-9]{64}$'
    or p_preview->>'jpeg' is null or length(p_preview->>'jpeg')>349528 then return jsonb_build_object('denied',true); end if;
  if incoming_request is not null then
    if current_row.request_id is distinct from incoming_request or current_row.requested_at<=now()-interval '2 minutes'
      or stamp<current_row.requested_at-interval '1 second' then return jsonb_build_object('denied',true); end if;
  elsif current_row.preview_source=source_id or
        (current_row.preview_jpeg is not null and current_row.preview_received_at>now()-interval '10 seconds') then
    return jsonb_build_object('denied',true);
  end if;
  update public.vip_mosaic_setup_transport
    set preview_id=img_id,preview_source=source_id,preview_sha256=p_preview->>'sha256',
      preview_jpeg=p_preview->>'jpeg',preview_received_at=clock_timestamp(),preview_expires_at=clock_timestamp()+interval '5 minutes',
      request_id=case when incoming_request is not null then null else current_row.request_id end
    where agent_id=p_agent returning * into current_row;
  return jsonb_build_object('previewId',img_id,'receivedAt',current_row.preview_received_at);
end;
$$;
revoke all on function public.exchange_vip_mosaic_setup(uuid,text,text,bigint,jsonb,jsonb) from public, anon, authenticated;
grant execute on function public.exchange_vip_mosaic_setup(uuid,text,text,bigint,jsonb,jsonb) to service_role;

create function public.read_vip_mosaic_setup(p_agent uuid,p_org uuid,p_request boolean,p_image boolean)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  row_state public.vip_mosaic_setup_transport%rowtype;
  allowed boolean;
begin
  if not exists (
    select 1 from public.agents a
    join public.vip_mosaic_pairing_codes c on c.redeemed_agent_id=a.id and c.organization_id=a.organization_id and c.site_id=a.site_id
    join public.sites s on s.id=a.site_id and s.organization_id=a.organization_id
    where a.id=p_agent and a.organization_id=p_org and a.status <> 'disabled'
      and a.agent_token_hash is null and s.vip_mosaic_reserved_at is not null
  ) then return null; end if;
  allowed := private.vip_mosaic_setup_preview_allowed(p_agent,p_org);
  if (p_request or p_image) and not allowed then return null; end if;
  select * into row_state from public.vip_mosaic_setup_transport where agent_id=p_agent and organization_id=p_org;
  if p_request then
    update public.vip_mosaic_setup_transport set request_id=gen_random_uuid(), requested_at=clock_timestamp()
    where agent_id=p_agent and organization_id=p_org and
      (requested_at is null or requested_at<clock_timestamp()-interval '15 seconds') returning * into row_state;
    if not found then return jsonb_build_object('requested',false); end if;
    return jsonb_build_object('requested',true,'requestId',row_state.request_id);
  end if;
  if p_image then
    if row_state.preview_expires_at>now() and row_state.preview_jpeg is not null then
      return jsonb_build_object('jpeg',row_state.preview_jpeg,'previewId',row_state.preview_id);
    end if;
    return null;
  end if;
  return jsonb_build_object('connected',coalesce(row_state.last_contact_at>now()-interval '45 seconds',false),
    'previewAllowed',allowed,'lastContactAt',row_state.last_contact_at,'lastRecoveryAt',row_state.last_recovery_at,'diagnostic',row_state.diagnostic,
    'previewId',case when allowed and row_state.preview_expires_at>now() and row_state.preview_jpeg is not null then row_state.preview_id else null end,
    'previewReceivedAt',row_state.preview_received_at,'requestPending',
    coalesce(allowed and row_state.request_id is not null and row_state.requested_at>now()-interval '2 minutes',false));
end;
$$;
revoke all on function public.read_vip_mosaic_setup(uuid,uuid,boolean,boolean) from public, anon, authenticated;
grant execute on function public.read_vip_mosaic_setup(uuid,uuid,boolean,boolean) to service_role;

create function public.purge_vip_mosaic_setup_transport()
returns void language sql security invoker set search_path='' as $$
  delete from public.vip_mosaic_setup_nonces where accepted_at<now()-interval '4 minutes';
  update public.vip_mosaic_setup_transport set preview_jpeg=null
    where preview_jpeg is not null and preview_expires_at<=now();
$$;
revoke all on function public.purge_vip_mosaic_setup_transport() from public, anon, authenticated;
grant execute on function public.purge_vip_mosaic_setup_transport() to service_role;
