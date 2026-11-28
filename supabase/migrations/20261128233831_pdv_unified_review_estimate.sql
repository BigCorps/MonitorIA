BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='30s';
ALTER TABLE public.pdv_sale_clips ADD COLUMN analysis_excluded_object_kinds text[]
 CHECK (analysis_excluded_object_kinds <@ ARRAY['phone','payment_card','keys','wallet','payment_terminal','receipt','personal_object']::text[] AND cardinality(analysis_excluded_object_kinds)<=7);

-- Shared, fail-closed review estimate. All clip parts must be available.
CREATE FUNCTION private.pdv_receipt_review_estimate(p_clip uuid)
RETURNS integer LANGUAGE sql STABLE SET search_path='' AS $$
 SELECT CASE WHEN count(*)=a.part_count AND count(DISTINCT c.part_index)=a.part_count
   AND min(c.part_index)=0 AND max(c.part_index)=a.part_count-1
   AND bool_and(c.part_count=a.part_count AND c.status='ready' AND c.expires_at>statement_timestamp())
   THEN max(greatest(c.analysis_counter_visible_items,CASE WHEN a.part_count=1 THEN c.analysis_probable_items END))
   ELSE NULL END
 FROM public.pdv_sale_clips a JOIN public.pdv_sale_clips c ON
   c.organization_id=a.organization_id AND c.branch_code=a.branch_code AND c.terminal_id=a.terminal_id
   AND c.sale_id=a.sale_id AND c.camera_id=a.camera_id AND c.zone_id=a.zone_id
 WHERE a.id=p_clip AND a.part_count BETWEEN 1 AND 8
 GROUP BY a.part_count
$$;
REVOKE ALL ON FUNCTION private.pdv_receipt_review_estimate(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION private.pdv_receipt_review_estimate(uuid) TO service_role;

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
 JOIN public.pdv_legal_sale_records s ON s.organization_id=c.organization_id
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
 JOIN public.pdv_legal_sale_records s ON s.organization_id=c.organization_id
   AND s.branch_code=c.branch_code AND s.terminal_id=c.terminal_id AND s.sale_id=c.sale_id
 WHERE a.id=p_source AND a.organization_id=p_org AND a.alert_code='pdv_item_difference'
   AND a.source_entity_type='pdv_sale_clip'
   AND private.pdv_receipt_review_estimate(c.id) IS NOT NULL AND c.status='ready' AND c.expires_at>clock_timestamp()
   AND s.received_at IS NOT NULL AND s.is_reversed=false
   AND private.aviso_pdv_terminal_authorized(c.organization_id,c.branch_code,c.terminal_id,p_require_fresh)
 LIMIT 1
$function$;
-- Keep all authorization, opt-in, deduplication, channel and freshness gates.
COMMIT;
