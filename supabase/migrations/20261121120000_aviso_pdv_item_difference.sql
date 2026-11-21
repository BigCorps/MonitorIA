-- Avisos: "Possível diferença entre produtos observados e registrados no caixa".
--
-- Backend only, OFF by default. Nothing is created, activated, backfilled or
-- sent by this migration. A notice candidate is materialized ONLY when:
--   * Avisos delivery is enabled (private.aviso_runtime.delivery_enabled);
--   * the organization voluntarily created an ACTIVE Push/WhatsApp rule for
--     this kind (scoped to all cameras or to the sale's camera);
--   * the fiscal sale AND its visual analysis both happened after that rule's
--     creation/activation (no retroactive notices) and the analysis is fresh;
--   * the persisted visual estimate of ONE ready, unexpired, single-part clip
--     of that exact receipt is strictly GREATER than the net fiscal units
--     (plus cancelled units, which may legitimately appear on camera).
-- Reversed sales, sales without a payment record, fractional/invalid units,
-- multi-part videos (possible double counting), missing/expired videos,
-- inactive bindings/terminals/entitlements and pre-cutoff sales are excluded.
-- It never calls an AI model, never copies media and never extends retention:
-- the only evidence is the existing receipt clip, revalidated before sending
-- and before the receipt link is opened. One notice per fiscal receipt.
-- Existing enqueue/claim/revalidate guards (membership, opt-in recipient,
-- verified device or verified WhatsApp consent, credits, daily limit,
-- cooldown, freshness, idempotency) are reused unchanged.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

-- 1. Catalog constraints (lists copied from the installed state, plus one code).
ALTER TABLE public.intelligent_alerts DROP CONSTRAINT intelligent_alerts_alert_code_check;
ALTER TABLE public.intelligent_alerts ADD CONSTRAINT intelligent_alerts_alert_code_check CHECK(alert_code IN (
 'opening_late','closing_missing','reopened_activity','restricted_access','object_removed',
 'equipment_after_hours','queue_excessive','session_long','camera_obstructed','camera_drift',
 'camera_low_quality','process_incomplete','establishment_opened','establishment_closed','probable_child',
 'pdv_item_difference'));
ALTER TABLE public.aviso_rules DROP CONSTRAINT aviso_rules_alert_code_check;
ALTER TABLE public.aviso_rules ADD CONSTRAINT aviso_rules_alert_code_check CHECK(alert_code IN (
 'restricted_access','camera_low_quality','process_incomplete','session_long','object_removed',
 'opening_late','queue_excessive','camera_offline','agent_offline','storage_pressure',
 'clip_failing','analysis_failing','establishment_opened','establishment_closed','probable_child',
 'pdv_item_difference'));
ALTER TABLE public.aviso_rules DROP CONSTRAINT aviso_code_kind;
ALTER TABLE public.aviso_rules ADD CONSTRAINT aviso_code_kind CHECK (
 (source_kind='intelligent' AND alert_code IN ('restricted_access','camera_low_quality',
 'process_incomplete','session_long','object_removed','opening_late','queue_excessive',
 'establishment_opened','establishment_closed','probable_child','pdv_item_difference')) OR
 (source_kind='operational' AND alert_code IN ('camera_offline','agent_offline','storage_pressure','clip_failing','analysis_failing')));
-- Same channels as every other notice: Push (free), WhatsApp and SMS (1 credit
-- each, verified phone + consent). The paid channels reuse the approved
-- template monitoria_aviso_operacional_v1 and the existing gateway contract;
-- paid sends of this kind start only after the coordinated release switch
-- private.aviso_pdv_paid_channels (below) is opened, once minhAi is live.

-- Paid channels (WhatsApp/SMS) of THIS kind are released by ONE operator
-- switch in the coordinated publication, after the minhAi gateway that
-- accepts 'pdv_item_difference' is live. Until then no paid dispatch is
-- enqueued (no credit reserved). Push never depends on it; other kinds never
-- read it. Opening: UPDATE private.aviso_pdv_paid_channels SET enabled=true.
CREATE TABLE private.aviso_pdv_paid_channels(
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 enabled boolean NOT NULL DEFAULT false,
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp());
INSERT INTO private.aviso_pdv_paid_channels(singleton) VALUES(true);
REVOKE ALL ON private.aviso_pdv_paid_channels FROM PUBLIC,anon,authenticated;

-- 2. Idempotency: one notice candidate per fiscal receipt, forever.
CREATE UNIQUE INDEX intelligent_alerts_pdv_item_difference_once
 ON public.intelligent_alerts(organization_id,dedupe_key) WHERE alert_code='pdv_item_difference';
-- Bounded freshness scan over recently analyzed single-part receipt clips.
CREATE INDEX pdv_sale_clips_recent_single_analysis
 ON public.pdv_sale_clips(analysis_saved_at)
 WHERE part_count=1 AND status='ready' AND analysis_probable_items IS NOT NULL;

-- 2b. PDV authorization mirror (fail closed). PDV_LEGAL_MONITORING_ENABLED,
-- PDV_LEGAL_PILOT_ORGANIZATION_ID and PDV_LEGAL_VERIFIED_TERMINALS_JSON exist
-- only in the server environment. The Avisos cron (the only producer and
-- sender of these notices) publishes them here every cycle through a
-- service_role RPC. Generation and delivery of THIS kind require a fresh,
-- enabled snapshot that contains the exact terminal; a missing, disabled or
-- stale snapshot blocks it. No other notice kind reads this state.
CREATE TABLE private.aviso_pdv_authorization_state(
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 monitoring_enabled boolean NOT NULL DEFAULT false,
 synced_at timestamptz NULL);
INSERT INTO private.aviso_pdv_authorization_state(singleton) VALUES(true);
CREATE TABLE private.aviso_pdv_authorized_terminals(
 organization_id uuid NOT NULL,
 branch_code text NOT NULL CHECK(branch_code ~ '^[1-9][0-9]{0,9}$'),
 terminal_id text NOT NULL CHECK(terminal_id ~ '^[A-F0-9]{12}$'),
 PRIMARY KEY(organization_id,branch_code,terminal_id));
REVOKE ALL ON private.aviso_pdv_authorization_state FROM PUBLIC,anon,authenticated;
REVOKE ALL ON private.aviso_pdv_authorized_terminals FROM PUBLIC,anon,authenticated;

CREATE FUNCTION public.aviso_pdv_sync_authorization(p_enabled boolean, p_terminals jsonb) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET lock_timeout='2s' AS $$
DECLARE n integer;
BEGIN
 PERFORM private.require_monitoria_service_role();
 IF p_enabled IS NULL OR p_terminals IS NULL OR jsonb_typeof(p_terminals)<>'array'
  OR jsonb_array_length(p_terminals)>2000 THEN RAISE EXCEPTION 'pdv_authorization_invalid'; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_terminals) t WHERE jsonb_typeof(t)<>'object'
   OR coalesce(t->>'organizationId','') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
   OR coalesce(t->>'branchCode','') !~ '^[1-9][0-9]{0,9}$'
   OR coalesce(t->>'terminalId','') !~ '^[A-F0-9]{12}$')
 THEN RAISE EXCEPTION 'pdv_authorization_invalid'; END IF;
 -- Atomic replacement: revocations take effect in the same transaction.
 PERFORM 1 FROM private.aviso_pdv_authorization_state WHERE singleton FOR UPDATE;
 DELETE FROM private.aviso_pdv_authorized_terminals WHERE true;
 IF p_enabled THEN
  INSERT INTO private.aviso_pdv_authorized_terminals(organization_id,branch_code,terminal_id)
  SELECT DISTINCT (t->>'organizationId')::uuid,t->>'branchCode',t->>'terminalId'
  FROM jsonb_array_elements(p_terminals) t;
 END IF;
 GET DIAGNOSTICS n=ROW_COUNT;
 UPDATE private.aviso_pdv_authorization_state
  SET monitoring_enabled=p_enabled,synced_at=clock_timestamp() WHERE singleton;
 RETURN CASE WHEN p_enabled THEN n ELSE 0 END;
