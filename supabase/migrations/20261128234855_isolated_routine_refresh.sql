BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='30s';
-- Read-only queue selector. Preserve daily/local timezone and human-review
-- semantics. Failed attempts go behind untouched cameras and retry next cron.
CREATE FUNCTION public.list_pending_routine_refresh_v3(p_limit integer DEFAULT 20)
RETURNS TABLE(camera_id uuid,organization_id uuid,reference_date date)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT c.id,c.organization_id,(now() AT TIME ZONE s.timezone)::date
 FROM public.cameras c
 JOIN public.sites s ON s.id=c.site_id AND s.organization_id=c.organization_id
 LEFT JOIN LATERAL (
  SELECT max(r.completed_at) FILTER(WHERE r.status='completed') AS last_success,
         max(r.started_at) AS last_attempt
  FROM public.routine_refresh_runs r
  WHERE r.camera_id=c.id AND r.organization_id=c.organization_id
   AND r.reference_date=(now() AT TIME ZONE s.timezone)::date
 ) r ON true
 WHERE c.routine_intelligence_enabled
 AND (r.last_success IS NULL OR EXISTS (
  SELECT 1 FROM public.events e WHERE e.camera_id=c.id AND e.organization_id=c.organization_id
   AND e.human_reviewed_at>r.last_success AND e.started_at>=now()-interval '180 days'
 ))
 ORDER BY r.last_attempt ASC NULLS FIRST,c.created_at,c.id
 LIMIT greatest(1,least(coalesce(p_limit,20),30))
$$;
REVOKE ALL ON FUNCTION public.list_pending_routine_refresh_v3(integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.list_pending_routine_refresh_v3(integer) TO service_role;
COMMIT;
