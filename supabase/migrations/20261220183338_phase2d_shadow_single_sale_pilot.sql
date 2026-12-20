-- Phase 2D one-sale shadow: additive, singleton, empty and default closed.
-- Owner pins exactly one snapshot separately; no canonical table writes.
-- Apply this exact tested SQL only after qualification; record the MCP-assigned version.
-- The service-role adapter must run canonical TS authorization + geometry checks
-- against the precise, pinned snapshot before each transition. No I/O inside SQL.
CREATE TABLE public.phase2d_shadow_candidate_job (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 id uuid NOT NULL UNIQUE,
 clip_id uuid NOT NULL,
 worker_fingerprint text NOT NULL CHECK(worker_fingerprint ~ '^[a-f0-9]{64}$'),
 expected_snapshot jsonb NOT NULL CHECK(jsonb_typeof(expected_snapshot)='object' AND octet_length(expected_snapshot::text)<=16000),
 not_before timestamptz NOT NULL,
 expires_at timestamptz NOT NULL CHECK(expires_at>not_before AND expires_at<=not_before+interval '15 minutes'),
 state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','granted','delivered','verified','revoked')),
 claim_request_id uuid UNIQUE, lease_id uuid UNIQUE, lease_until timestamptz,
 delivered_at timestamptz, url_until timestamptz, result_request_id uuid UNIQUE,
 verified_at timestamptz, revoked_at timestamptz
);
ALTER TABLE public.phase2d_shadow_candidate_job ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.phase2d_shadow_candidate_job FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.phase2d_shadow_candidate_job TO service_role;
GRANT UPDATE (state,claim_request_id,lease_id,lease_until,delivered_at,url_until,result_request_id,verified_at,revoked_at)
 ON public.phase2d_shadow_candidate_job TO service_role;

