-- MonitorIA 20/10/2026: cartão avulso via InfinitePay $bigcorps.
-- Esta migração é exclusiva da feature branch; sem alterações ao Pix existente.
create table if not exists public.billing_card_payments (
 id uuid primary key default gen_random_uuid(),
 organization_id uuid not null references public.organizations(id) on delete cascade,
 invoice_id uuid not null references public.billing_invoices(id) on delete cascade,
 status text not null default 'pending' check(status in ('pending','confirmed','manual_review','expired','cancelled','failed','refunded','reconciliation_required')),
 provider text not null default 'infinitepay' check(provider='infinitepay'),
 order_nsu text not null unique,
 transaction_nsu text unique,
 invoice_slug text,
 amount_cents integer not null check(amount_cents>0),
 provider_status text,
 checkout_url text,
 capture_method text,
 installments integer check(installments between 1 and 12),
 receipt_url text,
 expires_at timestamptz not null,
 confirmed_at timestamptz,
 last_checked_at timestamptz,
 check_attempts integer not null default 0,
 provider_last_response jsonb not null default '{}'::jsonb,
 error_code text,
 error_message text,
 created_by uuid references auth.users(id) on delete set null,
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now()
);
create unique index if not exists billing_card_one_pending_per_invoice on public.billing_card_payments(invoice_id) where status in ('pending','manual_review','reconciliation_required');
create index if not exists billing_card_pending_idx on public.billing_card_payments(status,created_at) where status in ('pending','manual_review');
alter table public.billing_card_payments enable row level security;
revoke all on public.billing_card_payments from anon,authenticated;
alter table public.billing_payment_events add column if not exists card_payment_id uuid references public.billing_card_payments(id) on delete set null;
create index if not exists billing_payment_events_card_idx on public.billing_payment_events(card_payment_id);
alter table public.vip_contracts add column if not exists card_payment_id uuid unique references public.billing_card_payments(id) on delete set null;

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

    if found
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
$function$
;

CREATE OR REPLACE FUNCTION public.apply_confirmed_monitoria_card_vip_payment(p_payment_id uuid, p_order_nsu text, p_paid_amount_cents integer, p_provider_status text, p_provider_payload jsonb DEFAULT '{}'::jsonb, p_confirmed_at timestamp with time zone DEFAULT now())
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_payment public.billing_card_payments%rowtype;
  v_invoice public.billing_invoices%rowtype;
  v_contract public.vip_contracts%rowtype;
  v_project public.vip_projects%rowtype;
  v_period_end timestamptz;
  v_excess_end timestamptz;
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

  if not found then
    raise exception 'invoice_not_found';
  end if;

  select contract.*
    into v_contract
  from public.vip_contracts contract
  where contract.invoice_id = v_invoice.id
  for update;

  if not found then
    raise exception 'vip_contract_not_found';
  end if;

  select project.*
    into v_project
  from public.vip_projects project
  where project.id = v_contract.project_id
  for update;

  if not found then
    raise exception 'vip_project_not_found';
  end if;

  if v_payment.status = 'confirmed'
     and v_invoice.status = 'paid'
     and v_contract.status in ('paid_pending_activation','active') then
    return jsonb_build_object(
      'success', true,
      'duplicate', true,
      'paymentId', v_payment.id,
      'invoiceId', v_invoice.id,
      'invoiceNumber', v_invoice.invoice_number,
      'vipContractId', v_contract.id,
      'vipProjectId', v_project.id,
      'vipContractStatus', v_contract.status,
      'activationPending', v_contract.status = 'paid_pending_activation',
      'activatedCameras', '[]'::jsonb,
      'assistantPacks', '[]'::jsonb
    );
  end if;

  if v_invoice.status = 'paid' and v_payment.status <> 'confirmed' then
  raise exception 'invoice_already_paid';
 end if;

 if v_contract.status <> 'awaiting_payment' then
    raise exception 'vip_contract_not_payable';
  end if;

  if v_payment.status not in ('pending','manual_review') then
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
        error_message = 'O identificador confirmado não corresponde à cobrança VIP.',
        updated_at = now()
    where id = v_payment.id;

    return jsonb_build_object(
      'success', false,
      'status', 'manual_review',
      'reason', 'order_nsu_mismatch'
    );
  end if;

  if p_paid_amount_cents is null
     or p_paid_amount_cents <> v_payment.amount_cents
     or p_paid_amount_cents <> v_invoice.total_cents
     or p_paid_amount_cents <> v_contract.initial_invoice_total_cents then
    update public.billing_card_payments
    set status = 'manual_review',
        provider_status = p_provider_status,
        provider_last_response = coalesce(p_provider_payload, '{}'::jsonb),
        last_checked_at = now(),
        check_attempts = check_attempts + 1,
        error_code = 'amount_mismatch',
        error_message = 'O valor recebido não corresponde ao contrato VIP.',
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
      v_invoice.id,
      v_payment.id,
      'vip_card.amount_mismatch',
      p_provider_status,
      p_paid_amount_cents,
      'vip-card-amount-mismatch:' || v_payment.id::text || ':' ||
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

  if v_contract.billing_cycle = 'annual' then
    v_period_end := p_confirmed_at + interval '1 year';
  else
    v_period_end := p_confirmed_at + interval '30 days';
  end if;

  v_excess_end := case
    when v_contract.excess_camera_count > 0
      then p_confirmed_at + interval '30 days'
    else null
  end;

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
      service_period_start = p_confirmed_at,
      service_period_end = v_period_end,
      due_at = null,
      expires_at = null,
      updated_at = now()
  where id = v_invoice.id;

  update public.vip_contracts
  set status = 'paid_pending_activation',
      card_payment_id = v_payment.id,
      paid_at = p_confirmed_at,
      base_period_start = p_confirmed_at,
      base_period_end = v_period_end,
      excess_period_start = case
        when excess_camera_count > 0 then p_confirmed_at
        else null
      end,
      excess_period_end = v_excess_end,
      next_excess_invoice_at = v_excess_end,
      updated_at = now(),
      metadata = metadata || jsonb_build_object(
        'confirmedProviderStatus', p_provider_status,
        'activationPending', true
      )
  where id = v_contract.id
  returning * into v_contract;

  update public.vip_projects
  set metadata = metadata || jsonb_build_object(
        'paymentConfirmedAt', p_confirmed_at,
        'vipContractId', v_contract.id,
        'vipInvoiceId', v_invoice.id,
        'vipPaymentId', v_payment.id
      ),
      updated_at = now()
  where id = v_project.id;

  update public.trial_runs
  set status = 'converted',
      converted_at = p_confirmed_at,
      updated_at = now()
  where vip_project_id = v_project.id
    and status not in ('converted','purged');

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
    'vip_card.confirmed',
    p_provider_status,
    p_paid_amount_cents,
    'vip-card-confirmed:' || v_payment.id::text,
    coalesce(p_provider_payload, '{}'::jsonb) ||
      jsonb_build_object(
        'vipProjectId', v_project.id,
        'vipContractId', v_contract.id,
        'billingCycle', v_contract.billing_cycle,
        'planCode', v_contract.plan_code
      )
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
    'vip.payment_confirmed',
    'vip_contract',
    v_contract.id::text,
    jsonb_build_object(
      'paymentId', v_payment.id,
      'invoiceId', v_invoice.id,
      'invoiceNumber', v_invoice.invoice_number,
      'amountCents', p_paid_amount_cents,
      'activationPending', true
    )
  );

  return jsonb_build_object(
    'success', true,
    'duplicate', false,
    'paymentId', v_payment.id,
    'invoiceId', v_invoice.id,
    'invoiceNumber', v_invoice.invoice_number,
    'periodStart', p_confirmed_at,
    'periodEnd', v_period_end,
    'vipContractId', v_contract.id,
    'vipProjectId', v_project.id,
    'vipContractStatus', v_contract.status,
    'activationPending', true,
    'activatedCameras', '[]'::jsonb,
    'assistantPacks', '[]'::jsonb
  );
