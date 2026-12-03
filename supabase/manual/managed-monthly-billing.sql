-- Managed monthly billing: fixed negotiated amount, standard payment lifecycle.
-- Definitions based on verified production functions. No customer data mutation.
CREATE OR REPLACE FUNCTION public.calculate_organization_invoice(p_organization_id uuid, p_camera_plans jsonb, p_service_start timestamp with time zone DEFAULT now(), p_service_end timestamp with time zone DEFAULT (now() + '30 days'::interval))
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_managed jsonb;
  v_managed_cents integer;
  v_managed_ids jsonb;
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

  -- Managed organizations pay the negotiated total, regardless of internal plan
  -- distribution or Cloud assignments. Only the service role may issue it.
  select metadata->'managedMonthly' into v_managed
  from public.billing_accounts where organization_id=p_organization_id;
  if v_managed is not null then
    perform private.require_monitoria_service_role();
    if jsonb_typeof(v_managed) is distinct from 'object'
      or v_managed->>'version' is distinct from '1'
      or coalesce(v_managed->>'monthlyAmountCents','') !~ '^[1-9][0-9]{0,8} (não pedidos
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

      or coalesce(v_managed->>'cameraCount','') !~ '^[1-9][0-9]{0,2} (não pedidos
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

      or coalesce(v_managed->>'siteCount','') !~ '^[1-9][0-9]{0,2} (não pedidos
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

      or jsonb_typeof(v_managed->'cameraIds') is distinct from 'array'
      or p_service_end-p_service_start <> interval '30 days'
    then raise exception 'invalid_managed_contract'; end if;
    v_managed_cents := (v_managed->>'monthlyAmountCents')::integer;
    select jsonb_agg(item->>'cameraId' order by item->>'cameraId') into v_managed_ids
      from jsonb_array_elements(v_items) item;
    if v_requested_count <> (v_managed->>'cameraCount')::integer
       or jsonb_array_length(v_managed->'cameraIds') <> v_requested_count
       or not (v_managed->'cameraIds' @> v_managed_ids and v_managed_ids @> v_managed->'cameraIds')
       or v_managed_cents < v_requested_count
       or (select count(distinct c.site_id) from public.cameras c
           where c.organization_id=p_organization_id and c.id::text in
             (select jsonb_array_elements_text(v_managed_ids))) <> (v_managed->>'siteCount')::integer
       or exists(select 1 from jsonb_array_elements(v_items) i
         left join public.camera_subscriptions s on s.camera_id=(i->>'cameraId')::uuid
           and s.organization_id=p_organization_id
         where s.camera_id is null or s.plan_code is distinct from i->>'planCode')
    then raise exception 'managed_contract_camera_scope_mismatch'; end if;
    -- The allocations are bookkeeping only; exact cent remainder is deterministic.
    select jsonb_agg(i || jsonb_build_object(
      'baseAmountCents', v_managed_cents/v_requested_count+
        case when ord<=v_managed_cents%v_requested_count then 1 else 0 end,
      'discountBasisPoints',0,'discountAmountCents',0,
      'totalAmountCents',v_managed_cents/v_requested_count+
        case when ord<=v_managed_cents%v_requested_count then 1 else 0 end
    ) order by ord) into v_items
    from jsonb_array_elements(v_items) with ordinality a(i,ord);
    return jsonb_build_object('calculationVersion','managed-monthly-v1',
      'organizationId',p_organization_id,'currency','BRL','serviceStart',p_service_start,
      'serviceEnd',p_service_end,'subtotalCents',v_managed_cents,'discountCents',0,
      'totalCents',v_managed_cents,'cloudVmCents',0,'cloudVmItems','[]'::jsonb,
      'cameraCount',v_requested_count,'items',v_items);
  end if;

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
$function$;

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
    jsonb_build_object('phase', 'commercial_foundation') ||
    case when v_calculation->>'calculationVersion'='managed-monthly-v1'
      then jsonb_build_object('managedMonthly',true) else '{}'::jsonb end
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
      case when v_calculation->>'calculationVersion'='managed-monthly-v1'
        then 'Monitoramento personalizado' else (v_item->>'cameraName') || ' — ' || (v_item->>'planName') end,
      1,
      (v_item->>'billingPosition')::integer,
      (v_item->>'baseAmountCents')::integer,
      (v_item->>'discountBasisPoints')::integer,
      (v_item->>'discountAmountCents')::integer,
      (v_item->>'totalAmountCents')::integer,
      p_service_start,
      p_service_end,
      jsonb_build_object('calculationVersion', v_calculation->>'calculationVersion')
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
    v_calculation->>'calculationVersion',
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
$function$;

