-- Keep the same protection windows, object checks and trial rules.
-- The existing private helper returns at most one row per camera. Expose
-- that bound to the planner instead of estimating 1000 windows per call.
-- Per-camera Top N followed by the same global order retains the global
-- first N candidates. Each RPC commits independently under the HTTP timeout.
-- A full batch or any difference between the candidate and updated counts
-- blocks deletion. Concurrent renewals must not make a full batch look
-- partial. Reuse the materialized candidates rather than reading them again.
CREATE OR REPLACE FUNCTION public.monitoria_refresh_evidence_floors_v1()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare selected_count bigint; blocked boolean:=false;
 assets bigint:=0; trial_assets bigint:=0; clips bigint:=0; events_count bigint:=0;
begin
 if coalesce((select auth.role()),'')<>'service_role' then raise exception 'service_role_required'; end if;
 -- Ordinary asset floor is reapplied by BEFORE UPDATE even if the current
 -- retention classifier runs after this statement.
 with windows as materialized (
   select c.organization_id,c.id as camera_id,w.* from public.cameras c
   cross join lateral (select * from private.monitoria_historical_evidence_window_v1(c.organization_id,c.id) limit 1) w
 ), candidates as materialized (
 select cand.id,w.view_until from windows w
 cross join lateral (
   select a.id,a.expires_at from public.storage_assets a
   where a.organization_id=w.organization_id and a.camera_id=w.camera_id
   and a.status='ready' and a.deleted_at is null and a.expires_at>w.capture_end
   and (a.expires_at>now() or exists(select 1 from storage.objects o where o.bucket_id=a.bucket and o.name=a.storage_path))
   and a.expires_at<w.view_until and a.captured_at>=w.period_start and a.captured_at<=w.capture_end
   and a.created_at<=w.capture_end and a.kind::text in ('analysis_frame','event_keyframe','preserved_clip')
   and a.bucket in ('analysis-frames','event-keyframes','event-clips','preserved-clips')
   and (a.trial_run_id is not distinct from w.trial_id)
   order by a.expires_at,a.id limit 128
 ) cand
 order by cand.expires_at,cand.id limit 128
 ), changed as (
 update public.storage_assets a set expires_at=greatest(a.expires_at,w.view_until)
 from candidates w where a.id=w.id and a.status='ready' and a.deleted_at is null and a.expires_at<w.view_until
 returning 1
 )
 select (select count(*) from changed), (select count(*) from candidates)
 into assets, selected_count;
 blocked := blocked or selected_count>=128 or selected_count<>assets;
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
  order by a.expires_at,a.id limit 128
 ), changed as (
 update public.storage_assets a set expires_at=greatest(a.expires_at,w.floor_at)
 from candidates w where a.id=w.id and a.status='ready' and a.deleted_at is null and a.expires_at<w.floor_at
 returning 1
 )
 select (select count(*) from changed), (select count(*) from candidates)
 into trial_assets, selected_count;
 blocked := blocked or selected_count>=128 or selected_count<>trial_assets;
 -- Metadata must remain available for the normal authenticated event viewer.
 with windows as materialized (
  select c.organization_id,c.id as camera_id,w.* from public.cameras c
  cross join lateral (select * from private.monitoria_historical_evidence_window_v1(c.organization_id,c.id) limit 1) w
 ), candidates as materialized (
 select cand.id,w.view_until from windows w
 cross join lateral (
   select e.id,e.expires_at from public.events e
   where e.organization_id=w.organization_id and e.camera_id=w.camera_id
 and e.deleted_at is null and e.expires_at>w.capture_end and e.expires_at<w.view_until
 and e.started_at between w.period_start and w.capture_end
 and e.trial_run_id is not distinct from w.trial_id
 and exists(select 1 from public.storage_assets a where a.event_id=e.id and a.organization_id=e.organization_id and a.camera_id=e.camera_id
  and a.status='ready' and a.deleted_at is null and a.expires_at>=w.view_until)
   order by e.expires_at,e.id limit 128
 ) cand
 order by cand.expires_at,cand.id limit 128
 ), changed as (
 update public.events e set expires_at=w.view_until from candidates w
 where e.id=w.id and e.deleted_at is null and e.expires_at<w.view_until
 returning 1
 )
 select (select count(*) from changed), (select count(*) from candidates)
 into events_count, selected_count;
 blocked := blocked or selected_count>=128 or selected_count<>events_count;
 -- Ready PDV media only (never pending/failed requests or capture grants).
 with windows as materialized (
  select c.organization_id,c.id as camera_id,w.* from public.cameras c
  cross join lateral (select * from private.monitoria_historical_evidence_window_v1(c.organization_id,c.id) limit 1) w
 ), candidates as materialized (
 select cand.id,w.view_until from windows w
 cross join lateral (
   select p.id,p.expires_at from public.pdv_sale_clips p
   where p.organization_id=w.organization_id and p.camera_id=w.camera_id and p.status='ready'
   and p.ready_at is not null and p.ready_at<=w.capture_end
   and p.requested_start_at>=w.period_start and p.requested_end_at<=w.capture_end
   and p.expires_at>w.capture_end and p.expires_at<w.view_until and w.plan_code='intensive'
   and (p.expires_at>now() or exists(select 1 from storage.objects o
     where o.bucket_id='pdv-sale-clips' and o.name=p.organization_id::text||'/'||p.camera_id::text||'/'||p.id::text||'.mp4'))
   order by p.expires_at,p.id limit 128
 ) cand
 order by cand.expires_at,cand.id limit 128
 ), changed as (
 update public.pdv_sale_clips p set expires_at=greatest(p.expires_at,w.view_until)
 from candidates w where p.id=w.id and p.status='ready' and p.expires_at<w.view_until
 returning 1
 )
 select (select count(*) from changed), (select count(*) from candidates)
 into clips, selected_count;
 blocked := blocked or selected_count>=128 or selected_count<>clips;
 return jsonb_build_object('assets',assets+trial_assets,'clips',clips,'events',events_count,'backlog',blocked);
end;
$function$
;

revoke all on function public.monitoria_refresh_evidence_floors_v1() from public,anon,authenticated;
grant execute on function public.monitoria_refresh_evidence_floors_v1() to service_role;
