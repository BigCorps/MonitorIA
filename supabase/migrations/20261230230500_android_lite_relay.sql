-- Pilot only. A relay is not an Agent and can never call the Agent API as one.
-- One revocable credential per isolated Linux worker. No video, URL, DVR address or password.
create table public.android_lite_relays (
 id uuid primary key,
 organization_id uuid not null references public.organizations(id) on delete cascade,
 site_id uuid not null references public.sites(id) on delete cascade,
 agent_id uuid not null references public.agents(id) on delete cascade,
 token_sha256 text not null unique check (token_sha256 ~ '^[0-9a-f]{64}$'),
 gateway_port int not null check (gateway_port between 21000 and 21999),
 channels jsonb not null check (jsonb_typeof(channels)='array' and jsonb_array_length(channels) between 1 and 4),
 enabled boolean not null default false,
 revision integer not null default 1,
 created_at timestamptz not null default now(),
 expires_at timestamptz not null,
 updated_by uuid not null,
 last_seen_at timestamptz,
 last_status jsonb check (octet_length(last_status::text) < 2048)
);
create unique index android_lite_agent on public.android_lite_relays(agent_id) where enabled;
create unique index android_lite_port on public.android_lite_relays(gateway_port) where enabled;
alter table public.android_lite_relays enable row level security;
revoke all on public.android_lite_relays from public, anon, authenticated;
grant select,insert,update on public.android_lite_relays to service_role;

-- Both provisioning and renewal require the real VM identity, active camera binding,
-- correct tenant/site and the existing commercial gate. Never mint an entitlement here.
create function public.android_lite_channels(r public.android_lite_relays)
returns jsonb language sql stable security invoker set search_path='' as $$
 select coalesce(jsonb_agg(e.item order by e.item->>'channel'), '[]'::jsonb)
 from jsonb_array_elements(r.channels) e(item)
 join public.agents a on a.id=r.agent_id and a.organization_id=r.organization_id
   and a.site_id=r.site_id and a.platform='linux' and a.status <> 'disabled'
   and a.android_private is false and a.android_conventional is false
 join public.agent_cameras ac on ac.agent_id=a.id and ac.enabled and ac.camera_id=(e.item->>'cameraId')::uuid
 join public.cameras c on c.id=ac.camera_id and c.organization_id=r.organization_id
   and c.site_id=r.site_id and c.status <> 'disabled'
 join public.sites s on s.id=r.site_id and s.organization_id=r.organization_id
 join public.camera_entitlements ce on ce.camera_id=c.id and ce.organization_id=c.organization_id
   and ce.monitoring_allowed and ce.enforcement_enabled
   and (ce.capture_ends_at is null or ce.capture_ends_at>now())
 where (e.item->>'stream')::int in (1,2);
$$;

create function public.android_lite_guard() returns trigger
language plpgsql security invoker set search_path='' as $$
declare n int; m int; fields_ok boolean;
begin
 if tg_op='INSERT' and (not new.enabled or new.revision<>1) then raise exception 'lite_not_authorized'; end if;
 if tg_op='UPDATE' then
   if (new.id,new.organization_id,new.site_id,new.agent_id,new.token_sha256,new.gateway_port,new.created_at)
      is distinct from
      (old.id,old.organization_id,old.site_id,old.agent_id,old.token_sha256,old.gateway_port,old.created_at)
      or not old.enabled or new.revision <> old.revision+1
      or (select jsonb_agg(x - 'stream' order by x->>'channel') from jsonb_array_elements(new.channels) x)
         is distinct from
         (select jsonb_agg(x - 'stream' order by x->>'channel') from jsonb_array_elements(old.channels) x)
   then raise exception 'lite_immutable'; end if;
 end if;
 select count(distinct x->>'cameraId'),count(distinct x->>'channel'),
   bool_and(jsonb_typeof(x)='object' and x ?& array['cameraId','stream','channel'] and
     x - array['cameraId','stream','channel'] = '{}'::jsonb and
     jsonb_typeof(x->'channel')='number' and x->>'channel' ~ '^[1-8]$' and
     jsonb_typeof(x->'stream')='number' and x->>'stream' ~ '^[012]$' and
     (x->>'cameraId')::uuid::text=x->>'cameraId')
 into n,m,fields_ok from jsonb_array_elements(new.channels) x;
 if n<>jsonb_array_length(new.channels) or m<>n or fields_ok is not true then
   raise exception 'lite_channels'; end if;
 if new.enabled then
   if new.expires_at<=now() or new.expires_at>now()+interval '31 days' or
      jsonb_array_length(public.android_lite_channels(new)) <>
       (select count(*) from jsonb_array_elements(new.channels) x where x->>'stream'<>'0')
      or (tg_op='INSERT' and jsonb_array_length(public.android_lite_channels(new))<>n)
   then raise exception 'lite_not_authorized'; end if;
 end if;
 insert into public.audit_logs (organization_id,actor_user_id,action,entity_type,entity_id,metadata)
 values (new.organization_id,new.updated_by,case when not new.enabled then 'lite.revoke'
   when tg_op='INSERT' then 'lite.provision' else 'lite.configure' end,'android_lite_relay',new.id::text,
   jsonb_build_object('siteId',new.site_id,'agentId',new.agent_id,'channels',new.channels,
    'revision',new.revision,'expiresAt',new.expires_at));
 return new;
end $$;

create trigger android_lite_config_check before insert or update of
 id,organization_id,site_id,agent_id,token_sha256,gateway_port,channels,enabled,revision,created_at,expires_at,updated_by
 on public.android_lite_relays for each row execute function public.android_lite_guard();

-- One database call per control request. The gateway only proves the specific camera it serves.
create function public.android_lite_lease(p_id uuid,p_hash text,p_channel int,p_camera uuid,p_status jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare r public.android_lite_relays; allowed jsonb; answer jsonb;
begin
 select * into r from public.android_lite_relays
   where id=p_id and token_sha256=p_hash and enabled and expires_at>now();
 if not found then return null; end if;
 allowed:=public.android_lite_channels(r);
 if p_status is not null and p_camera is null and p_channel is null then
   update public.android_lite_relays set last_seen_at=now(),last_status=p_status
   where id=r.id and revision=r.revision and enabled and (last_seen_at is null or last_seen_at<now()-interval '40 seconds');
 elsif p_status is not null or p_camera is null or p_channel is null then return null;
 end if;
 select jsonb_agg(x - 'cameraId') into answer from jsonb_array_elements(allowed) x
 where p_camera is null or ((x->>'channel')::int=p_channel and x->>'cameraId'=p_camera::text);
 if answer is null then return null; end if;
 return jsonb_build_object('enabled',true,'channels',answer,'port',r.gateway_port);
end $$;
revoke all on function public.android_lite_channels(public.android_lite_relays),
 public.android_lite_guard(),public.android_lite_lease(uuid,text,int,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.android_lite_channels(public.android_lite_relays),
 public.android_lite_guard(),public.android_lite_lease(uuid,text,int,uuid,jsonb) to service_role;
