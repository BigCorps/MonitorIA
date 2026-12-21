set local lock_timeout='3s';
-- Read-only historical evidence, independent of capture/AI entitlement.
-- Preserve the existing 30-day unpaid-media policy and original longer TTLs.
create or replace function private.monitoria_historical_evidence_window_v1(p_org uuid,p_camera uuid)
returns table(period_start timestamptz,capture_end timestamptz,view_until timestamptz,plan_code text,trial_id uuid)
language sql stable security definer set search_path='' as $$
 with subscription_windows as (
  select greatest(s.current_period_start,s.activated_at) as period_start,
    case when s.status='active' then s.current_period_end else greatest(s.current_period_end,coalesce(s.grace_ends_at,s.current_period_end)) end as capture_end,
    s.plan_code,null::uuid as trial_id
  from public.camera_subscriptions s
  join public.cameras c on c.id=s.camera_id and c.organization_id=s.organization_id
  join public.billing_accounts b on b.organization_id=s.organization_id
  where s.organization_id=p_org and s.camera_id=p_camera
    and b.status='active' and s.activated_at is not null and s.cancelled_at is null
    and s.status in ('active','grace_period','suspended')
    and s.current_period_end is not null and s.current_period_start is not null
    and s.current_period_end<=now() and s.current_period_end>now()-interval '37 days'
    and (s.status<>'suspended' or s.suspended_at>=greatest(s.current_period_end,coalesce(s.grace_ends_at,s.current_period_end)))
 ), trial_windows as (
  select coalesce(part.capture_started_at,t.capture_started_at) as period_start,
    least(coalesce(part.capture_ends_at,t.capture_ends_at),t.capture_ends_at) as capture_end,
    coalesce(part.selected_plan_code,t.selected_plan_code) as plan_code,t.id as trial_id
  from public.trial_runs t
  join public.cameras c on c.id=p_camera and c.organization_id=t.organization_id
  left join public.trial_run_cameras part on part.trial_run_id=t.id and part.camera_id=c.id and part.organization_id=t.organization_id
  where t.organization_id=p_org and t.status in ('running','capture_completed','exploration')
    and t.capture_started_at is not null and t.capture_ends_at is not null
    and t.capture_ends_at<=now() and t.capture_ends_at>now()-interval '168 hours'
    and (part.status in ('running','capture_completed') or (part.id is null and t.camera_id=c.id))
    and t.exploration_ends_at>=t.capture_ends_at+interval '168 hours' and t.purge_after>=t.exploration_ends_at
 ), vip_windows as (
  select greatest(v.base_period_start,v.activated_at) as period_start,
    case when v.status='grace_period' and (v.metadata->>'graceEndsAt') is not null then
      case when pg_input_is_valid(v.metadata->>'graceEndsAt','timestamptz') then greatest(v.base_period_end,(v.metadata->>'graceEndsAt')::timestamptz) end
    else v.base_period_end end as capture_end,
    'intensive'::text as plan_code,null::uuid as trial_id
  from public.vip_project_cameras l
  join public.vip_projects j on j.id=l.project_id and j.organization_id=l.organization_id
  join public.vip_contracts v on v.project_id=j.id and v.organization_id=j.organization_id
  join public.cameras c on c.id=l.camera_id and c.organization_id=l.organization_id
  where l.organization_id=p_org and l.camera_id=p_camera and l.status='active' and j.status='active'
    and v.status in ('active','grace_period') and v.activated_at is not null and v.paid_at is not null
    and v.cancelled_at is null and v.base_period_start is not null and v.base_period_end is not null
    and v.base_period_end<=now()
 ), windows as (
  select * from subscription_windows union all select * from trial_windows union all select * from vip_windows
 )
 select w.period_start,w.capture_end,w.capture_end+interval '168 hours',w.plan_code,w.trial_id
 from windows w
 where not exists(select 1 from public.billing_accounts b where b.organization_id=p_org and b.status<>'active')
   and not exists(select 1 from public.camera_subscriptions s where s.camera_id=p_camera and s.organization_id=p_org
     and ((s.status='active' and s.current_period_end>now()) or (s.status='grace_period' and s.grace_ends_at>now())))
   and w.period_start<w.capture_end and w.capture_end<=now()
   and w.capture_end+interval '168 hours'>now()
 order by w.capture_end desc limit 1
