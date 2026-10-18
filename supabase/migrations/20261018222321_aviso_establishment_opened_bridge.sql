-- Backend-only bridge. No backfill, Agent change, provider call, rule activation,
-- runtime/allowlist/consent/credit changes. Existing durable send gates stay intact.
SET lock_timeout='3s';
SET statement_timeout='45s';

ALTER TABLE public.intelligent_alerts DROP CONSTRAINT intelligent_alerts_alert_code_check;
ALTER TABLE public.intelligent_alerts ADD CONSTRAINT intelligent_alerts_alert_code_check CHECK(alert_code IN (
 'opening_late','closing_missing','reopened_activity','restricted_access','object_removed',
 'equipment_after_hours','queue_excessive','session_long','camera_obstructed','camera_drift',
 'camera_low_quality','process_incomplete','establishment_opened'));
ALTER TABLE public.aviso_rules DROP CONSTRAINT aviso_rules_alert_code_check;
ALTER TABLE public.aviso_rules ADD CONSTRAINT aviso_rules_alert_code_check CHECK(alert_code IN (
 'restricted_access','camera_low_quality','process_incomplete','session_long','object_removed',
 'opening_late','queue_excessive','camera_offline','agent_offline','storage_pressure',
 'clip_failing','analysis_failing','establishment_opened'));
ALTER TABLE public.aviso_rules DROP CONSTRAINT aviso_code_kind;
ALTER TABLE public.aviso_rules ADD CONSTRAINT aviso_code_kind CHECK (
 (source_kind='intelligent' AND alert_code IN ('restricted_access','camera_low_quality',
 'process_incomplete','session_long','object_removed','opening_late','queue_excessive','establishment_opened')) OR
 (source_kind='operational' AND alert_code IN ('camera_offline','agent_offline','storage_pressure','clip_failing','analysis_failing')));

-- Unlike active-alert deduplication, this survives acknowledgement/resolution.
CREATE UNIQUE INDEX intelligent_alerts_opening_session_once
 ON public.intelligent_alerts(organization_id,source_entity_id)
 WHERE alert_code='establishment_opened';
CREATE INDEX operational_session_outcomes_opening_recent
 ON public.operational_session_outcomes(created_at,session_id)
 WHERE outcome_code='establishment_opened';

CREATE FUNCTION private.aviso_materialize_openings(p_limit integer DEFAULT 50) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET lock_timeout='2s' AS $$
DECLARE inserted integer;
BEGIN
 PERFORM private.require_monitoria_service_role();
 IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION 'scan_limit_invalid'; END IF;
 IF NOT coalesce((SELECT delivery_enabled FROM private.aviso_runtime WHERE singleton),false) THEN RETURN 0; END IF;
 -- A session outcome is a positive visual observation, never an opening-late alert.
 -- Freeze original source creation and evidence time: reconnect/reanalysis must
 -- not turn an old opening into a new notification or revise an in-flight outbox.
 INSERT INTO public.intelligent_alerts(
   organization_id,site_id,camera_id,alert_code,severity,status,dedupe_key,title,summary,
   confidence,reason,threshold,recommendation,condition,evidence_event_ids,
   source_entity_type,source_entity_id,observed_at,first_observed_at,last_observed_at,
   last_evaluated_at,created_at,updated_at)
 SELECT s.organization_id,s.site_id,s.camera_id,'establishment_opened','info','open',
   'establishment_opened:'||s.id::text,'Abertura confirmada',
   'A abertura visual do estabelecimento foi confirmada.',o.confidence,
   'Resultado confirmado de uma sessão de abertura.',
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
     AND t.from_state IN ('closed','opening') AND t.to_state='open'
     AND t.transition_kind<>'initial_observation'
     AND t.confidence>=greatest(0.65,c.session_min_confidence,settings.minimum_confidence,marker.min_confidence)
 ) ev
 WHERE coalesce(settings.enabled,true) AND o.outcome_code='establishment_opened' AND s.outcome_code='establishment_opened'
   AND s.session_type='opening_procedure' AND s.status='completed'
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
     AND r.source_kind='intelligent' AND r.alert_code='establishment_opened' AND r.status='active'
     AND (r.camera_scope='all' OR (r.camera_scope='camera' AND r.camera_id=s.camera_id))
     AND o.created_at>=coalesce(r.activated_at,r.created_at)
     AND ev.observed_at>=greatest(r.created_at,coalesce(r.activated_at,r.created_at)))
   AND NOT EXISTS (SELECT 1 FROM public.intelligent_alerts a WHERE a.organization_id=s.organization_id
     AND a.alert_code='establishment_opened' AND a.source_entity_id=s.id)
 ORDER BY o.created_at,s.id LIMIT p_limit
 ON CONFLICT DO NOTHING;
 GET DIAGNOSTICS inserted=ROW_COUNT;
 RETURN inserted;
