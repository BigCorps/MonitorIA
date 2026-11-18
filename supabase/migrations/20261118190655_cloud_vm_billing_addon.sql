-- Adicional fixo por câmera conectada à VM MonitorIA: R$ 39,90/30 dias.
-- Não altera preço dos planos, clientes com Agent local, faturas já emitidas,
-- nem os fluxos existentes de Pix, cartão ou renovação. O cálculo é servidor.
-- A assinatura Cloud precisa ter instalação verificada + vínculo ativo.

CREATE OR REPLACE FUNCTION public.calculate_organization_invoice(p_organization_id uuid, p_camera_plans jsonb, p_service_start timestamp with time zone DEFAULT now(), p_service_end timestamp with time zone DEFAULT (now() + '30 days'::interval))
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_requested_count integer;
  v_valid_count integer;
  v_subtotal integer;
  v_discount integer;
  v_total integer;
  v_items jsonb;
  v_cloud_vm_items jsonb := '[]'::jsonb;
  v_cloud_vm_cents integer := 0;
begin
  if not private.monitoria_billing_manager(p_organization_id) then
    raise exception 'not_authorized';
  end if;

  if p_camera_plans is null or jsonb_typeof(p_camera_plans) <> 'array' then
    raise exception 'camera_plans_must_be_array';
  end if;

  if p_service_end <= p_service_start then
    raise exception 'invalid_service_period';
  end if;

  v_requested_count := jsonb_array_length(p_camera_plans);
  if v_requested_count < 1 then
    raise exception 'at_least_one_camera_required';
  end if;

  if (
    select count(*)
    from (
      select item->>'cameraId' as camera_id
      from jsonb_array_elements(p_camera_plans) item
      group by item->>'cameraId'
    ) distinct_cameras
  ) <> v_requested_count then
    raise exception 'duplicate_camera_selection';
  end if;

  with requested as (
    select
      (item->>'cameraId')::uuid as camera_id,
      item->>'planCode' as plan_code
    from jsonb_array_elements(p_camera_plans) item
  ),
  valid as (
    select
      requested.camera_id,
      camera.name as camera_name,
      requested.plan_code,
      plan.display_name as plan_name,
      price.id as price_version_id,
      price.amount_cents
    from requested
    join public.cameras camera
      on camera.id = requested.camera_id
     and camera.organization_id = p_organization_id
    join public.camera_plan_catalog plan
      on plan.code = requested.plan_code
     and plan.is_active
    join lateral (
      select current_price.id, current_price.amount_cents
      from public.camera_plan_price_versions current_price
      where current_price.plan_code = requested.plan_code
        and current_price.valid_from <= p_service_start
        and (
          current_price.valid_to is null
          or current_price.valid_to > p_service_start
        )
      order by current_price.valid_from desc
      limit 1
    ) price on true
  )
  select count(*) into v_valid_count from valid;

  if v_valid_count <> v_requested_count then
    raise exception 'invalid_camera_or_plan_selection';
  end if;

  with requested as (
    select
      (item->>'cameraId')::uuid as camera_id,
      item->>'planCode' as plan_code
    from jsonb_array_elements(p_camera_plans) item
  ),
  valid as (
    select
      requested.camera_id,
      camera.name as camera_name,
      requested.plan_code,
      plan.display_name as plan_name,
      price.id as price_version_id,
      price.amount_cents
    from requested
    join public.cameras camera
      on camera.id = requested.camera_id
     and camera.organization_id = p_organization_id
    join public.camera_plan_catalog plan
      on plan.code = requested.plan_code
     and plan.is_active
    join lateral (
      select current_price.id, current_price.amount_cents
      from public.camera_plan_price_versions current_price
      where current_price.plan_code = requested.plan_code
        and current_price.valid_from <= p_service_start
        and (
          current_price.valid_to is null
          or current_price.valid_to > p_service_start
        )
      order by current_price.valid_from desc
      limit 1
    ) price on true
  ),
  ranked as (
    select
      valid.*,
      row_number() over (
        order by valid.amount_cents desc, valid.camera_id
      )::integer as billing_position
    from valid
  ),
  priced as (
    select
      ranked.*,
      coalesce(tier.discount_basis_points, 0) as discount_basis_points,
      round(
        ranked.amount_cents *
        coalesce(tier.discount_basis_points, 0) / 10000.0
      )::integer as discount_amount_cents
    from ranked
    left join lateral (
      select active_tier.discount_basis_points
      from public.volume_discount_tiers active_tier
      where active_tier.is_active
        and ranked.billing_position >= active_tier.minimum_position
        and (
          active_tier.maximum_position is null
          or ranked.billing_position <= active_tier.maximum_position
        )
      order by active_tier.minimum_position desc
      limit 1
    ) tier on true
  )
  select
    coalesce(sum(amount_cents), 0)::integer,
    coalesce(sum(discount_amount_cents), 0)::integer,
    coalesce(sum(amount_cents - discount_amount_cents), 0)::integer,
    coalesce(
      jsonb_agg(
        jsonb_build_object(
          'cameraId', camera_id,
          'cameraName', camera_name,
          'planCode', plan_code,
          'planName', plan_name,
          'priceVersionId', price_version_id,
          'billingPosition', billing_position,
          'baseAmountCents', amount_cents,
          'discountBasisPoints', discount_basis_points,
          'discountAmountCents', discount_amount_cents,
          'totalAmountCents', amount_cents - discount_amount_cents
        )
        order by billing_position
      ),
      '[]'::jsonb
    )
  into v_subtotal, v_discount, v_total, v_items
  from priced;

  -- Somente câmeras realmente vinculadas à VM MonitorIA (não pedidos
  -- pendentes, instalações não verificadas, ou Agents locais).
  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'cameraId', active_cloud.camera_id,
        'cameraName', active_cloud.camera_name,
        'amountCents', 3990
      ) order by active_cloud.camera_name, active_cloud.camera_id
    ), '[]'::jsonb
  )
  into v_cloud_vm_items
  from (
    select distinct on (request.camera_id)
      request.camera_id,
      camera.name as camera_name
    from public.cloud_assisted_requests request
    join private.cloud_assisted_installations installation
      on installation.request_id = request.id
     and installation.organization_id = request.organization_id
     and installation.agent_id = request.agent_id
     and installation.verified_at is not null
    join public.agent_cameras assignment
      on assignment.agent_id = request.agent_id
     and assignment.camera_id = request.camera_id
     and assignment.enabled
    join public.cameras camera
      on camera.id = request.camera_id
     and camera.organization_id = request.organization_id
    where request.organization_id = p_organization_id
      and request.mode = 'cloud_assisted'
      and request.state = 'pronto'
      and exists (
        select 1 from jsonb_array_elements(p_camera_plans) selected
        where selected->>'cameraId' = request.camera_id::text
      )
    order by request.camera_id, installation.verified_at desc
  ) active_cloud;

  v_cloud_vm_cents := jsonb_array_length(v_cloud_vm_items) * 3990;

  return jsonb_build_object(
    'calculationVersion', 'volume-marginal-v1',
    'organizationId', p_organization_id,
    'currency', 'BRL',
    'serviceStart', p_service_start,
    'serviceEnd', p_service_end,
    'subtotalCents', v_subtotal + v_cloud_vm_cents,
    'discountCents', v_discount,
    'totalCents', v_total + v_cloud_vm_cents,
    'cloudVmCents', v_cloud_vm_cents,
    'cloudVmItems', v_cloud_vm_items,
    'cameraCount', v_requested_count,
    'items', v_items
  );
