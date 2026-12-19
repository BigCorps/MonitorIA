-- Explicit paid fiscal camera capacity. No automatic opt-in; legacy callers
-- continue to use the existing organization-wide limit and immutable replay.
create table if not exists public.pdv_temporal_camera_upload_grants (
 organization_id uuid not null references public.organizations(id) on delete cascade,
 camera_id uuid not null references public.cameras(id) on delete cascade,
 module_id uuid not null references public.agent_pdv_modules(id) on delete cascade,
 enabled boolean not null default false,
 created_at timestamptz not null default now(),
 primary key (organization_id,camera_id)
);
alter table public.pdv_temporal_camera_upload_grants enable row level security;
revoke all on public.pdv_temporal_camera_upload_grants from public,anon,authenticated;
grant select,insert,update,delete on public.pdv_temporal_camera_upload_grants to service_role;
-- Keep accounting identity even if the underlying clip is retired. No FK to
-- camera: deleting a camera must not refund the rolling reservation ledger.
alter table public.pdv_temporal_upload_reservations add column if not exists quota_camera_id uuid;

create or replace function public.pdv_temporal_reserve_upload(p_org uuid,p_session uuid,p_digest text,p_bytes bigint,p_frames jsonb)
returns boolean language plpgsql security invoker set search_path='' as $$
declare prior record;n timestamptz;scopes uuid[];requested uuid;scope_count integer;
 total_count bigint;total_bytes bigint;camera_count bigint;camera_bytes bigint;
begin
 if p_org is null or p_session is null or p_digest is null or p_digest !~ '^[a-f0-9]{64}$' or p_bytes is null or p_bytes not between 1 and 2560000 or jsonb_typeof(p_frames) is distinct from 'array' or octet_length(p_frames::text)>65536 then return false;end if;
 -- Existing organization lock serializes decisions across both lanes.
 perform 1 from public.pdv_temporal_gates where organization_id=p_org and enabled for update;if not found then return false;end if;n:=clock_timestamp();
 select * into prior from public.pdv_temporal_upload_reservations where organization_id=p_org and session_id=p_session;
 if found then return prior.created_at>n-interval '24 hours' and prior.digest=p_digest and prior.byte_size=p_bytes and prior.frames=p_frames;end if;

 -- Only explicit grants backed by a live module, camera link and entitlement
 -- contribute capacity. A grant alone cannot authorize media or a new camera.
 select coalesce(array_agg(x.camera_id),'{}'::uuid[]) into scopes from (
   select distinct g.camera_id from public.pdv_temporal_camera_upload_grants g
   join public.agent_pdv_modules m on m.id=g.module_id and m.organization_id=g.organization_id
   join public.cameras c on c.id=g.camera_id and c.organization_id=g.organization_id and c.site_id=m.site_id
   join public.agents a on a.id=m.agent_id and a.organization_id=g.organization_id and a.site_id=m.site_id and a.status<>'disabled'
   join public.agent_cameras ac on ac.agent_id=m.agent_id and ac.camera_id=g.camera_id and ac.enabled
   join public.camera_entitlements e on e.organization_id=g.organization_id and e.camera_id=g.camera_id
   where g.organization_id=p_org and g.enabled and m.enabled and not m.paused and m.activated_at is not null
     and m.provider in ('syndata','onii') and c.pairing_status='paired'
     and e.monitoring_allowed and e.clip_enabled and e.plan_code='intensive'
     and exists(select 1 from public.agent_pdv_terminals t where t.module_id=m.id and t.camera_id=g.camera_id)
   order by g.camera_id limit 11
 ) x;
 scope_count:=cardinality(scopes);
 if scope_count between 1 and 10 then
  select cl.camera_id into requested from public.pdv_sale_clips cl
  join public.pdv_temporal_camera_upload_grants g on g.organization_id=cl.organization_id and g.camera_id=cl.camera_id and g.module_id=cl.local_module_id and g.enabled
  join public.agent_pdv_modules m on m.id=cl.local_module_id and m.organization_id=cl.organization_id and m.agent_id=cl.agent_id and m.branch_code=cl.branch_code
  join public.agent_pdv_terminals t on t.module_id=m.id and t.camera_id=cl.camera_id and t.terminal_id=cl.terminal_id and t.zone_id=cl.zone_id
  join public.agent_pdv_receipts r on r.module_id=m.id and r.sale_id=cl.sale_id and r.terminal_id=cl.terminal_id
  where cl.organization_id=p_org and cl.id=p_session and cl.camera_id=any(scopes)
   and m.enabled and not m.paused and m.activated_at is not null and m.provider in ('syndata','onii')
   and cl.expires_at>n and (m.sales_visible_from is null or r.sale_received_at>=m.sales_visible_from)
   and ((cl.status='claimed' and cl.lease_expires_at>n) or
        (cl.status='ready' and not cl.visual_submitted and cl.ready_at<=n-interval '2 minutes' and cl.next_attempt_at>n and cl.content_sha256 ~ '^[a-f0-9]{64}$' and cl.byte_size>0));
 end if;
 -- Historical reservations precede quota_camera_id; use immutable local clip
 -- identity as fallback. Unattributed rows count conservatively toward the
 -- organization total and every requested camera for the remainder of 24h. New scoped reservations persist the identity.
 select count(*),coalesce(sum(r.byte_size),0),
        count(*) filter(where coalesce(r.quota_camera_id,c.camera_id) is null or coalesce(r.quota_camera_id,c.camera_id)=requested),
        coalesce(sum(r.byte_size) filter(where coalesce(r.quota_camera_id,c.camera_id) is null or coalesce(r.quota_camera_id,c.camera_id)=requested),0)
 into total_count,total_bytes,camera_count,camera_bytes
 from public.pdv_temporal_upload_reservations r
 left join public.pdv_sale_clips c on requested is not null and c.organization_id=r.organization_id and c.id=r.session_id and c.local_module_id is not null
 where r.organization_id=p_org and r.created_at>=n-interval '24 hours';

 if requested is null then
  -- Exactly the previous policy for non-opted-in callers, including Android
  -- and other organizations. No additional budget based on client metadata.
  if total_count>=500 or total_bytes+p_bytes>524288000 then return false;end if;
 else
  if total_count>=500*scope_count or total_bytes+p_bytes>524288000::bigint*scope_count
     or camera_count>=500 or camera_bytes+p_bytes>524288000 then return false;end if;
 end if;
 insert into public.pdv_temporal_upload_reservations(organization_id,session_id,digest,byte_size,frames,quota_camera_id)
 values(p_org,p_session,p_digest,p_bytes,p_frames,requested);
 return true;
end $$;
revoke all on function public.pdv_temporal_reserve_upload(uuid,uuid,text,bigint,jsonb) from public,anon,authenticated;
grant execute on function public.pdv_temporal_reserve_upload(uuid,uuid,text,bigint,jsonb) to service_role;