CREATE OR REPLACE FUNCTION public.apply_confirmed_monitoria_pix_payment(p_payment_id uuid, p_txid text, p_paid_amount_cents integer, p_provider_status text, p_provider_payload jsonb DEFAULT '{}'::jsonb, p_confirmed_at timestamp with time zone DEFAULT now())
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_payment public.billing_pix_payments%rowtype;
  v_invoice public.billing_invoices%rowtype;
  v_item public.billing_invoice_items%rowtype;
  v_subscription public.camera_subscriptions%rowtype;
  v_duration interval;
  v_item_start timestamptz;
  v_item_end timestamptz;
  v_period_start timestamptz := null;
  v_period_end timestamptz := null;
  v_grace_days integer := 3;
  v_allowance integer := 90;
  v_allowance_id uuid;
  v_activated jsonb := '[]'::jsonb;
begin
  perform private.require_monitoria_service_role();

  select payment.*
    into v_payment
  from public.billing_pix_payments payment
  where payment.id = p_payment_id
  for update;

  if not found then
    raise exception 'payment_not_found';
  end if;

  select invoice.*
    into v_invoice
  from public.billing_invoices invoice
  where invoice.id = v_payment.invoice_id
  for update;

  if v_payment.status = 'confirmed' and v_invoice.status = 'paid' then
    return jsonb_build_object(
      'success', true,
      'duplicate', true,
      'paymentId', v_payment.id,
      'invoiceId', v_invoice.id,
      'invoiceNumber', v_invoice.invoice_number,
      'periodStart', v_invoice.service_period_start,
      'periodEnd', v_invoice.service_period_end
    );
  end if;

  if v_payment.status not in ('pending', 'manual_review') then
    raise exception 'payment_not_confirmable';
  end if;

  if v_payment.txid is null or v_payment.txid <> p_txid then
    update public.billing_pix_payments
    set status = 'manual_review',
        bank_status = p_provider_status,
        provider_last_response = coalesce(p_provider_payload, '{}'::jsonb),
        last_checked_at = now(),
        check_attempts = check_attempts + 1,
        error_code = 'txid_mismatch',
        error_message = 'O txid confirmado não corresponde à cobrança.',
        updated_at = now()
    where id = v_payment.id;

    return jsonb_build_object(
      'success', false,
      'status', 'manual_review',
      'reason', 'txid_mismatch'
    );
  end if;

  if p_paid_amount_cents is null
     or p_paid_amount_cents <> v_payment.amount_cents then
    update public.billing_pix_payments
    set status = 'manual_review',
        bank_status = p_provider_status,
        provider_last_response = coalesce(p_provider_payload, '{}'::jsonb),
        last_checked_at = now(),
        check_attempts = check_attempts + 1,
        error_code = 'amount_mismatch',
        error_message = 'O valor recebido não corresponde ao valor da fatura.',
        updated_at = now()
    where id = v_payment.id;

    insert into public.billing_payment_events (
      organization_id,
      invoice_id,
      pix_payment_id,
      event_type,
      provider_status,
      amount_cents,
      idempotency_key,
      payload
    )
    values (
      v_payment.organization_id,
      v_payment.invoice_id,
      v_payment.id,
      'pix.amount_mismatch',
      p_provider_status,
      p_paid_amount_cents,
      'pix-amount-mismatch:' || v_payment.id::text || ':' ||
        coalesce(p_paid_amount_cents, -1)::text,
      coalesce(p_provider_payload, '{}'::jsonb)
    )
    on conflict (idempotency_key) do nothing;

    return jsonb_build_object(
      'success', false,
      'status', 'manual_review',
      'reason', 'amount_mismatch',
      'expectedAmountCents', v_payment.amount_cents,
      'paidAmountCents', p_paid_amount_cents
    );
  end if;

  if v_invoice.total_cents <> v_payment.amount_cents then
    raise exception 'invoice_payment_amount_mismatch';
  end if;


  -- A previously issued retail checkout may remain payable externally.
  -- Record any verified late payment for reconciliation, never apply it to
  -- a managed contract or silently change its amount/period.
  if exists(select 1 from public.billing_accounts a
       where a.organization_id=v_payment.organization_id and a.metadata ? 'managedMonthly')
     and (v_invoice.metadata->>'managedMonthly' is distinct from 'true'
          or v_invoice.status='void') then
    update public.billing_pix_payments
    set status='manual_review', bank_status=p_provider_status,
        provider_last_response=coalesce(p_provider_payload,'{}'::jsonb),
        error_code='superseded_managed_invoice',
        error_message='Pagamento recebido em cobrança anterior; conciliação manual necessária.',
        last_checked_at=now(), updated_at=now()
    where id=v_payment.id;
    insert into public.billing_payment_events
      (organization_id,invoice_id,pix_payment_id,event_type,provider_status,amount_cents,idempotency_key,payload)
    values (v_payment.organization_id,v_invoice.id,v_payment.id,
      'pix.superseded_managed_invoice',p_provider_status,p_paid_amount_cents,
      'pix-superseded-managed:'||v_payment.id::text,coalesce(p_provider_payload,'{}'::jsonb))
    on conflict (idempotency_key) do nothing;
    return jsonb_build_object('success',false,'status','manual_review','reason','superseded_managed_invoice');
  end if;

  v_duration := v_invoice.service_period_end - v_invoice.service_period_start;
  if v_duration < interval '1 day' then
    v_duration := interval '30 days';
  end if;

  select account.grace_period_days,
         account.monthly_assistant_allowance
    into v_grace_days, v_allowance
  from public.billing_accounts account
  where account.organization_id = v_payment.organization_id;

  v_grace_days := coalesce(v_grace_days, 3);
  v_allowance := coalesce(v_allowance, 90);

  for v_item in
    select item.*
    from public.billing_invoice_items item
    where item.invoice_id = v_invoice.id
      and item.camera_id is not null
      and item.plan_code is not null
      and item.item_type in ('camera_subscription', 'camera_upgrade')
    order by item.billing_position nulls last, item.created_at
    for update
  loop
    select subscription.*
      into v_subscription
    from public.camera_subscriptions subscription
    where subscription.camera_id = v_item.camera_id
    for update;

    -- A negotiated invoice fixes price, not the technical analysis settings.
    if v_invoice.metadata->>'managedMonthly'='true' then
      if not found or v_subscription.organization_id<>v_payment.organization_id then
        raise exception 'managed_subscription_missing';
      end if;
      v_item.plan_code := v_subscription.plan_code;
      v_item.price_version_id := v_subscription.price_version_id;
    end if;

    if v_subscription.camera_id is not null
       and v_subscription.current_period_end is not null
       and v_subscription.current_period_end > p_confirmed_at
       and v_subscription.status in (
         'active'::public.camera_subscription_status,
         'grace_period'::public.camera_subscription_status,
         'cancel_at_period_end'::public.camera_subscription_status
       ) then
      v_item_start := v_subscription.current_period_end;
    elsif v_invoice.service_period_start > p_confirmed_at then
      v_item_start := v_invoice.service_period_start;
    else
      v_item_start := p_confirmed_at;
    end if;

    v_item_end := v_item_start + v_duration;

    insert into public.camera_subscriptions (
      camera_id,
      organization_id,
      plan_code,
      price_version_id,
      status,
      current_period_start,
      current_period_end,
      grace_ends_at,
      cancel_at_period_end,
      activated_at,
      suspended_at,
      cancelled_at,
      metadata
    )
    values (
      v_item.camera_id,
      v_payment.organization_id,
      v_item.plan_code,
      v_item.price_version_id,
      'active',
      v_item_start,
      v_item_end,
      v_item_end + pg_catalog.make_interval(days => v_grace_days),
      false,
      p_confirmed_at,
      null,
      null,
      jsonb_build_object(
        'lastInvoiceId', v_invoice.id,
        'lastPaymentId', v_payment.id
      )
    )
    on conflict (camera_id)
    do update set
      organization_id = excluded.organization_id,
      plan_code = excluded.plan_code,
      price_version_id = excluded.price_version_id,
      status = 'active',
      current_period_start = excluded.current_period_start,
      current_period_end = excluded.current_period_end,
      grace_ends_at = excluded.grace_ends_at,
      cancel_at_period_end = false,
      activated_at = coalesce(
        public.camera_subscriptions.activated_at,
        excluded.activated_at
      ),
      suspended_at = null,
      cancelled_at = null,
      metadata = public.camera_subscriptions.metadata || excluded.metadata,
      updated_at = now();

    update public.cameras
    set analysis_plan_code = v_item.plan_code,
        updated_at = now()
    where id = v_item.camera_id
      and organization_id = v_payment.organization_id;

    update public.camera_subscription_changes
    set status = 'applied',
        effective_at = v_item_start,
        updated_at = now(),
        metadata = metadata || jsonb_build_object(
          'appliedInvoiceId', v_invoice.id,
          'appliedPaymentId', v_payment.id
        )
    where invoice_item_id = v_item.id
      and status = 'pending_payment';

    v_period_start := least(
      coalesce(v_period_start, v_item_start),
      v_item_start
    );
    v_period_end := greatest(
      coalesce(v_period_end, v_item_end),
      v_item_end
    );

    v_activated := v_activated || jsonb_build_array(
      jsonb_build_object(
        'cameraId', v_item.camera_id,
        'planCode', v_item.plan_code,
        'periodStart', v_item_start,
        'periodEnd', v_item_end
      )
    );
  end loop;

  if v_period_start is null or v_period_end is null then
    raise exception 'invoice_has_no_camera_items';
  end if;

  update public.billing_pix_payments
  set status = 'confirmed',
      bank_status = p_provider_status,
      confirmed_at = p_confirmed_at,
      last_checked_at = now(),
      check_attempts = check_attempts + 1,
      provider_last_response = coalesce(p_provider_payload, '{}'::jsonb),
      error_code = null,
      error_message = null,
      updated_at = now()
  where id = v_payment.id;

  update public.billing_invoices
  set status = 'paid',
      paid_at = p_confirmed_at,
      service_period_start = v_period_start,
      service_period_end = v_period_end,
      due_at = null,
      expires_at = null,
      updated_at = now()
  where id = v_invoice.id;

  update public.billing_accounts
  set status = 'active',
      current_period_start = v_period_start,
      current_period_end = v_period_end,
      next_invoice_at = v_period_end - interval '7 days',
      updated_at = now()
  where organization_id = v_payment.organization_id;

  -- Renew only previously enabled Android authorizations whose entire camera
  -- scope was actually paid. Do not increase capacity or bypass validation.
  if v_invoice.metadata->>'managedMonthly'='true' then
    update public.android_agent_project_authorizations a
    set expires_at=greatest(a.expires_at,v_period_end+pg_catalog.make_interval(days=>v_grace_days))
    where a.organization_id=v_payment.organization_id and a.enabled
      and cardinality(a.camera_ids)>0
      and not exists(select 1 from unnest(a.camera_ids) id
        where not exists(select 1 from public.billing_invoice_items it
          where it.invoice_id=v_invoice.id and it.organization_id=a.organization_id
            and it.camera_id=id and it.item_type='camera_subscription'));
  end if;

  v_allowance_id := public.renew_assistant_allowance(
    v_payment.organization_id,
    'subscription'::public.assistant_allowance_source,
    v_period_start,
    v_period_end,
    v_allowance,
    v_invoice.id
  );

  update public.trial_runs
  set status = 'converted',
      converted_at = p_confirmed_at,
      updated_at = now()
  where organization_id = v_payment.organization_id
    and status not in ('converted', 'purged');

  insert into public.billing_payment_events (
    organization_id,
    invoice_id,
    pix_payment_id,
    event_type,
    provider_status,
    amount_cents,
    idempotency_key,
    payload
  )
  values (
    v_payment.organization_id,
    v_invoice.id,
    v_payment.id,
    'pix.confirmed',
    p_provider_status,
    p_paid_amount_cents,
    'pix-confirmed:' || v_payment.id::text,
    coalesce(p_provider_payload, '{}'::jsonb)
  )
  on conflict (idempotency_key) do nothing;

  insert into public.audit_logs (
    organization_id,
    actor_user_id,
    action,
    entity_type,
    entity_id,
    metadata
  )
  values (
    v_payment.organization_id,
    v_invoice.created_by,
    'billing.pix_confirmed',
    'billing_invoice',
    v_invoice.id::text,
    jsonb_build_object(
      'paymentId', v_payment.id,
      'invoiceNumber', v_invoice.invoice_number,
      'amountCents', p_paid_amount_cents,
      'cameraCount', jsonb_array_length(v_activated),
      'allowanceId', v_allowance_id
    )
  );

  return jsonb_build_object(
    'success', true,
    'duplicate', false,
    'paymentId', v_payment.id,
    'invoiceId', v_invoice.id,
    'invoiceNumber', v_invoice.invoice_number,
    'periodStart', v_period_start,
    'periodEnd', v_period_end,
    'assistantAllowanceId', v_allowance_id,
    'assistantInteractions', v_allowance,
    'activatedCameras', v_activated
  );
