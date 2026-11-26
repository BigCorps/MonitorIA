begin;

-- Mosaico originals are brokered privately. Tenant credentials cannot
-- read a pending object or mint a signed URL directly at the Storage API.
create policy vip_mosaic_brokered_reads on storage.objects as restrictive for select to public
using (bucket_id not in ('event-keyframes','event-clips') or split_part(name,'/',3) <> 'mosaic'
  or current_user in ('service_role','postgres','supabase_storage_admin'));

alter table public.vip_mosaic_submission_events
  add column analyzed_frames jsonb,
  add column media_manifest jsonb,
  add column media_verification_lease uuid,
  add column media_repairs smallint not null default 0,
  add column media_verification_expires_at timestamptz,
  add column media_asset_ids uuid[] not null default '{}',
  add column published_at timestamptz,
  add column published_event_id uuid;

-- Attach the immutable JPEG inventory in the transaction that admits the
-- signed analysis batch. This binds the timeline photos to what the model saw.
create function public.stage_vip_mosaic_submission_with_frames(
  p_agent_id uuid, p_key_id text, p_nonce text, p_timestamp_ms bigint,
  p_id uuid, p_group_id uuid, p_revision uuid, p_request_sha256 text,
  p_event_ids uuid[], p_camera_ids uuid[], p_started_ats timestamptz[], p_ended_ats timestamptz[], p_frames jsonb
) returns jsonb language plpgsql security invoker set search_path = ''
set lock_timeout = '3s' set statement_timeout = '10s' as $$
declare staged jsonb;
begin
  if p_frames is null or jsonb_typeof(p_frames) <> 'array' or
      jsonb_array_length(p_frames) <> cardinality(p_event_ids) then return null; end if;
  staged := public.stage_vip_mosaic_submission(p_agent_id,p_key_id,p_nonce,p_timestamp_ms,
    p_id,p_group_id,p_revision,p_request_sha256,p_event_ids,p_camera_ids,p_started_ats,p_ended_ats);
  if staged->>'state' = 'ready' then
    update public.vip_mosaic_submission_events e set analyzed_frames = f.frames
    from jsonb_to_recordset(p_frames) f("eventId" uuid, frames jsonb)
    where e.submission_id=p_id and e.event_id=f."eventId" and e.analyzed_frames is null;
  end if;
  return staged;
end;
$$;
revoke all on function public.stage_vip_mosaic_submission_with_frames(uuid,text,text,bigint,uuid,uuid,uuid,text,uuid[],uuid[],timestamptz[],timestamptz[],jsonb)
  from public, anon, authenticated;
grant execute on function public.stage_vip_mosaic_submission_with_frames(uuid,text,text,bigint,uuid,uuid,uuid,text,uuid[],uuid[],timestamptz[],timestamptz[],jsonb)
  to service_role;

-- Publication operates on the scoped, already analyzed camera/event pair.
-- Live trial rights and the original trial capture interval both apply.
create function private.vip_mosaic_publication_scope(p_agent uuid, p_key text, p_batch uuid, p_event uuid)
returns table(organization_id uuid, camera_id uuid, trial_run_id uuid)
language sql stable security invoker set search_path = '' as $$
  select d.organization_id, e.camera_id,
    case when ce.access_source = 'trial' then ce.trial_run_id else null end
  from public.vip_mosaic_submissions d
  join public.vip_mosaic_submission_events e on e.submission_id = d.id and e.organization_id = d.organization_id
  join public.vip_mosaic_groups g on g.id = d.group_id and g.organization_id = d.organization_id
    and g.revision = d.revision and g.agent_id = d.agent_id and g.active
  join public.vip_mosaic_tiles t on t.group_id = g.id and t.organization_id = g.organization_id and t.camera_id = e.camera_id
  join public.agents a on a.id = d.agent_id and a.organization_id = d.organization_id and a.status <> 'disabled' and a.agent_token_hash is null
  join public.agent_installation_keys k on k.agent_id = a.id and k.key_id = d.key_id
  join public.sites s on s.id = a.site_id and s.organization_id = a.organization_id and s.vip_mosaic_reserved_at is not null
  join public.cameras c on c.id = e.camera_id and c.organization_id = d.organization_id and c.site_id = s.id and c.status <> 'disabled'
  join public.agent_cameras ac on ac.agent_id = a.id and ac.camera_id = c.id and ac.enabled
  join public.vip_mosaic_pilots p on p.organization_id = d.organization_id and p.enabled
    and now() >= p.starts_at and now() < p.ends_at
  join public.vip_projects v on v.id = p.project_id and v.organization_id = p.organization_id and v.status in ('trial_running', 'active')
  join public.camera_entitlements ce on ce.camera_id = c.id and ce.organization_id = d.organization_id
    and ce.monitoring_allowed and ce.plan_code = 'intensive'
  where d.id = p_batch and e.event_id = p_event and d.agent_id = p_agent and d.key_id = p_key and d.completed_at is not null
    and (
      (ce.access_source = 'vip_contract' and exists (
        select 1 from public.vip_project_cameras pc where pc.project_id = p.project_id
          and pc.organization_id = d.organization_id and pc.camera_id = c.id and pc.status = 'active'
      )) or (ce.access_source = 'trial' and exists (
        select 1 from public.trial_runs tr join public.trial_run_cameras tc on tc.trial_run_id = tr.id
        where tr.id = ce.trial_run_id and tr.organization_id = d.organization_id and tr.vip_project_id = p.project_id
          and tr.status = 'running' and now() >= tr.capture_started_at and now() < tr.capture_ends_at
          and e.started_at >= tr.capture_started_at and e.ended_at <= tr.capture_ends_at
          and tc.organization_id = d.organization_id and tc.camera_id = c.id and tc.status <> 'removed'
      ))
    );
