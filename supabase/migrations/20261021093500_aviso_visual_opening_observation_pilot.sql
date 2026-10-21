-- Pilot-only fallback: verified closed->open observation can confirm opening
-- even if yesterday's visual state remained "open". No historical replays.
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='45s';

CREATE TABLE IF NOT EXISTS private.aviso_visual_opening_fallback_pilots (
  organization_id uuid PRIMARY KEY REFERENCES public.organizations(id) ON DELETE CASCADE,
  enabled boolean NOT NULL DEFAULT false,
  approved_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON TABLE private.aviso_visual_opening_fallback_pilots FROM PUBLIC,anon,authenticated;

DO $bridge$
DECLARE definition text;
BEGIN
  SELECT pg_get_functiondef('private.aviso_materialize_openings(integer)'::regprocedure) INTO definition;
  IF position('visual_opening_observation_pilot_v1' in definition)>0 THEN
    RAISE EXCEPTION 'opening_fallback_already_applied';
  END IF;
  IF position('DECLARE inserted integer;' in definition)=0
    OR position(' RETURN inserted;' in definition)=0 THEN
    RAISE EXCEPTION 'opening_bridge_source_drift';
  END IF;
  definition := replace(definition,'DECLARE inserted integer;',
    'DECLARE inserted integer; visual_inserted integer;');
  definition := replace(definition,' RETURN inserted;',$additional$
  -- visual_opening_observation_pilot_v1
  INSERT INTO public.intelligent_alerts (
    organization_id,site_id,camera_id,alert_code,severity,status,dedupe_key,title,
    summary,confidence,reason,threshold,recommendation,condition,evidence_event_ids,
    source_entity_type,source_entity_id,observed_at,first_observed_at,last_observed_at,
    last_evaluated_at,created_at,updated_at)
  SELECT o.organization_id,o.site_id,o.camera_id,'establishment_opened','info','open',
    'establishment_opened:visual:'||o.camera_id::text||':'||
      to_char(o.observed_at at time zone 'America/Sao_Paulo','YYYYMMDD'),
    'Abertura confirmada',
    'A abertura visual do estabelecimento foi confirmada.',
    o.confidence,'Transição visual inequívoca de fechado para aberto.',
    jsonb_build_object('minimumConfidence',greatest(0.80,c.session_min_confidence,settings.minimum_confidence,m.min_confidence)),
    'Confira o acontecimento e suas evidências no painel.',
    jsonb_build_object('observationId',o.id,'eventId',e.id,'pilotFallback',true,'additionalModelCalls',0),
    ARRAY[e.id]::uuid[],'visual_state_observation',o.id,
    o.observed_at,o.observed_at,o.observed_at,o.created_at,o.created_at,o.created_at
  FROM public.visual_state_observations o
  JOIN public.camera_visual_entities m ON m.id=o.entity_id
    AND m.organization_id=o.organization_id AND m.camera_id=o.camera_id
    AND m.enabled=true AND m.primary_operational_marker=true AND m.entity_type='access_barrier'
  JOIN public.cameras c ON c.id=o.camera_id
    AND c.organization_id=o.organization_id AND c.site_id=o.site_id
    AND c.source_kind='live_camera' AND c.operational_sessions_enabled=true
  JOIN public.events e ON e.id=o.event_id
    AND e.organization_id=o.organization_id AND e.camera_id=o.camera_id
    AND e.site_id=o.site_id AND e.deleted_at IS NULL AND e.expires_at>clock_timestamp()
  JOIN private.aviso_visual_opening_fallback_pilots pilot
    ON pilot.organization_id=o.organization_id AND pilot.enabled=true
  LEFT JOIN public.intelligent_alert_settings settings ON settings.organization_id=o.organization_id
  WHERE coalesce(settings.enabled,true)
    AND o.observed_state='open' AND o.previous_visible_state IN ('closed','opening')
    AND o.transition_visible=true AND o.visibility='clear'
    AND o.confidence>=greatest(0.80,c.session_min_confidence,settings.minimum_confidence,m.min_confidence)
    AND o.observed_at BETWEEN clock_timestamp()-interval '15 minutes' AND clock_timestamp()+interval '1 minute'
    AND o.created_at BETWEEN clock_timestamp()-interval '15 minutes' AND clock_timestamp()+interval '1 minute'
    AND EXISTS (
      SELECT 1 FROM private.aviso_pilot_allowlist a WHERE a.organization_id=o.organization_id AND a.enabled=true
    )
    AND EXISTS (
      SELECT 1 FROM public.aviso_rules r WHERE r.organization_id=o.organization_id
        AND r.source_kind='intelligent' AND r.alert_code='establishment_opened'
        AND r.status='active'
        AND (r.camera_scope='all' OR (r.camera_scope='camera' AND r.camera_id=o.camera_id))
        AND e.created_at>=coalesce(r.activated_at,r.created_at)
        AND o.observed_at>=greatest(r.created_at,coalesce(r.activated_at,r.created_at))
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.intelligent_alerts a
      WHERE a.organization_id=o.organization_id AND a.camera_id=o.camera_id
        AND a.alert_code='establishment_opened'
        AND (a.observed_at at time zone 'America/Sao_Paulo')::date=
            (o.observed_at at time zone 'America/Sao_Paulo')::date
    )
  ORDER BY o.observed_at,o.id LIMIT p_limit
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS visual_inserted=ROW_COUNT;
  RETURN inserted+visual_inserted;
$additional$);
  EXECUTE definition;
END $bridge$;
COMMIT;
