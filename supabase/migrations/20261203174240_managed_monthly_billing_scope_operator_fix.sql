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
      or coalesce(v_managed->>'monthlyAmountCents','') !~ '^[1-9][0-9]{0,8}$'
      or coalesce(v_managed->>'cameraCount','') !~ '^[1-9][0-9]{0,2}$'
      or coalesce(v_managed->>'siteCount','') !~ '^[1-9][0-9]{0,2}$'
      or jsonb_typeof(v_managed->'cameraIds') is distinct from 'array'
      or p_service_end-p_service_start <> interval '30 days'
    then raise exception 'invalid_managed_contract'; end if;
    v_managed_cents := (v_managed->>'monthlyAmountCents')::integer;
    select jsonb_agg(item->>'cameraId' order by item->>'cameraId') into v_managed_ids
      from jsonb_array_elements(v_items) item;
    if v_requested_count <> (v_managed->>'cameraCount')::integer
       or jsonb_array_length(v_managed->'cameraIds') <> v_requested_count
       or not ((v_managed->'cameraIds') @> v_managed_ids and v_managed_ids @> (v_managed->'cameraIds'))
       or v_managed_cents < v_requested_count
       or (select count(distinct c.site_id) from public.cameras c
           where c.organization_id=p_organization_id and c.id::text in
             (select jsonb_array_elements_text(v_managed_ids))) <> (v_managed->>'siteCount')::integer
       or exists(select 1 from jsonb_array_elements(v_items) i
         left join public.camera_subscriptions s on s.camera_id=(i->>'cameraId')::uuid
           and s.organization_id=p_organization_id
         where s.camera_id is null or s.plan_code is distinct from (i->>'planCode'))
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