$$;
revoke all on function private.vip_mosaic_publication_scope(uuid,text,uuid,uuid) from public, anon, authenticated;
grant execute on function private.vip_mosaic_publication_scope(uuid,text,uuid,uuid) to service_role;

create function public.prepare_vip_mosaic_publication(
  p_agent uuid, p_key text, p_nonce text, p_timestamp bigint, p_batch uuid, p_event uuid, p_manifest jsonb
) returns jsonb language plpgsql security invoker set search_path = ''
set lock_timeout = '3s' set statement_timeout = '10s' as $$
declare
  scope record;
  item public.vip_mosaic_submission_events%rowtype;
  draft public.vip_mosaic_submissions%rowtype;
  result jsonb;
  asset jsonb;
  ids uuid[] := '{}';
  asset_id uuid;
  label text;
  prefix text;
  policy jsonb;
  storage_deadline timestamptz;
  lease uuid;
begin
  if p_timestamp is null or abs(extract(epoch from clock_timestamp()) * 1000 - p_timestamp) > 90000 then return null; end if;
  -- An existing acknowledgment belongs to the same enrolled installation,
  -- even if rights or the group revision changed after its delivery.
  select e.* into item from public.vip_mosaic_submission_events e
    join public.vip_mosaic_submissions d on d.id=e.submission_id and d.organization_id=e.organization_id
    join public.agents a on a.id=d.agent_id and a.organization_id=d.organization_id and a.status<>'disabled' and a.agent_token_hash is null
    join public.agent_installation_keys k on k.agent_id=a.id and k.key_id=d.key_id
    where d.id=p_batch and e.event_id=p_event and d.agent_id=p_agent and d.key_id=p_key and e.published_at is not null;
  if found then
    insert into public.agent_installation_nonces(agent_id,nonce,timestamp_ms)
      values(p_agent,p_nonce,p_timestamp) on conflict do nothing;
    if not found then return null; end if;
    return jsonb_build_object('state','delivered','eventId',item.published_event_id);
  end if;

  select * into scope from private.vip_mosaic_publication_scope(p_agent,p_key,p_batch,p_event);
  if not found then return null; end if;

  insert into public.agent_installation_nonces(agent_id,nonce,timestamp_ms)
    values(p_agent,p_nonce,p_timestamp) on conflict do nothing;
  if not found then return null; end if;

  select * into item from public.vip_mosaic_submission_events
    where submission_id = p_batch and event_id = p_event and organization_id = scope.organization_id for update;
  if not found then return null; end if;
  if item.published_at is not null then return jsonb_build_object('state','delivered','eventId',item.published_event_id); end if;

  select * into draft from public.vip_mosaic_submissions where id = p_batch;
  select row_value->'event' into result from jsonb_array_elements(draft.results) row_value
    where row_value->>'eventId' = p_event::text and row_value->>'cameraId' = item.camera_id::text;
  if result is null or draft.completed_at + interval '24 hours' <= clock_timestamp() then
    return jsonb_build_object('state','analysis_unavailable');
  end if;

  if result->>'primaryEventType' = 'no_relevant_change' then
    update public.vip_mosaic_submission_events set published_at = now()
      where organization_id = item.organization_id and event_id = item.event_id;
    return jsonb_build_object('state','delivered','eventId',null);
  end if;

  if p_manifest is not null then
    if item.media_manifest is not null and item.media_manifest <> p_manifest then
      return jsonb_build_object('state','conflict');
    end if;
    if item.media_manifest is null then
      policy := private.monitoria_retention_snapshot('intensive');
      if policy is null or not coalesce((policy->>'clipEnabled')::boolean,false) then return null; end if;
      if jsonb_typeof(p_manifest) <> 'array' then return jsonb_build_object('state','conflict'); end if;
      if jsonb_array_length(p_manifest) not between 2 and 4
        or (select count(distinct x->>'label') from jsonb_array_elements(p_manifest) x) <> jsonb_array_length(p_manifest)
        or not exists (select 1 from jsonb_array_elements(p_manifest) x where x->>'label' = 'clip')
        or not exists (select 1 from jsonb_array_elements(p_manifest) x where x->>'label' = 'peak')
        or item.analyzed_frames is null
        or exists (select 1 from jsonb_array_elements(p_manifest) x where x->>'label'<>'clip'
          and not item.analyzed_frames @> jsonb_build_array(x - 'label'))
        or extract(epoch from item.ended_at-item.started_at) > (policy->>'clipDurationSeconds')::int
      then return jsonb_build_object('state','conflict'); end if;

      prefix := item.organization_id::text || '/' || item.camera_id::text || '/mosaic/' || p_batch::text || '/' || p_event::text || '/';
      storage_deadline := draft.completed_at + interval '26 hours 10 minutes';
      for asset in select * from jsonb_array_elements(p_manifest) loop
        label := asset->>'label';
        if label is null or label not in ('start','peak','end','clip') or asset->>'sha256' is null
          or asset->>'sha256' !~ '^[a-f0-9]{64}$' or asset->>'bytes' is null
          or (asset->>'bytes')::bigint not between 1 and (case when label = 'clip' then 104857600 else 2097152 end)
          or asset->>'capturedAt' is null or (asset->>'capturedAt')::timestamptz not between item.started_at and item.ended_at
        then raise exception 'invalid_mosaic_media'; end if;
        if label = 'clip' then
          insert into public.storage_assets(organization_id,camera_id,kind,status,bucket,storage_path,mime_type,
            byte_size,content_sha256,captured_at,expires_at,frame_label,retention_class)
          values(item.organization_id,item.camera_id,'preserved_clip','pending','event-clips',prefix || 'clip.mp4','video/mp4',
            (asset->>'bytes')::bigint,asset->>'sha256',(asset->>'capturedAt')::timestamptz,storage_deadline,label,'clip')
          returning id into asset_id;
        else
          insert into public.storage_assets(organization_id,camera_id,kind,status,bucket,storage_path,mime_type,
            byte_size,content_sha256,captured_at,expires_at,frame_label,retention_class)
          values(item.organization_id,item.camera_id,'event_keyframe','pending','event-keyframes',prefix || label || '.jpg','image/jpeg',
            (asset->>'bytes')::bigint,asset->>'sha256',(asset->>'capturedAt')::timestamptz,storage_deadline,label,'temporary')
          returning id into asset_id;
        end if;
        ids := array_append(ids,asset_id);
      end loop;
      update public.vip_mosaic_submission_events set media_manifest = p_manifest, media_asset_ids = ids
        where organization_id = item.organization_id and event_id = item.event_id;
      item.media_asset_ids := ids;
    end if;
  end if;

  if cardinality(item.media_asset_ids) = 0 then return jsonb_build_object('state','not_prepared'); end if;
  if p_manifest is null then
    if item.media_verification_expires_at > clock_timestamp() then return jsonb_build_object('state','busy'); end if;
    lease := gen_random_uuid();
    update public.vip_mosaic_submission_events set media_verification_lease=lease,
      media_verification_expires_at=clock_timestamp()+interval '90 seconds'
    where organization_id=item.organization_id and event_id=item.event_id;
  end if;
  return jsonb_build_object('state','ready','analysis',result,'lease',lease,
    'expectedSeconds',extract(epoch from item.ended_at-item.started_at),'assets',(
    select jsonb_agg(jsonb_build_object('id',a.id,'label',a.frame_label,'bucket',a.bucket,'path',a.storage_path,
      'bytes',a.byte_size,'sha256',a.content_sha256,'mime',a.mime_type) order by a.frame_label)
    from public.storage_assets a where a.id = any(item.media_asset_ids) and a.organization_id = item.organization_id
      and a.camera_id = item.camera_id and a.status = 'pending' and a.deleted_at is null and a.expires_at > clock_timestamp()
  ));
