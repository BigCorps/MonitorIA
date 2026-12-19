-- Stage 2 of #378: source isolation for current fiscal readers.
-- Exact existing signatures and grants retained; only join/scope predicates change.
-- Old UNIQUE constraint remains in place. No module is activated by this migration.
begin;
set local lock_timeout = '2s';
set local statement_timeout = '30s';

CREATE OR REPLACE FUNCTION public.android_pdv_sale_recovery_policy(p_agent_id uuid, p_organization_id uuid, p_site_id uuid, p_camera_ids uuid[])
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$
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
 WHERE r.organization_id=p_organization_id AND r.agent_id=p_agent_id AND r.local_module_id IS NULL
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
 WHERE r.organization_id=p_organization_id AND r.agent_id=p_agent_id AND r.local_module_id IS NULL
 AND r.requested_end_at>=s.started_at
 AND r.requested_start_at>=now()-interval '35 minutes'
 AND r.expires_at>now()
 AND ((r.status IN ('pending','retry') AND r.attempts<5)
      OR (r.status='claimed' AND r.lease_expires_at>now())))
 -- Throttle exceptional uploaded-media recovery even for sales captured
 -- during the current session, not only sales from before a restart.
 AND NOT EXISTS(SELECT 1 FROM public.pdv_sale_clips r JOIN sessions s ON s.camera_id=r.camera_id
 WHERE r.organization_id=p_organization_id AND r.agent_id=p_agent_id AND r.local_module_id IS NULL
 AND r.attempts>5 AND r.updated_at>now()-interval '2 minutes'
 AND r.status IN ('claimed','retry','ready','unavailable'))
 AND NOT EXISTS(SELECT 1 FROM public.pdv_sale_clips r JOIN sessions s ON s.camera_id=r.camera_id
 WHERE r.organization_id=p_organization_id AND r.agent_id=p_agent_id AND r.local_module_id IS NULL AND r.requested_end_at<s.started_at
 AND r.attempts>0 AND r.updated_at>now()-interval '2 minutes' AND r.status IN ('claimed','retry','ready','unavailable'))
 )
$function$;

