CREATE OR REPLACE FUNCTION private.aviso_materialize_closings(p_limit integer DEFAULT 50)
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
END $function$;