END $$;
REVOKE ALL ON FUNCTION public.aviso_pdv_sync_authorization(boolean,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.aviso_pdv_sync_authorization(boolean,jsonb) TO service_role;

-- p_require_fresh: generation and delivery demand a snapshot <= 5 minutes old.
-- Receipt links only require current membership; the sale page re-checks env.
CREATE FUNCTION private.aviso_pdv_terminal_authorized(p_org uuid, p_branch text, p_terminal text, p_require_fresh boolean)
RETURNS boolean LANGUAGE sql STABLE SET search_path='' AS $$
 SELECT EXISTS(SELECT 1 FROM private.aviso_pdv_authorization_state st
   JOIN private.aviso_pdv_authorized_terminals t ON t.organization_id=p_org
     AND t.branch_code=p_branch AND t.terminal_id=p_terminal
   WHERE st.singleton AND st.monitoring_enabled AND st.synced_at IS NOT NULL
     AND (NOT p_require_fresh OR st.synced_at BETWEEN clock_timestamp()-interval '5 minutes' AND clock_timestamp()+interval '1 minute'))
$$;
REVOKE ALL ON FUNCTION private.aviso_pdv_terminal_authorized(uuid,text,text,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION private.aviso_pdv_terminal_authorized(uuid,text,text,boolean) TO service_role;

-- 3. Evidence of a PDV notice: the SAME ready, unexpired receipt clip of the
-- SAME organization and camera. Returns only the fiscal key needed to open
-- the authorized sale page; never media paths, amounts or personal data.
CREATE FUNCTION private.aviso_pdv_sale_evidence(p_source uuid, p_org uuid, p_require_fresh boolean)
RETURNS jsonb LANGUAGE sql STABLE SET search_path='' AS $$
 SELECT jsonb_build_object('branchCode',c.branch_code,'terminalId',c.terminal_id,
   'saleId',c.sale_id,'receivedAt',s.received_at)
 FROM public.intelligent_alerts a
 JOIN public.pdv_sale_clips c ON c.id=a.source_entity_id AND c.organization_id=a.organization_id
   AND c.camera_id=a.camera_id
 JOIN public.pdv_legal_sale_records s ON s.organization_id=c.organization_id
   AND s.branch_code=c.branch_code AND s.terminal_id=c.terminal_id AND s.sale_id=c.sale_id
 WHERE a.id=p_source AND a.organization_id=p_org AND a.alert_code='pdv_item_difference'
   AND a.source_entity_type='pdv_sale_clip'
   AND c.part_count=1 AND c.status='ready' AND c.expires_at>clock_timestamp()
   AND s.received_at IS NOT NULL AND s.is_reversed=false
   AND private.aviso_pdv_terminal_authorized(c.organization_id,c.branch_code,c.terminal_id,p_require_fresh)
 LIMIT 1
$$;
REVOKE ALL ON FUNCTION private.aviso_pdv_sale_evidence(uuid,uuid,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION private.aviso_pdv_sale_evidence(uuid,uuid,boolean) TO service_role;

-- Short, data-minimal Push text built at materialization with the caveat
-- first (terminal label, time, fiscal units, visual estimate; < 200 chars).
-- NULL for every other notice kind.
CREATE FUNCTION private.aviso_pdv_notice_detail(p_kind text, p_source uuid, p_org uuid)
RETURNS text LANGUAGE sql STABLE SET search_path='' AS $$
 SELECT a.condition->>'pushDetail' FROM public.intelligent_alerts a
 WHERE p_kind='intelligent' AND a.id=p_source AND a.organization_id=p_org
   AND a.alert_code='pdv_item_difference'
$$;
REVOKE ALL ON FUNCTION private.aviso_pdv_notice_detail(text,uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION private.aviso_pdv_notice_detail(text,uuid,uuid) TO service_role;

-- Per-rule eligibility of a PDV notice at enqueue time: the SALE must follow
-- THIS rule's creation/activation (not just any rule's), and paid channels
-- require the coordinated release switch. Returns an existing scan skip code.
CREATE FUNCTION private.aviso_pdv_enqueue_block(p_rule uuid, p_source uuid, p_org uuid)
RETURNS text LANGUAGE sql STABLE SET search_path='' AS $$
 SELECT CASE
  WHEN NOT EXISTS(SELECT 1 FROM public.intelligent_alerts a WHERE a.id=p_source AND a.organization_id=p_org
    AND a.alert_code='pdv_item_difference') THEN NULL
  WHEN r.channel<>'push' AND NOT coalesce((SELECT g.enabled FROM private.aviso_pdv_paid_channels g WHERE g.singleton),false)
    THEN 'paid_off'
  WHEN NOT EXISTS(SELECT 1 FROM public.intelligent_alerts a
    JOIN public.pdv_sale_clips c ON c.id=a.source_entity_id AND c.organization_id=a.organization_id
    JOIN public.pdv_legal_sale_records s ON s.organization_id=c.organization_id AND s.branch_code=c.branch_code
      AND s.terminal_id=c.terminal_id AND s.sale_id=c.sale_id
    WHERE a.id=p_source AND a.organization_id=p_org
      AND s.received_at>=greatest(r.created_at,coalesce(r.activated_at,r.created_at))) THEN 'source_stale'
  ELSE NULL END
 FROM public.aviso_rules r WHERE r.id=p_rule AND r.organization_id=p_org
$$;
REVOKE ALL ON FUNCTION private.aviso_pdv_enqueue_block(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION private.aviso_pdv_enqueue_block(uuid,uuid,uuid) TO service_role;

-- Send-time revalidation of the paid release switch. TRUE for Push and for
-- every other notice kind; for WhatsApp/SMS of this kind, TRUE only while
-- private.aviso_pdv_paid_channels is open. Used before reserving a credit
-- (claim) and right before the provider call (begin_send). Reconciliation of
-- already transmitted messages never calls it.
CREATE FUNCTION private.aviso_pdv_paid_allowed(p_dispatch uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path='' AS $$
 SELECT NOT EXISTS(SELECT 1 FROM public.aviso_dispatches d
   JOIN public.intelligent_alerts a ON a.id=d.source_id AND a.organization_id=d.organization_id
   WHERE d.id=p_dispatch AND d.channel<>'push' AND d.source_kind='intelligent'
     AND a.alert_code='pdv_item_difference')
  OR coalesce((SELECT g.enabled FROM private.aviso_pdv_paid_channels g WHERE g.singleton),false)
$$;
REVOKE ALL ON FUNCTION private.aviso_pdv_paid_allowed(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION private.aviso_pdv_paid_allowed(uuid) TO service_role;

-- 4. Materializer. Mirrors the dashboard visibility gates of
-- loadPdvMonitoringSales (connection, read budget, enabled branch checkpoint,
-- unique active binding of branch+terminal, paired camera, valid entitlement,
-- customer visibility floor). The sale page re-authorizes everything again.
CREATE FUNCTION private.aviso_materialize_pdv_item_differences(p_limit integer DEFAULT 50) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET lock_timeout='2s' AS $$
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
   '. IA: até '||c.analysis_probable_items::text||
   CASE WHEN c.analysis_probable_items=1 THEN ' possível produto observado' ELSE ' possíveis produtos observados' END||'. '||
   CASE WHEN coalesce(c.analysis_count_limited,true)
     THEN 'A estimativa visual é parcial e não comprova diferença.'
     ELSE 'A estimativa visual é indicativa e não comprova diferença.' END||
   CASE WHEN s.has_item_cancellation OR s.cancelled_units>0
     THEN ' Venda com item cancelado: produtos cancelados podem aparecer nas imagens.' ELSE '' END,
   0.50,
   'Estimativa visual de produtos maior que as unidades registradas no PDV; sujeita a revisão humana.',
   jsonb_build_object('rule','visual_estimate_greater_than_fiscal_units','singlePartOnly',true),
   'Revise o vídeo da venda antes de qualquer conclusão. A estimativa visual não comprova diferença.',
   jsonb_build_object('saleClipId',c.id,'fiscalUnits',trunc(s.registered_units)::bigint,
     'possibleItems',c.analysis_probable_items,'partialEvidence',coalesce(c.analysis_count_limited,true),
     'hasItemCancellation',(s.has_item_cancellation OR s.cancelled_units>0),
     'pushDetail','Revisar vídeo; estimativa que não comprova diferença. '||
       coalesce(nullif(left(trim(z.name),40),''),'Caixa '||right(c.terminal_id,4))||' · '||
       to_char(s.received_at AT TIME ZONE tz.name,'HH24:MI')||': caixa '||trunc(s.registered_units)::bigint::text||
       ' un., IA até '||c.analysis_probable_items::text||' possíveis produtos.',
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
 WHERE c.part_index=0 AND c.part_count=1 AND c.status='ready' AND c.expires_at>clock_timestamp()
   AND c.analysis_probable_items BETWEEN 1 AND 100
   AND c.analysis_saved_at BETWEEN clock_timestamp()-interval '15 minutes' AND clock_timestamp()+interval '1 minute'
   AND s.is_reversed=false AND s.has_payment_record=true
   -- Same identifier formats the dashboard accepts for a connected terminal.
   AND c.branch_code ~ '^[1-9][0-9]{0,9}$' AND c.terminal_id ~ '^[A-F0-9]{12}$'
   -- Server-environment authorization mirror: fresh, enabled, exact terminal.
   AND private.aviso_pdv_terminal_authorized(c.organization_id,c.branch_code,c.terminal_id,true)
   AND s.registered_units BETWEEN 0 AND 1000 AND s.registered_units=trunc(s.registered_units)
   AND s.cancelled_units>=0
   -- Strictly MORE products seen than registered; never fewer or equal.
   AND c.analysis_probable_items > s.registered_units +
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
END $$;
REVOKE ALL ON FUNCTION private.aviso_materialize_pdv_item_differences(integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION private.aviso_materialize_pdv_item_differences(integer) TO service_role;

-- 5. Patch installed RPCs at exact anchors; fail closed on any drift.
-- CREATE OR REPLACE through the original definition keeps owner, SECURITY
-- DEFINER, search_path and grants.
DO $patch$
DECLARE definition text; target text; replacement text;
BEGIN
 -- Scanner: materialize the new candidates with the existing ones.
 definition:=pg_get_functiondef('public.aviso_scan(integer)'::regprocedure);
 target:='perform private.aviso_materialize_probable_children(p_limit);';
 IF (length(definition)-length(replace(definition,target,'')))/length(target)<>1 THEN RAISE EXCEPTION 'pdv_notice_scan_patch_target_mismatch'; END IF;
 EXECUTE replace(definition,target,target||E'\n perform private.aviso_materialize_pdv_item_differences(p_limit);');

 -- The periodic alert refresh must not auto-resolve these event notices.
 definition:=pg_get_functiondef('public.refresh_intelligent_alerts_v1()'::regprocedure);
 target:=$$and alert_code NOT IN ('establishment_opened','establishment_closed','probable_child');$$;
 IF (length(definition)-length(replace(definition,target,'')))/length(target)<>1 THEN RAISE EXCEPTION 'pdv_notice_refresh_patch_target_mismatch'; END IF;
 EXECUTE replace(definition,target,$$and alert_code NOT IN ('establishment_opened','establishment_closed','probable_child','pdv_item_difference');$$);

 -- Evidence: a PDV notice is valid only while its receipt clip is.
 definition:=pg_get_functiondef('private.aviso_evidence_valid(text,uuid,uuid,uuid)'::regprocedure);
 target:=$$if p_kind='operational' then return true; end if;$$;
 IF (length(definition)-length(replace(definition,target,'')))/length(target)<>1 THEN RAISE EXCEPTION 'pdv_notice_evidence_patch_target_mismatch'; END IF;
 EXECUTE replace(definition,target,target||$$
 if exists(select 1 from public.intelligent_alerts pa where pa.id=p_source and pa.organization_id=p_org and pa.alert_code='pdv_item_difference') then
  return exists(select 1 from public.intelligent_alerts pa where pa.id=p_source and pa.organization_id=p_org
   and (p_camera is null or pa.camera_id=p_camera)) and private.aviso_pdv_sale_evidence(p_source,p_org,true) is not null;
 end if;$$);

 -- Receipt link: same authenticated recipient/MFA/status checks as before;
 -- for PDV notices return only the fiscal key of a still-valid receipt.
 definition:=pg_get_functiondef('public.aviso_evidence_receipt(uuid,uuid)'::regprocedure);
 target:=' select evidence_ids into ids from private.aviso_outbox where dispatch_id=d.id;';
 IF (length(definition)-length(replace(definition,target,'')))/length(target)<>1 THEN RAISE EXCEPTION 'pdv_notice_receipt_patch_target_mismatch'; END IF;
 EXECUTE replace(definition,target,$$ if d.source_kind='intelligent' and exists(select 1 from public.intelligent_alerts pa
   where pa.id=d.source_id and pa.organization_id=p_org and pa.alert_code='pdv_item_difference') then
  return (select case when x.sale is null then null else jsonb_build_object('eventIds','[]'::jsonb,
    'sourceKind',d.source_kind,'pdvSale',x.sale) end
   from (select private.aviso_pdv_sale_evidence(d.source_id,p_org,false) sale) x);
 end if;
$$||target);

 -- Push text detail (NULL for every other kind; WhatsApp template unchanged).
 definition:=pg_get_functiondef('public.aviso_begin_send(uuid,uuid)'::regprocedure);
 target:=$$'consentReference',q.consent_id)$$;
 IF (length(definition)-length(replace(definition,target,'')))/length(target)<>1 THEN RAISE EXCEPTION 'pdv_notice_begin_send_patch_target_mismatch'; END IF;
 EXECUTE replace(definition,target,$$'consentReference',q.consent_id,
 'detail',private.aviso_pdv_notice_detail(d.source_kind,d.source_id,d.organization_id))$$);


 -- Enqueue (PDV kind only): per-rule "sale after activation" and paid release switch.
 definition:=pg_get_functiondef('public.aviso_enqueue(uuid,uuid,uuid)'::regprocedure);
 target:=$$if not private.aviso_evidence_valid(r.source_kind,p_source,r.organization_id,s.camera_id) then raise exception 'evidence_unavailable'; end if;$$;
 IF (length(definition)-length(replace(definition,target,'')))/length(target)<>1 THEN RAISE EXCEPTION 'pdv_notice_enqueue_patch_target_mismatch'; END IF;
 EXECUTE replace(definition,target,target||$$
 if r.alert_code='pdv_item_difference' and private.aviso_pdv_enqueue_block(r.id,p_source,r.organization_id) is not null then
  raise exception '%',private.aviso_pdv_enqueue_block(r.id,p_source,r.organization_id);
 end if;$$);


 -- Claim: a closed paid switch blocks the dispatch BEFORE any credit reservation,
 -- with its own reason. Blocking is final (a pending row would stall the queue
 -- head); the source stays fresh only 15 minutes anyway.
 definition:=pg_get_functiondef('public.aviso_claim()'::regprocedure);
 target:='if not private.aviso_revalidate(d.id) then';
 IF (length(definition)-length(replace(definition,target,'')))/length(target)<>1 THEN RAISE EXCEPTION 'pdv_notice_claim_patch_target_mismatch'; END IF;
 EXECUTE replace(definition,target,$$if not private.aviso_pdv_paid_allowed(d.id) then
  update public.aviso_dispatches set status='blocked',reason_code='paid_channel_closed',updated_at=clock_timestamp() where id=d.id;
  update private.aviso_outbox set reconciled_at=clock_timestamp(),outcome='cancelled' where dispatch_id=d.id;
  return jsonb_build_object('blocked',true,'dispatchId',d.id);
 end if;
 $$||target);

 -- Begin send: re-checked immediately before the provider call; a NULL permit
 -- makes the worker cancel the unsent dispatch and release its reservation.
 -- Deliberately NOT re-checked in aviso_gateway_prepare: once send_started_at
 -- is set, raising there would turn the result into 'unknown' and park the
 -- reserved credit in manual review. That millisecond window is settled normally.
 definition:=pg_get_functiondef('public.aviso_begin_send(uuid,uuid)'::regprocedure);
 target:='or not private.aviso_revalidate(p_dispatch) then return null; end if;';
 IF (length(definition)-length(replace(definition,target,'')))/length(target)<>1 THEN RAISE EXCEPTION 'pdv_notice_begin_send_gate_patch_target_mismatch'; END IF;
 EXECUTE replace(definition,target,'or not private.aviso_revalidate(p_dispatch) or not private.aviso_pdv_paid_allowed(p_dispatch) then return null; end if;');

 -- Customer opt-in RPC: accept the new kind on Push, WhatsApp or SMS.
 definition:=pg_get_functiondef('public.aviso_create_and_activate_self(uuid,text,text,text,uuid,text,text,integer,integer)'::regprocedure);
 target:=$$'establishment_closed','probable_child']))$$;
 replacement:=$$'establishment_closed','probable_child','pdv_item_difference']))$$;
 IF (length(definition)-length(replace(definition,target,'')))/length(target)<>1 THEN RAISE EXCEPTION 'pdv_notice_create_codes_patch_target_mismatch'; END IF;
 EXECUTE replace(definition,target,replacement);
END $patch$;

-- No rule, recipient, consent, credit, alert or evidence row is created or changed.
COMMIT;