end;
$function$
;


-- A lógica de Pix não é modificada; cartão tem liquidação e referências próprias.
create or replace function public.apply_confirmed_monitoria_card_payment(
 p_payment_id uuid,p_order_nsu text,p_paid_amount_cents integer,p_provider_status text,
 p_provider_payload jsonb default '{}'::jsonb,p_confirmed_at timestamptz default now()
) returns jsonb language plpgsql security definer set search_path='' as $$
declare v_invoice_id uuid; v_vip boolean; v_camera boolean; v_credits boolean;
begin
 perform private.require_monitoria_service_role();
 select invoice_id into v_invoice_id from public.billing_card_payments where id=p_payment_id;
 if v_invoice_id is null then raise exception 'card_payment_not_found'; end if;
 select
 exists(select 1 from public.billing_invoice_items where invoice_id=v_invoice_id and item_type in ('vip_contract_base','vip_contract_excess')),
 exists(select 1 from public.billing_invoice_items where invoice_id=v_invoice_id and camera_id is not null and plan_code is not null and item_type in ('camera_subscription','camera_upgrade')),
 exists(select 1 from public.billing_invoice_items where invoice_id=v_invoice_id and item_type='assistant_credit_pack')
 into v_vip,v_camera,v_credits;
 if v_vip then
  if v_camera or v_credits then raise exception 'vip_invoice_mixed_items_not_supported'; end if;
  return public.apply_confirmed_monitoria_card_vip_payment(p_payment_id,p_order_nsu,p_paid_amount_cents,p_provider_status,p_provider_payload,p_confirmed_at);
 end if;
 if v_credits then raise exception 'assistant_credit_pack_card_not_enabled'; end if;
 if v_camera then
  return public.apply_confirmed_monitoria_card_camera_payment(p_payment_id,p_order_nsu,p_paid_amount_cents,p_provider_status,p_provider_payload,p_confirmed_at);
 end if;
 raise exception 'invoice_has_no_supported_plan_items';
end;
$$;
revoke execute on function public.apply_confirmed_monitoria_card_payment(uuid,text,integer,text,jsonb,timestamptz) from public,anon,authenticated;
revoke execute on function public.apply_confirmed_monitoria_card_camera_payment(uuid,text,integer,text,jsonb,timestamptz) from public,anon,authenticated;
revoke execute on function public.apply_confirmed_monitoria_card_vip_payment(uuid,text,integer,text,jsonb,timestamptz) from public,anon,authenticated;

grant select,insert,update,delete on public.billing_card_payments to service_role;
grant execute on function public.apply_confirmed_monitoria_card_payment(uuid,text,integer,text,jsonb,timestamptz) to service_role;
grant execute on function public.apply_confirmed_monitoria_card_camera_payment(uuid,text,integer,text,jsonb,timestamptz) to service_role;
grant execute on function public.apply_confirmed_monitoria_card_vip_payment(uuid,text,integer,text,jsonb,timestamptz) to service_role;