end;
$$;

revoke all on function public.prepare_vip_mosaic_publication(uuid,text,text,bigint,uuid,uuid,jsonb) from public, anon, authenticated;
grant execute on function public.prepare_vip_mosaic_publication(uuid,text,text,bigint,uuid,uuid,jsonb) to service_role;

create function public.commit_vip_mosaic_publication(
  p_agent uuid, p_key text, p_batch uuid, p_event uuid, p_lease uuid, p_analysis jsonb, p_verified_assets jsonb
) returns jsonb language plpgsql security invoker set search_path = ''
set lock_timeout = '3s' set statement_timeout = '10s' as $$
declare
  scope record;
  item public.vip_mosaic_submission_events%rowtype;
  draft public.vip_mosaic_submissions%rowtype;
  job public.analysis_jobs%rowtype;
  source_analysis jsonb;
  active_profile record;
  result record;
  verified record;
  affected integer;
  expected integer;
  correlation text;
begin
  select * into scope from private.vip_mosaic_publication_scope(p_agent,p_key,p_batch,p_event);
  if not found then return null; end if;
  select * into item from public.vip_mosaic_submission_events where submission_id = p_batch and event_id = p_event
    and organization_id = scope.organization_id for update;
  if not found then return null; end if;
  if item.published_at is not null then return jsonb_build_object('state','delivered','eventId',item.published_event_id); end if;
  if p_lease is null or item.media_verification_lease is distinct from p_lease or
    item.media_verification_expires_at <= clock_timestamp() then return jsonb_build_object('state','busy'); end if;
  select * into draft from public.vip_mosaic_submissions where id = p_batch;
  select value->'event' into source_analysis from jsonb_array_elements(draft.results)
    where value->>'eventId' = p_event::text and value->>'cameraId' = item.camera_id::text;
  if source_analysis is null or draft.completed_at + interval '24 hours' <= clock_timestamp() then
    return jsonb_build_object('state','analysis_unavailable');
  end if;
  if p_analysis is null or p_analysis->>'primaryEventType' is distinct from source_analysis->>'primaryEventType' then return null; end if;

  expected := cardinality(item.media_asset_ids);
  if expected not between 2 and 4 or p_verified_assets is null or jsonb_typeof(p_verified_assets) <> 'array' then return null; end if;
  if jsonb_array_length(p_verified_assets) <> expected or
    (select count(distinct x->>'id') from jsonb_array_elements(p_verified_assets) x) <> expected then return null; end if;

  -- Lock the exact pending rows while moving them into timeline retention.
  perform 1 from public.storage_assets a join jsonb_to_recordset(p_verified_assets) x(id uuid, sha256 text, bytes bigint)
    on x.id = a.id and x.sha256 = a.content_sha256 and x.bytes = a.byte_size
    where a.id = any(item.media_asset_ids) and a.organization_id = item.organization_id and a.camera_id = item.camera_id
      and a.status = 'pending' and a.deleted_at is null and a.expires_at > clock_timestamp()
    for update of a;
  get diagnostics affected = row_count;
  if affected <> expected then return jsonb_build_object('state','media_unavailable'); end if;
  select * into scope from private.vip_mosaic_publication_scope(p_agent,p_key,p_batch,p_event);
  if not found then return null; end if;

  select id,version into active_profile from public.camera_profiles
    where organization_id = item.organization_id and camera_id = item.camera_id and is_active;
  if not found then return jsonb_build_object('state','profile_unavailable'); end if;

  -- The internal job has already passed the VIP entitlement check above.
  -- Keep the legacy subscription trigger and its Standard callers unchanged.
  insert into public.analysis_jobs(organization_id,camera_id,status,started_at,ended_at,profile_id,profile_version,
    analysis_plan_code,trial_run_id,local_metrics)
  values(item.organization_id,item.camera_id,'processing',item.started_at,item.ended_at,active_profile.id,active_profile.version,
    'intensive',scope.trial_run_id,jsonb_build_object('planCode','intensive','captureSource','vip_mosaic'))
  returning * into job;
  if not coalesce((job.retention_snapshot->>'clipEnabled')::boolean,false) or
    extract(epoch from item.ended_at-item.started_at) > (job.retention_snapshot->>'clipDurationSeconds')::int
    then raise exception 'mosaic_clip_policy_changed'; end if;

  update public.analysis_jobs set source_agent_id=p_agent, agent_event_id=item.event_id where id=job.id;
  correlation := p_batch::text || '/' || p_event::text;
  select * into result from public.complete_agent_analysis_job(job.id,p_analysis,'vip_mosaic_projection','vip_mosaic_grouped',
    correlation,0,0,0,0,item.started_at+interval '1 day',item.ended_at+interval '1 day');
  if not found or not result.relevant or result.event_id is null then raise exception 'mosaic_event_projection_failed'; end if;

  -- The canonical finalizer emits a continuous-use entry. Remove only that
  -- zero-cost projection inside the same transaction. The grouped receipt
  -- remains the sole committed usage entry.
  delete from public.usage_events
    where analysis_job_id = job.id and organization_id = item.organization_id and provider = 'vip_mosaic_projection'
      and estimated_cost_usd = 0 and metadata->>'response_id' = correlation;
  get diagnostics affected = row_count;
  if affected <> 1 then raise exception 'mosaic_usage_projection_failed'; end if;

  update public.storage_assets a set status='ready', event_id=result.event_id, analysis_job_id=job.id, trial_run_id=scope.trial_run_id,
    width=x.width, height=x.height
  from jsonb_to_recordset(p_verified_assets) x(id uuid, width integer, height integer)
  where a.id=x.id and a.id=any(item.media_asset_ids);
  update public.vip_mosaic_submission_events set published_at=now(), published_event_id=result.event_id,
    media_verification_lease=null, media_verification_expires_at=null
    where organization_id=item.organization_id and event_id=item.event_id;
  return jsonb_build_object('state','delivered','eventId',result.event_id);
