-- Limit repeated empty legacy orphan scans. Existing 45-day predicate,
-- ownership checks, service-role contract and Storage API removal remain unchanged.
-- No evidence, retention setting, or storage schema is modified.
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '15s';

CREATE TABLE private.monitoria_legacy_orphan_scan_state (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  last_empty_at timestamptz NOT NULL
);
ALTER TABLE private.monitoria_legacy_orphan_scan_state ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.monitoria_legacy_orphan_scan_state FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.monitoria_legacy_orphan_media_candidates(p_limit integer DEFAULT 100)
RETURNS TABLE(bucket text, storage_path text, created_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_count bigint;
BEGIN
  IF (SELECT auth.role()) IS DISTINCT FROM 'service_role' THEN
    RETURN;
  END IF;

  -- Do not queue competing full scans. The next scheduled invocation retries.
  IF NOT pg_catalog.pg_try_advisory_xact_lock(1940132206, 613451) THEN
    RETURN;
  END IF;

  -- Cache *only* successful, empty searches, never a candidate or authorization.
  -- The cron runs every 15 minutes. Populated/failed searches retain their normal retry.
  IF EXISTS (
    SELECT 1 FROM private.monitoria_legacy_orphan_scan_state s
    WHERE s.singleton AND s.last_empty_at > pg_catalog.clock_timestamp() - interval '60 minutes'
      AND s.last_empty_at <= pg_catalog.clock_timestamp()
  ) THEN
    RETURN;
  END IF;

  RETURN QUERY
    select obj.bucket_id, obj.name, obj.created_at
    from storage.objects obj
    left join public.storage_assets asset on asset.bucket=obj.bucket_id and asset.storage_path=obj.name
    left join public.clip_generation_requests clip on clip.bucket=obj.bucket_id and clip.storage_path=obj.name
    left join public.organizations org on org.id::text=split_part(obj.name,'/',1)
    left join public.cameras camera on camera.id::text=split_part(obj.name,'/',2)
    where (select auth.role())='service_role'
      and obj.bucket_id in ('event-clips','event-keyframes')
      and obj.created_at < now()-interval '45 days'
      and not coalesce(obj.is_delete_marker,false)
      and asset.id is null and clip.id is null
      and (org.id is null or camera.id is null)
    order by obj.created_at,obj.name limit greatest(1,least(coalesce(p_limit,100),100));

  GET DIAGNOSTICS v_count = ROW_COUNT;
  IF v_count = 0 THEN
    INSERT INTO private.monitoria_legacy_orphan_scan_state(singleton,last_empty_at)
      VALUES (true,pg_catalog.clock_timestamp())
      ON CONFLICT (singleton) DO UPDATE SET last_empty_at=EXCLUDED.last_empty_at;
  END IF;
END;
$function$;

REVOKE ALL ON FUNCTION public.monitoria_legacy_orphan_media_candidates(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.monitoria_legacy_orphan_media_candidates(integer) TO service_role;
