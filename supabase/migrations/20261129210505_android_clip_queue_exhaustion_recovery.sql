SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='25s';
CREATE OR REPLACE FUNCTION public.claim_android_monitoria_clip_request(p_agent_id uuid, p_organization_id uuid, p_site_id uuid, p_camera_ids uuid[])
 RETURNS TABLE(request_id uuid, asset_id uuid, event_id uuid, camera_id uuid, agent_event_id uuid, storage_path text, clip_starts_at timestamp with time zone, clip_ends_at timestamp with time zone, duration_seconds integer, attempt_count integer, claim_token uuid)
 LANGUAGE sql
 SET search_path TO ''
AS $function$
  WITH exhausted AS (
    SELECT req.id FROM public.clip_generation_requests req
    JOIN public.cameras camera ON camera.id=req.camera_id AND camera.organization_id=p_organization_id AND camera.site_id=p_site_id
    JOIN public.agent_cameras link ON link.agent_id=req.agent_id AND link.camera_id=req.camera_id AND link.enabled
    WHERE req.agent_id=p_agent_id AND req.organization_id=p_organization_id
      AND (p_camera_ids IS NULL OR req.camera_id=ANY(p_camera_ids))
      AND req.attempt_count>=20
      AND (req.status='pending' OR (req.status='uploading' AND req.claim_expires_at<=now()))
    LIMIT 100 FOR UPDATE OF req SKIP LOCKED
  ), failed_requests AS (
    UPDATE public.clip_generation_requests req SET status='failed',claim_token=NULL,claim_expires_at=NULL,
      next_attempt_at=NULL,error_code='clip_retry_limit_exceeded',
      error_message=coalesce(req.error_message,'Limite de tentativas atingido; os clipes seguintes permanecem disponíveis.'),updated_at=now()
    FROM exhausted WHERE req.id=exhausted.id RETURNING req.storage_asset_id
  ), failed_assets AS (
    UPDATE public.storage_assets asset SET status='failed'
    FROM failed_requests WHERE asset.id=failed_requests.storage_asset_id AND asset.status<>'ready'
    RETURNING asset.id
  ), next_request AS (
    SELECT req.id FROM public.clip_generation_requests req
    JOIN public.agent_cameras link ON link.agent_id = req.agent_id AND link.camera_id = req.camera_id AND link.enabled
    JOIN public.cameras camera ON camera.id = req.camera_id AND camera.organization_id = p_organization_id AND camera.site_id = p_site_id
    JOIN public.camera_entitlements rights ON rights.camera_id = req.camera_id AND rights.organization_id = p_organization_id
    WHERE req.agent_id = p_agent_id AND req.organization_id = p_organization_id
      AND (p_camera_ids IS NULL OR req.camera_id = ANY(p_camera_ids))
      AND rights.monitoring_allowed AND rights.clip_enabled
      AND req.attempt_count<20
      AND ((req.status = 'pending' AND coalesce(req.next_attempt_at, req.created_at) <= now())
        OR (req.status = 'uploading' AND req.claim_expires_at + make_interval(secs=>least(600,30*(1 << least(5,greatest(0,req.attempt_count-1))))) <= now()))
    ORDER BY CASE WHEN EXISTS(SELECT 1 FROM public.agents a WHERE a.id=p_agent_id AND a.android_private IS TRUE)
      AND req.clip_starts_at>=now()-interval '35 minutes' THEN 0 ELSE 1 END,
      coalesce(req.next_attempt_at, req.created_at), req.created_at, req.id
    LIMIT 1
    FOR UPDATE OF req SKIP LOCKED
  )
  UPDATE public.clip_generation_requests req
  SET status = 'uploading', claim_token = gen_random_uuid(), claimed_at = now(),
      claim_expires_at = now() + interval '15 minutes', upload_expires_at = NULL,
      attempt_count = req.attempt_count + 1, error_code = NULL, error_message = NULL, next_attempt_at = NULL, updated_at = now()
  FROM next_request
  WHERE req.id = next_request.id
  RETURNING req.id, req.storage_asset_id, req.event_id, req.camera_id, req.agent_event_id, req.storage_path,
    req.clip_starts_at, req.clip_ends_at, req.duration_seconds, req.attempt_count, req.claim_token
$function$
;