end;
$function$;

CREATE OR REPLACE FUNCTION public.apply_confirmed_monitoria_card_camera_payment(p_payment_id uuid, p_order_nsu text, p_paid_amount_cents integer, p_provider_status text, p_provider_payload jsonb DEFAULT '{}'::jsonb, p_confirmed_at timestamp with time zone DEFAULT now())
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_payment public.billing_card_payments%rowtype;
  v_invoice public.billing_invoices%rowtype;
  v_item public.billing_invoice_items%rowtype;
  v_subscription public.camera_subscriptions%rowtype;
  v_duration interval;
  v_item_start timestamptz;
  v_item_end timestamptz;
  v_period_start timestamptz := null;
  v_period_end timestamptz := null;
  v_grace_days integer := 3;
  v_allowance integer := 90;
  v_allowance_id uuid;
  v_activated jsonb := '[]'::jsonb;
begin
  perform private.require_monitoria_service_role();

  select payment.*
    into v_payment
  from public.billing_card_payments payment
  where payment.id = p_payment_id
  for update;

  if not found then
    raise exception 'payment_not_found';
  end if;

  select invoice.*
    into v_invoice
  from public.billing_invoices invoice
  where invoice.id = v_payment.invoice_id
  for update;

  if v_payment.status = 'confirmed' and v_invoice.status = 'paid' then
    return jsonb_build_object(
      'success', true,
      'duplicate', true,
      'paymentId', v_payment.id,
      'invoiceId', v_invoice.id,
      'invoiceNumber', v_invoice.invoice_number,
      'periodStart', v_invoice.service_period_start,
      'periodEnd', v_invoice.service_period_end
    );
  end if;

  if v_invoice.status = 'paid' and v_payment.status <> 'confirmed' then
  raise exception 'invoice_already_paid';
 end if;

 if v_payment.status not in ('pending', 'manual_review') then
    raise exception 'payment_not_confirmable';
  end if;

  if v_payment.order_nsu is null or v_payment.order_nsu <> p_order_nsu then
    update public.billing_card_payments
    set status = 'manual_review',
        provider_status = p_provider_status,
        provider_last_response = coalesce(p_provider_payload, '{}'::jsonb),
        last_checked_at = now(),
        check_attempts = check_attempts + 1,
        error_code = 'order_nsu_mismatch',
        error_message = 'O identificador confirmado não corresponde à cobrança.',
        updated_at = now()
    where id = v_payment.id;

    return jsonb_build_object(
      'success', false,
      'status', 'manual_review',
      'reason', 'order_nsu_mismatch'
    );
  end if;

  if p_paid_amount_cents is null
     or p_paid_amount_cents <> v_payment.amount_cents then
    update public.billing_card_payments
    set status = 'manual_review',
        provider_status = p_provider_status,
        provider_last_response = coalesce(p_provider_payload, '{}'::jsonb),
        last_checked_at = now(),
        check_attempts = check_attempts + 1,
        error_code = 'amount_mismatch',
        error_message = 'O valor recebido não corresponde ao valor da fatura.',
        updated_at = now()
    where id = v_payment.id;

    insert into public.billing_payment_events (
      organization_id,
      invoice_id,
      card_payment_id,
      event_type,
      provider_status,
      amount_cents,
      idempotency_key,
      payload
    )
    values (
      v_payment.organization_id,
      v_payment.invoice_id,
      v_payment.id,
      'card.amount_mismatch',
      p_provider_status,
      p_paid_amount_cents,
      'card-amount-mismatch:' || v_payment.id::text || ':' ||
        coalesce(p_paid_amount_cents, -1)::text,
      coalesce(p_provider_payload, '{}'::jsonb)
    )
    on conflict (idempotency_key) do nothing;

    return jsonb_build_object(
      'success', false,
      'status', 'manual_review',
      'reason', 'amount_mismatch',
      'expectedAmountCents', v_payment.amount_cents,
      'paidAmountCents', p_paid_amount_cents
    );
  end if;

  if v_invoice.total_cents <> v_payment.amount_cents then
    raise exception 'invoice_payment_amount_mismatch';
  end if;


  -- A previously issued retail checkout may remain payable externally.
  -- Record any verified late payment for reconciliation, never apply it to
  -- a managed contract or silently change its amount/period.
  if exists(select 1 from public.billing_accounts a
       where a.organization_id=v_payment.organization_id and a.metadata ? 'managedMonthly')
     and (v_invoice.metadata->>'managedMonthly' is distinct from 'true'
          or v_invoice.status='void') then
    update public.billing_card_payments
    set status='manual_review', provider_status=p_provider_status,
        provider_last_response=coalesce(p_provider_payload,'{}'::jsonb),
        error_code='superseded_managed_invoice',
        error_message='Pagamento recebido em cobrança anterior; conciliação manual necessária.',
        last_checked_at=now(), updated_at=now()
    where id=v_payment.id;
    insert into public.billing_payment_events
      (organization_id,invoice_id,card_payment_id,event_type,provider_status,amount_cents,idempotency_key,payload)
    values (v_payment.organization_id,v_invoice.id,v_payment.id,
      'card.superseded_managed_invoice',p_provider_status,p_paid_amount_cents,
      'card-superseded-managed:'||v_payment.id::text,coalesce(p_provider_payload,'{}'::jsonb))
    on conflict (idempotency_key) do nothing;
    return jsonb_build_object('success',false,'status','manual_review','reason','superseded_managed_invoice');
  end if;

  v_duration := v_invoice.service_period_end - v_invoice.service_period_start;
  if v_duration < interval '1 day' then
    v_duration := interval '30 days';
  end if;

  select account.grace_period_days,
         account.monthly_assistant_allowance
    into v_grace_days, v_allowance
  from public.billing_accounts account
  where account.organization_id = v_payment.organization_id;

  v_grace_days := coalesce(v_grace_days, 3);
  v_allowance := coalesce(v_allowance, 90);

  for v_item in
    select item.*
    from public.billing_invoice_items item
    where item.invoice_id = v_invoice.id
      and item.camera_id is not null
      and item.plan_code is not null
      and item.item_type in ('camera_subscription', 'camera_upgrade')
    order by item.billing_position nulls last, item.created_at
    for update
  loop
    select subscription.*
      into v_subscription
    from public.camera_subscriptions subscription
    where subscription.camera_id = v_item.camera_id
    for update;

    -- A negotiated invoice fixes price, not the technical analysis settings.
    if v_invoice.metadata->>'managedMonthly'='true' then
      if not found or v_subscription.organization_id<>v_payment.organization_id then
        raise exception 'managed_subscription_missing';
      end if;
      v_item.plan_code := v_subscription.plan_code;
      v_item.price_version_id := v_subscription.price_version_id;
    end if;

    if v_subscription.camera_id is not null
       and v_subscription.current_period_end is not null
       and v_subscription.current_period_end > p_confirmed_at
       and v_subscription.status in (
         'active'::public.camera_subscription_status,
         'grace_period'::public.camera_subscription_status,
         'cancel_at_period_end'::public.camera_subscription_status
       ) then
      v_item_start := v_subscription.current_period_end;
    elsif v_invoice.service_period_start > p_confirmed_at then
      v_item_start := v_invoice.service_period_start;
    else
      v_item_start := p_confirmed_at;
    end if;

    v_item_end := v_item_start + v_duration;

    insert into public.camera_subscriptions (
      camera_id,
      organization_id,
      plan_code,
      price_version_id,
      status,
      current_period_start,
      current_period_end,
      grace_ends_at,
      cancel_at_period_end,
      activated_at,
      suspended_at,
      cancelled_at,
      metadata
    )
    values (
      v_item.camera_id,
      v_payment.organization_id,
      v_item.plan_code,
      v_item.price_version_id,
      'active',
      v_item_start,
      v_item_end,
      v_item_end + pg_catalog.make_interval(days => v_grace_days),
      false,
      p_confirmed_at,
      null,
      null,
      jsonb_build_object(
        'lastInvoiceId', v_invoice.id,
        'lastPaymentId', v_payment.id
      )
    )
    on conflict (camera_id)
    do update set
      organization_id = excluded.organization_id,
      plan_code = excluded.plan_code,
      price_version_id = excluded.price_version_id,
      status = 'active',
      current_period_start = excluded.current_period_start,
      current_period_end = excluded.current_period_end,
      grace_ends_at = excluded.grace_ends_at,
      cancel_at_period_end = false,
      activated_at = coalesce(
        public.camera_subscriptions.activated_at,
        excluded.activated_at
      ),
      suspended_at = null,
      cancelled_at = null,
      metadata = public.camera_subscriptions.metadata || excluded.metadata,
      updated_at = now();

    update public.cameras
    set analysis_plan_code = v_item.plan_code,
        updated_at = now()
    where id = v_item.camera_id
      and organization_id = v_payment.organization_id;

    update public.camera_subscription_changes
    set status = 'applied',
        effective_at = v_item_start,
        updated_at = now(),
        metadata = metadata || jsonb_build_object(
          'appliedInvoiceId', v_invoice.id,
          'appliedPaymentId', v_payment.id
        )
    where invoice_item_id = v_item.id
      and status = 'pending_payment';

    v_period_start := least(
      coalesce(v_period_start, v_item_start),
      v_item_start
    );
    v_period_end := greatest(
      coalesce(v_period_end, v_item_end),
      v_item_end
    );

    v_activated := v_activated || jsonb_build_array(
      jsonb_build_object(
        'cameraId', v_item.camera_id,
        'planCode', v_item.plan_code,
        'periodStart', v_item_start,
        'periodEnd', v_item_end
      )
    );
  end loop;

  if v_period_start is null or v_period_end is null then
    raise exception 'invoice_has_no_camera_items';
  end if;

  update public.billing_card_payments
  set status = 'confirmed',
      provider_status = p_provider_status,
      confirmed_at = p_confirmed_at,
      last_checked_at = now(),
      check_attempts = check_attempts + 1,
      provider_last_response = coalesce(p_provider_payload, '{}'::jsonb),
      error_code = null,
      error_message = null,
      updated_at = now()
  where id = v_payment.id;

  update public.billing_invoices
  set status = 'paid',
      paid_at = p_confirmed_at,
      service_period_start = v_period_start,
      service_period_end = v_period_end,
      due_at = null,
      expires_at = null,
      updated_at = now()
  where id = v_invoice.id;

  update public.billing_accounts
  set status = 'active',
      current_period_start = v_period_start,
      current_period_end = v_period_end,
      next_invoice_at = v_period_end - interval '7 days',
      updated_at = now()
  where organization_id = v_payment.organization_id;

  -- Renew only previously enabled Android authorizations whose entire camera
  -- scope was actually paid. Do not increase capacity or bypass validation.
  if v_invoice.metadata->>'managedMonthly'='true' then
    update public.android_agent_project_authorizations a
    set expires_at=greatest(a.expires_at,v_period_end+pg_catalog.make_interval(days=>v_grace_days))
    where a.organization_id=v_payment.organization_id and a.enabled
      and cardinality(a.camera_ids)>0
      and not exists(select 1 from unnest(a.camera_ids) id
        where not exists(select 1 from public.billing_invoice_items it
          where it.invoice_id=v_invoice.id and it.organization_id=a.organization_id
            and it.camera_id=id and it.item_type='camera_subscription'));
  end if;

  v_allowance_id := public.renew_assistant_allowance(
    v_payment.organization_id,
    'subscription'::public.assistant_allowance_source,
    v_period_start,
    v_period_end,
    v_allowance,
    v_invoice.id
  );

  update public.trial_runs
  set status = 'converted',
      converted_at = p_confirmed_at,
      updated_at = now()
  where organization_id = v_payment.organization_id
    and status not in ('converted', 'purged');

  insert into public.billing_payment_events (
    organization_id,
    invoice_id,
    card_payment_id,
    event_type,
    provider_status,
    amount_cents,
    idempotency_key,
    payload
  )
  values (
    v_payment.organization_id,
    v_invoice.id,
    v_payment.id,
    'card.confirmed',
    p_provider_status,
    p_paid_amount_cents,
    'card-confirmed:' || v_payment.id::text,
    coalesce(p_provider_payload, '{}'::jsonb)
  )
  on conflict (idempotency_key) do nothing;

  insert into public.audit_logs (
    organization_id,
    actor_user_id,
    action,
    entity_type,
    entity_id,
    metadata
  )
  values (
    v_payment.organization_id,
    v_invoice.created_by,
    'billing.pix_confirmed',
    'billing_invoice',
    v_invoice.id::text,
    jsonb_build_object(
      'paymentId', v_payment.id,
      'invoiceNumber', v_invoice.invoice_number,
      'amountCents', p_paid_amount_cents,
      'cameraCount', jsonb_array_length(v_activated),
      'allowanceId', v_allowance_id
    )
  );

  return jsonb_build_object(
    'success', true,
    'duplicate', false,
    'paymentId', v_payment.id,
    'invoiceId', v_invoice.id,
    'invoiceNumber', v_invoice.invoice_number,
    'periodStart', v_period_start,
    'periodEnd', v_period_end,
    'assistantAllowanceId', v_allowance_id,
    'assistantInteractions', v_allowance,
    'activatedCameras', v_activated
  );
end;
$function$;
