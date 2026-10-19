-- Backend only. No activation, provider calls, consent changes or historical backfill.
SET lock_timeout='3s';
SET statement_timeout='45s';
ALTER TABLE public.intelligent_alerts DROP CONSTRAINT intelligent_alerts_alert_code_check;
ALTER TABLE public.intelligent_alerts ADD CONSTRAINT intelligent_alerts_alert_code_check CHECK(alert_code IN (
 'opening_late','closing_missing','reopened_activity','restricted_access','object_removed',
 'equipment_after_hours','queue_excessive','session_long','camera_obstructed','camera_drift',
 'camera_low_quality','process_incomplete','establishment_opened','establishment_closed','probable_child'));
ALTER TABLE public.aviso_rules DROP CONSTRAINT aviso_rules_alert_code_check;
ALTER TABLE public.aviso_rules ADD CONSTRAINT aviso_rules_alert_code_check CHECK(alert_code IN (
 'restricted_access','camera_low_quality','process_incomplete','session_long','object_removed',
 'opening_late','queue_excessive','camera_offline','agent_offline','storage_pressure',
 'clip_failing','analysis_failing','establishment_opened','establishment_closed','probable_child'));
ALTER TABLE public.aviso_rules DROP CONSTRAINT aviso_code_kind;
ALTER TABLE public.aviso_rules ADD CONSTRAINT aviso_code_kind CHECK (
 (source_kind='intelligent' AND alert_code IN ('restricted_access','camera_low_quality',
 'process_incomplete','session_long','object_removed','opening_late','queue_excessive','establishment_opened','establishment_closed','probable_child')) OR
 (source_kind='operational' AND alert_code IN ('camera_offline','agent_offline','storage_pressure','clip_failing','analysis_failing')));

CREATE UNIQUE INDEX intelligent_alerts_closing_session_once ON public.intelligent_alerts(organization_id,source_entity_id) WHERE alert_code='establishment_closed';
CREATE UNIQUE INDEX intelligent_alerts_child_event_once ON public.intelligent_alerts(organization_id,source_entity_id) WHERE alert_code='probable_child';
CREATE INDEX operational_session_outcomes_closing_recent ON public.operational_session_outcomes(created_at,session_id) WHERE outcome_code='establishment_closed';
-- Child classification notices are Push-only: never introduce an age-based paid message.
ALTER TABLE public.aviso_rules ADD CONSTRAINT aviso_probable_child_push_only CHECK(alert_code<>'probable_child' OR channel='push');
CREATE FUNCTION private.aviso_materialize_closings(p_limit integer DEFAULT 50) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET lock_timeout='2s' AS $$
DECLARE inserted integer;
BEGIN
 PERFORM private.require_monitoria_service_role();
 IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION 'scan_limit_invalid'; END IF;
 IF NOT coalesce((SELECT delivery_enabled FROM private.aviso_runtime WHERE singleton),false) THEN RETURN 0; END IF;
 -- A closing session outcome is a positive visual observation, never a missing-closing alert.
 -- Freeze original source creation and evidence time: reconnect/reanalysis must
 -- not turn an old closing into a new notification or revise an in-flight outbox.
 INSERT INTO public.intelligent_alerts(
   organization_id,site_id,camera_id,alert_code,severity,status,dedupe_key,title,summary,
   confidence,reason,threshold,recommendation,condition,evidence_event_ids,
   source_entity_type,source_entity_id,observed_at,first_observed_at,last_observed_at,
   last_evaluated_at,created_at,updated_at)
 SELECT s.organization_id,s.site_id,s.camera_id,'establishment_closed','info','open',
   'establishment_closed:'||s.id::text,'Fechamento confirmado',
   'O fechamento visual do estabelecimento foi confirmado.',o.confidence,
   'Resultado confirmado de uma sessão de fechamento.',
   jsonb_build_object('minimumConfidence',greatest(0.65,c.session_min_confidence,settings.minimum_confidence)),
   'Confira o acontecimento e suas evidências no painel.',
   jsonb_build_object('sessionId',s.id,'outcomeId',o.id,'additionalModelCalls',0),
   o.evidence_event_ids,'operational_session',s.id,ev.observed_at,ev.observed_at,
   ev.observed_at,o.created_at,o.created_at,o.created_at
 FROM public.operational_session_outcomes o
 JOIN public.operational_sessions s ON s.id=o.session_id AND s.organization_id=o.organization_id
 JOIN public.cameras c ON c.id=s.camera_id AND c.organization_id=s.organization_id AND c.site_id=s.site_id
 LEFT JOIN public.intelligent_alert_settings settings ON settings.organization_id=s.organization_id
 JOIN private.aviso_pilot_allowlist pilot ON pilot.organization_id=s.organization_id AND pilot.enabled=true
 CROSS JOIN LATERAL (
   SELECT min(t.occurred_at) observed_at FROM public.visual_state_transitions t
   JOIN public.camera_visual_entities marker ON marker.id=t.entity_id
     AND marker.organization_id=s.organization_id AND marker.camera_id=s.camera_id
     AND marker.enabled AND marker.primary_operational_marker AND marker.entity_type='access_barrier'
   WHERE t.event_id=ANY(o.evidence_event_ids) AND t.organization_id=s.organization_id
     AND t.camera_id=s.camera_id AND t.site_id=s.site_id
     AND t.from_state IN ('open','closing') AND t.to_state='closed'
     AND t.transition_kind<>'initial_observation'
     AND t.confidence>=greatest(0.65,c.session_min_confidence,settings.minimum_confidence,marker.min_confidence)
 ) ev
 WHERE coalesce(settings.enabled,true) AND o.outcome_code='establishment_closed' AND s.outcome_code='establishment_closed'
   AND s.session_type='closing_procedure' AND s.status='completed'
   AND c.source_kind='live_camera' AND c.operational_sessions_enabled AND o.confidence>=greatest(0.65,c.session_min_confidence,settings.minimum_confidence)
   AND o.created_at BETWEEN clock_timestamp()-interval '15 minutes' AND clock_timestamp()+interval '1 minute'
   AND ev.observed_at BETWEEN clock_timestamp()-interval '15 minutes' AND clock_timestamp()+interval '1 minute'
   AND cardinality(o.evidence_event_ids)>0
   AND NOT EXISTS (
     SELECT 1 FROM unnest(o.evidence_event_ids) eid WHERE NOT EXISTS (
       SELECT 1 FROM public.events e WHERE e.id=eid AND e.organization_id=s.organization_id
       AND e.camera_id=s.camera_id AND e.operational_session_id=s.id
       AND e.deleted_at IS NULL AND e.expires_at>clock_timestamp()))
   AND EXISTS (
     SELECT 1 FROM public.aviso_rules r WHERE r.organization_id=s.organization_id
     AND r.source_kind='intelligent' AND r.alert_code='establishment_closed' AND r.status='active'
     AND (r.camera_scope='all' OR (r.camera_scope='camera' AND r.camera_id=s.camera_id))
     AND o.created_at>=coalesce(r.activated_at,r.created_at)
     AND ev.observed_at>=greatest(r.created_at,coalesce(r.activated_at,r.created_at)))
   AND NOT EXISTS (SELECT 1 FROM public.intelligent_alerts a WHERE a.organization_id=s.organization_id
     AND a.alert_code='establishment_closed' AND a.source_entity_id=s.id)
 ORDER BY o.created_at,s.id LIMIT p_limit
 ON CONFLICT DO NOTHING;
 GET DIAGNOSTICS inserted=ROW_COUNT;
 RETURN inserted;
