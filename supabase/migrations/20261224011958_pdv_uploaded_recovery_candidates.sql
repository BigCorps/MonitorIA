-- One read replaces the per-minute list of candidates + a Storage INFO for
-- each absent MP4. Presence does not complete a claim or validate any bytes.
set local lock_timeout = '1s';
set local statement_timeout = '8s';
create function public.pdv_uploaded_recovery_candidates_v1(
  p_organization_id uuid,
  p_bindings jsonb
) returns table (
  id uuid, organization_id uuid, agent_id uuid, camera_id uuid,
  zone_id uuid, branch_code text, terminal_id text, status text,
  attempts integer, updated_at timestamptz, lease_expires_at timestamptz,
  requested_start_at timestamptz, requested_end_at timestamptz, expires_at timestamptz
)
language sql stable security invoker
set search_path = ''
rows 16
as $$
  select c.id, c.organization_id, c.agent_id, c.camera_id,
         c.zone_id, c.branch_code, c.terminal_id, c.status,
         c.attempts, c.updated_at, c.lease_expires_at,
         c.requested_start_at, c.requested_end_at, c.expires_at
  from public.pdv_sale_clips as c
  where c.organization_id = p_organization_id
    and c.local_module_id is null
    and c.attempts >= 1
    and c.requested_start_at >= statement_timestamp() - interval '24 hours'
    and c.expires_at > statement_timestamp()
    and (c.status in ('retry','unavailable')
      or (c.status = 'claimed' and c.lease_expires_at <= statement_timestamp()))
    and exists (
      select 1
      from jsonb_to_recordset(p_bindings) as b(
        agent_id uuid, camera_id uuid, zone_id uuid, branch_code text, terminal_id text
      )
      where b.agent_id = c.agent_id and b.camera_id = c.camera_id
        and b.zone_id = c.zone_id and b.branch_code = c.branch_code
        and b.terminal_id = upper(c.terminal_id)
    )
    -- A correlated point lookup uses the current-version index on
    -- (bucket_id, name COLLATE "C"). Filter before LIMIT so missing uploads
    -- cannot indefinitely hide an older, recoverable object.
    and (
      select true from storage.objects as s
      where s.bucket_id = 'pdv-sale-clips'
        and s.name collate "C" = c.organization_id::text || '/' ||
            c.camera_id::text || '/' || c.id::text || '.mp4'
        and s.archived_at is null and s.is_delete_marker is not true
      limit 1
    )
  order by c.requested_start_at desc, c.id
  limit 16
$$;
revoke all on function public.pdv_uploaded_recovery_candidates_v1(uuid,jsonb) from public, anon, authenticated;
grant execute on function public.pdv_uploaded_recovery_candidates_v1(uuid,jsonb) to service_role;
