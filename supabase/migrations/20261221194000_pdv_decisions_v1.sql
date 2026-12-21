-- No seeded scope. Only an operator can provision or revoke a pilot.
create table private.pdv_decision_pilots (
 id uuid primary key default gen_random_uuid(),
 organization_id uuid not null, camera_id uuid not null, module_id uuid,
 branch_code text not null, terminal_id text not null,
 flows text[] not null, enabled boolean not null default false,
 account_verified boolean not null default false, privacy_verified boolean not null default false,
 mode text not null default 'compare' check(mode in ('compare','route')),
 starts_at timestamptz not null default now(), ends_at timestamptz not null,
 check(ends_at>starts_at and ends_at<=starts_at+interval '24 hours'),
 max_calls integer not null check(max_calls between 1 and 1000),
 used integer not null default 0 check(used between 0 and max_calls),
 -- USD per million tokens, provided only after validating account pricing.
 rates jsonb not null,
 unique nulls not distinct (organization_id,camera_id,module_id,branch_code,terminal_id)
);
alter table private.pdv_decision_pilots enable row level security;
revoke all on private.pdv_decision_pilots from public,anon,authenticated,service_role;
grant select,update(used) on private.pdv_decision_pilots to service_role;

create table public.pdv_decision_runs (
 id uuid primary key default gen_random_uuid(), pilot_id uuid not null,
 reserved_at timestamptz not null default clock_timestamp(), flow text not null,
 sale_digest text not null unique, clip_id uuid not null unique,
 metrics jsonb check(pg_column_size(metrics)<=4096),
 comparison jsonb check(pg_column_size(comparison)<=512)
);
alter table public.pdv_decision_runs enable row level security;
revoke all on public.pdv_decision_runs from public,anon,authenticated,service_role;
grant select,insert,update(metrics,comparison) on public.pdv_decision_runs to service_role;
create index pdv_decision_window on public.pdv_decision_runs(pilot_id,reserved_at);

create function public.reserve_pdv_decision_v1(p_org uuid,p_camera uuid,p_clip uuid,p_hash text,p_flow text,p_covered boolean,p_run uuid default null)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
 c public.pdv_sale_clips%rowtype;
 pilot private.pdv_decision_pilots%rowtype;
 sale text;
 ticket uuid;
 source text;
begin
 select * into c from public.pdv_sale_clips
 where id=p_clip and organization_id=p_org and camera_id=p_camera and content_sha256=p_hash
 and status='ready' and part_index=0 and expires_at>clock_timestamp();
 if not found then return '{"denied":true}'::jsonb; end if;
 if p_run is null and not exists(select 1 from private.pdv_decision_pilots p
  where p.organization_id=p_org and p.camera_id=p_camera and p.module_id is not distinct from c.local_module_id
  and p.terminal_id=c.terminal_id and p.branch_code=c.branch_code and p_flow=any(p.flows) and p.enabled)
 then return null; end if;
 select e.access_source into source from public.resolve_camera_entitlement(p_camera) e
  join public.cameras cam on cam.id=e.camera_id and cam.organization_id=e.organization_id
  join public.agents a on a.id=c.agent_id and a.organization_id=e.organization_id and a.site_id=cam.site_id
  join public.agent_cameras ac on ac.agent_id=a.id and ac.camera_id=cam.id and ac.enabled
  where e.organization_id=p_org and e.camera_id=p_camera and cam.pairing_status='paired' and a.status<>'disabled'
  and e.monitoring_allowed and e.clip_enabled and e.plan_code='intensive'
  and (e.capture_ends_at is null or e.capture_ends_at>clock_timestamp());
 if not found then return '{"denied":true}'::jsonb; end if;
 if source is null or source not in ('subscription','vip_contract','grace_period','trial') then return null; end if;
 if c.local_module_id is null then
  if p_flow not in ('v4','overdue','multipart','multipart_overdue') or
   not exists(select 1 from public.pdv_local_inference_workers w where w.agent_id=c.agent_id and w.camera_id=p_camera
    and w.organization_id=p_org and w.enabled and w.v4_enabled and w.luna_enabled and w.luna_review_percent=100 and c.ready_at>=w.v4_started_at)
  then return '{"denied":true}'::jsonb; end if;
  if p_flow in ('v4','overdue') then
   if c.part_count<>1 or not exists(select 1 from public.pdv_local_luna_reviews r where r.clip_id=p_clip and r.organization_id=p_org
    and r.agent_id=c.agent_id and r.video_sha256=p_hash and r.engine_revision='hybrid-v4' and r.status='running' and r.expires_at>clock_timestamp()) then return '{"denied":true}'::jsonb; end if;
  elsif c.part_count<2 or not exists(select 1 from public.pdv_v4_multipart_results r where r.anchor_id=p_clip and r.organization_id=p_org
    and r.camera_id=p_camera and r.agent_id=c.agent_id and r.status='reviewing' and r.lease_until>clock_timestamp()) then return '{"denied":true}'::jsonb; end if;
 else
  if p_flow not in ('counter','context','joint') or not exists(select 1 from public.agent_pdv_modules m
    where m.id=c.local_module_id and m.agent_id=c.agent_id and m.organization_id=p_org and m.enabled and not m.paused and m.activated_at<=c.requested_start_at)
  then return '{"denied":true}'::jsonb; end if;
  if p_flow='counter' and (c.part_count<>1 or not exists(select 1 from public.pdv_counter_review_runs r where r.clip_id=p_clip
   and r.organization_id=p_org and r.state='running' and not r.is_test and r.source_video_sha256=p_hash)) then return '{"denied":true}'::jsonb; end if;
 end if;
 select * into pilot from private.pdv_decision_pilots
 where organization_id=p_org and camera_id=p_camera and module_id is not distinct from c.local_module_id
 and terminal_id=c.terminal_id and branch_code=c.branch_code and p_flow=any(flows)
 and enabled and account_verified and privacy_verified and starts_at<=c.requested_start_at
 and c.requested_end_at<=clock_timestamp() and c.estimated_start is false for update;
 if not found or (pilot.mode='route' and (p_covered is not true or p_flow='context')) or pilot.ends_at<=clock_timestamp()+interval '5 seconds' then return null; end if;
 sale:=encode(sha256(convert_to(jsonb_build_array(p_org,c.local_module_id,c.branch_code,c.terminal_id,c.sale_id)::text,'UTF8')),'hex');
 if p_run is null then
  if pilot.used>=pilot.max_calls then return null; end if;
  insert into public.pdv_decision_runs(pilot_id,flow,sale_digest,clip_id) values(pilot.id,p_flow,sale,p_clip)
   on conflict do nothing returning id into ticket;
  if ticket is null then return null; end if;
  update private.pdv_decision_pilots set used=used+1 where id=pilot.id;
 else
  select id into ticket from public.pdv_decision_runs where id=p_run and pilot_id=pilot.id and flow=p_flow and clip_id=p_clip and sale_digest=sale;
  if not found then return null; end if;
 end if;
 return jsonb_build_object('id',ticket,'mode',pilot.mode,'rates',pilot.rates);
end $$;
revoke all on function public.reserve_pdv_decision_v1(uuid,uuid,uuid,text,text,boolean,uuid) from public,anon,authenticated;
grant execute on function public.reserve_pdv_decision_v1(uuid,uuid,uuid,text,text,boolean,uuid) to service_role;
