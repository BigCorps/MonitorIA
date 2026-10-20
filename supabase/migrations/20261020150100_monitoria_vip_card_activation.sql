-- MonitorIA VIP Gate 5: permits verified InfinitePay card payments as well as existing Pix.
-- Based on active production function 20/10/2026. No behavior change for Pix clients.
CREATE OR REPLACE FUNCTION public.activate_paid_vip_contract_v1(p_contract_id uuid, p_actor_user_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_contract public.vip_contracts%rowtype;
  v_project public.vip_projects%rowtype;
  v_invoice public.billing_invoices%rowtype;
  v_payment public.billing_pix_payments%rowtype;
  v_card_payment public.billing_card_payments%rowtype;
  v_trial public.trial_runs%rowtype;
  v_participant record;
  v_capacity integer;
  v_linked integer := 0;
  v_site_count integer := 0;
  v_member_count integer := 0;
  v_feature_count integer := 0;
  v_allowance jsonb;
begin
  perform private.require_monitoria_service_role();

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(p_contract_id::text || ':vip-activation', 0)
  );

  select contract.*
    into v_contract
  from public.vip_contracts contract
  where contract.id = p_contract_id
  for update;

  if not found then
    raise exception 'vip_contract_not_found';
  end if;

  select project.*
    into v_project
  from public.vip_projects project
  where project.id = v_contract.project_id
  for update;

  if not found
     or v_project.organization_id is null
     or v_project.organization_id <> v_contract.organization_id then
    raise exception 'vip_project_contract_mismatch';
  end if;

  if v_contract.status = 'active' and v_project.status = 'active' then
    select count(*) into v_linked
    from public.vip_project_cameras link
    where link.project_id = v_project.id
      and link.status = 'active';

    return jsonb_build_object(
      'success', true,
      'duplicate', true,
      'contractId', v_contract.id,
      'projectId', v_project.id,
      'status', 'active',
      'contractedCameras', v_contract.contracted_camera_count,
      'activeCameras', v_linked,
      'remainingCapacity', greatest(v_contract.contracted_camera_count - v_linked, 0)
    );
  end if;

  if v_contract.status <> 'paid_pending_activation'
     or v_project.status <> 'payment_pending' then
    raise exception 'vip_contract_not_ready_for_activation';
  end if;

  select invoice.*
    into v_invoice
  from public.billing_invoices invoice
  where invoice.id = v_contract.invoice_id
    and invoice.organization_id = v_contract.organization_id
  for update;

  if not found or v_invoice.status <> 'paid' or v_invoice.paid_at is null then
    raise exception 'vip_invoice_not_paid';
  end if;

  -- Keep the existing confirmed Pix path, with a separate confirmed card path.
  if v_contract.card_payment_id is not null then
    select payment.* into v_card_payment
    from public.billing_card_payments payment
    where payment.id = v_contract.card_payment_id
      and payment.invoice_id = v_invoice.id
      and payment.organization_id = v_contract.organization_id
    for update;
    if not found or v_card_payment.status <> 'confirmed'
       or v_card_payment.confirmed_at is null then
      raise exception 'vip_card_payment_not_confirmed';
    end if;
  else
  select payment.* 
    into v_payment 
  from public.billing_pix_payments payment 
  where payment.id = v_contract.payment_id 
    and payment.invoice_id = v_invoice.id 
    and payment.organization_id = v_contract.organization_id 
  for update; 
 
  if not found or v_payment.status <> 'confirmed' or v_payment.confirmed_at is null then 
    raise exception 'vip_payment_not_confirmed'; 
  end if;
  end if;

  if v_contract.base_period_start is null
     or v_contract.base_period_end is null
     or v_contract.base_period_end <= now() then
    raise exception 'vip_contract_period_invalid';
  end if;

  select trial.*
    into v_trial
  from public.trial_runs trial
  where trial.vip_project_id = v_project.id
    and trial.organization_id = v_contract.organization_id
  order by trial.created_at desc
  limit 1
  for update;

  if not found or v_trial.status <> 'converted' then
    raise exception 'vip_trial_not_converted';
  end if;

  select count(*)
    into v_capacity
  from public.trial_run_cameras participant
  where participant.trial_run_id = v_trial.id
    and participant.organization_id = v_contract.organization_id
    and participant.status <> 'removed';

  if v_capacity > v_contract.contracted_camera_count then
    raise exception 'vip_trial_exceeds_contracted_capacity';
  end if;

  for v_participant in
    select camera.id as camera_id, camera.site_id
    from public.trial_run_cameras participant
    join public.cameras camera
      on camera.id = participant.camera_id
     and camera.organization_id = participant.organization_id
    where participant.trial_run_id = v_trial.id
      and participant.organization_id = v_contract.organization_id
      and participant.status <> 'removed'
    order by participant.created_at, participant.id
  loop
    insert into public.vip_project_sites (
      project_id, organization_id, site_id, status, linked_source, metadata
    )
    values (
      v_project.id, v_contract.organization_id, v_participant.site_id,
      'active', 'trial_activation',
      jsonb_build_object('trialRunId', v_trial.id)
    )
    on conflict (project_id, site_id)
    do update set
      status = 'active',
      linked_source = 'trial_activation',
      removed_at = null,
      updated_at = now(),
      metadata = public.vip_project_sites.metadata ||
        jsonb_build_object('trialRunId', v_trial.id);

    insert into public.vip_project_cameras (
      project_id, organization_id, camera_id, site_id, status,
      linked_source, linked_by, metadata
    )
    values (
      v_project.id, v_contract.organization_id, v_participant.camera_id,
      v_participant.site_id, 'active', 'trial_activation',
      p_actor_user_id,
      jsonb_build_object('trialRunId', v_trial.id)
    )
    on conflict (project_id, camera_id)
    do update set
      site_id = excluded.site_id,
      status = 'active',
      linked_source = 'trial_activation',
      linked_by = coalesce(excluded.linked_by, public.vip_project_cameras.linked_by),
      linked_at = now(),
      removed_at = null,
      updated_at = now(),
      metadata = public.vip_project_cameras.metadata ||
        jsonb_build_object('trialRunId', v_trial.id);

    update public.cameras
    set analysis_plan_code = 'intensive',
        updated_at = now()
    where id = v_participant.camera_id
      and organization_id = v_contract.organization_id;
  end loop;

  insert into public.vip_project_members (
    project_id, organization_id, user_id, role, status, source, added_by
  )
  select
    v_project.id,
    member.organization_id,
    member.user_id,
    member.role::text,
    'active',
    'organization_sync',
    p_actor_user_id
  from public.organization_members member
  where member.organization_id = v_contract.organization_id
  on conflict (project_id, user_id)
  do update set
    role = excluded.role,
    status = 'active',
    source = case
      when public.vip_project_members.source = 'manual'
        then public.vip_project_members.source
      else 'organization_sync'
    end,
    removed_at = null,
    updated_at = now();

  insert into public.vip_project_features (
    project_id, feature_code, enabled, source, config, updated_by
  )
  select
    v_project.id,
    feature.code,
    feature.default_enabled_vip,
    'catalog_default',
    '{}'::jsonb,
    p_actor_user_id
  from public.vip_feature_catalog feature
  on conflict (project_id, feature_code)
  do nothing;

  update public.vip_contracts
  set status = 'active',
      activated_at = coalesce(activated_at, now()),
      updated_at = now(),
      metadata = metadata || jsonb_build_object(
        'activationPending', false,
        'activatedByGate', 5
      )
  where id = v_contract.id
  returning * into v_contract;

  perform public.transition_vip_project(
    v_project.id,
    'active',
    p_actor_user_id,
    null,
    jsonb_build_object(
      'source', 'vip_paid_contract_activation',
      'contractId', v_contract.id,
      'invoiceId', v_invoice.id,
      'paymentId', coalesce(v_payment.id, v_card_payment.id)
    )
  );

  v_allowance := public.ensure_vip_assistant_allowance_v1(
    v_contract.organization_id
  );

  select count(*) into v_linked
  from public.vip_project_cameras link
  where link.project_id = v_project.id and link.status = 'active';

  select count(*) into v_site_count
  from public.vip_project_sites link
  where link.project_id = v_project.id and link.status = 'active';

  select count(*) into v_member_count
  from public.vip_project_members member
  where member.project_id = v_project.id and member.status = 'active';

  select count(*) into v_feature_count
  from public.vip_project_features feature
  where feature.project_id = v_project.id and feature.enabled;

  insert into public.audit_logs (
    organization_id, actor_user_id, action, entity_type, entity_id, metadata
  )
  values (
    v_contract.organization_id,
    p_actor_user_id,
    'vip.contract_activated',
    'vip_contract',
    v_contract.id::text,
    jsonb_build_object(
      'projectId', v_project.id,
      'trialRunId', v_trial.id,
      'activeCameras', v_linked,
      'contractedCameras', v_contract.contracted_camera_count,
      'activeSites', v_site_count,
      'activeMembers', v_member_count,
      'enabledFeatures', v_feature_count,
      'assistantAllowance', v_allowance
    )
  );

  return jsonb_build_object(
    'success', true,
    'duplicate', false,
    'contractId', v_contract.id,
    'projectId', v_project.id,
    'status', 'active',
    'contractedCameras', v_contract.contracted_camera_count,
    'activeCameras', v_linked,
    'remainingCapacity', greatest(v_contract.contracted_camera_count - v_linked, 0),
    'activeSites', v_site_count,
    'activeMembers', v_member_count,
    'enabledFeatures', v_feature_count,
    'assistantAllowance', v_allowance
  );
end;
$function$
;
grant execute on function public.activate_paid_vip_contract_v1(uuid,uuid) to service_role; -- keep legacy Pix grants untouched
