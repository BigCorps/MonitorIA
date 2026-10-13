-- Standard: opcao autonoma de 60 minutos com ate seis cameras.
-- Nao altera o contrato VIP, o Agent ou os entitlements existentes.
-- Reutiliza as RPCs multicamera ja homologadas pelo trial sales_assisted,
-- registrando a origem self-service de forma explicita e auditavel.
create or replace function public.choose_standard_multicamera_trial_v1(
  p_organization_id uuid
) returns jsonb
language plpgsql security definer set search_path to ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_trial public.trial_runs%rowtype;
begin
  if v_user_id is null or not private.monitoria_billing_manager(p_organization_id) then
    raise exception 'not_authorized';
  end if;
  if not exists (
    select 1 from auth.users u
    where u.id = v_user_id and u.email_confirmed_at is not null
  ) then
    raise exception 'email_confirmation_required';
  end if;

  -- A origem VIP e reservada ao fluxo com projeto/convite.
  if exists (
    select 1 from public.vip_projects v
    where v.organization_id = p_organization_id
      and v.status <> 'cancelled'
  ) then
    raise exception 'vip_trial_managed_separately';
  end if;

  -- Este atalho nao concede um segundo trial a quem contratou.
  perform private.assert_sales_trial_organization_eligibility(
    p_organization_id, v_user_id
  );

  select * into v_trial from public.trial_runs
  where organization_id = p_organization_id for update;

  if found then
    if v_trial.status not in ('draft', 'ready')
       or v_trial.trial_mode = 'sales_assisted'
       or v_trial.sales_invite_id is not null
       or v_trial.vip_project_id is not null
       or v_trial.capture_started_at is not null then
      raise exception 'trial_selection_locked';
    end if;

    delete from public.trial_run_cameras
    where trial_run_id = v_trial.id;

    update public.trial_runs
       set trial_mode = 'sales_assisted',
           duration_minutes = 60, max_cameras = 6,
           camera_id = null, agent_id = null,
           selected_plan_code = 'intensive',
           status = 'draft', ready_at = null,
           last_readiness_check_at = null,
           readiness_snapshot = null,
           status_reason = 'standard_multicamera_selected',
           metadata = coalesce(metadata, '{}'::jsonb) ||
             '{"standardTrial":"multicamera_60m","origin":"self_service"}'::jsonb,
           updated_at = now()
     where id = v_trial.id returning * into v_trial;
  else
    insert into public.trial_runs (
      organization_id, trial_mode, duration_minutes, max_cameras,
      selected_plan_code, status, status_reason, interaction_limit,
      interactions_used, metadata
    ) values (
      p_organization_id, 'sales_assisted', 60, 6,
      'intensive', 'draft', 'standard_multicamera_selected', 21, 0,
      '{"standardTrial":"multicamera_60m","origin":"self_service",
        "captureHours":1,"explorationDays":7,"purgeGraceDays":7}'::jsonb
    ) returning * into v_trial;
  end if;

  insert into public.audit_logs (
    organization_id, actor_user_id, action, entity_type, entity_id, metadata
  ) values (
    p_organization_id, v_user_id, 'trial.standard_multicamera_selected',
    'trial_run', v_trial.id::text,
    jsonb_build_object('durationMinutes', 60, 'maxCameras', 6)
  );

  return jsonb_build_object(
    'success', true, 'trialId', v_trial.id,
    'durationMinutes', v_trial.duration_minutes,
    'maxCameras', v_trial.max_cameras,
    'status', v_trial.status
  );
end;
$$;
revoke all on function public.choose_standard_multicamera_trial_v1(uuid) from public, anon;
grant execute on function public.choose_standard_multicamera_trial_v1(uuid) to authenticated;