$$;
revoke all on function private.monitoria_historical_evidence_window_v1(uuid,uuid) from public,anon,authenticated;
grant execute on function private.monitoria_historical_evidence_window_v1(uuid,uuid) to service_role;

create or replace function public.monitoria_historical_evidence_window_v1(p_org uuid,p_camera uuid)
returns table(period_start timestamptz,capture_end timestamptz,view_until timestamptz,plan_code text,trial_id uuid)
language sql stable security definer set search_path='' as $$
 select w.* from private.monitoria_historical_evidence_window_v1(p_org,p_camera) w
 where (select auth.role())='service_role'
$$;
revoke all on function public.monitoria_historical_evidence_window_v1(uuid,uuid) from public,anon,authenticated;
grant execute on function public.monitoria_historical_evidence_window_v1(uuid,uuid) to service_role;

create or replace function private.monitoria_trial_evidence_floor_v1(p_org uuid,p_camera uuid,p_trial uuid,p_captured timestamptz)
returns timestamptz language sql stable security definer set search_path='' as $$
 select least(t.capture_ends_at+interval '168 hours',t.purge_after)
 from public.trial_runs t
 join public.cameras c on c.id=p_camera and c.organization_id=t.organization_id
 left join public.trial_run_cameras part on part.trial_run_id=t.id and part.camera_id=c.id and part.organization_id=t.organization_id
 where t.id=p_trial and t.organization_id=p_org
 and t.status in ('running','capture_completed','exploration')
 and (part.status in ('running','capture_completed') or (part.id is null and t.camera_id=c.id))
 and p_captured between coalesce(part.capture_started_at,t.capture_started_at) and least(coalesce(part.capture_ends_at,t.capture_ends_at),t.capture_ends_at)
 and t.capture_ends_at+interval '168 hours'>now()
 and not exists(select 1 from public.billing_accounts b where b.organization_id=p_org and b.status<>'active')
$$;
revoke all on function private.monitoria_trial_evidence_floor_v1(uuid,uuid,uuid,timestamptz) from public,anon,authenticated;
grant execute on function private.monitoria_trial_evidence_floor_v1(uuid,uuid,uuid,timestamptz) to service_role;

-- Separate recorded floor survives renewal and later ordinary reclassification.
-- No existing rows are rewritten by adding this nullable column.
alter table public.storage_assets add column if not exists historical_evidence_floor_until timestamptz;
-- Reclassification can otherwise undo a floor. It remains scoped to already
-- ready assets captured before the real entitlement deadline. No write to
-- entitlement, jobs, plans, invoices or storage objects.
create or replace function private.monitoria_evidence_asset_floor_v1()
returns trigger language plpgsql security definer set search_path='' as $$
declare w record; floor_at timestamptz;
begin
 if tg_op='INSERT' then new.historical_evidence_floor_until:=null;
 else new.historical_evidence_floor_until:=old.historical_evidence_floor_until; end if;
 if new.status<>'ready' or new.deleted_at is not null or new.expires_at is null or
    new.captured_at is null or new.camera_id is null or
    new.kind::text not in ('analysis_frame','event_keyframe','preserved_clip') or
    new.bucket not in ('analysis-frames','event-keyframes','event-clips','preserved-clips') then return new; end if;
 if tg_op='UPDATE' and old.historical_evidence_floor_until>now() then
   new.historical_evidence_floor_until:=greatest(new.historical_evidence_floor_until,old.historical_evidence_floor_until);
   new.expires_at:=greatest(new.expires_at,old.historical_evidence_floor_until);
 end if;
 -- Trial assets receive the already contracted exploration period from
 -- insertion onward, even if their normal temporary TTL is shorter.
 if new.trial_run_id is not null then
  floor_at:=private.monitoria_trial_evidence_floor_v1(new.organization_id,new.camera_id,new.trial_run_id,new.captured_at);
  if floor_at>now() then
   new.historical_evidence_floor_until:=greatest(new.historical_evidence_floor_until,floor_at);
   new.expires_at:=greatest(new.expires_at,floor_at);
  end if;
  return new;
 end if;
 -- Paid customers keep ordinary TTL until the real capture window ends.
 if exists(select 1 from public.camera_subscriptions s where s.camera_id=new.camera_id
   and s.organization_id=new.organization_id and s.status='active' and s.current_period_end>now()) then return new; end if;
 select * into w from private.monitoria_historical_evidence_window_v1(new.organization_id,new.camera_id);
 if found and w.trial_id is null and new.captured_at>=w.period_start and new.captured_at<=w.capture_end
   and new.created_at<=w.capture_end
   and (case when tg_op='UPDATE' then old.expires_at else new.expires_at end)>w.capture_end then
  new.historical_evidence_floor_until:=greatest(new.historical_evidence_floor_until,w.view_until);
  new.expires_at:=greatest(new.expires_at,w.view_until);
 end if;
 return new;