CREATE OR REPLACE FUNCTION private.aviso_materialize_pdv_item_differences(p_limit integer DEFAULT 50)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET lock_timeout TO '2s'
AS $function$
DECLARE inserted integer;
BEGIN
 PERFORM private.require_monitoria_service_role();
 IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION 'scan_limit_invalid'; END IF;
 IF NOT coalesce((SELECT delivery_enabled FROM private.aviso_runtime WHERE singleton),false) THEN RETURN 0; END IF;
 INSERT INTO public.intelligent_alerts(
   organization_id,site_id,camera_id,alert_code,severity,status,dedupe_key,title,summary,
   confidence,reason,threshold,recommendation,condition,evidence_event_ids,
   source_entity_type,source_entity_id,observed_at,first_observed_at,last_observed_at,
   last_evaluated_at,created_at,updated_at)
 SELECT c.organization_id,cam.site_id,c.camera_id,'pdv_item_difference','info','open',
   'pdv_item_difference:'||md5(c.organization_id::text||'|'||c.branch_code||'|'||upper(c.terminal_id)||'|'||c.sale_id),
   'Possível diferença entre produtos observados e registrados no caixa',
   'Possível inconsistência — revisar vídeo. '||
   coalesce(nullif(left(trim(z.name),60),''),'Caixa '||right(c.terminal_id,4))||' · '||
   to_char(s.received_at AT TIME ZONE tz.name,'DD/MM HH24:MI')||'. Caixa: '||
   CASE WHEN s.registered_units=1 THEN '1 unidade registrada' ELSE trunc(s.registered_units)::bigint::text||' unidades registradas' END||
   '. IA: até '||estimate.items::text||
   CASE WHEN estimate.items=1 THEN ' possível produto observado' ELSE ' possíveis produtos observados' END||'. '||
   CASE WHEN (c.part_count>1 OR c.analysis_counter_visible_items IS NOT NULL OR coalesce(c.analysis_count_limited,true))
     THEN 'A estimativa visual é parcial e não comprova diferença.'
     ELSE 'A estimativa visual é indicativa e não comprova diferença.' END||
   CASE WHEN s.has_item_cancellation OR s.cancelled_units>0
     THEN ' Venda com item cancelado: produtos cancelados podem aparecer nas imagens.' ELSE '' END,
   0.50,
   'Estimativa visual de produtos maior que as unidades registradas no PDV; sujeita a revisão humana.',
   jsonb_build_object('rule','visual_estimate_greater_than_fiscal_units','singlePartOnly',false),
   'Revise o vídeo da venda antes de qualquer conclusão. A estimativa visual não comprova diferença.',
   jsonb_build_object('saleClipId',c.id,'fiscalUnits',trunc(s.registered_units)::bigint,
     'possibleItems',estimate.items,'partialEvidence',(c.part_count>1 OR c.analysis_counter_visible_items IS NOT NULL OR coalesce(c.analysis_count_limited,true)),
     'hasItemCancellation',(s.has_item_cancellation OR s.cancelled_units>0),
     'pushDetail','Revisar vídeo; estimativa que não comprova diferença. '||
       coalesce(nullif(left(trim(z.name),40),''),'Caixa '||right(c.terminal_id,4))||' · '||
       to_char(s.received_at AT TIME ZONE tz.name,'HH24:MI')||': caixa '||trunc(s.registered_units)::bigint::text||
       ' un., IA até '||estimate.items::text||' possíveis produtos.',
     'requiresHumanReview',true,'additionalModelCalls',0),
   '{}'::uuid[],'pdv_sale_clip',c.id,
   c.analysis_saved_at,c.analysis_saved_at,c.analysis_saved_at,
   clock_timestamp(),clock_timestamp(),clock_timestamp()
 FROM public.pdv_sale_clips c
 JOIN public.pdv_legal_sale_records s ON s.organization_id=c.organization_id AND c.local_module_id IS NULL
   AND s.branch_code=c.branch_code AND s.terminal_id=c.terminal_id AND s.sale_id=c.sale_id
 JOIN public.cameras cam ON cam.id=c.camera_id AND cam.organization_id=c.organization_id
   AND cam.pairing_status='paired'
 JOIN public.camera_entitlements ent ON ent.camera_id=c.camera_id AND ent.organization_id=c.organization_id
   AND ent.monitoring_allowed=true AND (ent.capture_ends_at IS NULL OR ent.capture_ends_at>clock_timestamp())
 JOIN public.pdv_legal_camera_bindings b ON b.organization_id=c.organization_id AND b.camera_id=c.camera_id
   AND b.branch_code=c.branch_code AND upper(b.terminal_id)=upper(c.terminal_id)
   AND b.zone_id=c.zone_id AND b.status='draft'
 JOIN public.pdv_legal_connections conn ON conn.organization_id=c.organization_id AND conn.status='paused'
 JOIN public.pdv_legal_read_budgets budget ON budget.organization_id=c.organization_id AND budget.enabled=true
 JOIN public.pdv_legal_sync_checkpoints cp ON cp.organization_id=c.organization_id
   AND cp.branch_code=c.branch_code AND cp.status='enabled'
 LEFT JOIN public.camera_zones z ON z.id=c.zone_id AND z.organization_id=c.organization_id
 LEFT JOIN public.sites site ON site.id=cam.site_id AND site.organization_id=c.organization_id
 LEFT JOIN public.pdv_customer_visibility_floors floor ON floor.organization_id=c.organization_id
 CROSS JOIN LATERAL (SELECT CASE WHEN site.timezone IS NOT NULL AND EXISTS(
     SELECT 1 FROM pg_catalog.pg_timezone_names n WHERE n.name=site.timezone)
   THEN site.timezone ELSE 'America/Sao_Paulo' END AS name) tz
 CROSS JOIN LATERAL (SELECT private.pdv_receipt_review_estimate(c.id) AS items) estimate
 WHERE c.status='ready' AND c.expires_at>clock_timestamp()
   -- The selected source clip has the maximum observed quantity. Do not sum parts.
   AND greatest(c.analysis_counter_visible_items,CASE WHEN c.part_count=1 THEN c.analysis_probable_items END)=estimate.items
   AND estimate.items BETWEEN 1 AND 100
   AND c.analysis_saved_at BETWEEN clock_timestamp()-interval '15 minutes' AND clock_timestamp()+interval '1 minute'
   AND s.is_reversed=false AND s.has_payment_record=true
   -- Same identifier formats the dashboard accepts for a connected terminal.
   AND c.branch_code ~ '^[1-9][0-9]{0,9}$' AND c.terminal_id ~ '^[A-F0-9]{12}$'
   -- Server-environment authorization mirror: fresh, enabled, exact terminal.
   AND private.aviso_pdv_terminal_authorized(c.organization_id,c.branch_code,c.terminal_id,true)
   AND s.registered_units BETWEEN 0 AND 1000 AND s.registered_units=trunc(s.registered_units)
   AND s.cancelled_units>=0
   -- Strictly MORE products seen than registered; never fewer or equal.
   AND estimate.items > s.registered_units +
     CASE WHEN s.has_item_cancellation OR s.cancelled_units>0 THEN ceil(s.cancelled_units) ELSE 0 END
   AND s.received_at BETWEEN clock_timestamp()-interval '6 hours' AND clock_timestamp()+interval '1 minute'
   AND (floor.visible_from IS NULL OR (s.received_at>=floor.visible_from AND s.opened_at>=floor.visible_from))
   -- Fail closed when two bindings map the same branch+terminal.
   AND NOT EXISTS (SELECT 1 FROM public.pdv_legal_camera_bindings other
     WHERE other.organization_id=b.organization_id AND other.branch_code=b.branch_code
       AND upper(other.terminal_id)=upper(b.terminal_id) AND other.id<>b.id)
   AND EXISTS (SELECT 1 FROM public.aviso_rules r WHERE r.organization_id=c.organization_id
     AND r.alert_code='pdv_item_difference' AND r.source_kind='intelligent'
     AND r.channel IN ('push','whatsapp','sms') AND r.status='active'
     AND (r.camera_scope='all' OR (r.camera_scope='camera' AND r.camera_id=c.camera_id))
     -- No retroactive notice: both the sale and its analysis follow activation.
     AND s.received_at>=greatest(r.created_at,coalesce(r.activated_at,r.created_at))
     AND c.analysis_saved_at>=greatest(r.created_at,coalesce(r.activated_at,r.created_at)))
   AND NOT EXISTS (SELECT 1 FROM public.intelligent_alerts a WHERE a.organization_id=c.organization_id
     AND a.alert_code='pdv_item_difference'
     AND a.dedupe_key='pdv_item_difference:'||md5(c.organization_id::text||'|'||c.branch_code||'|'||upper(c.terminal_id)||'|'||c.sale_id))
 ORDER BY c.analysis_saved_at,c.id LIMIT p_limit
 ON CONFLICT DO NOTHING;
 GET DIAGNOSTICS inserted=ROW_COUNT;
 RETURN inserted;
