BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '45s';
-- Scoped confirmation pilot: only the specifically verified Balcão/Entrada camera.
CREATE TABLE IF NOT EXISTS private.aviso_operational_confirmation_pilots (
 organization_id uuid NOT NULL, site_id uuid NOT NULL, camera_id uuid NOT NULL,
 enabled boolean NOT NULL DEFAULT false,
 stability_minutes integer NOT NULL DEFAULT 6 CHECK(stability_minutes BETWEEN 2 AND 10),
 weekday_close_not_before time NOT NULL DEFAULT '17:00',
 saturday_close_not_before time NOT NULL DEFAULT '13:30',
 sunday_close_not_before time NOT NULL DEFAULT '13:30',
 PRIMARY KEY(organization_id,camera_id));
REVOKE ALL ON private.aviso_operational_confirmation_pilots FROM public,anon,authenticated;
ALTER TABLE private.aviso_operational_confirmation_pilots ENABLE ROW LEVEL SECURITY;
INSERT INTO private.aviso_operational_confirmation_pilots
 (organization_id,site_id,camera_id,enabled,stability_minutes,weekday_close_not_before,saturday_close_not_before,sunday_close_not_before)
VALUES ('acb1f441-24f7-4abb-93ba-54eaa062fb74','6b5b7daa-8ada-4e1f-879e-0ae7929e9274',
 '721c4dfc-4ffa-4808-b053-b97e1a1bfe08',true,6,'17:00','13:30','13:30')
ON CONFLICT(organization_id,camera_id) DO UPDATE SET
 enabled=excluded.enabled,site_id=excluded.site_id,
 stability_minutes=excluded.stability_minutes,
 weekday_close_not_before=excluded.weekday_close_not_before,
 saturday_close_not_before=excluded.saturday_close_not_before,
 sunday_close_not_before=excluded.sunday_close_not_before;
-- Delayed materialization prevents a transient Ling flip from taking the real
-- open/close notification slot. Do not loosen provider or evidence validation.
CREATE OR REPLACE FUNCTION private.aviso_pilot_notification_ok(
 p_org uuid,p_site uuid,p_camera uuid,p_code text,p_observed timestamptz,
 p_as_of timestamptz DEFAULT clock_timestamp()) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $function$
DECLARE cfg private.aviso_operational_confirmation_pilots%rowtype;
 local_day date; local_time time; close_floor time;
BEGIN
 SELECT * INTO cfg FROM private.aviso_operational_confirmation_pilots
 WHERE organization_id=p_org AND site_id=p_site AND camera_id=p_camera AND enabled;
 IF NOT FOUND THEN RETURN true; END IF;
 IF p_code NOT IN ('establishment_opened','establishment_closed') THEN RETURN false; END IF;
 IF p_observed IS NULL OR p_observed>p_as_of-make_interval(mins=>cfg.stability_minutes)
 OR p_observed<p_as_of-interval '14 minutes' THEN RETURN false; END IF;
 local_day:=(p_observed at time zone 'America/Sao_Paulo')::date;
 local_time:=(p_observed at time zone 'America/Sao_Paulo')::time;
 close_floor:=CASE extract(isodow from p_observed at time zone 'America/Sao_Paulo')::integer
 WHEN 6 THEN cfg.saturday_close_not_before WHEN 7 THEN cfg.sunday_close_not_before
 ELSE cfg.weekday_close_not_before END;
 IF p_code='establishment_closed' AND local_time<close_floor THEN RETURN false; END IF;
 IF EXISTS (SELECT 1 FROM public.intelligent_alerts a WHERE a.organization_id=p_org
 AND a.camera_id=p_camera AND a.alert_code=p_code
 AND (a.observed_at at time zone 'America/Sao_Paulo')::date=local_day
 AND (p_code='establishment_opened' OR
 (a.observed_at at time zone 'America/Sao_Paulo')::time>=close_floor))
 THEN RETURN false; END IF;
 IF p_code='establishment_opened' THEN
  IF EXISTS(SELECT 1 FROM public.visual_state_observations o
   WHERE o.organization_id=p_org AND o.camera_id=p_camera AND o.site_id=p_site
   AND o.observed_at>p_observed AND o.observed_at<=p_as_of
   AND o.observed_state IN ('closed','closing')) THEN RETURN false; END IF;
 ELSE
  IF EXISTS(SELECT 1 FROM public.visual_state_observations o
   WHERE o.organization_id=p_org AND o.camera_id=p_camera AND o.site_id=p_site
   AND o.observed_at>p_observed AND o.observed_at<=p_as_of
   AND o.observed_state IN ('open','opening')) THEN RETURN false; END IF;
  IF EXISTS(SELECT 1 FROM public.site_operating_sessions s
   WHERE s.organization_id=p_org AND s.camera_id=p_camera AND s.site_id=p_site
   AND s.opened_at>p_observed AND s.opened_at<=p_as_of) THEN RETURN false; END IF;
 END IF;
 RETURN true;