end;
$$;
revoke all on function private.monitoria_evidence_asset_floor_v1() from public,anon,authenticated;
grant execute on function private.monitoria_evidence_asset_floor_v1() to service_role;
create trigger trg_zzz_evidence_asset_floor_v1 before insert or update of expires_at,status on public.storage_assets
for each row execute function private.monitoria_evidence_asset_floor_v1();

-- Do not recalculate ordinary events/frames when the only change was the
-- seven-day floor. Keep the original reclassification conditions otherwise.
create or replace function private.reclassify_monitoria_assets_after_update()
returns trigger language plpgsql security definer set search_path='' as $$
declare v_job_id uuid;
begin
 if pg_trigger_depth()>1 then return null; end if;
 for v_job_id in
  select distinct n.analysis_job_id
  from new_rows n join old_rows o on o.id=n.id
  where n.analysis_job_id is not null and (
   n.event_id is distinct from o.event_id or n.kind is distinct from o.kind or n.retention_class is distinct from o.retention_class
   or (n.expires_at is distinct from o.expires_at and not (
    n.expires_at>o.expires_at and n.status='ready' and n.deleted_at is null and (
     exists(select 1 from private.monitoria_historical_evidence_window_v1(n.organization_id,n.camera_id) w
       where n.expires_at=w.view_until and n.captured_at between w.period_start and w.capture_end
         and n.trial_run_id is not distinct from w.trial_id)
     or coalesce(n.expires_at=private.monitoria_trial_evidence_floor_v1(n.organization_id,n.camera_id,n.trial_run_id,n.captured_at),false)
    )
   ))
  )
 loop
  perform private.reclassify_monitoria_job_assets(v_job_id);
 end loop;
 return null;
end;
$$;
revoke all on function private.reclassify_monitoria_assets_after_update() from public,anon,authenticated;
grant execute on function private.reclassify_monitoria_assets_after_update() to service_role;

