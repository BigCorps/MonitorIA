BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE public.agents ADD COLUMN android_conventional boolean NOT NULL DEFAULT false;
ALTER TABLE public.agents ADD CONSTRAINT agents_one_android_identity
  CHECK (NOT (android_private AND android_conventional));
ALTER TABLE public.agent_installation_keys DROP CONSTRAINT installation_android_policy;
ALTER TABLE public.agent_installation_keys ADD CONSTRAINT installation_android_policy CHECK (
  (installation_platform IN ('desktop', 'android-conventional') AND android_authorization_id IS NULL) OR
  (installation_platform = 'android' AND android_authorization_id IS NOT NULL)
);

CREATE FUNCTION private.guard_android_conventional_marker()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF OLD.android_conventional AND NOT NEW.android_conventional THEN
    RAISE EXCEPTION 'android identity cannot become legacy';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.guard_android_conventional_marker() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER guard_android_conventional_marker BEFORE UPDATE ON public.agents
  FOR EACH ROW EXECUTE FUNCTION private.guard_android_conventional_marker();

CREATE FUNCTION public.pair_android_conventional_agent(
  p_code_hash text, p_token_hash text, p_key_id text, p_public_key_pem text, p_architecture text
) RETURNS TABLE(agent_id uuid)
LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' SET lock_timeout = '3s' SET statement_timeout = '15s' AS $$
DECLARE
  code public.agent_pairing_codes%ROWTYPE;
  paired record;
  camera_ids uuid[];
BEGIN
  IF p_key_id !~ '^[a-f0-9]{64}$' OR length(p_public_key_pem) NOT BETWEEN 80 AND 1024 THEN
    RAISE EXCEPTION 'invalid android identity';
  END IF;

  SELECT pc.* INTO code FROM public.agent_pairing_codes pc WHERE pc.code_hash = p_code_hash FOR UPDATE;
  IF code.id IS NULL OR code.revoked_at IS NOT NULL THEN RAISE EXCEPTION 'pairing not authorized'; END IF;
  IF code.used_at IS NOT NULL THEN
    IF EXISTS (
      SELECT 1 FROM public.agents a JOIN public.agent_installation_keys k ON k.agent_id = a.id
      WHERE a.id = code.used_by_agent_id AND a.organization_id = code.organization_id AND a.site_id = code.site_id
        AND a.agent_token_hash = p_token_hash AND a.status <> 'disabled' AND a.android_conventional
        AND k.key_id = p_key_id AND k.public_key_pem = p_public_key_pem AND k.installation_platform = 'android-conventional'
    ) THEN
      RETURN QUERY SELECT code.used_by_agent_id;
      RETURN;
    END IF;
    RAISE EXCEPTION 'pairing already used';
  END IF;
  IF code.expires_at <= now() THEN RAISE EXCEPTION 'pairing expired'; END IF;

  -- The legacy pairing RPC replaces the site's active Agent. This channel
  -- only enrolls an unused site and shares the private pilot's lock order.
  LOCK TABLE public.agents IN SHARE ROW EXCLUSIVE MODE;
  IF NOT EXISTS (SELECT 1 FROM public.sites s WHERE s.id = code.site_id AND s.organization_id = code.organization_id)
    OR EXISTS (SELECT 1 FROM public.agents a
      WHERE a.organization_id = code.organization_id AND a.site_id = code.site_id AND a.status <> 'disabled')
    OR EXISTS (SELECT 1 FROM public.android_agent_project_authorizations a
      WHERE a.organization_id = code.organization_id AND a.site_id = code.site_id)
  THEN RAISE EXCEPTION 'site unavailable'; END IF;

  SELECT array_agg(c.id) INTO camera_ids FROM (
    SELECT camera.id FROM public.cameras camera
    WHERE camera.organization_id = code.organization_id AND camera.site_id = code.site_id
      AND (code.camera_id IS NULL OR camera.id = code.camera_id)
    ORDER BY camera.id LIMIT 3 FOR SHARE
  ) c;
  IF coalesce(cardinality(camera_ids), 0) NOT BETWEEN 1 AND 2 THEN
    RAISE EXCEPTION 'one or two authorized cameras are required';
  END IF;
  SELECT * INTO STRICT paired FROM public.consume_agent_pairing_code(
    p_code_hash, 'MonitorIA Android', p_token_hash, 'android', p_architecture, '0.3.0', '{}'::jsonb);
  UPDATE public.agents a SET android_conventional = true WHERE a.id = paired.agent_id;
  INSERT INTO public.agent_installation_keys (agent_id, key_id, public_key_pem, installation_platform)
    VALUES (paired.agent_id, p_key_id, p_public_key_pem, 'android-conventional');
  INSERT INTO public.agent_cameras (agent_id, camera_id, enabled)
    SELECT paired.agent_id, authorized_camera, true FROM unnest(camera_ids) AS authorized_camera
    ON CONFLICT ON CONSTRAINT agent_cameras_pkey DO NOTHING;
  RETURN QUERY SELECT paired.agent_id::uuid;
