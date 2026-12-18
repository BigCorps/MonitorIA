-- Fase 2E / #359: preservar a função e substituir somente dois SELECTs.
-- O guard recusa drift para não sobrescrever mudanças de outras frentes.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '20s';
DO $guard$
BEGIN
  IF md5(replace(pg_get_functiondef('public.refresh_operational_alerts_v1(text)'::regprocedure), chr(13), '')) <> '03e4e3f5f6af99200296792282f3ee7a' THEN
    RAISE EXCEPTION 'refresh_operational_alerts_v1 baseline drift; review before replacing';
  END IF;
END
$guard$;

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
  v_mosaic_health_active boolean := private.vip_mosaic_health_cycle_fresh();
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
    and (not v_mosaic_health_active or not exists(
      select 1 from public.vip_mosaic_operation_requests q where q.agent_id=a.id and q.organization_id=a.organization_id))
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
    and (not v_mosaic_health_active or not exists(select 1 from public.vip_mosaic_tiles t join public.vip_mosaic_groups g on g.id=t.group_id and g.organization_id=t.organization_id
      join public.vip_mosaic_operation_requests q on q.agent_id=g.agent_id and q.organization_id=g.organization_id
      where t.camera_id=c.id and t.organization_id=c.organization_id and g.active))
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
    select h.organization_id, h.agent_id, h.queued_events, h.recorded_at
    from public.agents source_agent
    cross join lateral (
      select health.organization_id, health.agent_id, health.queued_events, health.recorded_at
      from public.agent_health health
      where health.agent_id = source_agent.id
      order by health.recorded_at desc
      limit 1
    ) h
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
    where status = 'failed'::public.analysis_job_status and created_at >= v_now - interval '30 minutes'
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
  where status in ('open', 'acknowledged') and alert_code <> 'pdv_sync_delayed' and (not v_mosaic_health_active or dedupe_key not like 'vip_mosaic:%') and last_evaluated_at < v_now;
  get diagnostics v_resolved = row_count;

  perform private.refresh_pdv_sync_health_v1();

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