-- Single-snapshot result following short, exact locks. Snapshot linearization,
-- not instantaneous revocation of an already signed URL. No locks during I/O.
CREATE FUNCTION private.phase2d_shadow_candidate_snapshot(p_clip uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER
SET search_path='' SET timezone='UTC' SET lock_timeout='100ms' AS $$
DECLARE
 c public.pdv_sale_clips%ROWTYPE;
 m public.agent_pdv_modules%ROWTYPE;
 mapped record;
 now_at timestamptz;
 result jsonb;
BEGIN
 SELECT * INTO STRICT c FROM public.pdv_sale_clips WHERE id=p_clip FOR SHARE NOWAIT;
 IF c.local_module_id IS NULL OR c.analysis_zone_id IS NULL OR c.legacy_organization_id IS NOT NULL
    OR NOT pg_try_advisory_xact_lock(hashtextextended(c.camera_id::text,0)) THEN RETURN NULL; END IF;
 SELECT * INTO STRICT m FROM public.agent_pdv_modules WHERE id=c.local_module_id FOR SHARE NOWAIT;
 PERFORM 1 FROM public.pdv_temporal_gates g WHERE g.organization_id=c.organization_id FOR SHARE NOWAIT;
 IF NOT FOUND THEN RETURN NULL; END IF;
 PERFORM 1 FROM public.agent_pdv_terminals t WHERE t.module_id=m.id AND t.terminal_id=c.terminal_id FOR SHARE NOWAIT;
 IF NOT FOUND THEN RETURN NULL; END IF;
 PERFORM 1 FROM public.agent_pdv_receipts r WHERE r.module_id=m.id AND r.sale_id=c.sale_id AND r.terminal_id=c.terminal_id FOR SHARE NOWAIT;
 IF NOT FOUND THEN RETURN NULL; END IF;
 PERFORM 1 FROM public.cameras cam WHERE cam.id=c.camera_id FOR SHARE NOWAIT;
 IF NOT FOUND THEN RETURN NULL; END IF;
 PERFORM 1 FROM public.agents a WHERE a.id=c.agent_id FOR SHARE NOWAIT;
 IF NOT FOUND THEN RETURN NULL; END IF;
 PERFORM 1 FROM public.agent_cameras ac WHERE ac.agent_id=c.agent_id AND ac.camera_id=c.camera_id FOR SHARE NOWAIT;
 IF NOT FOUND THEN RETURN NULL; END IF;
 PERFORM 1 FROM public.billing_accounts b WHERE b.organization_id=c.organization_id FOR SHARE NOWAIT;
 IF NOT FOUND THEN RETURN NULL; END IF;
 PERFORM 1 FROM public.camera_subscriptions s WHERE s.camera_id=c.camera_id FOR SHARE NOWAIT;
 IF NOT FOUND THEN RETURN NULL; END IF;
 PERFORM 1 FROM public.camera_plan_catalog p WHERE p.code='intensive' FOR SHARE NOWAIT;
 IF NOT FOUND THEN RETURN NULL; END IF;
 PERFORM 1 FROM public.camera_zones z JOIN public.camera_profiles p ON p.id=z.camera_profile_id
 WHERE z.id=c.zone_id FOR SHARE OF z,p NOWAIT;
 IF NOT FOUND THEN RETURN NULL; END IF;
 PERFORM 1 FROM public.camera_zones z JOIN public.camera_profiles p ON p.id=z.camera_profile_id
 WHERE z.id=c.analysis_zone_id FOR SHARE OF z,p NOWAIT;
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT * INTO STRICT mapped FROM public.pdv_active_local_zone(c.organization_id,c.camera_id,c.zone_id);
 PERFORM 1 FROM public.camera_zones z JOIN public.camera_profiles p ON p.id=z.camera_profile_id
 WHERE z.id=mapped.zone_id AND p.id=mapped.profile_id FOR SHARE OF z,p NOWAIT;
 IF NOT FOUND THEN RETURN NULL; END IF;
 now_at:=clock_timestamp();
 -- Repeat the canonical mapping and entitlement in ONE final statement after
 -- locks. Compare the previously locked map so a new candidate cannot slip in.
 SELECT jsonb_build_object(
  'clipId',cl.id,'organizationId',cl.organization_id,'cameraId',cl.camera_id,'agentId',cl.agent_id,
  'moduleId',mo.id,'siteId',mo.site_id,'provider',mo.provider,'branchCode',cl.branch_code,'terminalId',cl.terminal_id,'saleId',cl.sale_id,
  'partIndex',cl.part_index,'partCount',cl.part_count,'requestedStartAt',cl.requested_start_at,'requestedEndAt',cl.requested_end_at,
  'readyAt',cl.ready_at,'objectVersion',obj.version,'objectUpdatedAt',obj.updated_at,'etag','"'||trim(both '"' from obj.metadata->>'eTag')||'"','sourceUntil',cl.expires_at,'byteSize',cl.byte_size,'sha256',cl.content_sha256,'durationSeconds',cl.actual_duration_seconds,
  'gallery',cl.display_gallery,'analysisSavedAt',cl.analysis_saved_at,'receiptRevision',r.revision::text,'receiptReceivedAt',r.sale_received_at,
  'moduleRevision',mo.revision::text,'activatedAt',mo.activated_at,'salesVisibleFrom',mo.sales_visible_from,
  'anchorZoneId',az.id,'anchorProfileId',ap.id,'anchorPolygon',az.polygon,
  'effectiveZoneId',ez.id,'effectiveProfileId',ep.id,'effectivePolygon',ez.polygon,
  'analysisZoneId',hz.id,'analysisProfileId',hp.id,'analysisPolygon',hz.polygon,
  'authorityStart',rights.period_starts_at,'authorityUntil',rights.period_ends_at,'priceVersionId',sub.price_version_id
 ) INTO STRICT result
 FROM public.pdv_sale_clips cl
 JOIN public.agent_pdv_modules mo ON mo.id=cl.local_module_id AND mo.organization_id=cl.organization_id AND mo.agent_id=cl.agent_id AND mo.branch_code=cl.branch_code
 JOIN public.pdv_temporal_gates g ON g.organization_id=cl.organization_id AND g.enabled IS TRUE
 JOIN public.agent_pdv_terminals t ON t.module_id=mo.id AND t.terminal_id=cl.terminal_id AND t.camera_id=cl.camera_id AND t.zone_id=cl.zone_id
 JOIN public.agent_pdv_receipts r ON r.module_id=mo.id AND r.sale_id=cl.sale_id AND r.terminal_id=cl.terminal_id
 JOIN public.cameras cam ON cam.id=cl.camera_id AND cam.organization_id=cl.organization_id AND cam.site_id=mo.site_id AND cam.pairing_status='paired'
 JOIN public.agents a ON a.id=cl.agent_id AND a.organization_id=cl.organization_id AND a.site_id=mo.site_id AND a.status<>'disabled'
 JOIN public.agent_cameras ac ON ac.agent_id=a.id AND ac.camera_id=cam.id AND ac.enabled IS TRUE
 JOIN public.billing_accounts ba ON ba.organization_id=cl.organization_id AND ba.entitlement_enforcement_enabled IS TRUE
 JOIN public.camera_subscriptions sub ON sub.camera_id=cam.id AND sub.organization_id=cl.organization_id AND sub.status='active' AND sub.plan_code='intensive'
 JOIN public.camera_plan_catalog plan ON plan.code=sub.plan_code AND plan.clip_enabled IS TRUE
 JOIN public.camera_zones az ON az.id=cl.zone_id AND az.organization_id=cl.organization_id AND az.zone_type='service'
 JOIN public.camera_profiles ap ON ap.id=az.camera_profile_id AND ap.camera_id=cam.id AND ap.organization_id=cl.organization_id
 CROSS JOIN LATERAL public.pdv_active_local_zone(cl.organization_id,cl.camera_id,cl.zone_id) map
 JOIN public.camera_zones ez ON ez.id=map.zone_id AND ez.organization_id=cl.organization_id AND ez.zone_type='service'
 JOIN public.camera_profiles ep ON ep.id=map.profile_id AND ep.id=ez.camera_profile_id AND ep.camera_id=cam.id AND ep.organization_id=cl.organization_id AND ep.is_active
 JOIN public.camera_zones hz ON hz.id=cl.analysis_zone_id AND hz.organization_id=cl.organization_id AND hz.zone_type='service'
 JOIN public.camera_profiles hp ON hp.id=hz.camera_profile_id AND hp.camera_id=cam.id AND hp.organization_id=cl.organization_id
 CROSS JOIN LATERAL public.resolve_camera_entitlement(cam.id) rights
 JOIN storage.objects obj ON obj.bucket_id='pdv-sale-clips' AND obj.name=cl.organization_id::text||'/'||cl.camera_id::text||'/'||cl.id::text||'.mp4'
 JOIN storage.buckets bucket ON bucket.id=obj.bucket_id AND bucket.public IS FALSE
 WHERE cl.id=c.id AND cl.legacy_organization_id IS NULL AND cl.status='ready'
 AND cl.ready_at<=now_at-interval '3 hours' AND cl.claim_token IS NULL AND cl.lease_expires_at IS NULL
 AND obj.updated_at<=now_at-interval '3 hours' AND obj.updated_at<=cl.ready_at AND obj.updated_at<=cl.analysis_saved_at AND obj.version IS NOT NULL
 AND obj.metadata->>'size'=cl.byte_size::text AND lower(obj.metadata->>'mimetype')='video/mp4'
 AND obj.metadata->>'eTag' ~ '^"?[a-fA-F0-9]{32}(-[0-9]+)?"?$'
 AND cl.analysis_state='analyzed' AND cl.visual_submitted IS TRUE AND cl.analysis_saved_at IS NOT NULL
 AND cl.part_index=0 AND cl.part_count=1
 AND cl.content_sha256 ~ '^[a-f0-9]{64}$' AND cl.byte_size BETWEEN 10000 AND 16777216
 AND cl.actual_duration_seconds BETWEEN 1 AND 180 AND cl.requested_end_at-cl.requested_start_at>=interval '1 second'
 AND cl.requested_end_at-cl.requested_start_at<=interval '180 seconds'
 AND cl.requested_end_at<=now_at AND cl.expires_at>now_at
 AND jsonb_typeof(cl.display_gallery)='object' AND octet_length(cl.display_gallery::text)<=2048
 AND cl.display_gallery->>'videoSha256'=cl.content_sha256
 AND mo.enabled IS TRUE AND mo.paused IS FALSE AND mo.provider='syndata'
 AND mo.branch_code ~ '^[1-9][0-9]{0,9}$' AND cl.terminal_id ~ '^[1-9][0-9]{0,9}$'
 AND mo.activated_at<=now_at AND (mo.sales_visible_from IS NULL OR mo.sales_visible_from<=r.sale_received_at)
 AND r.receipt->>'source'='syndata' AND r.receipt->'hasPaymentRecord'='true'::jsonb AND r.receipt->'isReversed'='false'::jsonb
 AND r.receipt->>'saleId'=cl.sale_id AND r.receipt->>'branchCode'=cl.branch_code AND r.receipt->>'terminalId'=cl.terminal_id
 AND r.sale_received_at BETWEEN greatest(mo.activated_at,sub.current_period_start) AND now_at
 AND rights.camera_id=cam.id AND rights.organization_id=cl.organization_id AND rights.enforcement_enabled IS TRUE
 AND rights.access_source='subscription' AND rights.monitoring_allowed IS TRUE AND rights.clip_enabled IS TRUE AND rights.plan_code='intensive'
 AND rights.period_starts_at=sub.current_period_start AND rights.period_ends_at=sub.current_period_end
 AND sub.current_period_start<=now_at-interval '35 minutes' AND sub.current_period_end>now_at
 AND map.zone_id=mapped.zone_id AND map.profile_id=mapped.profile_id AND map.polygon=mapped.polygon
 AND NOT EXISTS (SELECT 1 FROM public.vip_project_cameras l WHERE l.camera_id=cam.id AND l.status='active')
 AND (SELECT count(*) FROM public.agent_pdv_modules mm WHERE mm.organization_id=cl.organization_id AND mm.agent_id=a.id AND mm.enabled AND NOT mm.paused AND mm.activated_at IS NOT NULL)<=32
 AND (SELECT count(*) FROM public.agent_pdv_terminals tt JOIN public.agent_pdv_modules mm ON mm.id=tt.module_id
      WHERE mm.organization_id=cl.organization_id AND mm.agent_id=a.id AND tt.camera_id=cam.id AND mm.enabled AND NOT mm.paused AND mm.activated_at IS NOT NULL)<=128
 AND NOT EXISTS (SELECT 1 FROM public.pdv_sale_clips other WHERE other.local_module_id=cl.local_module_id AND other.sale_id=cl.sale_id AND other.terminal_id=cl.terminal_id AND other.id<>cl.id);
 RETURN result;
EXCEPTION WHEN no_data_found OR too_many_rows OR lock_not_available THEN RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION private.phase2d_shadow_candidate_snapshot(uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.phase2d_shadow_candidate_snapshot(uuid) TO service_role;

-- Service-only comparison; the caller supplies the exact server-validated
-- snapshot (never worker input); compare to the owner's pinned snapshot too.
CREATE FUNCTION public.phase2d_shadow_candidate_transition(
 p_action text,p_job uuid,p_worker text,p_request uuid,p_lease uuid,
 p_request_deadline timestamptz,p_window_deadline timestamptz,
 p_snapshot jsonb,p_url_until timestamptz,p_manifest jsonb,p_video_sha text,p_byte_size integer
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER
SET search_path='' SET timezone='UTC' SET lock_timeout='100ms' AS $$
DECLARE
 j public.phase2d_shadow_candidate_job%ROWTYPE;
 fresh jsonb;
 now_at timestamptz;
 deadline timestamptz;
BEGIN
 SELECT * INTO STRICT j FROM public.phase2d_shadow_candidate_job
 WHERE singleton AND id=p_job AND worker_fingerprint=p_worker FOR UPDATE NOWAIT;
 IF p_action='revoke' THEN
  IF j.state NOT IN ('pending','granted','delivered') THEN RETURN NULL; END IF;
  UPDATE public.phase2d_shadow_candidate_job SET state='revoked',revoked_at=clock_timestamp() WHERE id=j.id;
  RETURN jsonb_build_object('state','revoked');
 END IF;
 IF p_action IS NULL OR p_action NOT IN ('claim','seal','complete') OR p_request IS NULL OR p_lease IS NULL
 OR p_request_deadline IS NULL OR p_window_deadline IS DISTINCT FROM j.expires_at
 OR p_snapshot IS DISTINCT FROM j.expected_snapshot THEN RETURN NULL; END IF;
 IF (p_action='claim' AND j.state<>'pending') OR (p_action='seal' AND j.state<>'granted')
 OR (p_action='complete' AND j.state<>'delivered') THEN RETURN NULL; END IF;
 fresh:=private.phase2d_shadow_candidate_snapshot(j.clip_id);
 IF fresh IS NULL OR fresh IS DISTINCT FROM p_snapshot THEN RETURN NULL; END IF;
 now_at:=clock_timestamp();
 deadline:=least(j.expires_at,(fresh->>'sourceUntil')::timestamptz,(fresh->>'authorityUntil')::timestamptz);
 IF now_at<j.not_before OR now_at>=deadline OR p_request_deadline<=now_at OR p_request_deadline>now_at+interval '60 seconds' THEN RETURN NULL; END IF;
 IF p_action='claim' THEN
  IF p_url_until IS NOT NULL OR p_manifest IS NOT NULL OR p_video_sha IS NOT NULL OR p_byte_size IS NOT NULL OR deadline<=now_at+interval '1 minute' THEN RETURN NULL; END IF;
  deadline:=least(deadline,now_at+interval '3 minutes');
  UPDATE public.phase2d_shadow_candidate_job SET state='granted',claim_request_id=p_request,lease_id=p_lease,lease_until=deadline WHERE id=j.id;
  RETURN jsonb_build_object('state','granted','jobId',j.id,'leaseId',p_lease,'organizationId',fresh->'organizationId','cameraId',fresh->'cameraId',
    'clipId',fresh->'clipId','sha256',fresh->'sha256','byteSize',fresh->'byteSize','etag',fresh->'etag','requestedDurationSeconds',extract(epoch from (fresh->>'requestedEndAt')::timestamptz-(fresh->>'requestedStartAt')::timestamptz),'leaseUntil',deadline,'sourceUntil',fresh->'sourceUntil','authorityUntil',fresh->'authorityUntil');
 END IF;
 IF j.lease_id IS DISTINCT FROM p_lease OR j.lease_until IS NULL OR j.lease_until<=now_at THEN RETURN NULL; END IF;
 IF p_action='seal' THEN
  IF j.claim_request_id IS DISTINCT FROM p_request OR p_url_until IS NULL OR p_url_until<=now_at
  OR p_url_until>least(deadline,j.lease_until,now_at+interval '60 seconds')
  OR p_manifest IS NOT NULL OR p_video_sha IS NOT NULL OR p_byte_size IS NOT NULL THEN RETURN NULL; END IF;
  UPDATE public.phase2d_shadow_candidate_job SET state='delivered',delivered_at=now_at,url_until=p_url_until WHERE id=j.id;
  RETURN jsonb_build_object('state','delivered');
 END IF;
 IF p_request=j.claim_request_id OR p_url_until IS NOT NULL OR p_manifest IS DISTINCT FROM fresh->'gallery'
 OR p_video_sha IS DISTINCT FROM fresh->>'sha256' OR p_byte_size IS DISTINCT FROM (fresh->>'byteSize')::int THEN RETURN NULL; END IF;
 UPDATE public.phase2d_shadow_candidate_job SET state='verified',result_request_id=p_request,verified_at=now_at WHERE id=j.id;
 RETURN jsonb_build_object('state','verified');
EXCEPTION WHEN no_data_found OR too_many_rows OR lock_not_available THEN RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.phase2d_shadow_candidate_transition(text,uuid,text,uuid,uuid,timestamptz,timestamptz,jsonb,timestamptz,jsonb,text,integer) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.phase2d_shadow_candidate_transition(text,uuid,text,uuid,uuid,timestamptz,timestamptz,jsonb,timestamptz,jsonb,text,integer) TO service_role;