END $function$;

CREATE OR REPLACE FUNCTION private.aviso_pdv_enqueue_block(p_rule uuid, p_source uuid, p_org uuid)
 RETURNS text
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
 SELECT CASE
  WHEN NOT EXISTS(SELECT 1 FROM public.intelligent_alerts a WHERE a.id=p_source AND a.organization_id=p_org
    AND a.alert_code='pdv_item_difference') THEN NULL
  WHEN r.channel<>'push' AND NOT coalesce((SELECT g.enabled FROM private.aviso_pdv_paid_channels g WHERE g.singleton),false)
    THEN 'paid_off'
  WHEN NOT EXISTS(SELECT 1 FROM public.intelligent_alerts a
    JOIN public.pdv_sale_clips c ON c.id=a.source_entity_id AND c.organization_id=a.organization_id
    JOIN public.pdv_legal_sale_records s ON s.organization_id=c.organization_id AND c.local_module_id IS NULL AND s.branch_code=c.branch_code
      AND s.terminal_id=c.terminal_id AND s.sale_id=c.sale_id
    WHERE a.id=p_source AND a.organization_id=p_org
      AND s.received_at>=greatest(r.created_at,coalesce(r.activated_at,r.created_at))) THEN 'source_stale'
  ELSE NULL END
 FROM public.aviso_rules r WHERE r.id=p_rule AND r.organization_id=p_org