END $function$;
REVOKE ALL ON FUNCTION private.aviso_pilot_notification_ok(uuid,uuid,uuid,text,timestamptz,timestamptz)
 FROM public,anon,authenticated;
-- Preserve the installed source functions and all their permissions/checks;
-- modify exactly the intended clauses and refuse drift.
DO $patch$
DECLARE def text; before text; after_text text;
BEGIN
 SELECT pg_get_functiondef(p.oid) INTO def FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
 WHERE n.nspname='private' AND p.proname='aviso_materialize_openings'
 AND pg_get_function_identity_arguments(p.oid)='p_limit integer';
 before:='   AND cardinality(o.evidence_event_ids)>0';
 after_text:='   AND private.aviso_pilot_notification_ok(s.organization_id,s.site_id,s.camera_id,''establishment_opened'',ev.observed_at)'||E'\n'||before;
 IF def IS NULL OR (length(def)-length(replace(def,before,'')))/length(before)<>1
 THEN RAISE EXCEPTION 'aviso_openings_session_source_drift'; END IF;
 def:=replace(def,before,after_text);
 before:=E'  WHERE coalesce(settings.enabled,true)\n    AND o.observed_state=';
 after_text:=E'  WHERE coalesce(settings.enabled,true)\n    AND private.aviso_pilot_notification_ok(o.organization_id,o.site_id,o.camera_id,''establishment_opened'',o.observed_at)\n    AND o.observed_state=';
 IF (length(def)-length(replace(def,before,'')))/length(before)<>1
 THEN RAISE EXCEPTION 'aviso_openings_visual_source_drift'; END IF;
 EXECUTE replace(def,before,after_text);
 SELECT pg_get_functiondef(p.oid) INTO def FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
 WHERE n.nspname='private' AND p.proname='aviso_materialize_closings'
 AND pg_get_function_identity_arguments(p.oid)='p_limit integer';
 before:='   AND cardinality(o.evidence_event_ids)>0';
 after_text:='   AND private.aviso_pilot_notification_ok(s.organization_id,s.site_id,s.camera_id,''establishment_closed'',ev.observed_at)'||E'\n'||before;
 IF def IS NULL OR (length(def)-length(replace(def,before,'')))/length(before)<>1
 THEN RAISE EXCEPTION 'aviso_closings_session_source_drift'; END IF;
 def:=replace(def,before,after_text);
 before:=E' GET DIAGNOSTICS inserted=ROW_COUNT;\n RETURN inserted;';
 IF (length(def)-length(replace(def,before,'')))/length(before)<>1
 THEN RAISE EXCEPTION 'aviso_closings_return_source_drift'; END IF;
 after_text:=$fallback$
 GET DIAGNOSTICS inserted=ROW_COUNT;
 -- A site-inferred closure must have two retained events: a visually observed
 -- closing transition followed by a clear closed frame. A mere camera outage
 -- or an initial closed frame is never sufficient.
 INSERT INTO public.intelligent_alerts (
 organization_id,site_id,camera_id,alert_code,severity,status,dedupe_key,title,summary,
 confidence,reason,threshold,recommendation,condition,evidence_event_ids,
 source_entity_type,source_entity_id,observed_at,first_observed_at,last_observed_at,
 last_evaluated_at,created_at,updated_at)
 SELECT sess.organization_id,sess.site_id,sess.camera_id,'establishment_closed','info','open',
 'establishment_closed:site:'||sess.id::text,'Fechamento confirmado',
 'Após o movimento de fechamento, a abertura permaneceu fechada.',
 least(sess.closing_confidence,closed_obs.confidence),
 'Transição para fechamento seguida de observação visual fechada e estabilidade.',
 jsonb_build_object('minimumConfidence',0.85,'stabilityMinutes',pilot.stability_minutes),
 'Confira as evidências visuais no painel.',
 jsonb_build_object('siteSessionId',sess.id,'closingInferenceSource',sess.closing_inference_source,
 'visualEvidenceConfirmed',true,'additionalModelCalls',0),
 ARRAY[closing_obs.event_id,closed_obs.event_id]::uuid[],
 'site_operating_session',sess.id,closed_obs.observed_at,closed_obs.observed_at,
 closed_obs.observed_at,clock_timestamp(),clock_timestamp(),clock_timestamp()
 FROM public.site_operating_sessions sess
 JOIN private.aviso_operational_confirmation_pilots pilot
  ON pilot.organization_id=sess.organization_id AND pilot.site_id=sess.site_id
  AND pilot.camera_id=sess.camera_id AND pilot.enabled
 JOIN public.cameras cam ON cam.id=sess.camera_id AND cam.organization_id=sess.organization_id
  AND cam.site_id=sess.site_id AND cam.source_kind='live_camera' AND cam.operational_sessions_enabled
 JOIN public.camera_visual_entities marker ON marker.organization_id=sess.organization_id
  AND marker.camera_id=sess.camera_id AND marker.primary_operational_marker
  AND marker.enabled AND marker.entity_type='access_barrier'
 JOIN LATERAL (
  SELECT obs.* FROM public.visual_state_observations obs
  WHERE obs.organization_id=sess.organization_id AND obs.camera_id=sess.camera_id
  AND obs.site_id=sess.site_id AND obs.entity_id=marker.id
  AND obs.observed_state='closed' AND obs.visibility='clear' AND obs.confidence>=0.85
  AND obs.observed_at BETWEEN sess.closed_at-interval '2 minutes' AND sess.closed_at+interval '2 minutes'
  ORDER BY abs(extract(epoch from obs.observed_at-sess.closed_at)),obs.id LIMIT 1
 ) closed_obs ON true
 JOIN LATERAL (
  SELECT obs.* FROM public.visual_state_observations obs
  WHERE obs.organization_id=sess.organization_id AND obs.camera_id=sess.camera_id
  AND obs.site_id=sess.site_id AND obs.entity_id=marker.id
  AND obs.observed_state='closing' AND obs.previous_visible_state IN ('open','partially_open')
  AND obs.transition_visible AND obs.confidence>=0.85
  AND obs.observed_at BETWEEN closed_obs.observed_at-interval '4 minutes' AND closed_obs.observed_at
  ORDER BY obs.observed_at DESC,obs.id LIMIT 1
 ) closing_obs ON true
 JOIN public.events first_e ON first_e.id=closing_obs.event_id AND first_e.organization_id=sess.organization_id
  AND first_e.camera_id=sess.camera_id AND first_e.site_id=sess.site_id
  AND first_e.deleted_at IS NULL AND first_e.expires_at>clock_timestamp()
 JOIN public.events last_e ON last_e.id=closed_obs.event_id AND last_e.organization_id=sess.organization_id
  AND last_e.camera_id=sess.camera_id AND last_e.site_id=sess.site_id
  AND last_e.deleted_at IS NULL AND last_e.expires_at>clock_timestamp()
 WHERE sess.status='closed' AND sess.closing_precision='estimated_interval'
 AND sess.closing_confidence>=0.85
 AND sess.closing_inference_source IN ('camera_health_regime_shift','visual_observation_interval_v103')
 AND sess.closed_at IS NOT NULL
 AND closed_obs.observed_at BETWEEN clock_timestamp()-interval '14 minutes' AND clock_timestamp()-interval '6 minutes'
 AND sess.closed_at BETWEEN clock_timestamp()-interval '14 minutes' AND clock_timestamp()-interval '5 minutes'
 AND private.aviso_pilot_notification_ok(sess.organization_id,sess.site_id,sess.camera_id,
 'establishment_closed',closed_obs.observed_at)
 AND EXISTS (SELECT 1 FROM public.aviso_rules r WHERE r.organization_id=sess.organization_id
  AND r.status='active' AND r.alert_code='establishment_closed' AND r.source_kind='intelligent'
  AND (r.camera_scope='all' OR (r.camera_scope='camera' AND r.camera_id=sess.camera_id))
  AND closed_obs.observed_at>=greatest(r.created_at,coalesce(r.activated_at,r.created_at)))
 ORDER BY closed_obs.observed_at,sess.id LIMIT p_limit ON CONFLICT DO NOTHING;
 GET DIAGNOSTICS inferred_inserted=ROW_COUNT;
 RETURN inserted+inferred_inserted;
$fallback$;
 def:=replace(def,'DECLARE inserted integer;','DECLARE inserted integer; inferred_inserted integer;');
 IF position('inferred_inserted integer;' in def)=0
 THEN RAISE EXCEPTION 'aviso_closings_decl_source_drift'; END IF;
 EXECUTE replace(def,before,after_text);
END $patch$;
-- The 12-hour rule cooldown previously spent by a false morning closing
-- must not block the true after-hours closing. The pilot deduplicates per day.
UPDATE public.aviso_rules SET cooldown_minutes=0,updated_at=clock_timestamp()
WHERE organization_id='acb1f441-24f7-4abb-93ba-54eaa062fb74'
AND id='5346e5ac-71a1-468f-b702-40f70769c1a8' AND alert_code='establishment_closed'
AND camera_id='721c4dfc-4ffa-4808-b053-b97e1a1bfe08' AND channel='whatsapp';
COMMIT;