END $$;
REVOKE ALL ON FUNCTION private.aviso_materialize_closings(integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION private.aviso_materialize_closings(integer) TO service_role;

CREATE FUNCTION private.aviso_materialize_probable_children(p_limit integer DEFAULT 50) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET lock_timeout='2s' AS $$
DECLARE inserted integer;
BEGIN
 PERFORM private.require_monitoria_service_role();
 IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION 'scan_limit_invalid'; END IF;
 IF NOT coalesce((SELECT delivery_enabled FROM private.aviso_runtime WHERE singleton),false) THEN RETURN 0; END IF;
 -- One notice per new analyzed event, never per frame or biometric identity.
 -- Age remains probable and requires human review; do not suppress requires_review.
 INSERT INTO public.intelligent_alerts(
   organization_id,site_id,camera_id,alert_code,severity,status,dedupe_key,title,summary,
   confidence,reason,threshold,recommendation,condition,evidence_event_ids,
   source_entity_type,source_entity_id,observed_at,first_observed_at,last_observed_at,
   last_evaluated_at,created_at,updated_at)
 SELECT e.organization_id,e.site_id,e.camera_id,'probable_child','info','open',
   'probable_child:'||e.id::text,'Provável criança identificada',
   'Um novo acontecimento contém uma provável criança. Confira a evidência.',age.confidence,
   'Classificação visual aproximada, sujeita a revisão humana.',
   jsonb_build_object('minimumAgeConfidence',0.60),
   'Confira o acontecimento e suas evidências no painel.',
   jsonb_build_object('eventId',e.id,'requiresHumanReview',true,'additionalModelCalls',0),
   ARRAY[e.id],'event',e.id,e.ended_at,e.ended_at,e.ended_at,e.created_at,e.created_at,e.created_at
 FROM public.events e
 JOIN public.cameras c ON c.id=e.camera_id AND c.organization_id=e.organization_id AND c.site_id=e.site_id
 JOIN public.camera_profiles profile ON profile.id=e.profile_id AND profile.organization_id=e.organization_id
   AND profile.camera_id=e.camera_id AND profile.is_active
 JOIN private.aviso_pilot_allowlist pilot ON pilot.organization_id=e.organization_id AND pilot.enabled
 LEFT JOIN public.intelligent_alert_settings settings ON settings.organization_id=e.organization_id
 CROSS JOIN LATERAL (
   SELECT max(CASE WHEN person->>'apparentAgeGroupConfidence' ~ '^[0-9]+([.][0-9]+)?$'
     THEN (person->>'apparentAgeGroupConfidence')::numeric ELSE 0 END) confidence
   FROM jsonb_array_elements(CASE WHEN jsonb_typeof(e.analyzed_payload->'people')='array'
     THEN e.analyzed_payload->'people' ELSE '[]'::jsonb END) person
   WHERE person->>'apparentAgeGroup'='child'
 ) age
 WHERE c.source_kind='live_camera' AND coalesce(settings.enabled,true)
   AND e.deleted_at IS NULL AND e.expires_at>clock_timestamp()
   AND e.ended_at BETWEEN clock_timestamp()-interval '15 minutes' AND clock_timestamp()+interval '1 minute'
   AND e.created_at BETWEEN clock_timestamp()-interval '15 minutes' AND clock_timestamp()+interval '1 minute'
   AND age.confidence BETWEEN 0.60 AND 1
   AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(profile.monitoring_goals)='array'
     THEN profile.monitoring_goals ELSE '[]'::jsonb END) goal WHERE upper(trim(goal))='PROINF_CHILD_ADULT_CLASSIFICATION')
   AND EXISTS (SELECT 1 FROM public.aviso_rules r WHERE r.organization_id=e.organization_id
     AND r.alert_code='probable_child' AND r.source_kind='intelligent' AND r.channel='push' AND r.status='active'
     AND (r.camera_scope='all' OR (r.camera_scope='camera' AND r.camera_id=e.camera_id))
     AND e.created_at>=coalesce(r.activated_at,r.created_at)
     AND e.ended_at>=greatest(r.created_at,coalesce(r.activated_at,r.created_at)))
   AND NOT EXISTS (SELECT 1 FROM public.intelligent_alerts a WHERE a.organization_id=e.organization_id
     AND a.alert_code='probable_child' AND a.source_entity_id=e.id)
 ORDER BY e.created_at,e.id LIMIT p_limit ON CONFLICT DO NOTHING;
 GET DIAGNOSTICS inserted=ROW_COUNT;
 RETURN inserted;