END $$;
REVOKE ALL ON FUNCTION private.aviso_materialize_openings(integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION private.aviso_materialize_openings(integer) TO service_role;

-- Existing freshness, membership, per-rule recipient, evidence, consent, quota,
-- reservation and provider idempotency are deliberately reused unchanged.
CREATE OR REPLACE FUNCTION public.aviso_scan(p_limit integer DEFAULT 50)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET lock_timeout TO '2s'
AS $function$
declare candidate record; n integer:=0; skipped integer:=0;
begin
 perform private.require_monitoria_service_role();
 if not coalesce((select delivery_enabled from private.aviso_runtime where singleton),false) then return jsonb_build_object('off',true); end if;
 if p_limit is null or p_limit not between 1 and 100 then raise exception 'scan_limit_invalid'; end if;
 perform private.aviso_materialize_openings(p_limit);
 for candidate in
  select r.id rule_id,a.id source_id,rr.user_id from public.aviso_rules r
  join public.aviso_rule_recipients rr on rr.rule_id=r.id and rr.organization_id=r.organization_id and rr.revoked_at is null
  join (select id,organization_id,alert_code,last_observed_at,created_at,'intelligent'::text kind from public.intelligent_alerts
        union all select id,organization_id,alert_code,last_observed_at,created_at,'operational'::text from public.operational_alerts) a
   on a.organization_id=r.organization_id and a.kind=r.source_kind and a.alert_code=r.alert_code
  where r.status='active' and a.created_at>=coalesce(r.activated_at,r.created_at) and a.last_observed_at>=greatest(r.created_at,coalesce(r.activated_at,r.created_at),clock_timestamp()-interval '15 minutes')
  and not exists(select 1 from public.aviso_dispatches d where d.rule_ref_id=r.id and d.source_kind=r.source_kind and d.source_id=a.id and d.recipient_ref_id=rr.user_id)
  order by a.last_observed_at desc,r.id,a.id,rr.user_id limit p_limit
 loop
  begin
   perform public.aviso_enqueue(candidate.rule_id,candidate.source_id,candidate.user_id);n:=n+1;
  exception when raise_exception then
   if sqlerrm not in ('rule_not_active','source_invalid','source_stale','evidence_unavailable','recipient_not_authorized',
    'device_not_verified','paid_off','commercial_off','consent_missing','rule_daily_limit','cooldown_active','global_daily_limit',
    'organization_limits_missing','organization_daily_limit','organization_monthly_limit','rule_monthly_limit') then raise; end if;
   skipped:=skipped+1;
  end;
 end loop;
 return jsonb_build_object('enqueued',n,'skipped',skipped);
end $function$;

-- Preserve the INSTALLED refresh definition, including recorded-video exclusion,
-- settings and previous fixes that may have been applied by dynamic migrations.
-- Fail closed if the expected cleanup predicate drifted or is ambiguous.
DO $patch_refresh$
DECLARE definition text; target text := $$where status in ('open','acknowledged') and last_evaluated_at < v_now;$$;
BEGIN
 definition := pg_get_functiondef('public.refresh_intelligent_alerts_v1()'::regprocedure);
 IF (length(definition)-length(replace(definition,target,'')))/length(target) <> 1 THEN
   RAISE EXCEPTION 'opening_refresh_patch_target_mismatch';
 END IF;
 EXECUTE replace(definition,target,
   $$where status in ('open','acknowledged') and last_evaluated_at < v_now
    and alert_code <> 'establishment_opened';$$);
END $patch_refresh$;
