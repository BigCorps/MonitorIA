-- OFF: verification records start unapproved; no data or activation is inserted.
begin;
create table public.pdv_visual_calibrations (
 id uuid primary key default gen_random_uuid(),
 organization_id uuid not null references public.organizations(id) on delete cascade,
 camera_id uuid not null references public.cameras(id) on delete cascade,
 zone_id uuid not null references public.camera_zones(id) on delete cascade,
 profile_id uuid not null references public.camera_profiles(id) on delete cascade,
 zone_polygon jsonb not null check(jsonb_typeof(zone_polygon)='array' and jsonb_array_length(zone_polygon) between 3 and 24),
 branch_code text not null check(branch_code ~ '^[1-9][0-9]{0,9}$'),
 terminal_id text not null check(terminal_id ~ '^[A-F0-9]{12}$'),
 measured_at timestamptz not null,
 clock_offset_seconds numeric not null check(clock_offset_seconds between -86400 and 86400),
 uncertainty_ms numeric not null check(uncertainty_ms between 0 and 1000),
 direction text not null check(direction in ('left-to-right','right-to-left','top-to-bottom','bottom-to-top')),
 approved boolean not null default false,
 approval_reference text check(approval_reference ~ '^[A-Za-z0-9:_-]{1,120}$'),
 revoked_at timestamptz,
 created_at timestamptz not null default now(),
 check(not approved or approval_reference is not null)
);
create index pdv_visual_calibration_scope_idx on public.pdv_visual_calibrations(organization_id,camera_id,zone_id,branch_code,terminal_id,measured_at desc) where approved and revoked_at is null;
create table public.pdv_visual_evidence_timings (
 id uuid primary key default gen_random_uuid(),
 organization_id uuid not null references public.organizations(id) on delete cascade,
 calibration_id uuid not null references public.pdv_visual_calibrations(id) on delete cascade,
 asset_id uuid not null references public.storage_assets(id) on delete cascade,
 sha256 text not null check(sha256 ~ '^[a-f0-9]{64}$'),
 first_frame_at timestamptz not null,
 approved boolean not null default false,
 approval_reference text check(approval_reference ~ '^[A-Za-z0-9:_-]{1,120}$'),
 revoked_at timestamptz,
 created_at timestamptz not null default now(),
 check(not approved or approval_reference is not null)
);
create unique index pdv_visual_one_approved_timing_idx on public.pdv_visual_evidence_timings(organization_id,calibration_id,asset_id) where approved and revoked_at is null;
alter table public.pdv_visual_calibrations enable row level security;
alter table public.pdv_visual_evidence_timings enable row level security;
revoke all on public.pdv_visual_calibrations,public.pdv_visual_evidence_timings from public,anon,authenticated;
grant select,insert,update,delete on public.pdv_visual_calibrations,public.pdv_visual_evidence_timings to service_role;

-- Read approved measured facts only. A requested clip interval never creates a fact.
create function public.pdv_visual_load_calibration(p_org uuid,p_camera uuid,p_zone uuid,p_branch text,p_terminal text,p_assets uuid[])
returns jsonb language plpgsql security invoker set search_path='' as $fn$
declare c record; timings jsonb; amount integer;
begin
 if p_org is null or p_camera is null or p_zone is null or p_branch is null or p_terminal is null or p_assets is null
 or cardinality(p_assets) not between 1 and 12 or array_position(p_assets,null) is not null then return null; end if;
 if (select count(distinct v) from unnest(p_assets) v)<>cardinality(p_assets) then return null; end if;
 if not exists(select 1 from public.pdv_visual_pilot_gates g where g.organization_id=p_org and g.enabled) then return null; end if;
 if not exists(select 1 from public.cameras cam join public.camera_profiles p on p.camera_id=cam.id and p.organization_id=cam.organization_id and p.is_active
 join public.camera_zones z on z.camera_profile_id=p.id and z.organization_id=cam.organization_id
 join public.pdv_legal_camera_bindings b on b.organization_id=cam.organization_id and b.camera_id=cam.id and b.zone_id=z.id
 where cam.organization_id=p_org and cam.id=p_camera and z.id=p_zone and b.branch_code=p_branch and b.terminal_id=p_terminal and b.status='draft') then return null; end if;
 select * into c from public.pdv_visual_calibrations v where v.organization_id=p_org and v.camera_id=p_camera and v.zone_id=p_zone
 and v.branch_code=p_branch and v.terminal_id=p_terminal and v.approved and v.revoked_at is null
 and exists(select 1 from public.camera_zones current_zone where current_zone.id=p_zone and current_zone.organization_id=p_org and current_zone.polygon=v.zone_polygon and current_zone.camera_profile_id=v.profile_id)
 and v.measured_at<=clock_timestamp() and v.measured_at>clock_timestamp()-interval '24 hours'
 order by v.measured_at desc,v.created_at desc,v.id limit 1;
 if not found then return null; end if;
 select count(*),jsonb_agg(jsonb_build_object('assetId',a.id,'sha256',t.sha256,'clipStartedAt',t.first_frame_at,'source','observed_calibrated_pts') order by a.id)
 into amount,timings from public.pdv_visual_evidence_timings t join public.storage_assets a on a.id=t.asset_id and a.organization_id=t.organization_id
 where t.organization_id=p_org and t.calibration_id=c.id and t.asset_id=any(p_assets) and t.approved and t.revoked_at is null
 and a.camera_id=p_camera and a.kind='preserved_clip' and a.status='ready' and a.deleted_at is null
 and (a.expires_at is null or a.expires_at>clock_timestamp()) and a.content_sha256=t.sha256;
 if amount<>cardinality(p_assets) then return null; end if;
 return jsonb_build_object('calibration',jsonb_build_object('source','measured','measuredAt',c.measured_at,'clockOffsetSeconds',c.clock_offset_seconds,'uncertaintyMs',c.uncertainty_ms),'direction',c.direction,'clipTimings',timings);
end $fn$;
revoke all on function public.pdv_visual_load_calibration(uuid,uuid,uuid,text,text,uuid[]) from public,anon,authenticated;
grant execute on function public.pdv_visual_load_calibration(uuid,uuid,uuid,text,text,uuid[]) to service_role;
commit;