$function$;

CREATE OR REPLACE FUNCTION private.aviso_pdv_sale_evidence(p_source uuid, p_org uuid, p_require_fresh boolean)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
 SELECT jsonb_build_object('branchCode',c.branch_code,'terminalId',c.terminal_id,
   'saleId',c.sale_id,'receivedAt',s.received_at)
 FROM public.intelligent_alerts a
 JOIN public.pdv_sale_clips c ON c.id=a.source_entity_id AND c.organization_id=a.organization_id
   AND c.camera_id=a.camera_id
 JOIN public.pdv_legal_sale_records s ON s.organization_id=c.organization_id AND c.local_module_id IS NULL
   AND s.branch_code=c.branch_code AND s.terminal_id=c.terminal_id AND s.sale_id=c.sale_id
 WHERE a.id=p_source AND a.organization_id=p_org AND a.alert_code='pdv_item_difference'
   AND a.source_entity_type='pdv_sale_clip'
   AND private.pdv_receipt_review_estimate(c.id) IS NOT NULL AND c.status='ready' AND c.expires_at>clock_timestamp()
   AND s.received_at IS NOT NULL AND s.is_reversed=false
   AND private.aviso_pdv_terminal_authorized(c.organization_id,c.branch_code,c.terminal_id,p_require_fresh)
 LIMIT 1
$function$;

CREATE OR REPLACE FUNCTION private.pdv_receipt_review_estimate(p_clip uuid)
 RETURNS integer
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
 SELECT CASE WHEN count(*)=a.part_count AND count(DISTINCT c.part_index)=a.part_count
   AND min(c.part_index)=0 AND max(c.part_index)=a.part_count-1
   AND bool_and(c.part_count=a.part_count AND c.status='ready' AND c.expires_at>statement_timestamp())
   THEN max(greatest(c.analysis_counter_visible_items,CASE WHEN a.part_count=1 THEN c.analysis_probable_items END))
   ELSE NULL END
 FROM public.pdv_sale_clips a JOIN public.pdv_sale_clips c ON
   c.organization_id=a.organization_id AND c.branch_code=a.branch_code AND c.terminal_id=a.terminal_id
   AND c.sale_id=a.sale_id AND c.camera_id=a.camera_id AND c.zone_id=a.zone_id
   AND c.local_module_id IS NOT DISTINCT FROM a.local_module_id
 WHERE a.id=p_clip AND a.part_count BETWEEN 1 AND 8
 GROUP BY a.part_count
$function$;

CREATE OR REPLACE FUNCTION public.pdv_v4_multipart_candidates(p_org uuid, p_agent uuid, p_camera uuid, p_limit integer DEFAULT 24)
 RETURNS TABLE(anchor_id uuid)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
 select a.id from public.pdv_sale_clips a
 where a.organization_id=p_org and a.agent_id=p_agent and a.camera_id=p_camera
 and a.local_module_id is null and a.part_index=0 and a.part_count between 2 and 8
 and a.status='ready' and a.expires_at>now() and not a.visual_submitted
 and not exists(select 1 from public.pdv_v4_multipart_results r where r.anchor_id=a.id)
 and (select count(*) from public.pdv_sale_clips c where c.organization_id=a.organization_id and c.local_module_id is null
   and c.branch_code=a.branch_code and c.terminal_id=a.terminal_id and c.sale_id=a.sale_id)=a.part_count
 and not exists(select 1 from public.pdv_sale_clips c where c.organization_id=a.organization_id and c.local_module_id is null
   and c.branch_code=a.branch_code and c.terminal_id=a.terminal_id and c.sale_id=a.sale_id
   and (c.agent_id<>a.agent_id or c.camera_id<>a.camera_id or c.zone_id<>a.zone_id or c.part_count<>a.part_count
    or c.part_index<0 or c.part_index>=a.part_count or c.status<>'ready' or c.expires_at<=now()
    or c.visual_submitted or c.content_sha256 is null or c.byte_size is null
    or c.actual_duration_seconds is null))
 order by a.expires_at,a.requested_start_at,a.id limit greatest(1,least(p_limit,60));
$function$;

commit;
