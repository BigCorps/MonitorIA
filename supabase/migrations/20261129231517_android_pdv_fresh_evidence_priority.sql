SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='25s';
CREATE OR REPLACE FUNCTION public.claim_android_monitoria_clip_request(p_agent_id uuid, p_organization_id uuid, p_site_id uuid, p_camera_ids uuid[])
 RETURNS TABLE(request_id uuid, asset_id uuid, event_id uuid, camera_id uuid, agent_event_id uuid, storage_path text, clip_starts_at timestamp with time zone, clip_ends_at timestamp with time zone, duration_seconds integer, attempt_count integer, claim_token uuid)
 LANGUAGE sql
 SET search_path TO ''
AS $function$
  WITH pdv AS (
    SELECT EXISTS(SELECT 1 FROM public.agents a WHERE a.id=p_agent_id AND a.organization_id=p_organization_id AND a.site_id=p_site_id AND a.android_private IS TRUE AND a.platform='android') AS enabled
  ), exhausted AS (
    SELECT req.id FROM public.clip_generation_requests req
    JOIN public.cameras camera ON camera.id=req.camera_id AND camera.organization_id=p_organization_id AND camera.site_id=p_site_id
    JOIN public.agent_cameras link ON link.agent_id=req.agent_id AND link.camera_id=req.camera_id AND link.enabled
    WHERE req.agent_id=p_agent_id AND req.organization_id=p_organization_id
      AND (p_camera_ids IS NULL OR req.camera_id=ANY(p_camera_ids))
      AND (
        req.attempt_count>=20 OR (
          (SELECT enabled FROM pdv)
          AND req.clip_ends_at<now()-interval '35 minutes'
          AND (req.attempt_count=0 OR (req.attempt_count>=2 AND req.error_code='event_video_capture_failed') OR req.clip_ends_at<now()-interval '24 hours')
          AND NOT EXISTS(SELECT 1 FROM storage.objects obj WHERE obj.bucket_id=req.bucket AND obj.name=req.storage_path)
          AND NOT EXISTS(SELECT 1 FROM public.storage_assets asset WHERE asset.id=req.storage_asset_id AND asset.status='ready')
        )
      )
      AND (req.status='pending' OR (req.status='uploading' AND req.claim_expires_at<=now()))
    LIMIT 100 FOR UPDATE OF req SKIP LOCKED
  ), failed_requests AS (
    UPDATE public.clip_generation_requests req SET status='failed',claim_token=NULL,claim_expires_at=NULL,
      next_attempt_at=NULL,error_code=CASE WHEN req.attempt_count>=20 THEN 'clip_retry_limit_exceeded' ELSE 'source_expired_before_capture' END,
      error_message=CASE WHEN req.attempt_count>=20 THEN coalesce(req.error_message,'Limite de tentativas atingido; os clipes seguintes permanecem disponíveis.') ELSE 'Janela de captura vencida sem vídeo confirmado; acontecimento e imagens preservados.' END,updated_at=now()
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
      AND NOT EXISTS(SELECT 1 FROM exhausted ex WHERE ex.id=req.id)
      AND (NOT (SELECT enabled FROM pdv) OR req.clip_ends_at>=now()-interval '35 minutes' OR (
        -- Recover old media only after fresh capture has had priority.
        (req.attempt_count>0 OR EXISTS(SELECT 1 FROM storage.objects obj WHERE obj.bucket_id=req.bucket AND obj.name=req.storage_path))
        AND (req.clip_ends_at>=now()-interval '24 hours' OR EXISTS(SELECT 1 FROM storage.objects obj WHERE obj.bucket_id=req.bucket AND obj.name=req.storage_path))
        AND NOT EXISTS(SELECT 1 FROM public.capture_sessions s WHERE s.agent_id=p_agent_id AND s.camera_id=req.camera_id AND s.ended_at IS NULL AND s.started_at>now()-interval '2 minutes')
        AND NOT EXISTS(SELECT 1 FROM public.clip_generation_requests recent_claim WHERE recent_claim.agent_id=p_agent_id AND recent_claim.organization_id=p_organization_id AND recent_claim.clip_ends_at<now()-interval '35 minutes' AND recent_claim.claimed_at>now()-interval '2 minutes')
        AND NOT (req.attempt_count>=2 AND req.error_code='event_video_capture_failed' AND NOT EXISTS(SELECT 1 FROM storage.objects obj WHERE obj.bucket_id=req.bucket AND obj.name=req.storage_path))
      ))
      AND ((req.status = 'pending' AND coalesce(req.next_attempt_at, req.created_at) <= now())
        OR (req.status = 'uploading' AND req.claim_expires_at + make_interval(secs=>least(600,30*(1 << least(5,greatest(0,req.attempt_count-1))))) <= now()))
    ORDER BY CASE WHEN (SELECT enabled FROM pdv) AND req.clip_ends_at>=now()-interval '35 minutes' THEN 0 ELSE 1 END,
      CASE WHEN (SELECT enabled FROM pdv) AND req.clip_ends_at>=now()-interval '35 minutes' THEN req.clip_ends_at END DESC NULLS LAST,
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
$function$;
