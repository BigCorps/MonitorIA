-- Read-only. Counts model-matched events with private, non-expired original clips.
-- Requested coverage is metadata. Confirm actual duration with FFprobe after
-- verifying the recovered MP4's bytes and SHA-256 in the station.
with eligible as (
  select e.id as event_id, e.primary_event_type, j.provider, j.model,
         c.clip_starts_at <= e.started_at and c.clip_ends_at >= e.ended_at as declares_whole_event
  from public.events e
  join public.analysis_jobs j
    on j.id = e.analysis_job_id and j.organization_id = e.organization_id and j.camera_id = e.camera_id
  join public.storage_assets a
    on a.event_id = e.id and a.organization_id = e.organization_id and a.camera_id = e.camera_id
  join storage.objects o on o.bucket_id = a.bucket and o.name = a.storage_path
  join storage.buckets b on b.id = a.bucket and not b.public
  join public.clip_generation_requests c
    on c.storage_asset_id = a.id and c.event_id = e.id and c.organization_id = e.organization_id and c.camera_id = e.camera_id
  where e.organization_id = 'acb1f441-24f7-4abb-93ba-54eaa062fb74'
    and e.deleted_at is null and e.expires_at > now() and e.ended_at is not null
    and a.kind = 'preserved_clip' and a.bucket = 'event-clips' and a.mime_type = 'video/mp4'
    and a.deleted_at is null and a.expires_at > now() and a.status = 'ready'
    and a.content_sha256 is not null and a.captured_at is not null
    and c.status = 'ready'
    and ((j.provider = 'openai' and j.model = 'gpt-6-luna')
      or (j.provider = 'deepinfra' and j.model = 'inclusionAI/Ling-3.0-flash-VL'))
)
select provider, model, count(distinct event_id) as indexed_with_request,
  count(distinct event_id) filter (where declares_whole_event) as declares_whole_event
from eligible
group by provider, model
order by provider, model;