end;
$$;
revoke all on function public.commit_vip_mosaic_publication(uuid,text,uuid,uuid,uuid,jsonb,jsonb) from public, anon, authenticated;
grant execute on function public.commit_vip_mosaic_publication(uuid,text,uuid,uuid,uuid,jsonb,jsonb) to service_role;
-- A corrupted transfer never overwrites an object. Retry with a fresh
-- immutable path and retain the old pending row for normal Storage cleanup.
create function public.renew_vip_mosaic_media_path(
  p_agent uuid,p_key text,p_batch uuid,p_event uuid,p_lease uuid,p_asset uuid
) returns boolean language plpgsql security invoker set search_path = ''
set lock_timeout = '3s' set statement_timeout = '10s' as $$
declare
  scope record;
  item public.vip_mosaic_submission_events%rowtype;
  old_asset public.storage_assets%rowtype;
  fresh uuid;
begin
  select * into scope from private.vip_mosaic_publication_scope(p_agent,p_key,p_batch,p_event);
  if not found then return false; end if;
  select * into item from public.vip_mosaic_submission_events where submission_id=p_batch and event_id=p_event
    and organization_id=scope.organization_id for update;
  if not found or item.published_at is not null or item.media_repairs>=3 or p_lease is null or
    item.media_verification_lease is distinct from p_lease or item.media_verification_expires_at <= clock_timestamp() or
    not p_asset = any(item.media_asset_ids) then return false; end if;
  select * into old_asset from public.storage_assets where id=p_asset and organization_id=item.organization_id
    and camera_id=item.camera_id and status='pending' and deleted_at is null and expires_at>clock_timestamp()
    for update;
  if not found then return false; end if;
  insert into public.storage_assets(organization_id,camera_id,kind,status,bucket,storage_path,mime_type,
    byte_size,content_sha256,captured_at,expires_at,frame_label,retention_class)
  values(old_asset.organization_id,old_asset.camera_id,old_asset.kind,'pending',old_asset.bucket,
    regexp_replace(old_asset.storage_path,'[^/]+$','') || gen_random_uuid()::text ||
      case when old_asset.frame_label='clip' then '.mp4' else '.jpg' end,
    old_asset.mime_type,old_asset.byte_size,old_asset.content_sha256,old_asset.captured_at,old_asset.expires_at,
    old_asset.frame_label,old_asset.retention_class)
  returning id into fresh;
  update public.vip_mosaic_submission_events set media_asset_ids=array_replace(media_asset_ids,p_asset,fresh),
    media_repairs=media_repairs+1 where organization_id=item.organization_id and event_id=item.event_id;
  return true;
end;
$$;
revoke all on function public.renew_vip_mosaic_media_path(uuid,text,uuid,uuid,uuid,uuid) from public, anon, authenticated;
grant execute on function public.renew_vip_mosaic_media_path(uuid,text,uuid,uuid,uuid,uuid) to service_role;

create function public.release_vip_mosaic_media_verification(p_batch uuid,p_event uuid,p_lease uuid)
returns void language sql security invoker set search_path = '' as $$
  update public.vip_mosaic_submission_events set media_verification_lease=null,media_verification_expires_at=null
    where submission_id=p_batch and event_id=p_event and media_verification_lease=p_lease;
$$;
revoke all on function public.release_vip_mosaic_media_verification(uuid,uuid,uuid) from public, anon, authenticated;
grant execute on function public.release_vip_mosaic_media_verification(uuid,uuid,uuid) to service_role;
commit;