END $$;
REVOKE ALL ON FUNCTION public.pair_android_conventional_agent(text,text,text,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pair_android_conventional_agent(text,text,text,text,text) TO service_role;

CREATE FUNCTION public.claim_android_monitoria_clip_request(
  p_agent_id uuid, p_organization_id uuid, p_site_id uuid, p_camera_ids uuid[]
) RETURNS TABLE(
  request_id uuid, asset_id uuid, event_id uuid, camera_id uuid, agent_event_id uuid, storage_path text,
  clip_starts_at timestamptz, clip_ends_at timestamptz, duration_seconds integer, attempt_count integer, claim_token uuid
)
LANGUAGE sql SECURITY INVOKER SET search_path = '' AS $$
  WITH next_request AS (
    SELECT req.id FROM public.clip_generation_requests req
    JOIN public.agent_cameras link ON link.agent_id = req.agent_id AND link.camera_id = req.camera_id AND link.enabled
    JOIN public.cameras camera ON camera.id = req.camera_id AND camera.organization_id = p_organization_id AND camera.site_id = p_site_id
    JOIN public.camera_entitlements rights ON rights.camera_id = req.camera_id AND rights.organization_id = p_organization_id
    WHERE req.agent_id = p_agent_id AND req.organization_id = p_organization_id
      AND (p_camera_ids IS NULL OR req.camera_id = ANY(p_camera_ids))
      AND rights.monitoring_allowed AND rights.clip_enabled
      AND ((req.status = 'pending' AND coalesce(req.next_attempt_at, req.created_at) <= now())
        OR (req.status = 'uploading' AND req.claim_expires_at <= now()))
    ORDER BY coalesce(req.next_attempt_at, req.created_at), req.created_at, req.id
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
$$;
REVOKE ALL ON FUNCTION public.claim_android_monitoria_clip_request(uuid,uuid,uuid,uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_android_monitoria_clip_request(uuid,uuid,uuid,uuid[]) TO service_role;

CREATE OR REPLACE FUNCTION public.refresh_operational_alerts_v1(p_recommended_agent_version text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private', 'pg_temp'
AS $function$
declare
  v_now timestamptz := clock_timestamp();
  v_open_before integer;
  v_open_after integer;
  v_resolved integer;
begin
  if coalesce((select auth.role()), '') <> 'service_role' then
    raise exception 'service role required' using errcode = '42501';
  end if;

  select count(*) into v_open_before
  from public.operational_alerts where status in ('open', 'acknowledged');

  perform private.upsert_operational_alert_v1(
    a.organization_id, a.site_id, null, a.id, 'agent_offline', 'critical',
    'agent_offline:' || a.id, 'Agent sem comunicação',
    format('O Agent %s não envia sinal há mais de 10 minutos.', a.name),
    jsonb_build_object('lastHeartbeatAt', a.last_heartbeat_at, 'thresholdMinutes', 10),
    jsonb_build_object('agentId', a.id, 'agentName', a.name), v_now
  )
  from public.agents a
  where a.status::text <> 'disabled'
    and coalesce(a.last_heartbeat_at, a.created_at) < v_now - interval '10 minutes';

  perform private.upsert_operational_alert_v1(
    c.organization_id, c.site_id, c.id, null, 'camera_offline', 'critical',
    'camera_offline:' || c.id, 'Câmera sem comunicação',
    format('A câmera %s não envia sinal há mais de 15 minutos.', c.name),
    jsonb_build_object('lastSeenAt', c.last_seen_at, 'thresholdMinutes', 15),
    jsonb_build_object('cameraId', c.id, 'cameraName', c.name), v_now
  )
  from public.cameras c
  where c.source_kind = 'live_camera' and c.status::text <> 'disabled'
    and coalesce(c.last_seen_at, c.created_at) < v_now - interval '15 minutes';

  perform private.upsert_operational_alert_v1(
    x.organization_id, a.site_id, null, x.agent_id, 'queue_accumulated',
    case when x.queued_events >= 500 then 'critical' else 'warning' end,
    'queue_accumulated:' || x.agent_id, 'Fila local acumulada',
    format('O Agent %s tem %s acontecimentos aguardando envio.', a.name, x.queued_events),
    jsonb_build_object('queuedEvents', x.queued_events, 'warningThreshold', 100, 'criticalThreshold', 500),
    jsonb_build_object('agentId', x.agent_id, 'recordedAt', x.recorded_at), v_now
  )
  from (
    select distinct on (h.agent_id)
      h.organization_id, h.agent_id, h.queued_events, h.recorded_at
    from public.agent_health h
    order by h.agent_id, h.recorded_at desc
  ) x
  join public.agents a on a.id = x.agent_id
  where x.queued_events >= 100;

  perform private.upsert_operational_alert_v1(
    x.organization_id, c.site_id, x.camera_id, null, 'analysis_failing',
    case when x.failures >= 10 then 'critical' else 'warning' end,
    'analysis_failing:' || x.camera_id, 'Análises com falha',
    format('%s análises da fonte %s falharam nos últimos 30 minutos.', x.failures, c.name),
    jsonb_build_object('failures', x.failures, 'windowMinutes', 30),
    jsonb_build_object('cameraId', x.camera_id, 'lastErrorCode', x.last_error_code), v_now
  )
  from (
    select organization_id, camera_id, count(*)::integer failures,
      max(left(coalesce(last_error, 'unknown'), 100)) last_error_code
    from public.analysis_jobs
    where status::text = 'failed' and created_at >= v_now - interval '30 minutes'
    group by organization_id, camera_id having count(*) >= 3
  ) x join public.cameras c on c.id = x.camera_id;

  perform private.upsert_operational_alert_v1(
    x.organization_id, c.site_id, x.camera_id, null, 'clip_failing',
    case when x.failures >= 10 then 'critical' else 'warning' end,
    'clip_failing:' || x.camera_id, 'Geração de clipes com falha',
    format('%s clipes da câmera %s falharam na última hora.', x.failures, c.name),
    jsonb_build_object('failures', x.failures, 'windowMinutes', 60),
    jsonb_build_object('cameraId', x.camera_id, 'lastErrorCode', x.last_error_code), v_now
  )
  from (
    select organization_id, camera_id, count(*)::integer failures,
      max(left(coalesce(error_code, 'unknown'), 100)) last_error_code
    from public.clip_generation_requests
    where status = 'failed' and updated_at >= v_now - interval '1 hour'
    group by organization_id, camera_id having count(*) >= 3
  ) x join public.cameras c on c.id = x.camera_id;

  perform private.upsert_operational_alert_v1(
    a.organization_id, c.site_id, a.camera_id, null, 'high_cost',
    case when a.severity = 'critical' then 'critical' else 'warning' end,
    'high_cost:' || a.id, 'Custo de IA acima do limite',
    'O consumo projetado atingiu o limite configurado para esta fonte.',
    jsonb_build_object('alertType', a.alert_type, 'observed', a.observed_value, 'threshold', a.threshold_value, 'unit', a.unit),
    jsonb_build_object('costAlertId', a.id, 'cameraId', a.camera_id), v_now
  )
  from public.ai_cost_alerts a
  left join public.cameras c on c.id = a.camera_id
  where a.status <> 'resolved';

  perform private.upsert_operational_alert_v1(
    x.organization_id, null, null, null, 'storage_pressure',
    case when x.expired_assets >= 250 then 'critical' else 'warning' end,
    'storage_pressure:' || x.organization_id, 'Armazenamento aguardando expurgo',
    format('%s arquivos expirados ainda aguardam remoção.', x.expired_assets),
    jsonb_build_object('expiredAssets', x.expired_assets, 'warningThreshold', 25),
    jsonb_build_object('oldestExpiredAt', x.oldest_expired_at), v_now
  )
  from (
    select organization_id, count(*)::integer expired_assets, min(expires_at) oldest_expired_at
    from public.storage_assets
    where expires_at < v_now - interval '2 hours' and deleted_at is null
    group by organization_id having count(*) >= 25
  ) x;

  perform private.upsert_operational_alert_v1(
    t.organization_id, c.site_id, t.camera_id, t.agent_id, 'trial_overdue', 'warning',
    'trial_overdue:' || t.id, 'Trial fora do prazo',
    'O período de exploração terminou e o trial ainda não foi encerrado.',
    jsonb_build_object('explorationEndsAt', t.exploration_ends_at, 'status', t.status::text),
    jsonb_build_object('trialRunId', t.id, 'cameraId', t.camera_id), v_now
  )
  from public.trial_runs t
  left join public.cameras c on c.id = t.camera_id
  where t.exploration_ends_at < v_now
    and t.status::text not in ('converted', 'expired', 'purged');

  perform private.upsert_operational_alert_v1(
    t.organization_id, c.site_id, t.camera_id, t.agent_id, 'purge_delayed', 'critical',
    'purge_delayed:' || t.id, 'Expurgo do trial atrasado',
    'O prazo de exclusão do trial venceu e o expurgo ainda não foi registrado.',
    jsonb_build_object('purgeAfter', t.purge_after, 'delayHours', round(extract(epoch from (v_now - t.purge_after)) / 3600, 1)),
    jsonb_build_object('trialRunId', t.id, 'cameraId', t.camera_id), v_now
  )
  from public.trial_runs t
  left join public.cameras c on c.id = t.camera_id
  where t.purge_after < v_now - interval '1 hour' and t.purged_at is null;

  perform private.upsert_operational_alert_v1(
    i.organization_id, null, null, null, 'pix_pending',
    case when i.due_at < v_now then 'critical' else 'warning' end,
    'pix_pending:' || i.id, 'Pagamento Pix pendente',
    format('A fatura %s permanece em aberto.', i.invoice_number),
    jsonb_build_object('dueAt', i.due_at, 'totalCents', i.total_cents, 'invoiceStatus', i.status::text),
    jsonb_build_object('invoiceId', i.id, 'invoiceNumber', i.invoice_number), v_now
  )
  from public.billing_invoices i
  where i.status::text in ('open', 'pending_payment')
    and coalesce(i.due_at, i.created_at + interval '1 day') < v_now + interval '1 hour';

  perform private.upsert_operational_alert_v1(
    p.organization_id, null, null, null, 'payment_divergent', 'critical',
    'payment_divergent:' || p.id, 'Valor do pagamento divergente',
    'O valor do Pix não corresponde ao total da fatura vinculada.',
    jsonb_build_object('paymentAmountCents', p.amount_cents, 'invoiceTotalCents', i.total_cents),
    jsonb_build_object('paymentId', p.id, 'invoiceId', i.id), v_now
  )
  from public.billing_pix_payments p
  join public.billing_invoices i on i.id = p.invoice_id
  where p.amount_cents <> i.total_cents;

  if nullif(trim(coalesce(p_recommended_agent_version, '')), '') is not null then
    perform private.upsert_operational_alert_v1(
      a.organization_id, a.site_id, null, a.id, 'outdated_agent', 'warning',
      'outdated_agent:' || a.id, 'Agent desatualizado',
      format('O Agent %s usa a versão %s; a recomendada é %s.', a.name, coalesce(a.version, 'não informada'), target.recommended_version),
      jsonb_build_object('installedVersion', a.version, 'recommendedVersion', target.recommended_version),
      jsonb_build_object('agentId', a.id, 'agentName', a.name), v_now
    )
    from public.agents a
    cross join lateral (select case
      when a.android_private then case when p_recommended_agent_version = '1.0.9' then '0.2.22-private' else null end
      when a.android_conventional then case when p_recommended_agent_version = '1.0.9' then '0.3.1' else null end
      when a.platform = 'android' then null
      else p_recommended_agent_version end as recommended_version) target
    where a.status::text <> 'disabled'
      and target.recommended_version is not null
      and coalesce(a.version, '') <> target.recommended_version;
  end if;

  perform private.upsert_operational_alert_v1(
    x.organization_id, null, null, null, 'assistant_unavailable',
    case when x.failures >= 10 then 'critical' else 'warning' end,
    'assistant_unavailable:' || x.organization_id, 'Assistente com falhas',
    format('%s solicitações do Assistente falharam nos últimos 30 minutos.', x.failures),
    jsonb_build_object('failures', x.failures, 'windowMinutes', 30),
    '{}'::jsonb, v_now
  )
  from (
    select organization_id, count(*)::integer failures
    from public.assistant_usage_events
    where status in ('failed', 'error') and created_at >= v_now - interval '30 minutes'
    group by organization_id having count(*) >= 3
  ) x;

  update public.operational_alerts
  set status = 'resolved', resolved_at = v_now,
      resolution_reason = 'condition_cleared'
  where status in ('open', 'acknowledged') and last_evaluated_at < v_now;
  get diagnostics v_resolved = row_count;

  select count(*) into v_open_after
  from public.operational_alerts where status in ('open', 'acknowledged');

  return jsonb_build_object(
    'evaluatedAt', v_now,
    'opened', greatest(0, v_open_after - v_open_before + v_resolved),
    'resolved', v_resolved,
    'active', v_open_after
  );
end;
$function$;
COMMIT;
