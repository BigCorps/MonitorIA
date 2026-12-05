SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='20s';
CREATE OR REPLACE FUNCTION public.android_pdv_sale_recovery_policy(p_agent_id uuid,p_organization_id uuid,p_site_id uuid,p_camera_ids uuid[])
RETURNS jsonb LANGUAGE sql SET search_path='' AS $f$
 WITH sessions AS (
 SELECT c.id AS camera_id,max(s.started_at) AS started_at
 FROM public.agents a JOIN public.agent_cameras l ON l.agent_id=a.id AND l.enabled
 JOIN public.cameras c ON c.id=l.camera_id AND c.organization_id=p_organization_id AND c.site_id=p_site_id
 JOIN public.capture_sessions s ON s.agent_id=a.id AND s.camera_id=c.id AND s.organization_id=p_organization_id AND s.ended_at IS NULL
 WHERE a.id=p_agent_id AND a.organization_id=p_organization_id AND a.site_id=p_site_id
 AND a.platform='android' AND a.android_private IS TRUE AND c.id=ANY(p_camera_ids)
 GROUP BY c.id
 ), exhausted AS (
 SELECT r.id FROM public.pdv_sale_clips r JOIN sessions s ON s.camera_id=r.camera_id
 WHERE r.organization_id=p_organization_id AND r.agent_id=p_agent_id
 AND r.status IN ('pending','retry') AND r.requested_end_at<s.started_at
 AND r.attempts>=2 AND r.error_code='video_assembly_failed'
 AND r.content_sha256 IS NULL AND coalesce(r.byte_size,0)=0
 AND NOT EXISTS(SELECT 1 FROM storage.objects ob WHERE ob.bucket_id='pdv-sale-clips' AND ob.name=r.organization_id||'/'||r.camera_id||'/'||r.id||'.mp4')
 LIMIT 32 FOR UPDATE OF r SKIP LOCKED
 ), retired AS (
 UPDATE public.pdv_sale_clips r SET status='unavailable',error_code='video_assembly_failed_after_restart',
 claim_token=NULL,lease_expires_at=NULL,next_attempt_at=now()+interval '10 minutes',updated_at=now()
 FROM exhausted e WHERE r.id=e.id RETURNING r.id
 )
 SELECT jsonb_build_object(
 'retired',(SELECT count(*) FROM retired),
 'sessions',coalesce((SELECT jsonb_object_agg(s.camera_id::text,s.started_at) FROM sessions s),'{}'::jsonb),
 'oldRecoveryAllowed', EXISTS(SELECT 1 FROM sessions)
 AND NOT EXISTS(SELECT 1 FROM sessions s WHERE s.started_at>now()-interval '2 minutes')
 -- Keep the recovery lane closed while current-session work is outstanding,
 -- including jobs in backoff. Otherwise an older uploaded MP4 can take the
 -- only media worker between two attempts of a newer sale.
 AND NOT EXISTS(SELECT 1 FROM public.pdv_sale_clips r JOIN sessions s ON s.camera_id=r.camera_id
 WHERE r.organization_id=p_organization_id AND r.agent_id=p_agent_id
 AND r.requested_end_at>=s.started_at
 AND r.requested_start_at>=now()-interval '35 minutes'
 AND r.expires_at>now()
 AND ((r.status IN ('pending','retry') AND r.attempts<5)
      OR (r.status='claimed' AND r.lease_expires_at>now())))
 -- Throttle exceptional uploaded-media recovery even for sales captured
 -- during the current session, not only sales from before a restart.
 AND NOT EXISTS(SELECT 1 FROM public.pdv_sale_clips r JOIN sessions s ON s.camera_id=r.camera_id
 WHERE r.organization_id=p_organization_id AND r.agent_id=p_agent_id
 AND r.attempts>5 AND r.updated_at>now()-interval '2 minutes'
 AND r.status IN ('claimed','retry','ready','unavailable'))
 AND NOT EXISTS(SELECT 1 FROM public.pdv_sale_clips r JOIN sessions s ON s.camera_id=r.camera_id
 WHERE r.organization_id=p_organization_id AND r.agent_id=p_agent_id AND r.requested_end_at<s.started_at
 AND r.attempts>0 AND r.updated_at>now()-interval '2 minutes' AND r.status IN ('claimed','retry','ready','unavailable'))
 )
$f$;
REVOKE ALL ON FUNCTION public.android_pdv_sale_recovery_policy(uuid,uuid,uuid,uuid[]) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.android_pdv_sale_recovery_policy(uuid,uuid,uuid,uuid[]) TO service_role;
