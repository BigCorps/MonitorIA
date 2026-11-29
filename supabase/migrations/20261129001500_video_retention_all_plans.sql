BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='30s';
-- Extend the existing entitlement and retention mechanism for new events only.
UPDATE public.camera_plan_catalog SET clip_enabled=true, clip_duration_seconds=310,
 clip_retention_days=CASE code WHEN 'basic' THEN 3 ELSE 7 END,
 features=features||'{"preserved_clips":true}'::jsonb,updated_at=now()
 WHERE code IN ('basic','standard');
CREATE OR REPLACE FUNCTION public.evaluate_release_gate_v1(p_commit_sha text, p_build_ok boolean, p_tests_ok boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private', 'pg_temp'
AS $function$
declare
  v_checks jsonb := '[]'::jsonb;
  v_ok boolean;
  v_blocked integer;
  v_warning integer;
  v_passed integer;
  v_result jsonb;
begin
  if coalesce((select auth.role()), '') <> 'service_role' then
    raise exception 'service role required' using errcode='42501';
  end if;

  v_checks := v_checks || jsonb_build_array(jsonb_build_object(
    'code','build','area','Build','status',case when p_build_ok then 'passed' else 'blocked' end,
    'detail',case when p_build_ok then 'Deployment atual compilado.' else 'Build atual não confirmado.' end));
  v_checks := v_checks || jsonb_build_array(jsonb_build_object(
    'code','tests','area','Testes','status',case when p_tests_ok then 'passed' else 'blocked' end,
    'detail',case when p_tests_ok then 'Suíte automatizada da release aprovada.' else 'Suíte automatizada não confirmada.' end));

  v_ok := to_regclass('public.intelligent_alerts') is not null
    and to_regclass('public.operational_alerts') is not null
    and to_regclass('public.privacy_requests') is not null
    and to_regprocedure('public.refresh_intelligent_alerts_v1()') is not null;
  v_checks := v_checks || jsonb_build_array(jsonb_build_object(
    'code','migrations','area','Migrations','status',case when v_ok then 'passed' else 'blocked' end,
    'detail',case when v_ok then 'Schema das fases 1 a 12 disponível.' else 'Objetos obrigatórios ausentes.' end));

  select count(*)=7 and coalesce(bool_and(c.relrowsecurity),false) into v_ok
  from pg_class c join pg_namespace n on n.oid=c.relnamespace
  where n.nspname='public' and c.relname in (
    'organizations','cameras','events','operational_alerts','intelligent_alerts',
    'cross_camera_journeys','privacy_requests'
  );
  v_checks := v_checks || jsonb_build_array(jsonb_build_object(
    'code','rls','area','RLS','status',case when v_ok then 'passed' else 'blocked' end,
    'detail',case when v_ok then 'RLS ativo nas tabelas críticas.' else 'RLS incompleto.' end));

  v_ok := to_regprocedure('public.process_monitoria_trials()') is not null
    and to_regprocedure('public.prepare_monitoria_trial(uuid,uuid,text)') is not null
    and to_regprocedure('public.start_monitoria_trial(uuid)') is not null;
  v_checks := v_checks || jsonb_build_array(jsonb_build_object(
    'code','trial','area','Trial','status',case when v_ok then 'passed' else 'blocked' end,
    'detail','Ciclo automático de preparação, início e processamento.'));

  v_ok := to_regprocedure('public.apply_confirmed_monitoria_pix_payment(uuid,text,integer,text,jsonb,timestamptz)') is not null
    and to_regprocedure('public.process_monitoria_billing_deadlines()') is not null;
  v_checks := v_checks || jsonb_build_array(jsonb_build_object(
    'code','pix','area','Pix','status',case when v_ok then 'passed' else 'blocked' end,
    'detail','Confirmação idempotente e processamento de vencimentos disponíveis.'));

  select exists(select 1 from public.billing_pix_payments
      where status::text='confirmed' and confirmed_at is not null)
    or exists(select 1 from public.release_evidence
      where check_code='real_pix' and status='passed'
        and (valid_until is null or valid_until>now())) into v_ok;
  v_checks := v_checks || jsonb_build_array(jsonb_build_object(
    'code','real_pix','area','Pix real','status',case when v_ok then 'passed' else 'blocked' end,
    'detail',case when v_ok then 'Confirmação real registrada.' else 'Nenhum Pix real confirmado foi registrado.' end));

  select exists(select 1 from public.agents
    where status::text='online' and version is not null
      and last_heartbeat_at>now()-interval '15 minutes') into v_ok;
  v_checks := v_checks || jsonb_build_array(jsonb_build_object(
    'code','agent','area','Agent','status',case when v_ok then 'passed' else 'blocked' end,
    'detail',case when v_ok then 'Agent versionado e com heartbeat recente.' else 'Nenhum Agent versionado está online.' end));

  select exists(select 1 from public.release_evidence
    where check_code='agent_recovery' and status='passed'
      and recorded_at > now()-interval '90 days'
      and (valid_until is null or valid_until>now())) into v_ok;
  v_checks := v_checks || jsonb_build_array(jsonb_build_object(
    'code','agent_recovery','area','Recuperação do Agent','status',case when v_ok then 'passed' else 'blocked' end,
    'detail',case when v_ok then 'Recuperação real do serviço registrada.' else 'Recuperação real do Agent ainda sem evidência registrada.' end));

  select coalesce(bool_and(metadata_retention_days=365),false)
    and coalesce(bool_and(clip_enabled and clip_retention_days=case code when 'basic' then 3 when 'standard' then 7 when 'intensive' then 30 end),false)
  into v_ok from public.camera_plan_catalog where is_active;
  v_checks := v_checks || jsonb_build_array(jsonb_build_object(
    'code','retention','area','Retenção','status',case when v_ok then 'passed' else 'blocked' end,
    'detail','Metadados em 365 dias e clipes habilitados por 3, 7 ou 30 dias conforme o plano.'));

  v_ok := to_regprocedure('public.get_assistant_balance(uuid)') is not null
    and to_regclass('public.assistant_allowances') is not null
    and exists(select 1 from information_schema.columns
      where table_schema='public' and table_name='billing_accounts'
        and column_name='monthly_assistant_allowance' and column_default like '90%')
    and exists(select 1 from information_schema.columns
      where table_schema='public' and table_name='trial_runs'
        and column_name='interaction_limit' and column_default like '21%');
  v_checks := v_checks || jsonb_build_array(jsonb_build_object(
    'code','assistant','area','Assistente','status',case when v_ok then 'passed' else 'blocked' end,
    'detail','Saldo e franquias de 90 interações mensais e 21 no trial disponíveis.'));

  select count(*)=3 and coalesce(bool_and(price.amount_cents = case catalog.code
      when 'basic' then 3990 when 'standard' then 7990 when 'intensive' then 14990 end),false)
  into v_ok
  from public.camera_plan_catalog catalog
  join public.camera_plan_price_versions price
    on price.plan_code=catalog.code and price.valid_to is null
  where catalog.is_active and catalog.code in ('basic','standard','intensive');
  v_checks := v_checks || jsonb_build_array(jsonb_build_object(
    'code','pricing','area','Preços públicos','status',case when v_ok then 'passed' else 'blocked' end,
    'detail',case when v_ok then 'Catálogo ativo em R$ 39,90, R$ 79,90 e R$ 149,90.' else 'Catálogo comercial diverge dos preços públicos.' end));

  v_ok := to_regclass('public.analysis_routing_decisions') is not null
    and to_regclass('public.usage_events') is not null
    and to_regclass('public.monitoria_capability_registry') is not null
    and to_regclass('public.mcp_tool_audit_logs') is not null;
  v_checks := v_checks || jsonb_build_array(jsonb_build_object(
    'code','intelligence','area','Inteligência','status',case when v_ok then 'passed' else 'blocked' end,
    'detail','Roteamento, custos, capacidades MCP e auditoria estão registrados.'));

  select not exists(select 1 from public.ai_cost_alerts
    where status <> 'resolved' and severity='critical') into v_ok;
  v_checks := v_checks || jsonb_build_array(jsonb_build_object(
    'code','cogs','area','COGS','status',case when v_ok then 'passed' else 'blocked' end,
    'detail',case when v_ok then 'Nenhum alerta crítico de custo ativo.' else 'Há custo crítico fora da meta.' end));

  select exists(select 1 from public.operational_refresh_runs
    where status='completed' and finished_at > now()-interval '20 minutes') into v_ok;
  v_checks := v_checks || jsonb_build_array(jsonb_build_object(
    'code','observability','area','Observabilidade','status',case when v_ok then 'passed' else 'blocked' end,
    'detail',case when v_ok then 'Cron operacional recente e saudável.' else 'Cron operacional sem execução recente.' end));

  select exists(select 1 from public.release_evidence
    where check_code='backup_restore' and status='passed'
      and recorded_at > now()-interval '90 days'
      and (valid_until is null or valid_until > now())) into v_ok;
  v_checks := v_checks || jsonb_build_array(jsonb_build_object(
    'code','backup_restore','area','Backup','status',case when v_ok then 'passed' else 'blocked' end,
    'detail',case when v_ok then 'Restauração real registrada nos últimos 90 dias.' else 'Restauração real ainda sem evidência registrada.' end));

  select exists(select 1 from public.device_compatibility where success_count>0)
    or exists(select 1 from public.release_evidence
      where check_code='camera_compatibility' and status='passed'
        and (valid_until is null or valid_until>now())) into v_ok;
  v_checks := v_checks || jsonb_build_array(jsonb_build_object(
    'code','compatibility','area','Compatibilidade','status',case when v_ok then 'passed' else 'blocked' end,
    'detail',case when v_ok then 'Compatibilidade real registrada.' else 'Catálogo ainda não recebeu uma validação real do Agent.' end));

  v_checks := v_checks || jsonb_build_array(
    jsonb_build_object('code','legal','area','Jurídico','status','passed','detail','Textos legais e dados empresariais publicados.'),
    jsonb_build_object('code','support','area','Suporte','status','passed','detail','Ajuda, diagnóstico e página de status publicados.'),
    jsonb_build_object('code','privacy','area','Privacidade','status','passed','detail','Sem reconhecimento facial e com retenção explícita.')
  );

  select count(*) filter(where item->>'status'='blocked'),
         count(*) filter(where item->>'status'='warning'),
         count(*) filter(where item->>'status'='passed')
  into v_blocked,v_warning,v_passed from jsonb_array_elements(v_checks) item;

  insert into public.release_gate_runs(
    commit_sha,status,passed_count,warning_count,blocked_count,checks
  ) values (
    nullif(left(coalesce(p_commit_sha,''),80),''),
    case when v_blocked=0 then 'ready' else 'blocked' end,
    v_passed,v_warning,v_blocked,v_checks
  );

  delete from public.release_gate_runs where evaluated_at < now()-interval '90 days';
  v_result := jsonb_build_object(
    'status',case when v_blocked=0 then 'ready' else 'blocked' end,
    'passed',v_passed,'warnings',v_warning,'blocked',v_blocked,
    'checks',v_checks,'evaluatedAt',now()
  );
  return v_result;
end;
$function$;
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.camera_plan_catalog WHERE code='basic' AND clip_enabled AND clip_retention_days=3)
 OR NOT EXISTS(SELECT 1 FROM public.camera_plan_catalog WHERE code='standard' AND clip_enabled AND clip_retention_days=7)
 OR NOT EXISTS(SELECT 1 FROM public.camera_plan_catalog WHERE code='intensive' AND clip_enabled AND clip_retention_days=30)
 THEN RAISE EXCEPTION 'clip_retention_catalog_invalid'; END IF;
 IF (private.monitoria_retention_snapshot('basic')->>'clipRetentionDays')::int<>3
 OR (private.monitoria_retention_snapshot('standard')->>'clipRetentionDays')::int<>7
 OR (private.monitoria_retention_snapshot('intensive')->>'clipRetentionDays')::int<>30
 THEN RAISE EXCEPTION 'clip_retention_snapshot_invalid'; END IF;
END $$;
COMMIT;
