-- Organization-scoped aggregate, without the per-event keyframe audit of the legacy view.
-- Invoker retains the existing table RLS, MFA and session policies.
create function public.dashboard_storage_usage(p_organization_id uuid)
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
declare result jsonb;
begin
  perform public.current_dashboard_context(null::uuid);
  if not private.is_org_member(p_organization_id) then
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  with assets as materialized (
    select a.camera_id,
      count(*) filter (where a.retention_class='long_term') as long_term_assets,
      count(*) filter (where a.retention_class='temporary') as temporary_assets,
      count(*) filter (where a.retention_class='clip') as clip_assets,
      coalesce(sum(a.byte_size) filter (where a.retention_class='long_term'),0) as long_term_bytes,
      coalesce(sum(a.byte_size) filter (where a.retention_class='temporary'),0) as temporary_bytes,
      coalesce(sum(a.byte_size) filter (where a.retention_class='clip'),0) as clip_bytes,
      min(a.expires_at) filter (where a.retention_class='temporary') as next_temporary_expiry,
      min(a.captured_at) filter (where a.retention_class='long_term') as oldest_asset,
      max(a.captured_at) filter (where a.retention_class='long_term') as newest_asset
    from public.storage_assets a
    where a.organization_id=p_organization_id and a.deleted_at is null and a.status='ready'
      and (a.expires_at is null or a.expires_at>now())
    group by a.camera_id
  ), events as materialized (
    select e.camera_id, count(*) as retained_events, min(e.started_at) as oldest_event,
      max(e.started_at) as newest_event
    from public.events e where e.organization_id=p_organization_id and e.deleted_at is null and (e.expires_at is null or e.expires_at>now())
    group by e.camera_id
  ), rows as (
    select c.id as camera_id,c.name as camera_name,
      en.access_source,en.plan_code,en.metadata_retention_days,en.long_term_keyframes,
      en.temporary_frame_days,en.clip_enabled,en.clip_retention_days,
      coalesce(e.retained_events,0) as retained_events,
      coalesce(a.long_term_assets,0) as long_term_assets,
      coalesce(a.temporary_assets,0) as temporary_assets,
      coalesce(a.clip_assets,0) as clip_assets,
      coalesce(a.long_term_bytes,0) as long_term_bytes,
      coalesce(a.temporary_bytes,0) as temporary_bytes,
      coalesce(a.clip_bytes,0) as clip_bytes,
      coalesce(a.long_term_bytes,0)+coalesce(a.temporary_bytes,0)+coalesce(a.clip_bytes,0) as total_bytes,
      a.next_temporary_expiry,coalesce(e.oldest_event,a.oldest_asset) as oldest_retained_at,
      coalesce(e.newest_event,a.newest_asset) as newest_retained_at
    from public.cameras c
    cross join lateral public.resolve_camera_entitlement(c.id) en
    left join assets a on a.camera_id=c.id
    left join events e on e.camera_id=c.id
    where c.organization_id=p_organization_id
  ) select coalesce(jsonb_agg(to_jsonb(r) order by r.camera_name,r.camera_id),'[]'::jsonb) into result from rows r;
  return result;
end $$;
revoke all on function public.dashboard_storage_usage(uuid) from public,anon;
grant execute on function public.dashboard_storage_usage(uuid) to authenticated;