END $$;
REVOKE ALL ON FUNCTION private.aviso_materialize_probable_children(integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION private.aviso_materialize_probable_children(integer) TO service_role;
-- Preserve installed scanner, refresh and enqueue, including security, evidence,
-- freshness, live-camera exclusions, limits and device/consent checks. Fail closed
-- if production has drifted. The only cooldown exemption is child-event Push.
DO $patch$
DECLARE definition text; target text;
BEGIN
 definition:=pg_get_functiondef('public.aviso_scan(integer)'::regprocedure);
 target:='perform private.aviso_materialize_openings(p_limit);';
 IF (length(definition)-length(replace(definition,target,'')))/length(target)<>1 THEN RAISE EXCEPTION 'notice_scanner_patch_target_mismatch'; END IF;
 EXECUTE replace(definition,target,target||E'\n perform private.aviso_materialize_closings(p_limit);\n perform private.aviso_materialize_probable_children(p_limit);');
 definition:=pg_get_functiondef('public.refresh_intelligent_alerts_v1()'::regprocedure);
 target:=$$and alert_code <> 'establishment_opened';$$;
 IF (length(definition)-length(replace(definition,target,'')))/length(target)<>1 THEN RAISE EXCEPTION 'notice_refresh_patch_target_mismatch'; END IF;
 EXECUTE replace(definition,target,$$and alert_code NOT IN ('establishment_opened','establishment_closed','probable_child');$$);
 definition:=pg_get_functiondef('public.aviso_enqueue(uuid,uuid,uuid)'::regprocedure);
 target:=$$if exists(select 1 from public.aviso_dispatches where rule_ref_id=r.id and created_at>clock_timestamp()-make_interval(mins=>r.cooldown_minutes) and status in ('pending','sending','manual_review','accepted','delivered')) then raise exception 'cooldown_active'; end if;$$;
 IF (length(definition)-length(replace(definition,target,'')))/length(target)<>1 THEN RAISE EXCEPTION 'notice_enqueue_patch_target_mismatch'; END IF;
 EXECUTE replace(definition,target,replace(target,'if exists(', $$if NOT (r.alert_code='probable_child' AND r.channel='push') AND exists($$));
END $patch$;