end;
$function$
;

CREATE OR REPLACE FUNCTION public.create_organization_draft_invoice(p_organization_id uuid, p_camera_plans jsonb, p_service_start timestamp with time zone DEFAULT now(), p_service_end timestamp with time zone DEFAULT (now() + '30 days'::interval))
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_calculation jsonb;
  v_invoice_id uuid;
  v_invoice_number text;
  v_item jsonb;
  v_cloud_item jsonb;
  v_item_id uuid;
  v_existing_plan text;
  v_existing_status public.camera_subscription_status;
begin
  if not private.monitoria_billing_manager(p_organization_id) then
    raise exception 'not_authorized';
  end if;

  v_calculation := public.calculate_organization_invoice(
    p_organization_id,
    p_camera_plans,
    p_service_start,
    p_service_end
  );

  update public.billing_invoices
  set status = 'void',
      updated_at = now(),
      metadata = metadata || jsonb_build_object(
        'voidReason', 'replaced_by_new_draft'
      )
  where organization_id = p_organization_id
    and status = 'draft';

  v_invoice_number := private.next_monitoria_invoice_number();

  insert into public.billing_invoices (
    organization_id,
    invoice_number,
    status,
    currency,
    service_period_start,
    service_period_end,
    subtotal_cents,
    discount_cents,
    adjustment_cents,
    total_cents,
    created_by,
    metadata
  )
  values (
    p_organization_id,
    v_invoice_number,
    'draft',
    'BRL',
    p_service_start,
    p_service_end,
    (v_calculation->>'subtotalCents')::integer,
    (v_calculation->>'discountCents')::integer,
    0,
    (v_calculation->>'totalCents')::integer,
    (select auth.uid()),
    jsonb_build_object('phase', 'commercial_foundation')
  )
  returning id into v_invoice_id;

  for v_item in
    select value from jsonb_array_elements(v_calculation->'items')
  loop
    insert into public.billing_invoice_items (
      invoice_id,
      organization_id,
      camera_id,
      plan_code,
      price_version_id,
      item_type,
      description,
      quantity,
      billing_position,
      base_amount_cents,
      discount_basis_points,
      discount_amount_cents,
      total_amount_cents,
      service_start,
      service_end,
      metadata
    )
    values (
      v_invoice_id,
      p_organization_id,
      (v_item->>'cameraId')::uuid,
      v_item->>'planCode',
      (v_item->>'priceVersionId')::uuid,
      'camera_subscription',
      (v_item->>'cameraName') || ' — ' || (v_item->>'planName'),
      1,
      (v_item->>'billingPosition')::integer,
      (v_item->>'baseAmountCents')::integer,
      (v_item->>'discountBasisPoints')::integer,
      (v_item->>'discountAmountCents')::integer,
      (v_item->>'totalAmountCents')::integer,
      p_service_start,
      p_service_end,
      jsonb_build_object('calculationVersion', 'volume-marginal-v1')
    )
    returning id into v_item_id;

    select subscription.plan_code, subscription.status
      into v_existing_plan, v_existing_status
    from public.camera_subscriptions subscription
    where subscription.camera_id = (v_item->>'cameraId')::uuid;

    if not found then
      insert into public.camera_subscriptions (
        camera_id,
        organization_id,
        plan_code,
        price_version_id,
        status,
        metadata
      )
      values (
        (v_item->>'cameraId')::uuid,
        p_organization_id,
        v_item->>'planCode',
        (v_item->>'priceVersionId')::uuid,
        'pending_payment',
        jsonb_build_object('draftInvoiceId', v_invoice_id)
      );

      insert into public.camera_subscription_changes (
        organization_id,
        camera_id,
        invoice_item_id,
        change_type,
        from_plan_code,
        to_plan_code,
        status,
        requested_by,
        metadata
      )
      values (
        p_organization_id,
        (v_item->>'cameraId')::uuid,
        v_item_id,
        'activate',
        null,
        v_item->>'planCode',
        'pending_payment',
        (select auth.uid()),
        jsonb_build_object('draftInvoiceId', v_invoice_id)
      );
    elsif v_existing_status = 'pending_payment' then
      update public.camera_subscriptions
      set plan_code = v_item->>'planCode',
          price_version_id = (v_item->>'priceVersionId')::uuid,
          metadata = metadata || jsonb_build_object(
            'draftInvoiceId', v_invoice_id
          ),
          updated_at = now()
      where camera_id = (v_item->>'cameraId')::uuid;

      update public.camera_subscription_changes
      set status = 'cancelled',
          updated_at = now(),
          metadata = metadata || jsonb_build_object(
            'cancelReason', 'replaced_by_new_draft'
          )
      where camera_id = (v_item->>'cameraId')::uuid
        and status = 'pending_payment';

      insert into public.camera_subscription_changes (
        organization_id,
        camera_id,
        invoice_item_id,
        change_type,
        from_plan_code,
        to_plan_code,
        status,
        requested_by,
        metadata
      )
      values (
        p_organization_id,
        (v_item->>'cameraId')::uuid,
        v_item_id,
        'activate',
        null,
        v_item->>'planCode',
        'pending_payment',
        (select auth.uid()),
        jsonb_build_object('draftInvoiceId', v_invoice_id)
      );
    elsif v_existing_plan is distinct from (v_item->>'planCode') then
      update public.camera_subscription_changes
      set status = 'cancelled',
          updated_at = now(),
          metadata = metadata || jsonb_build_object(
            'cancelReason', 'replaced_by_new_draft'
          )
      where camera_id = (v_item->>'cameraId')::uuid
        and status in ('pending_payment', 'scheduled');

      insert into public.camera_subscription_changes (
        organization_id,
        camera_id,
        invoice_item_id,
        change_type,
        from_plan_code,
        to_plan_code,
        status,
        effective_at,
        requested_by,
        metadata
      )
      values (
        p_organization_id,
        (v_item->>'cameraId')::uuid,
        v_item_id,
        case
          when (v_item->>'baseAmountCents')::integer >
               (
                 select amount_cents
                 from public.camera_plan_price_versions
                 where id = (
                   select price_version_id
                   from public.camera_subscriptions
                   where camera_id = (v_item->>'cameraId')::uuid
                 )
               )
          then 'upgrade'
          else 'downgrade'
        end,
        v_existing_plan,
        v_item->>'planCode',
        'pending_payment',
        null,
        (select auth.uid()),
        jsonb_build_object('draftInvoiceId', v_invoice_id)
      );
    end if;
  end loop;


  -- Item discriminado na mesma fatura. A liquidação Pix/cartão continua
  -- ativando apenas os itens camera_subscription; o adicional é financeiro.
  for v_cloud_item in
    select value from jsonb_array_elements(
      coalesce(v_calculation->'cloudVmItems', '[]'::jsonb)
    )
  loop
    insert into public.billing_invoice_items (
      invoice_id, organization_id, camera_id, plan_code, price_version_id,
      item_type, description, quantity, billing_position,
      base_amount_cents, discount_basis_points, discount_amount_cents,
      total_amount_cents, service_start, service_end, metadata
    ) values (
      v_invoice_id, p_organization_id,
      (v_cloud_item->>'cameraId')::uuid, null, null,
      'addon', (v_cloud_item->>'cameraName') || ' — MonitorIA Cloud (VM)',
      1, null, (v_cloud_item->>'amountCents')::integer, 0, 0,
      (v_cloud_item->>'amountCents')::integer,
      p_service_start, p_service_end,
      jsonb_build_object('addonCode', 'monitoria_cloud_vm',
                         'billingPeriodDays', 30)
    );
  end loop;

  insert into public.billing_price_snapshots (
    invoice_id,
    organization_id,
    calculation_version,
    input,
    output
  )
  values (
    v_invoice_id,
    p_organization_id,
    'volume-marginal-v1',
    jsonb_build_object(
      'cameraPlans', p_camera_plans,
      'serviceStart', p_service_start,
      'serviceEnd', p_service_end
    ),
    v_calculation
  );

  insert into public.audit_logs (
    organization_id,
    actor_user_id,
    action,
    entity_type,
    entity_id,
    metadata
  )
  values (
    p_organization_id,
    (select auth.uid()),
    'billing.draft_invoice_created',
    'billing_invoice',
    v_invoice_id::text,
    jsonb_build_object(
      'invoiceNumber', v_invoice_number,
      'totalCents', v_calculation->>'totalCents',
      'cameraCount', v_calculation->>'cameraCount'
    )
  );

  return v_calculation || jsonb_build_object(
    'invoiceId', v_invoice_id,
    'invoiceNumber', v_invoice_number,
    'status', 'draft'
  );
end;
$function$
;