-- Refresh only still-live media. The existing retention cron invokes this
-- before selecting anything to delete; no additional schedule is needed.
-- The existing reclassification trigger deliberately skips only TTL-only
-- extensions to the verified floor; all other reclassification stays intact.
create or replace function public.monitoria_refresh_evidence_floors_v1()
returns jsonb language plpgsql security definer set search_path='' as $$
declare assets bigint:=0; trial_assets bigint:=0; clips bigint:=0; events_count bigint:=0;
begin
 if coalesce((select auth.role()),'')<>'service_role' then raise exception 'service_role_required'; end if;
 -- Ordinary asset floor is reapplied by BEFORE UPDATE even if the current
 -- retention classifier runs after this statement.
 with windows as materialized (
   select c.organization_id,c.id as camera_id,w.* from public.cameras c
   cross join lateral private.monitoria_historical_evidence_window_v1(c.organization_id,c.id) w
 ), candidates as materialized (
 select a.id,w.view_until from windows w join public.storage_assets a
 on a.organization_id=w.organization_id and a.camera_id=w.camera_id
 where true
   and a.status='ready' and a.deleted_at is null and a.expires_at>w.capture_end
   and (a.expires_at>now() or exists(select 1 from storage.objects o where o.bucket_id=a.bucket and o.name=a.storage_path))
   and a.expires_at<w.view_until and a.captured_at>=w.period_start and a.captured_at<=w.capture_end
   and a.created_at<=w.capture_end and a.kind::text in ('analysis_frame','event_keyframe','preserved_clip')
   and a.bucket in ('analysis-frames','event-keyframes','event-clips','preserved-clips')
   and (a.trial_run_id is not distinct from w.trial_id)
 order by a.expires_at,a.id limit 5000
 )
 update public.storage_assets a set expires_at=greatest(a.expires_at,w.view_until)
 from candidates w where a.id=w.id and a.status='ready' and a.deleted_at is null and a.expires_at<w.view_until;
 get diagnostics assets=row_count;
 -- Running trials may have a temporary frame TTL shorter than their
 -- capture+exploration window (e.g. an assisted trial). Preserve ready,
 -- not-yet-expired evidence before the ordinary retention sweep.
 with candidates as materialized (
  select a.id,least(t.capture_ends_at+interval '168 hours',t.purge_after) as floor_at
  from public.storage_assets a join public.trial_runs t on a.trial_run_id=t.id
  where true and a.organization_id=t.organization_id
    and t.status in ('running','capture_completed','exploration') and t.capture_started_at is not null and t.capture_ends_at is not null
    and least(t.capture_ends_at+interval '168 hours',t.purge_after)>now()
    and a.status='ready' and a.deleted_at is null and a.expires_at>now()
    and a.expires_at<least(t.capture_ends_at+interval '168 hours',t.purge_after)
    and private.monitoria_trial_evidence_floor_v1(a.organization_id,a.camera_id,a.trial_run_id,a.captured_at)>now()
    and a.kind::text in ('analysis_frame','event_keyframe','preserved_clip')
   and a.bucket in ('analysis-frames','event-keyframes','event-clips','preserved-clips')
  order by a.expires_at,a.id limit 5000
 )
 update public.storage_assets a set expires_at=greatest(a.expires_at,w.floor_at)
 from candidates w where a.id=w.id and a.status='ready' and a.deleted_at is null and a.expires_at<w.floor_at;
 get diagnostics trial_assets=row_count;
 -- Metadata must remain available for the normal authenticated event viewer.
 with windows as materialized (
  select c.organization_id,c.id as camera_id,w.* from public.cameras c
  cross join lateral private.monitoria_historical_evidence_window_v1(c.organization_id,c.id) w
 ), candidates as materialized (
 select e.id,w.view_until from windows w join public.events e
 on e.organization_id=w.organization_id and e.camera_id=w.camera_id where true
 and e.deleted_at is null and e.expires_at>w.capture_end and e.expires_at<w.view_until
 and e.started_at between w.period_start and w.capture_end
 and e.trial_run_id is not distinct from w.trial_id
 and exists(select 1 from public.storage_assets a where a.event_id=e.id and a.organization_id=e.organization_id and a.camera_id=e.camera_id
  and a.status='ready' and a.deleted_at is null and a.expires_at>=w.view_until)
 order by e.expires_at,e.id limit 5000
 )
 update public.events e set expires_at=w.view_until from candidates w
 where e.id=w.id and e.deleted_at is null and e.expires_at<w.view_until;
 get diagnostics events_count=row_count;
 -- Ready PDV media only (never pending/failed requests or capture grants).
 with windows as materialized (
  select c.organization_id,c.id as camera_id,w.* from public.cameras c
  cross join lateral private.monitoria_historical_evidence_window_v1(c.organization_id,c.id) w
 ), candidates as materialized (
 select p.id,w.view_until from windows w join public.pdv_sale_clips p
 on p.organization_id=w.organization_id and p.camera_id=w.camera_id
 where true and p.status='ready'
   and p.ready_at is not null and p.ready_at<=w.capture_end
   and p.requested_start_at>=w.period_start and p.requested_end_at<=w.capture_end
   and p.expires_at>w.capture_end and p.expires_at<w.view_until and w.plan_code='intensive'
   and (p.expires_at>now() or exists(select 1 from storage.objects o
     where o.bucket_id='pdv-sale-clips' and o.name=p.organization_id::text||'/'||p.camera_id::text||'/'||p.id::text||'.mp4'))
 order by p.expires_at,p.id limit 5000
 )
 update public.pdv_sale_clips p set expires_at=greatest(p.expires_at,w.view_until)
 from candidates w where p.id=w.id and p.status='ready' and p.expires_at<w.view_until;
 get diagnostics clips=row_count;
 return jsonb_build_object('assets',assets+trial_assets,'clips',clips,'events',events_count,'backlog',assets=5000 or trial_assets=5000 or clips=5000 or events_count=5000);
end;
$$;
revoke all on function public.monitoria_refresh_evidence_floors_v1() from public,anon,authenticated;
grant execute on function public.monitoria_refresh_evidence_floors_v1() to service_role;
