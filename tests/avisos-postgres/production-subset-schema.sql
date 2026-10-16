-- TEST ONLY: sanitized schema-only dependency subset captured 2026-10-15.
-- 35 tables, canonical shared helper definitions; NO client rows/credentials.
-- Not a complete Supabase clone; see SCHEMA-SUBSET.md. Never apply remotely.
set check_function_bodies=off; set search_path=pg_catalog,public,extensions;
create role "anon" NOLOGIN NOBYPASSRLS;
create role "authenticated" NOLOGIN NOBYPASSRLS;
create role "authenticator" NOLOGIN NOBYPASSRLS;
create role "dashboard_user" NOLOGIN NOBYPASSRLS;
create role "monitoria_mcp_readonly" NOLOGIN NOBYPASSRLS;
create role "pgbouncer" NOLOGIN NOBYPASSRLS;
create role "service_role" NOLOGIN BYPASSRLS;
create role "supabase_admin" NOLOGIN BYPASSRLS;
create role "supabase_auth_admin" NOLOGIN NOBYPASSRLS;
create role "supabase_etl_admin" NOLOGIN BYPASSRLS;
create role "supabase_privileged_role" NOLOGIN NOBYPASSRLS;
create role "supabase_read_only_user" NOLOGIN BYPASSRLS;
create role "supabase_realtime_admin" NOLOGIN NOBYPASSRLS;
create role "supabase_replication_admin" NOLOGIN NOBYPASSRLS;
create role "supabase_storage_admin" NOLOGIN NOBYPASSRLS;
create schema auth;create schema private;create schema extensions;create schema storage;
create extension if not exists "uuid-ossp" with schema extensions;create extension if not exists pgcrypto with schema extensions;
create type "auth"."aal_level" as enum('aal1','aal2','aal3');
create type "auth"."code_challenge_method" as enum('s256','plain');
create type "auth"."factor_status" as enum('unverified','verified');
create type "auth"."factor_type" as enum('totp','webauthn','phone','recovery_code');
create type "auth"."oauth_authorization_status" as enum('pending','approved','denied','expired');
create type "auth"."oauth_client_type" as enum('public','confidential');
create type "auth"."oauth_registration_type" as enum('dynamic','manual');
create type "auth"."oauth_response_type" as enum('code');
create type "auth"."one_time_token_type" as enum('confirmation_token','reauthentication_token','recovery_token','email_change_token_new','email_change_token_current','phone_change_token');
create type "public"."agent_status" as enum('pending','online','offline','disabled','error');
create type "public"."analysis_job_status" as enum('queued','processing','completed','failed','cancelled');
create type "public"."asset_kind" as enum('analysis_frame','event_keyframe','preserved_clip');
create type "public"."asset_status" as enum('pending','ready','deleted','failed');
create type "public"."assistant_allowance_source" as enum('trial','subscription','manual','vip_subscription');
create type "public"."billing_invoice_status" as enum('draft','open','pending_payment','paid','expired','cancelled','void');
create type "public"."billing_pix_status" as enum('pending','confirmed','expired','cancelled','failed','manual_review');
create type "public"."camera_status" as enum('pending','online','offline','disabled','error');
create type "public"."camera_subscription_status" as enum('pending_payment','active','change_scheduled','grace_period','suspended','cancel_at_period_end','cancelled');
create type "public"."organization_role" as enum('owner','admin','operator','viewer');
create type "public"."review_status" as enum('not_required','pending','confirmed','rejected');
create type "public"."subscription_change_status" as enum('pending_payment','scheduled','applied','cancelled','expired');
create type "public"."trial_run_status" as enum('draft','ready','running','capture_completed','exploration','converted','expired','purged');
CREATE OR REPLACE FUNCTION auth.jwt()
 RETURNS jsonb
 LANGUAGE sql
 STABLE
AS $function$
  select
    coalesce(
        nullif(current_setting('request.jwt.claim', true), ''),
        nullif(current_setting('request.jwt.claims', true), '')
    )::jsonb
$function$
;
CREATE OR REPLACE FUNCTION auth.uid()
 RETURNS uuid
 LANGUAGE sql
 STABLE
AS $function$
  select
  coalesce(
    nullif(current_setting('request.jwt.claim.sub', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')
  )::uuid
$function$
;
CREATE OR REPLACE FUNCTION private.assistant_balance_snapshot(p_organization_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_legacy boolean;
  v_service_access boolean;
  v_included_total integer := 0;
  v_included_used integer := 0;
  v_included_reserved integer := 0;
  v_included_remaining integer := 0;
  v_purchased_total integer := 0;
  v_purchased_reserved integer := 0;
  v_purchased_remaining integer := 0;
  v_next_reset timestamptz;
  v_next_purchase_expiry timestamptz;
  v_source text := 'none';
begin
  v_legacy := not private.assistant_commercial_enforcement_enabled(
    p_organization_id
  );
  v_service_access := private.assistant_service_access_allowed(
    p_organization_id
  );

  select
    coalesce(sum(allowance.included_interactions), 0)::integer,
    coalesce(sum(allowance.used_interactions), 0)::integer,
    coalesce(sum((
      select count(*)
      from public.assistant_usage_events usage_event
      where usage_event.allowance_id = allowance.id
        and usage_event.status = 'reserved'
        and usage_event.reservation_expires_at > now()
    )), 0)::integer,
    min(allowance.period_end),
    coalesce((
      array_agg(
        allowance.source::text
        order by
          case allowance.source
            when 'trial' then 1
            when 'subscription' then 2
            else 3
          end,
          allowance.period_end
      )
    )[1], 'none')
  into
    v_included_total,
    v_included_used,
    v_included_reserved,
    v_next_reset,
    v_source
  from public.assistant_allowances allowance
  where allowance.organization_id = p_organization_id
    and allowance.period_start <= now()
    and allowance.period_end > now()
    and allowance.expires_at > now();

  v_included_remaining := greatest(
    v_included_total - v_included_used - v_included_reserved,
    0
  );

  select
    coalesce(sum(purchase.remaining_interactions), 0)::integer,
    coalesce(sum((
      select count(*)
      from public.assistant_usage_events usage_event
      where usage_event.purchase_id = purchase.id
        and usage_event.status = 'reserved'
        and usage_event.reservation_expires_at > now()
    )), 0)::integer,
    min(purchase.valid_until)
  into
    v_purchased_total,
    v_purchased_reserved,
    v_next_purchase_expiry
  from public.assistant_credit_purchases purchase
  where purchase.organization_id = p_organization_id
    and purchase.status = 'active'
    and purchase.activated_at is not null
    and purchase.valid_until > now()
    and purchase.remaining_interactions > 0;

  v_purchased_remaining := greatest(
    v_purchased_total - v_purchased_reserved,
    0
  );

  return jsonb_build_object(
    'organizationId', p_organization_id,
    'enforcementEnabled', not v_legacy,
    'serviceAccessAllowed', v_service_access,
    'blockReason', case
      when v_legacy then null
      when not v_service_access then 'subscription_or_trial_required'
      when v_included_remaining + v_purchased_remaining <= 0
        then 'assistant_allowance_exhausted'
      else null
    end,
    'accessSource', case
      when v_legacy then 'legacy'
      else v_source
    end,
    'unlimited', v_legacy,
    'accessAllowed',
      v_service_access
      and (
        v_legacy
        or v_included_remaining + v_purchased_remaining > 0
      ),
    'includedTotal', v_included_total,
    'includedUsed', v_included_used,
    'includedReserved', v_included_reserved,
    'includedRemaining', v_included_remaining,
    'purchasedRemaining', v_purchased_remaining,
    'purchasedReserved', v_purchased_reserved,
    'totalRemaining', case
      when v_legacy then null
      else v_included_remaining + v_purchased_remaining
    end,
    'nextResetAt', v_next_reset,
    'nextPurchasedExpiryAt', v_next_purchase_expiry,
    'calculatedAt', now()
  );
end;
$function$
;
CREATE OR REPLACE FUNCTION private.assistant_commercial_enforcement_enabled(p_organization_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select coalesce((select account.entitlement_enforcement_enabled from public.billing_accounts account where account.organization_id=p_organization_id),true);
$function$
;
CREATE OR REPLACE FUNCTION private.assistant_service_access_allowed(p_organization_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select
    not private.assistant_commercial_enforcement_enabled(p_organization_id)
    or exists (
      select 1
      from public.vip_contracts contract
      join public.vip_projects project
        on project.id = contract.project_id
       and project.organization_id = contract.organization_id
      where contract.organization_id = p_organization_id
        and project.status = 'active'
        and contract.status in ('active','grace_period')
        and contract.base_period_start is not null
        and contract.base_period_start <= now()
        and (
          (
            contract.status = 'active'
            and contract.base_period_end is not null
            and contract.base_period_end > now()
          )
          or (
            contract.status = 'grace_period'
            and coalesce(
              nullif(contract.metadata->>'graceEndsAt','')::timestamptz,
              contract.base_period_end
            ) > now()
          )
        )
    )
    or exists (
      select 1
      from public.trial_runs trial
      where trial.organization_id = p_organization_id
        and trial.status in (
          'running',
          'capture_completed',
          'exploration'
        )
        and trial.exploration_ends_at > now()
    )
    or exists (
      select 1
      from public.camera_subscriptions subscription
      where subscription.organization_id = p_organization_id
        and (
          (
            subscription.status in (
              'active',
              'change_scheduled',
              'cancel_at_period_end'
            )
            and subscription.current_period_end > now()
          )
          or (
            subscription.status = 'grace_period'
            and subscription.grace_ends_at > now()
          )
        )
    )
    or exists (
      select 1
      from public.assistant_allowances allowance
      where allowance.organization_id = p_organization_id
        and allowance.source = 'manual'
        and allowance.period_start <= now()
        and allowance.period_end > now()
        and allowance.expires_at > now()
    );
$function$
;
CREATE OR REPLACE FUNCTION private.complete_assistant_interaction(p_usage_event_id uuid, p_response_message_id uuid DEFAULT NULL::uuid, p_model text DEFAULT NULL::text, p_input_tokens integer DEFAULT 0, p_output_tokens integer DEFAULT 0, p_estimated_cost_usd numeric DEFAULT NULL::numeric, p_metadata jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_usage public.assistant_usage_events%rowtype;
  v_allowance public.assistant_allowances%rowtype;
  v_purchase public.assistant_credit_purchases%rowtype;
  v_balance integer;
  v_release_reason text;
begin
  select usage_event.*
    into v_usage
  from public.assistant_usage_events usage_event
  where usage_event.id = p_usage_event_id
  for update;

  if not found then
    raise exception 'assistant_usage_event_not_found';
  end if;

  if v_usage.status = 'completed' then
    return jsonb_build_object(
      'success', true,
      'usageEventId', v_usage.id,
      'duplicate', true,
      'balance', private.assistant_balance_snapshot(v_usage.organization_id)
    );
  end if;

  if v_usage.status <> 'reserved' then
    return jsonb_build_object(
      'success', false,
      'usageEventId', v_usage.id,
      'status', v_usage.status,
      'reason', 'assistant_reservation_not_active',
      'balance', private.assistant_balance_snapshot(v_usage.organization_id)
    );
  end if;

  if v_usage.reservation_expires_at <= now() then
    v_release_reason := 'reservation_expired';
  elsif v_usage.allowance_id is not null then
    select allowance.*
      into v_allowance
    from public.assistant_allowances allowance
    where allowance.id = v_usage.allowance_id
    for update;

    if not found
       or v_allowance.period_end <= now()
       or v_allowance.expires_at <= now()
       or v_allowance.used_interactions >= v_allowance.included_interactions then
      v_release_reason := 'allowance_unavailable_at_completion';
    end if;
  elsif v_usage.purchase_id is not null then
    select purchase.*
      into v_purchase
    from public.assistant_credit_purchases purchase
    where purchase.id = v_usage.purchase_id
    for update;

    if not found
       or v_purchase.status <> 'active'
       or v_purchase.valid_until <= now()
       or v_purchase.remaining_interactions <= 0 then
      v_release_reason := 'purchase_unavailable_at_completion';
    end if;
  end if;

  if v_release_reason is not null then
    update public.assistant_usage_events
    set status = 'released',
        response_message_id = coalesce(
          p_response_message_id,
          response_message_id
        ),
        model = coalesce(p_model, model),
        input_tokens = greatest(coalesce(p_input_tokens, 0), 0),
        output_tokens = greatest(coalesce(p_output_tokens, 0), 0),
        estimated_cost_usd = p_estimated_cost_usd,
        released_at = now(),
        release_reason = v_release_reason,
        reservation_expires_at = null,
        metadata = metadata || coalesce(p_metadata, '{}'::jsonb)
    where id = v_usage.id;

    return jsonb_build_object(
      'success', false,
      'usageEventId', v_usage.id,
      'status', 'released',
      'reason', v_release_reason,
      'balance', private.assistant_balance_snapshot(v_usage.organization_id)
    );
  end if;

  if v_usage.allowance_id is not null then
    update public.assistant_allowances
    set used_interactions = used_interactions + 1,
        updated_at = now()
    where id = v_allowance.id;

    if v_allowance.source = 'trial' then
      update public.trial_runs
      set interactions_used = least(
            interactions_used + 1,
            interaction_limit
          ),
          updated_at = now()
      where organization_id = v_usage.organization_id
        and status not in ('converted', 'purged');
    end if;
  elsif v_usage.purchase_id is not null then
    v_balance := v_purchase.remaining_interactions - 1;

    update public.assistant_credit_purchases
    set remaining_interactions = v_balance,
        status = case
          when v_balance = 0 then 'consumed'
          else status
        end,
        consumed_at = case
          when v_balance = 0 then now()
          else consumed_at
        end
    where id = v_purchase.id;

    insert into public.assistant_credit_ledger (
      organization_id,
      purchase_id,
      usage_event_id,
      delta_interactions,
      reason,
      balance_after
    )
    values (
      v_usage.organization_id,
      v_purchase.id,
      v_usage.id,
      -1,
      'assistant_interaction_completed',
      v_balance
    );
  end if;

  update public.assistant_usage_events
  set status = 'completed',
      response_message_id = coalesce(
        p_response_message_id,
        response_message_id
      ),
      model = coalesce(p_model, model),
      input_tokens = greatest(coalesce(p_input_tokens, 0), 0),
      output_tokens = greatest(coalesce(p_output_tokens, 0), 0),
      estimated_cost_usd = p_estimated_cost_usd,
      completed_at = now(),
      reservation_expires_at = null,
      metadata = metadata || coalesce(p_metadata, '{}'::jsonb)
  where id = v_usage.id;

  return jsonb_build_object(
    'success', true,
    'usageEventId', v_usage.id,
    'duplicate', false,
    'balance', private.assistant_balance_snapshot(v_usage.organization_id)
  );
end;
$function$
;
CREATE OR REPLACE FUNCTION private.ensure_vip_assistant_allowance_internal(p_organization_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_contract public.vip_contracts%rowtype;
  v_period_start timestamptz;
  v_period_end timestamptz;
  v_allowance integer := 90;
  v_allowance_id uuid;
begin
  select contract.*
    into v_contract
  from public.vip_contracts contract
  join public.vip_projects project on project.id = contract.project_id
  where contract.organization_id = p_organization_id
    and contract.status in ('active','grace_period')
    and project.status = 'active'
    and contract.base_period_start is not null
    and contract.base_period_end is not null
    and contract.base_period_start <= now()
    and contract.base_period_end > now()
  order by contract.activated_at desc nulls last, contract.created_at desc
  limit 1;

  if not found then
    return jsonb_build_object(
      'success', true,
      'active', false,
      'organizationId', p_organization_id
    );
  end if;

  select coalesce(account.monthly_assistant_allowance, 90)
    into v_allowance
  from public.billing_accounts account
  where account.organization_id = p_organization_id;

  v_allowance := greatest(coalesce(v_allowance, 90), 0);
  v_period_start := v_contract.base_period_start;
  v_period_end := least(
    v_period_start + interval '1 month',
    v_contract.base_period_end
  );

  while v_period_end <= now()
        and v_period_end < v_contract.base_period_end
  loop
    v_period_start := v_period_end;
    v_period_end := least(
      v_period_start + interval '1 month',
      v_contract.base_period_end
    );
  end loop;

  if not (v_period_start <= now() and v_period_end > now()) then
    return jsonb_build_object(
      'success', true,
      'active', false,
      'organizationId', p_organization_id,
      'contractId', v_contract.id
    );
  end if;

  insert into public.assistant_allowances (
    organization_id,
    source,
    source_reference_id,
    period_start,
    period_end,
    included_interactions,
    used_interactions,
    expires_at
  )
  values (
    p_organization_id,
    'vip_subscription'::public.assistant_allowance_source,
    v_contract.id,
    v_period_start,
    v_period_end,
    v_allowance,
    0,
    v_period_end
  )
  on conflict (organization_id, source, period_start)
  do update set
    source_reference_id = excluded.source_reference_id,
    period_end = excluded.period_end,
    included_interactions = excluded.included_interactions,
    used_interactions = least(
      public.assistant_allowances.used_interactions,
      excluded.included_interactions
    ),
    expires_at = excluded.expires_at,
    updated_at = now()
  returning id into v_allowance_id;

  return jsonb_build_object(
    'success', true,
    'active', true,
    'organizationId', p_organization_id,
    'contractId', v_contract.id,
    'allowanceId', v_allowance_id,
    'includedInteractions', v_allowance,
    'periodStart', v_period_start,
    'periodEnd', v_period_end
  );
end;
$function$
;
CREATE OR REPLACE FUNCTION private.has_org_role(target_organization_id uuid, allowed_roles organization_role[])
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select
    exists (
      select 1
      from public.organization_members membership
      where membership.organization_id = target_organization_id
        and membership.user_id = auth.uid()
        and membership.role = any(allowed_roles)
    )
    and private.mcp_client_id() is null;
$function$
;
CREATE OR REPLACE FUNCTION private.is_org_member(target_organization_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select
    exists (
      select 1
      from public.organization_members membership
      where membership.organization_id = target_organization_id
        and membership.user_id = auth.uid()
    )
    and private.mcp_org_granted(target_organization_id);
$function$
;
CREATE OR REPLACE FUNCTION private.mcp_client_id()
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select nullif(auth.jwt() ->> 'client_id', '');
$function$
;
CREATE OR REPLACE FUNCTION private.mcp_org_granted(target_organization_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select case
    when private.mcp_client_id() is null then true
    else exists (
      select 1
      from public.mcp_oauth_grants grant_row
      where grant_row.user_id = auth.uid()
        and grant_row.client_id = private.mcp_client_id()
        and grant_row.organization_id = target_organization_id
        and grant_row.revoked_at is null
    )
  end;
$function$
;
CREATE OR REPLACE FUNCTION private.release_assistant_interaction(p_usage_event_id uuid, p_reason text DEFAULT 'request_failed'::text, p_metadata jsonb DEFAULT '{}'::jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  update public.assistant_usage_events set status='released',released_at=now(),release_reason=left(coalesce(p_reason,'request_failed'),160),reservation_expires_at=null,metadata=metadata||coalesce(p_metadata,'{}'::jsonb)
  where id=p_usage_event_id and status='reserved';
  return found;
end;
$function$
;
CREATE OR REPLACE FUNCTION private.reserve_assistant_interaction(p_organization_id uuid, p_request_key text, p_thread_id uuid DEFAULT NULL::uuid, p_message_id uuid DEFAULT NULL::uuid, p_actor_user_id uuid DEFAULT NULL::uuid, p_metadata jsonb DEFAULT '{}'::jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_existing public.assistant_usage_events%rowtype;
  v_allowance public.assistant_allowances%rowtype;
  v_purchase public.assistant_credit_purchases%rowtype;
  v_reserved integer;
  v_usage_id uuid;
  v_enforcement boolean;
begin
  if p_request_key is null or char_length(btrim(p_request_key)) < 8 then
    raise exception 'invalid_request_key';
  end if;

  select usage_event.*
    into v_existing
  from public.assistant_usage_events usage_event
  where usage_event.organization_id = p_organization_id
    and usage_event.request_key = p_request_key;

  if found then
    return v_existing.id;
  end if;

  v_enforcement := private.assistant_commercial_enforcement_enabled(
    p_organization_id
  );

  if not v_enforcement then
    insert into public.assistant_usage_events (
      organization_id,
      request_key,
      thread_id,
      message_id,
      actor_user_id,
      status,
      consumption_source,
      reserved_at,
      reservation_expires_at,
      metadata
    )
    values (
      p_organization_id,
      p_request_key,
      p_thread_id,
      p_message_id,
      p_actor_user_id,
      'reserved',
      'legacy',
      now(),
      now() + interval '10 minutes',
      coalesce(p_metadata, '{}'::jsonb)
    )
    returning id into v_usage_id;

    return v_usage_id;
  end if;

  if not private.assistant_service_access_allowed(p_organization_id) then
    raise exception 'assistant_access_not_entitled';
  end if;

  for v_allowance in
    select allowance.*
    from public.assistant_allowances allowance
    where allowance.organization_id = p_organization_id
      and allowance.period_start <= now()
      and allowance.period_end > now()
      and allowance.expires_at > now()
      and allowance.used_interactions < allowance.included_interactions
    order by
      case allowance.source
        when 'trial' then 1
        when 'subscription' then 2
        else 3
      end,
      allowance.period_end,
      allowance.created_at
    for update
  loop
    select count(*)::integer
      into v_reserved
    from public.assistant_usage_events usage_event
    where usage_event.allowance_id = v_allowance.id
      and usage_event.status = 'reserved'
      and usage_event.reservation_expires_at > now();

    if v_allowance.included_interactions
       - v_allowance.used_interactions
       - v_reserved > 0 then
      insert into public.assistant_usage_events (
        organization_id,
        allowance_id,
        request_key,
        thread_id,
        message_id,
        actor_user_id,
        status,
        consumption_source,
        reserved_at,
        reservation_expires_at,
        metadata
      )
      values (
        p_organization_id,
        v_allowance.id,
        p_request_key,
        p_thread_id,
        p_message_id,
        p_actor_user_id,
        'reserved',
        case
          when v_allowance.source = 'trial' then 'trial'
          when v_allowance.source = 'subscription' then 'subscription'
          else 'manual'
        end,
        now(),
        now() + interval '10 minutes',
        coalesce(p_metadata, '{}'::jsonb)
      )
      returning id into v_usage_id;

      return v_usage_id;
    end if;
  end loop;

  for v_purchase in
    select purchase.*
    from public.assistant_credit_purchases purchase
    where purchase.organization_id = p_organization_id
      and purchase.status = 'active'
      and purchase.activated_at is not null
      and purchase.valid_until > now()
      and purchase.remaining_interactions > 0
    order by
      purchase.valid_until,
      purchase.created_at,
      purchase.id
    for update
  loop
    select count(*)::integer
      into v_reserved
    from public.assistant_usage_events usage_event
    where usage_event.purchase_id = v_purchase.id
      and usage_event.status = 'reserved'
      and usage_event.reservation_expires_at > now();

    if v_purchase.remaining_interactions - v_reserved > 0 then
      insert into public.assistant_usage_events (
        organization_id,
        purchase_id,
        request_key,
        thread_id,
        message_id,
        actor_user_id,
        status,
        consumption_source,
        reserved_at,
        reservation_expires_at,
        metadata
      )
      values (
        p_organization_id,
        v_purchase.id,
        p_request_key,
        p_thread_id,
        p_message_id,
        p_actor_user_id,
        'reserved',
        'purchase',
        now(),
        now() + interval '10 minutes',
        coalesce(p_metadata, '{}'::jsonb)
      )
      returning id into v_usage_id;

      return v_usage_id;
    end if;
  end loop;

  raise exception 'assistant_allowance_exhausted';
end;
$function$
;
CREATE OR REPLACE FUNCTION private.user_effective_mfa_required(p_user_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select
    coalesce(
      (
        select preference.require_mfa
        from private.user_auth_preferences preference
        where preference.user_id = p_user_id
      ),
      false
    )
    or exists (
      select 1
      from public.organization_members membership
      left join private.organization_auth_policies policy
        on policy.organization_id = membership.organization_id
      where membership.user_id = p_user_id
        and (
          coalesce(policy.mfa_policy, 'optional') = 'all'
          or (
            coalesce(policy.mfa_policy, 'optional') = 'admins'
            and membership.role::text in ('owner', 'admin')
          )
        )
    );
$function$
;
CREATE OR REPLACE FUNCTION public.current_session_meets_mfa_policy()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select
    case
      when (select auth.uid()) is null then false
      when not private.user_effective_mfa_required(
        (select auth.uid())
      ) then true
      else coalesce(
        (select auth.jwt() ->> 'aal') = 'aal2',
        false
      )
    end;
$function$
;
CREATE OR REPLACE FUNCTION private.apply_monitoria_included_intelligence_v1()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if new.analysis_plan_code in ('basic', 'standard', 'intensive') then
    new.visual_state_enabled := true;
    new.short_memory_enabled := true;
    new.operational_sessions_enabled := true;
    new.routine_intelligence_enabled := true;
    new.process_intelligence_enabled := true;
    new.staff_profile_intelligence_enabled := true;
    new.vehicle_memory_enabled := true;

    new.health_intelligence_enabled :=
      new.source_kind = 'live_camera';
  end if;

  return new;
end;
$function$
;
CREATE OR REPLACE FUNCTION private.apply_recording_source_plan_defaults()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if new.source_kind <> 'local_recording' then
    return new;
  end if;

  if tg_op = 'UPDATE'
     and new.analysis_plan_code is not distinct from old.analysis_plan_code
     and new.source_kind is not distinct from old.source_kind then
    return new;
  end if;

  if new.analysis_plan_code = 'basic' then
    new.capture_interval_seconds := 3;
    new.consolidation_interval_seconds := 60;
    new.motion_start_threshold := 1.5;
    new.motion_continue_threshold := 0.75;
    new.event_close_after_seconds := 45;
    new.motion_start_consecutive_frames := 3;
    new.motion_end_consecutive_frames := 4;
    new.motion_cooldown_seconds := 15;
  elsif new.analysis_plan_code = 'intensive' then
    new.capture_interval_seconds := 1;
    new.consolidation_interval_seconds := 5;
    new.motion_start_threshold := 1.0;
    new.motion_continue_threshold := 0.50;
    new.event_close_after_seconds := 25;
    new.motion_start_consecutive_frames := 3;
    new.motion_end_consecutive_frames := 8;
    new.motion_cooldown_seconds := 15;
  else
    new.capture_interval_seconds := 1;
    new.consolidation_interval_seconds := 10;
    new.motion_start_threshold := 1.25;
    new.motion_continue_threshold := 0.60;
    new.event_close_after_seconds := 20;
    new.motion_start_consecutive_frames := 3;
    new.motion_end_consecutive_frames := 6;
    new.motion_cooldown_seconds := 10;
  end if;

  new.motion_adaptive_enabled := true;
  return new;
end;
$function$
;
CREATE OR REPLACE FUNCTION private.bootstrap_organization_defaults()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private', 'pg_temp'
AS $function$
begin
  insert into public.organization_members(organization_id, user_id, role)
  values (new.id, new.created_by, 'owner')
  on conflict (organization_id, user_id) do nothing;

  insert into public.retention_policies(organization_id)
  values (new.id)
  on conflict (organization_id) do nothing;

  return new;
end;
$function$
;
CREATE OR REPLACE FUNCTION private.complete_assistant_message_after_insert()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_usage_id uuid;
  v_input_tokens integer;
  v_output_tokens integer;
begin
  if new.role<>'assistant' then return new; end if;
  select u.id into v_usage_id from public.assistant_usage_events u
  where u.organization_id=new.organization_id and u.thread_id=new.thread_id and u.status='reserved' and u.message_id is not null
  order by u.reserved_at desc,u.created_at desc limit 1;
  if v_usage_id is null then return new; end if;
  v_input_tokens:=greatest(coalesce(nullif(new.usage->>'inputTokens','')::integer,nullif(new.usage->>'input_tokens','')::integer,0),0);
  v_output_tokens:=greatest(coalesce(nullif(new.usage->>'outputTokens','')::integer,nullif(new.usage->>'output_tokens','')::integer,0),0);
  perform private.complete_assistant_interaction(v_usage_id,new.id,new.model,v_input_tokens,v_output_tokens,new.estimated_cost_usd,jsonb_build_object('completionOrigin','assistant_messages_after_insert'));
  return new;
end;
$function$
;
CREATE OR REPLACE FUNCTION private.enable_monitoria_commercial_enforcement()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if new.status in ('active', 'grace_period') then
    update public.billing_accounts
    set entitlement_enforcement_enabled = true,
        updated_at = now()
    where organization_id = new.organization_id;
  end if;
  return new;
end;
$function$
;
CREATE OR REPLACE FUNCTION private.enforce_recording_environment_limit()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_count integer;
begin
  if new.source_kind <> 'local_recording' then
    return new;
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      new.organization_id::text || ':recording-environments',
      0
    )
  );

  select count(*)
    into v_count
  from public.cameras camera
  where camera.organization_id = new.organization_id
    and camera.source_kind = 'local_recording'
    and (
      tg_op = 'INSERT'
      or camera.id <> new.id
    );

  if v_count >= 6 then
    raise exception 'recording_environment_limit_reached';
  end if;

  return new;
end;
$function$
;
CREATE OR REPLACE FUNCTION private.ensure_monitoria_billing_account()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  insert into public.billing_accounts(organization_id)
  values (new.id)
  on conflict (organization_id) do nothing;
  return new;
end;
$function$
;
CREATE OR REPLACE FUNCTION private.guard_vip_project_status_transition()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if old.status is distinct from new.status
     and not private.vip_project_transition_allowed(old.status, new.status) then
    raise exception 'vip_project_transition_not_allowed';
  end if;

  return new;
end;
$function$
;
CREATE OR REPLACE FUNCTION private.monitoria_operational_access_camera_trigger_v1()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_profile_id uuid;
begin
  if new.operational_access_enabled is not distinct from old.operational_access_enabled then
    return new;
  end if;

  select id into v_profile_id
  from public.camera_profiles
  where organization_id = new.organization_id
    and camera_id = new.id
    and is_active
  order by version desc
  limit 1;

  if v_profile_id is not null then
    perform private.monitoria_reconcile_primary_access_markers_v5(v_profile_id);
  end if;

  return new;
end;
$function$
;
CREATE OR REPLACE FUNCTION private.monitoria_source_kind_immutable_v1()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if old.source_kind is distinct from new.source_kind then
    raise exception 'source_kind_immutable';
  end if;

  return new;
end;
$function$
;
CREATE OR REPLACE FUNCTION private.promote_converted_monitoria_trial()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_plan public.camera_plan_catalog%rowtype;
  v_snapshot jsonb;
  v_job_id uuid;
begin
  if old.status=new.status or new.status<>'converted' then return new; end if;
  select plan.* into v_plan
  from public.camera_subscriptions subscription
  join public.camera_plan_catalog plan on plan.code=subscription.plan_code
  where subscription.camera_id=new.camera_id;
  if not found then raise exception 'converted_trial_subscription_plan_not_found'; end if;
  v_snapshot:=private.monitoria_retention_snapshot(v_plan.code);
  update public.analysis_jobs
  set analysis_plan_code=v_plan.code,retention_snapshot=v_snapshot,updated_at=now()
  where trial_run_id=new.id;
  update public.events
  set retention_snapshot=v_snapshot,
      expires_at=started_at+pg_catalog.make_interval(days=>v_plan.metadata_retention_days),
      updated_at=now()
  where trial_run_id=new.id;
  for v_job_id in select job.id from public.analysis_jobs job where job.trial_run_id=new.id loop
    perform private.reclassify_monitoria_job_assets(v_job_id);
  end loop;
  update public.assistant_allowances
  set included_interactions=used_interactions,updated_at=now()
  where source='trial' and source_reference_id=new.id;
  return new;
end;
$function$
;
CREATE OR REPLACE FUNCTION private.register_monitoria_trial_fingerprint()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_fingerprint_hash text;
  v_platform text;
begin
  if new.status <> 'running'
     or old.status = 'running'
     or new.agent_id is null then
    return new;
  end if;

  select nullif(agent.metadata->>'installationFingerprintHash', ''),
         nullif(agent.metadata->>'osType', '')
    into v_fingerprint_hash,
         v_platform
  from public.agents agent
  where agent.id = new.agent_id;

  if v_fingerprint_hash is null then
    return new;
  end if;

  if v_fingerprint_hash !~ '^[a-f0-9]{64}$' then
    raise exception 'invalid_installation_fingerprint_hash';
  end if;

  insert into public.trial_device_fingerprints (
    trial_run_id,
    organization_id,
    fingerprint_hash,
    metadata
  )
  values (
    new.id,
    new.organization_id,
    v_fingerprint_hash,
    jsonb_build_object(
      'agentId', new.agent_id,
      'platform', v_platform
    )
  );

  return new;
end;
$function$
;
CREATE OR REPLACE FUNCTION private.release_assistant_message_after_delete()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_usage_id uuid;
begin
  if old.role<>'user' then return old; end if;
  select u.id into v_usage_id from public.assistant_usage_events u
  where u.organization_id=old.organization_id and u.message_id=old.id and u.status='reserved' limit 1;
  if v_usage_id is not null then
    perform private.release_assistant_interaction(v_usage_id,'user_message_deleted_before_answer',jsonb_build_object('releaseOrigin','assistant_messages_after_delete'));
  end if;
  return old;
end;
$function$
;
CREATE OR REPLACE FUNCTION private.require_monitoria_service_role()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if coalesce((select auth.role()), '') <> 'service_role' then
    raise exception 'service_role_required';
  end if;
end;
$function$
;
CREATE OR REPLACE FUNCTION private.reserve_assistant_message_before_insert()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_usage_id uuid;
begin
  if new.role <> 'user' or new.created_by is null then
    return new;
  end if;

  -- Para contratos VIP anuais/mensais, cria o ciclo mensal corrente
  -- imediatamente antes da reserva. Para organizações não VIP é no-op.
  perform private.ensure_vip_assistant_allowance_internal(
    new.organization_id
  );

  v_usage_id := private.reserve_assistant_interaction(
    new.organization_id,
    'assistant-message:' || new.id::text,
    new.thread_id,
    new.id,
    new.created_by,
    jsonb_build_object(
      'channel', 'dashboard',
      'reservationOrigin', 'assistant_messages_before_insert'
    )
  );

  return new;
exception
  when unique_violation then
    raise exception 'assistant_request_already_running';
end;
$function$
;
CREATE OR REPLACE FUNCTION private.sync_camera_plan_operational_defaults()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  case new.analysis_plan_code::text
    when 'basic' then
      new.capture_interval_seconds := 3;
      new.consolidation_interval_seconds := 60;
      new.motion_start_threshold := 1.5;
      new.motion_continue_threshold := 0.75;
      new.event_close_after_seconds := 45;
      new.motion_start_consecutive_frames := 3;
      new.motion_end_consecutive_frames := 4;
      new.motion_cooldown_seconds := 15;
    when 'standard' then
      new.capture_interval_seconds := 1;
      new.consolidation_interval_seconds := 10;
      new.motion_start_threshold := 1.25;
      new.motion_continue_threshold := 0.6;
      new.event_close_after_seconds := 20;
      new.motion_start_consecutive_frames := 3;
      new.motion_end_consecutive_frames := 6;
      new.motion_cooldown_seconds := 10;
    when 'intensive' then
      new.capture_interval_seconds := 1;
      new.consolidation_interval_seconds := 5;
      new.motion_start_threshold := 1;
      new.motion_continue_threshold := 0.5;
      new.event_close_after_seconds := 25;
      new.motion_start_consecutive_frames := 3;
      new.motion_end_consecutive_frames := 8;
      new.motion_cooldown_seconds := 15;
    else
      raise exception 'invalid_analysis_plan_code';
  end case;

  return new;
end;
$function$
;
CREATE OR REPLACE FUNCTION private.sync_user_auth_preferences()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  password_ready boolean := false;
  signup_provider text := '';
  initial_preferred text := 'magic_link';
begin
  password_ready :=
    lower(
      coalesce(
        new.raw_user_meta_data ->> 'password_login_enabled',
        'false'
      )
    ) = 'true'
    or length(coalesce(new.encrypted_password, '')) > 0;

  signup_provider :=
    lower(
      coalesce(
        new.raw_app_meta_data ->> 'provider',
        ''
      )
    );

  initial_preferred := case
    when signup_provider = 'google' then 'google'
    when password_ready then 'password'
    else 'magic_link'
  end;

  insert into private.user_auth_preferences (
    user_id,
    allow_password,
    allow_magic_link,
    allow_google,
    allow_passkey,
    preferred_method,
    require_mfa
  )
  values (
    new.id,
    password_ready,
    true,
    true,
    false,
    initial_preferred,
    false
  )
  on conflict (user_id) do nothing;

  return new;
end;
$function$
;
CREATE OR REPLACE FUNCTION private.sync_user_security_profile()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  initial_password_enabled boolean := false;
begin
  if tg_op = 'INSERT' then
    initial_password_enabled :=
      lower(
        coalesce(
          new.raw_user_meta_data ->> 'password_login_enabled',
          'false'
        )
      ) = 'true';

    insert into private.user_security_profiles (
      user_id,
      password_enabled
    )
    values (
      new.id,
      initial_password_enabled
    )
    on conflict (user_id)
    do nothing;

    return new;
  end if;

  if tg_op = 'UPDATE'
     and new.encrypted_password is distinct from old.encrypted_password then
    insert into private.user_security_profiles (
      user_id,
      password_enabled,
      updated_at
    )
    values (
      new.id,
      true,
      now()
    )
    on conflict (user_id)
    do update set
      password_enabled = true,
      updated_at = now();
  end if;

  return new;
end;
$function$
;
CREATE OR REPLACE FUNCTION private.sync_vip_project_from_sales_invite()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_project public.vip_projects%rowtype;
begin
  if new.vip_project_id is null
     or new.redeemed_at is null
     or old.redeemed_at is not null then
    return new;
  end if;

  if new.redeemed_organization_id is null or new.trial_run_id is null then
    raise exception 'vip_redeemed_invite_incomplete';
  end if;

  select project.*
    into v_project
  from public.vip_projects project
  where project.id = new.vip_project_id
  for update;

  if not found then
    raise exception 'vip_project_not_found';
  end if;

  if v_project.sales_operator_id is distinct from new.sales_operator_id then
    raise exception 'vip_project_operator_mismatch';
  end if;

  if v_project.organization_id is not null
     and v_project.organization_id is distinct from new.redeemed_organization_id then
    raise exception 'vip_project_organization_mismatch';
  end if;

  if v_project.status not in ('invited', 'project_setup') then
    raise exception 'vip_project_not_redeemable';
  end if;

  update public.vip_projects
  set organization_id = new.redeemed_organization_id,
      updated_at = now()
  where id = new.vip_project_id;

  update public.trial_runs
  set vip_project_id = new.vip_project_id,
      metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object(
        'productFamily', 'monitoria_vip',
        'vipProjectId', new.vip_project_id,
        'vipPlanCode', v_project.selected_plan_code
      ),
      updated_at = now()
  where id = new.trial_run_id
    and organization_id = new.redeemed_organization_id;

  if not found then
    raise exception 'vip_trial_link_failed';
  end if;

  if v_project.status = 'invited' then
    perform public.transition_vip_project(
      new.vip_project_id,
      'project_setup',
      new.redeemed_by,
      null,
      jsonb_build_object(
        'source', 'sales_invite_redeemed',
        'salesInviteId', new.id,
        'trialRunId', new.trial_run_id
      )
    );
  end if;

  return new;
end;
$function$
;
CREATE OR REPLACE FUNCTION private.sync_vip_project_from_trial_state_v1()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_project public.vip_projects%rowtype;
  v_status text := new.status::text;
begin
  if new.vip_project_id is null then
    return new;
  end if;

  select project.*
    into v_project
  from public.vip_projects project
  where project.id = new.vip_project_id
  for update;

  if not found then
    raise exception 'vip_project_not_found';
  end if;

  if v_project.organization_id is null
     or v_project.organization_id is distinct from new.organization_id then
    raise exception 'vip_trial_organization_mismatch';
  end if;

  if v_status = 'running'
     and old.status::text is distinct from 'running' then
    if v_project.status = 'ready_for_trial' then
      perform public.transition_vip_project(
        v_project.id,
        'trial_running',
        new.started_by,
        null,
        jsonb_build_object(
          'source', 'trial_run_status_trigger',
          'trialRunId', new.id,
          'captureStartedAt', new.capture_started_at,
          'captureEndsAt', new.capture_ends_at
        )
      );
    elsif v_project.status <> 'trial_running' then
      raise exception 'vip_trial_start_project_state_invalid';
    end if;
  end if;

  if v_status = any(array[
       'capture_completed'::text,
       'exploration'::text,
       'expired'::text,
       'purged'::text,
       'converted'::text
     ])
     and old.status::text is distinct from v_status then
    if v_project.status = 'trial_running' then
      perform public.transition_vip_project(
        v_project.id,
        'trial_completed',
        new.started_by,
        null,
        jsonb_build_object(
          'source', 'trial_run_status_trigger',
          'trialRunId', new.id,
          'trialStatus', v_status,
          'captureCompletedAt', coalesce(new.capture_completed_at, new.capture_ends_at, now())
        )
      );
    elsif v_project.status not in (
      'trial_completed',
      'proposal',
      'payment_pending',
      'active',
      'cancelled'
    ) then
      raise exception 'vip_trial_completion_project_state_invalid';
    end if;
  end if;

  return new;
end;
$function$
;
CREATE OR REPLACE FUNCTION private.touch_assistant_credit_purchase_updated_at()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
  new.updated_at := now();
  return new;
end;
$function$
;
CREATE OR REPLACE FUNCTION private.validate_vip_sales_invite()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_project public.vip_projects%rowtype;
begin
  if new.vip_project_id is null then
    return new;
  end if;

  select project.*
    into v_project
  from public.vip_projects project
  where project.id = new.vip_project_id;

  if not found then
    raise exception 'vip_project_not_found';
  end if;

  if new.sales_operator_id is null
     or new.sales_operator_id is distinct from v_project.sales_operator_id then
    raise exception 'vip_project_operator_mismatch';
  end if;

  if new.selected_plan_code <> 'intensive'
     or new.duration_minutes <> 60
     or new.max_cameras < 1
     or new.max_cameras > 6 then
    raise exception 'vip_trial_contract_invalid';
  end if;

  if new.redeemed_at is null
     and v_project.status not in ('lead', 'invited') then
    raise exception 'vip_project_not_invitable';
  end if;

  return new;
end;
$function$
;
CREATE OR REPLACE FUNCTION private.vip_project_insert_history()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  insert into public.vip_project_status_events (
    project_id,
    from_status,
    to_status,
    actor_user_id,
    actor_sales_operator_id,
    metadata
  )
  values (
    new.id,
    null,
    new.status,
    new.created_by,
    new.sales_operator_id,
    jsonb_build_object('source', 'project_created')
  );
  return new;
end;
$function$
;
CREATE OR REPLACE FUNCTION public.set_updated_at()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
begin
  new.updated_at = now();
  return new;
end;
$function$
;
CREATE OR REPLACE FUNCTION auth.role()
 RETURNS text
 LANGUAGE sql
 STABLE
AS $function$
  select
  coalesce(
    nullif(current_setting('request.jwt.claim.role', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role')
  )::text
$function$
;
CREATE OR REPLACE FUNCTION private.assistant_accessible_orgs_v3()
 RETURNS uuid[]
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select coalesce(array_agg(m.organization_id), '{}'::uuid[])
  from public.organization_members m
  where (select auth.uid()) is not null and m.user_id=(select auth.uid())
    and private.mcp_org_granted(m.organization_id);
$function$
;
CREATE TABLE "auth"."users"("instance_id" uuid,"id" uuid NOT NULL,"aud" character varying(255),"role" character varying(255),"email" character varying(255),"encrypted_password" character varying(255),"email_confirmed_at" timestamp with time zone,"invited_at" timestamp with time zone,"confirmation_token" character varying(255),"confirmation_sent_at" timestamp with time zone,"recovery_token" character varying(255),"recovery_sent_at" timestamp with time zone,"email_change_token_new" character varying(255),"email_change" character varying(255),"email_change_sent_at" timestamp with time zone,"last_sign_in_at" timestamp with time zone,"raw_app_meta_data" jsonb,"raw_user_meta_data" jsonb,"is_super_admin" boolean,"created_at" timestamp with time zone,"updated_at" timestamp with time zone,"phone" text DEFAULT NULL::character varying,"phone_confirmed_at" timestamp with time zone,"phone_change" text DEFAULT ''::character varying,"phone_change_token" character varying(255) DEFAULT ''::character varying,"phone_change_sent_at" timestamp with time zone,"confirmed_at" timestamp with time zone GENERATED ALWAYS AS (LEAST(email_confirmed_at, phone_confirmed_at)) STORED,"email_change_token_current" character varying(255) DEFAULT ''::character varying,"email_change_confirm_status" smallint DEFAULT 0,"banned_until" timestamp with time zone,"reauthentication_token" character varying(255) DEFAULT ''::character varying,"reauthentication_sent_at" timestamp with time zone,"is_sso_user" boolean DEFAULT false NOT NULL,"deleted_at" timestamp with time zone,"is_anonymous" boolean DEFAULT false NOT NULL);
ALTER TABLE "auth"."users" OWNER TO "supabase_auth_admin";
CREATE TABLE "private"."organization_auth_policies"("organization_id" uuid NOT NULL,"mfa_policy" text DEFAULT 'optional'::text NOT NULL,"updated_by" uuid,"created_at" timestamp with time zone DEFAULT now() NOT NULL,"updated_at" timestamp with time zone DEFAULT now() NOT NULL);
ALTER TABLE "private"."organization_auth_policies" OWNER TO "postgres";
CREATE TABLE "private"."user_auth_preferences"("user_id" uuid NOT NULL,"allow_password" boolean DEFAULT false NOT NULL,"allow_magic_link" boolean DEFAULT true NOT NULL,"allow_google" boolean DEFAULT true NOT NULL,"allow_passkey" boolean DEFAULT false NOT NULL,"preferred_method" text DEFAULT 'magic_link'::text NOT NULL,"require_mfa" boolean DEFAULT false NOT NULL,"created_at" timestamp with time zone DEFAULT now() NOT NULL,"updated_at" timestamp with time zone DEFAULT now() NOT NULL);
ALTER TABLE "private"."user_auth_preferences" OWNER TO "postgres";
CREATE TABLE "public"."addon_catalog"("code" text NOT NULL,"display_name" text NOT NULL,"description" text DEFAULT ''::text NOT NULL,"billing_scope" text NOT NULL,"amount_cents" integer,"currency" text DEFAULT 'BRL'::text NOT NULL,"configuration" jsonb DEFAULT '{}'::jsonb NOT NULL,"is_active" boolean DEFAULT false NOT NULL,"created_at" timestamp with time zone DEFAULT now() NOT NULL,"updated_at" timestamp with time zone DEFAULT now() NOT NULL);
ALTER TABLE "public"."addon_catalog" OWNER TO "postgres";
CREATE TABLE "public"."agents"("id" uuid DEFAULT gen_random_uuid() NOT NULL,"organization_id" uuid NOT NULL,"site_id" uuid NOT NULL,"name" text NOT NULL,"status" agent_status DEFAULT 'pending'::agent_status NOT NULL,"version" text,"platform" text,"architecture" text,"agent_token_hash" text,"last_heartbeat_at" timestamp with time zone,"last_ip" inet,"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,"created_at" timestamp with time zone DEFAULT now() NOT NULL,"updated_at" timestamp with time zone DEFAULT now() NOT NULL);
ALTER TABLE "public"."agents" OWNER TO "postgres";
CREATE TABLE "public"."assistant_allowances"("id" uuid DEFAULT gen_random_uuid() NOT NULL,"organization_id" uuid NOT NULL,"source" assistant_allowance_source NOT NULL,"source_reference_id" uuid,"period_start" timestamp with time zone NOT NULL,"period_end" timestamp with time zone NOT NULL,"included_interactions" integer NOT NULL,"used_interactions" integer DEFAULT 0 NOT NULL,"expires_at" timestamp with time zone NOT NULL,"created_at" timestamp with time zone DEFAULT now() NOT NULL,"updated_at" timestamp with time zone DEFAULT now() NOT NULL);
ALTER TABLE "public"."assistant_allowances" OWNER TO "postgres";
CREATE TABLE "public"."assistant_credit_ledger"("id" bigint GENERATED ALWAYS AS IDENTITY NOT NULL,"organization_id" uuid NOT NULL,"purchase_id" uuid,"usage_event_id" uuid,"delta_interactions" integer NOT NULL,"reason" text NOT NULL,"balance_after" integer,"created_at" timestamp with time zone DEFAULT now() NOT NULL);
ALTER TABLE "public"."assistant_credit_ledger" OWNER TO "postgres";
CREATE TABLE "public"."assistant_credit_purchases"("id" uuid DEFAULT gen_random_uuid() NOT NULL,"organization_id" uuid NOT NULL,"invoice_item_id" uuid,"purchased_interactions" integer NOT NULL,"remaining_interactions" integer NOT NULL,"valid_until" timestamp with time zone,"activated_at" timestamp with time zone,"created_at" timestamp with time zone DEFAULT now() NOT NULL,"package_code" text,"invoice_id" uuid,"amount_cents" integer,"status" text DEFAULT 'pending_payment'::text NOT NULL,"expired_at" timestamp with time zone,"consumed_at" timestamp with time zone,"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,"updated_at" timestamp with time zone DEFAULT now() NOT NULL);
ALTER TABLE "public"."assistant_credit_purchases" OWNER TO "postgres";
CREATE TABLE "public"."assistant_messages"("id" uuid DEFAULT gen_random_uuid() NOT NULL,"organization_id" uuid NOT NULL,"thread_id" uuid NOT NULL,"role" text NOT NULL,"content" text NOT NULL,"evidence_event_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,"query_plan" jsonb DEFAULT '{}'::jsonb NOT NULL,"model" text,"usage" jsonb DEFAULT '{}'::jsonb NOT NULL,"estimated_cost_usd" numeric,"created_by" uuid,"created_at" timestamp with time zone DEFAULT now() NOT NULL);
ALTER TABLE "public"."assistant_messages" OWNER TO "postgres";
CREATE TABLE "public"."assistant_threads"("id" uuid DEFAULT gen_random_uuid() NOT NULL,"organization_id" uuid NOT NULL,"created_by" uuid NOT NULL,"title" text DEFAULT 'Nova pesquisa'::text NOT NULL,"last_message_at" timestamp with time zone DEFAULT now() NOT NULL,"archived_at" timestamp with time zone,"created_at" timestamp with time zone DEFAULT now() NOT NULL,"updated_at" timestamp with time zone DEFAULT now() NOT NULL);
ALTER TABLE "public"."assistant_threads" OWNER TO "postgres";
CREATE TABLE "public"."assistant_usage_events"("id" uuid DEFAULT gen_random_uuid() NOT NULL,"organization_id" uuid NOT NULL,"allowance_id" uuid,"request_key" text NOT NULL,"thread_id" uuid,"message_id" uuid,"model" text,"input_tokens" integer DEFAULT 0 NOT NULL,"output_tokens" integer DEFAULT 0 NOT NULL,"estimated_cost_usd" numeric(14,8),"status" text DEFAULT 'completed'::text NOT NULL,"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,"created_at" timestamp with time zone DEFAULT now() NOT NULL,"purchase_id" uuid,"response_message_id" uuid,"actor_user_id" uuid,"consumption_source" text,"reserved_at" timestamp with time zone,"reservation_expires_at" timestamp with time zone,"completed_at" timestamp with time zone,"released_at" timestamp with time zone,"release_reason" text);
ALTER TABLE "public"."assistant_usage_events" OWNER TO "postgres";
CREATE TABLE "public"."billing_accounts"("organization_id" uuid NOT NULL,"status" text DEFAULT 'active'::text NOT NULL,"currency" text DEFAULT 'BRL'::text NOT NULL,"billing_email" text,"grace_period_days" smallint DEFAULT 3 NOT NULL,"monthly_assistant_allowance" integer DEFAULT 90 NOT NULL,"current_period_start" timestamp with time zone,"current_period_end" timestamp with time zone,"next_invoice_at" timestamp with time zone,"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,"created_at" timestamp with time zone DEFAULT now() NOT NULL,"updated_at" timestamp with time zone DEFAULT now() NOT NULL,"entitlement_enforcement_enabled" boolean DEFAULT true NOT NULL);
ALTER TABLE "public"."billing_accounts" OWNER TO "postgres";
CREATE TABLE "public"."billing_invoice_items"("id" uuid DEFAULT gen_random_uuid() NOT NULL,"invoice_id" uuid NOT NULL,"organization_id" uuid NOT NULL,"camera_id" uuid,"plan_code" text,"price_version_id" uuid,"item_type" text DEFAULT 'camera_subscription'::text NOT NULL,"description" text NOT NULL,"quantity" integer DEFAULT 1 NOT NULL,"billing_position" integer,"base_amount_cents" integer DEFAULT 0 NOT NULL,"discount_basis_points" integer DEFAULT 0 NOT NULL,"discount_amount_cents" integer DEFAULT 0 NOT NULL,"adjustment_amount_cents" integer DEFAULT 0 NOT NULL,"total_amount_cents" integer DEFAULT 0 NOT NULL,"service_start" timestamp with time zone,"service_end" timestamp with time zone,"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,"created_at" timestamp with time zone DEFAULT now() NOT NULL);
ALTER TABLE "public"."billing_invoice_items" OWNER TO "postgres";
CREATE TABLE "public"."billing_invoices"("id" uuid DEFAULT gen_random_uuid() NOT NULL,"organization_id" uuid NOT NULL,"invoice_number" text NOT NULL,"status" billing_invoice_status DEFAULT 'draft'::billing_invoice_status NOT NULL,"currency" text DEFAULT 'BRL'::text NOT NULL,"service_period_start" timestamp with time zone NOT NULL,"service_period_end" timestamp with time zone NOT NULL,"due_at" timestamp with time zone,"expires_at" timestamp with time zone,"subtotal_cents" integer DEFAULT 0 NOT NULL,"discount_cents" integer DEFAULT 0 NOT NULL,"adjustment_cents" integer DEFAULT 0 NOT NULL,"total_cents" integer DEFAULT 0 NOT NULL,"paid_at" timestamp with time zone,"created_by" uuid,"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,"created_at" timestamp with time zone DEFAULT now() NOT NULL,"updated_at" timestamp with time zone DEFAULT now() NOT NULL);
ALTER TABLE "public"."billing_invoices" OWNER TO "postgres";
CREATE TABLE "public"."billing_pix_payments"("id" uuid DEFAULT gen_random_uuid() NOT NULL,"organization_id" uuid NOT NULL,"invoice_id" uuid NOT NULL,"status" billing_pix_status DEFAULT 'pending'::billing_pix_status NOT NULL,"txid" text,"amount_cents" integer NOT NULL,"pix_copy_paste" text,"qr_code_payload" text,"bank_status" text,"expires_at" timestamp with time zone,"confirmed_at" timestamp with time zone,"last_checked_at" timestamp with time zone,"check_attempts" integer DEFAULT 0 NOT NULL,"error_code" text,"error_message" text,"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,"created_at" timestamp with time zone DEFAULT now() NOT NULL,"updated_at" timestamp with time zone DEFAULT now() NOT NULL,"provider" text DEFAULT 'banco_inter'::text NOT NULL,"provider_payload" jsonb DEFAULT '{}'::jsonb NOT NULL,"provider_last_response" jsonb DEFAULT '{}'::jsonb NOT NULL,"created_by" uuid);
ALTER TABLE "public"."billing_pix_payments" OWNER TO "postgres";
CREATE TABLE "public"."camera_plan_catalog"("code" text NOT NULL,"display_name" text NOT NULL,"short_description" text DEFAULT ''::text NOT NULL,"metadata_retention_days" smallint DEFAULT 365 NOT NULL,"long_term_keyframes" smallint NOT NULL,"temporary_frame_days" smallint NOT NULL,"clip_enabled" boolean DEFAULT false NOT NULL,"clip_duration_seconds" smallint,"clip_retention_days" smallint,"maximum_analysis_frames" smallint NOT NULL,"maximum_escalation_percent" smallint DEFAULT 0 NOT NULL,"features" jsonb DEFAULT '{}'::jsonb NOT NULL,"sort_order" smallint DEFAULT 0 NOT NULL,"is_active" boolean DEFAULT true NOT NULL,"created_at" timestamp with time zone DEFAULT now() NOT NULL,"updated_at" timestamp with time zone DEFAULT now() NOT NULL);
ALTER TABLE "public"."camera_plan_catalog" OWNER TO "postgres";
CREATE TABLE "public"."camera_plan_price_versions"("id" uuid DEFAULT gen_random_uuid() NOT NULL,"plan_code" text NOT NULL,"amount_cents" integer NOT NULL,"currency" text DEFAULT 'BRL'::text NOT NULL,"billing_period_days" smallint DEFAULT 30 NOT NULL,"valid_from" timestamp with time zone DEFAULT now() NOT NULL,"valid_to" timestamp with time zone,"created_at" timestamp with time zone DEFAULT now() NOT NULL);
ALTER TABLE "public"."camera_plan_price_versions" OWNER TO "postgres";
CREATE TABLE "public"."camera_subscriptions"("camera_id" uuid NOT NULL,"organization_id" uuid NOT NULL,"plan_code" text NOT NULL,"price_version_id" uuid NOT NULL,"status" camera_subscription_status DEFAULT 'pending_payment'::camera_subscription_status NOT NULL,"current_period_start" timestamp with time zone,"current_period_end" timestamp with time zone,"grace_ends_at" timestamp with time zone,"cancel_at_period_end" boolean DEFAULT false NOT NULL,"activated_at" timestamp with time zone,"suspended_at" timestamp with time zone,"cancelled_at" timestamp with time zone,"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,"created_at" timestamp with time zone DEFAULT now() NOT NULL,"updated_at" timestamp with time zone DEFAULT now() NOT NULL);
ALTER TABLE "public"."camera_subscriptions" OWNER TO "postgres";
CREATE TABLE "public"."cameras"("id" uuid DEFAULT gen_random_uuid() NOT NULL,"organization_id" uuid NOT NULL,"site_id" uuid NOT NULL,"name" text NOT NULL,"status" camera_status DEFAULT 'pending'::camera_status NOT NULL,"stream_label" text,"capture_interval_seconds" numeric(8,3) DEFAULT 1 NOT NULL,"consolidation_interval_seconds" integer DEFAULT 60 NOT NULL,"motion_start_threshold" numeric(8,4) DEFAULT 1.0 NOT NULL,"motion_continue_threshold" numeric(8,4) DEFAULT 0.25 NOT NULL,"event_close_after_seconds" integer DEFAULT 25 NOT NULL,"last_seen_at" timestamp with time zone,"created_at" timestamp with time zone DEFAULT now() NOT NULL,"updated_at" timestamp with time zone DEFAULT now() NOT NULL,"description" text DEFAULT ''::text NOT NULL,"analysis_plan_code" text DEFAULT 'standard'::text NOT NULL,"monitoring_goals" jsonb DEFAULT '[]'::jsonb NOT NULL,"pairing_status" text DEFAULT 'unpaired'::text NOT NULL,"paired_at" timestamp with time zone,"motion_adaptive_enabled" boolean DEFAULT true NOT NULL,"motion_overlay_mask" text DEFAULT 'auto'::text NOT NULL,"motion_start_consecutive_frames" smallint DEFAULT 3 NOT NULL,"motion_end_consecutive_frames" smallint DEFAULT 6 NOT NULL,"motion_cooldown_seconds" integer DEFAULT 10 NOT NULL,"monitoring_schedule" jsonb DEFAULT '{"mode": "always"}'::jsonb NOT NULL,"motion_calibration" jsonb DEFAULT '{}'::jsonb NOT NULL,"visual_state_enabled" boolean DEFAULT false NOT NULL,"short_memory_enabled" boolean DEFAULT false NOT NULL,"short_memory_window_minutes" integer DEFAULT 15 NOT NULL,"customer_memory_hours" integer DEFAULT 12 NOT NULL,"staff_memory_hours" integer DEFAULT 18 NOT NULL,"interaction_gap_minutes" integer DEFAULT 10 NOT NULL,"continuity_min_similarity" numeric(4,3) DEFAULT 0.720 NOT NULL,"staff_match_min_similarity" numeric(4,3) DEFAULT 0.740 NOT NULL,"operational_sessions_enabled" boolean DEFAULT false NOT NULL,"session_idle_close_minutes" integer DEFAULT 12 NOT NULL,"session_max_duration_minutes" integer DEFAULT 240 NOT NULL,"session_min_confidence" numeric(4,3) DEFAULT 0.650 NOT NULL,"intelligence_mode" text DEFAULT 'auto'::text NOT NULL,"scene_density" text DEFAULT 'normal'::text NOT NULL,"multi_entity_enabled" boolean DEFAULT true NOT NULL,"vehicle_memory_enabled" boolean DEFAULT true NOT NULL,"complexity_routing_enabled" boolean DEFAULT true NOT NULL,"verification_enabled" boolean DEFAULT true NOT NULL,"complexity_strong_threshold" integer DEFAULT 65 NOT NULL,"verification_threshold" integer DEFAULT 78 NOT NULL,"vehicle_memory_window_minutes" integer DEFAULT 60 NOT NULL,"vehicle_similarity_threshold" numeric(4,3) DEFAULT 0.760 NOT NULL,"routine_intelligence_enabled" boolean DEFAULT false NOT NULL,"routine_learning_window_days" integer DEFAULT 42 NOT NULL,"routine_minimum_days" integer DEFAULT 5 NOT NULL,"routine_deviation_sensitivity" text DEFAULT 'balanced'::text NOT NULL,"routine_grace_minutes" integer DEFAULT 15 NOT NULL,"process_intelligence_enabled" boolean DEFAULT false NOT NULL,"process_min_confidence" numeric(4,3) DEFAULT 0.650 NOT NULL,"process_stall_minutes" integer DEFAULT 20 NOT NULL,"process_max_unexpected_steps" integer DEFAULT 4 NOT NULL,"staff_profile_intelligence_enabled" boolean DEFAULT false NOT NULL,"staff_profile_candidate_min_observations" integer DEFAULT 5 NOT NULL,"staff_profile_candidate_min_days" integer DEFAULT 2 NOT NULL,"staff_profile_candidate_retention_days" integer DEFAULT 30 NOT NULL,"staff_profile_context_min_confidence" numeric(4,3) DEFAULT 0.720 NOT NULL,"staff_profile_review_required" boolean DEFAULT true NOT NULL,"health_intelligence_enabled" boolean DEFAULT false NOT NULL,"health_observation_interval_seconds" integer DEFAULT 300 NOT NULL,"health_stale_multiplier" numeric(5,2) DEFAULT 3 NOT NULL,"health_thresholds" jsonb DEFAULT jsonb_build_object('minimum_brightness', 32, 'maximum_brightness', 224, 'maximum_dark_ratio', 0.70, 'maximum_bright_ratio', 0.70, 'minimum_contrast', 14, 'minimum_edge_density', 0.018, 'minimum_blur_score', 8, 'frame_shift_distance', 0.22, 'profile_drift_consecutive', 3, 'freeze_detection_enabled', false, 'freeze_consecutive', 4) NOT NULL,"health_last_observed_at" timestamp with time zone,"health_status" text DEFAULT 'unknown'::text NOT NULL,"setup_named_at" timestamp with time zone,"operational_access_enabled" boolean DEFAULT false NOT NULL,"source_kind" text DEFAULT 'live_camera'::text NOT NULL);
ALTER TABLE "public"."cameras" OWNER TO "postgres";
CREATE TABLE "public"."intelligent_alerts"("id" uuid DEFAULT gen_random_uuid() NOT NULL,"organization_id" uuid NOT NULL,"site_id" uuid,"camera_id" uuid,"alert_code" text NOT NULL,"severity" text NOT NULL,"status" text DEFAULT 'open'::text NOT NULL,"dedupe_key" text NOT NULL,"title" text NOT NULL,"summary" text NOT NULL,"confidence" numeric(5,4) NOT NULL,"reason" text NOT NULL,"threshold" jsonb DEFAULT '{}'::jsonb NOT NULL,"recommendation" text NOT NULL,"condition" jsonb DEFAULT '{}'::jsonb NOT NULL,"evidence_event_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,"source_entity_type" text NOT NULL,"source_entity_id" uuid NOT NULL,"insight_id" uuid,"observed_at" timestamp with time zone NOT NULL,"first_observed_at" timestamp with time zone DEFAULT now() NOT NULL,"last_observed_at" timestamp with time zone DEFAULT now() NOT NULL,"last_evaluated_at" timestamp with time zone DEFAULT now() NOT NULL,"occurrence_count" integer DEFAULT 1 NOT NULL,"acknowledged_at" timestamp with time zone,"acknowledged_by" uuid,"resolved_at" timestamp with time zone,"resolution_reason" text,"created_at" timestamp with time zone DEFAULT now() NOT NULL,"updated_at" timestamp with time zone DEFAULT now() NOT NULL);
ALTER TABLE "public"."intelligent_alerts" OWNER TO "postgres";
CREATE TABLE "public"."mcp_oauth_grants"("id" uuid DEFAULT gen_random_uuid() NOT NULL,"user_id" uuid NOT NULL,"client_id" text NOT NULL,"client_name" text,"organization_id" uuid NOT NULL,"approved_scopes" text[] DEFAULT '{}'::text[] NOT NULL,"created_at" timestamp with time zone DEFAULT now() NOT NULL,"updated_at" timestamp with time zone DEFAULT now() NOT NULL,"revoked_at" timestamp with time zone);
ALTER TABLE "public"."mcp_oauth_grants" OWNER TO "postgres";
CREATE TABLE "public"."operational_alerts"("id" uuid DEFAULT gen_random_uuid() NOT NULL,"organization_id" uuid NOT NULL,"site_id" uuid,"camera_id" uuid,"agent_id" uuid,"alert_code" text NOT NULL,"severity" text NOT NULL,"status" text DEFAULT 'open'::text NOT NULL,"dedupe_key" text NOT NULL,"title" text NOT NULL,"summary" text NOT NULL,"condition" jsonb DEFAULT '{}'::jsonb NOT NULL,"evidence" jsonb DEFAULT '{}'::jsonb NOT NULL,"channels" text[] DEFAULT ARRAY['in_app'::text] NOT NULL,"first_observed_at" timestamp with time zone DEFAULT now() NOT NULL,"last_observed_at" timestamp with time zone DEFAULT now() NOT NULL,"last_evaluated_at" timestamp with time zone DEFAULT now() NOT NULL,"occurrence_count" integer DEFAULT 1 NOT NULL,"warning_generated_at" timestamp with time zone,"acknowledged_at" timestamp with time zone,"acknowledged_by" uuid,"resolved_at" timestamp with time zone,"resolution_reason" text,"created_at" timestamp with time zone DEFAULT now() NOT NULL,"updated_at" timestamp with time zone DEFAULT now() NOT NULL);
ALTER TABLE "public"."operational_alerts" OWNER TO "postgres";
CREATE TABLE "public"."operational_insights"("id" uuid DEFAULT gen_random_uuid() NOT NULL,"organization_id" uuid NOT NULL,"site_id" uuid,"camera_id" uuid,"insight_type" text NOT NULL,"status" text DEFAULT 'active'::text NOT NULL,"severity" text DEFAULT 'info'::text NOT NULL,"title" text NOT NULL,"summary" text NOT NULL,"confidence" numeric(5,4) DEFAULT 0 NOT NULL,"observed_at" timestamp with time zone NOT NULL,"valid_until" timestamp with time zone,"source_entity_type" text,"source_entity_id" uuid,"evidence_event_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,"phase_source" text DEFAULT 'future'::text NOT NULL,"data" jsonb DEFAULT '{}'::jsonb NOT NULL,"created_at" timestamp with time zone DEFAULT now() NOT NULL,"updated_at" timestamp with time zone DEFAULT now() NOT NULL);
ALTER TABLE "public"."operational_insights" OWNER TO "postgres";
CREATE TABLE "public"."organization_members"("organization_id" uuid NOT NULL,"user_id" uuid NOT NULL,"role" organization_role DEFAULT 'viewer'::organization_role NOT NULL,"created_at" timestamp with time zone DEFAULT now() NOT NULL);
ALTER TABLE "public"."organization_members" OWNER TO "postgres";
CREATE TABLE "public"."organizations"("id" uuid DEFAULT gen_random_uuid() NOT NULL,"name" text NOT NULL,"slug" text NOT NULL,"plan_code" text DEFAULT 'basic'::text NOT NULL,"created_by" uuid NOT NULL,"created_at" timestamp with time zone DEFAULT now() NOT NULL,"updated_at" timestamp with time zone DEFAULT now() NOT NULL);
ALTER TABLE "public"."organizations" OWNER TO "postgres";
CREATE TABLE "public"."sales_operators"("id" uuid DEFAULT gen_random_uuid() NOT NULL,"name" text NOT NULL,"email" text NOT NULL,"user_id" uuid,"active" boolean DEFAULT true NOT NULL,"created_by" uuid,"last_access_at" timestamp with time zone,"deactivated_at" timestamp with time zone,"created_at" timestamp with time zone DEFAULT now() NOT NULL,"updated_at" timestamp with time zone DEFAULT now() NOT NULL);
ALTER TABLE "public"."sales_operators" OWNER TO "postgres";
CREATE TABLE "public"."sales_trial_invites"("id" uuid DEFAULT gen_random_uuid() NOT NULL,"token_hash" text NOT NULL,"lead_name" text,"lead_email" text,"company_name" text,"selected_plan_code" text DEFAULT 'intensive'::text NOT NULL,"duration_minutes" integer DEFAULT 60 NOT NULL,"max_cameras" smallint DEFAULT 6 NOT NULL,"expires_at" timestamp with time zone NOT NULL,"revoked_at" timestamp with time zone,"redeemed_at" timestamp with time zone,"redeemed_by" uuid,"redeemed_organization_id" uuid,"trial_run_id" uuid,"created_by" uuid,"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,"created_at" timestamp with time zone DEFAULT now() NOT NULL,"updated_at" timestamp with time zone DEFAULT now() NOT NULL,"sales_operator_id" uuid,"vip_project_id" uuid);
ALTER TABLE "public"."sales_trial_invites" OWNER TO "postgres";
CREATE TABLE "public"."sites"("id" uuid DEFAULT gen_random_uuid() NOT NULL,"organization_id" uuid NOT NULL,"name" text NOT NULL,"timezone" text DEFAULT 'America/Sao_Paulo'::text NOT NULL,"address" jsonb DEFAULT '{}'::jsonb NOT NULL,"created_at" timestamp with time zone DEFAULT now() NOT NULL,"updated_at" timestamp with time zone DEFAULT now() NOT NULL,"operational_inference_config" jsonb DEFAULT '{}'::jsonb NOT NULL);
ALTER TABLE "public"."sites" OWNER TO "postgres";
CREATE TABLE "public"."trial_runs"("id" uuid DEFAULT gen_random_uuid() NOT NULL,"organization_id" uuid NOT NULL,"camera_id" uuid,"selected_plan_code" text,"status" trial_run_status DEFAULT 'draft'::trial_run_status NOT NULL,"started_by" uuid,"ready_at" timestamp with time zone,"capture_started_at" timestamp with time zone,"capture_ends_at" timestamp with time zone,"exploration_ends_at" timestamp with time zone,"purge_after" timestamp with time zone,"converted_at" timestamp with time zone,"purged_at" timestamp with time zone,"interaction_limit" integer DEFAULT 21 NOT NULL,"interactions_used" integer DEFAULT 0 NOT NULL,"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,"created_at" timestamp with time zone DEFAULT now() NOT NULL,"updated_at" timestamp with time zone DEFAULT now() NOT NULL,"agent_id" uuid,"capture_completed_at" timestamp with time zone,"expired_at" timestamp with time zone,"last_readiness_check_at" timestamp with time zone,"readiness_snapshot" jsonb DEFAULT '{}'::jsonb NOT NULL,"status_reason" text,"trial_version" smallint DEFAULT 1 NOT NULL,"trial_mode" text DEFAULT 'self_service'::text NOT NULL,"duration_minutes" integer DEFAULT 1440 NOT NULL,"max_cameras" smallint DEFAULT 1 NOT NULL,"sales_invite_id" uuid,"vip_project_id" uuid);
ALTER TABLE "public"."trial_runs" OWNER TO "postgres";
CREATE TABLE "public"."vip_contracts"("id" uuid DEFAULT gen_random_uuid() NOT NULL,"project_id" uuid NOT NULL,"proposal_id" uuid NOT NULL,"organization_id" uuid NOT NULL,"plan_code" text NOT NULL,"billing_cycle" text NOT NULL,"included_cameras" integer NOT NULL,"contracted_camera_count" integer NOT NULL,"excess_camera_count" integer NOT NULL,"base_amount_cents" integer NOT NULL,"excess_camera_monthly_cents" integer NOT NULL,"initial_excess_amount_cents" integer DEFAULT 0 NOT NULL,"initial_invoice_total_cents" integer NOT NULL,"estimated_first_year_total_cents" integer NOT NULL,"status" text DEFAULT 'awaiting_payment'::text NOT NULL,"invoice_id" uuid,"payment_id" uuid,"paid_at" timestamp with time zone,"base_period_start" timestamp with time zone,"base_period_end" timestamp with time zone,"excess_period_start" timestamp with time zone,"excess_period_end" timestamp with time zone,"next_excess_invoice_at" timestamp with time zone,"activated_at" timestamp with time zone,"cancelled_at" timestamp with time zone,"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,"created_at" timestamp with time zone DEFAULT now() NOT NULL,"updated_at" timestamp with time zone DEFAULT now() NOT NULL);
ALTER TABLE "public"."vip_contracts" OWNER TO "postgres";
CREATE TABLE "public"."vip_plan_catalog"("code" text NOT NULL,"display_name" text NOT NULL,"short_description" text DEFAULT ''::text NOT NULL,"included_cameras" integer NOT NULL,"monthly_amount_cents" integer NOT NULL,"annual_amount_cents" integer NOT NULL,"excess_camera_monthly_cents" integer NOT NULL,"technical_plan_code" text DEFAULT 'intensive'::text NOT NULL,"trial_duration_minutes" integer DEFAULT 60 NOT NULL,"trial_max_cameras" smallint DEFAULT 6 NOT NULL,"sort_order" smallint DEFAULT 0 NOT NULL,"features" jsonb DEFAULT '{}'::jsonb NOT NULL,"is_active" boolean DEFAULT true NOT NULL,"created_at" timestamp with time zone DEFAULT now() NOT NULL,"updated_at" timestamp with time zone DEFAULT now() NOT NULL);
ALTER TABLE "public"."vip_plan_catalog" OWNER TO "postgres";
CREATE TABLE "public"."vip_projects"("id" uuid DEFAULT gen_random_uuid() NOT NULL,"organization_id" uuid,"sales_operator_id" uuid NOT NULL,"name" text NOT NULL,"company_name" text NOT NULL,"lead_name" text NOT NULL,"lead_email" text NOT NULL,"project_kind" text DEFAULT 'enterprise'::text NOT NULL,"status" text DEFAULT 'lead'::text NOT NULL,"selected_plan_code" text NOT NULL,"billing_cycle" text,"expected_camera_count" integer NOT NULL,"technical_plan_code" text DEFAULT 'intensive'::text NOT NULL,"trial_duration_minutes" integer DEFAULT 60 NOT NULL,"trial_max_cameras" smallint DEFAULT 6 NOT NULL,"objective" text,"onboarding_started_at" timestamp with time zone,"trial_started_at" timestamp with time zone,"trial_completed_at" timestamp with time zone,"proposal_presented_at" timestamp with time zone,"payment_pending_at" timestamp with time zone,"activated_at" timestamp with time zone,"cancelled_at" timestamp with time zone,"created_by" uuid,"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,"created_at" timestamp with time zone DEFAULT now() NOT NULL,"updated_at" timestamp with time zone DEFAULT now() NOT NULL,"onboarding_last_activity_at" timestamp with time zone,"onboarding_attention_code" text,"onboarding_snapshot" jsonb DEFAULT '{}'::jsonb NOT NULL);
ALTER TABLE "public"."vip_projects" OWNER TO "postgres";
CREATE TABLE "public"."vip_proposals"("id" uuid DEFAULT gen_random_uuid() NOT NULL,"project_id" uuid NOT NULL,"version" integer NOT NULL,"status" text DEFAULT 'presented'::text NOT NULL,"plan_code" text NOT NULL,"camera_count" integer NOT NULL,"recommended_monthly_plan_code" text NOT NULL,"recommended_annual_plan_code" text NOT NULL,"pricing_snapshot" jsonb NOT NULL,"proof_snapshot" jsonb NOT NULL,"selected_billing_cycle" text,"presented_at" timestamp with time zone DEFAULT now() NOT NULL,"accepted_at" timestamp with time zone,"accepted_by" uuid,"created_by_user_id" uuid,"created_by_sales_operator_id" uuid,"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,"created_at" timestamp with time zone DEFAULT now() NOT NULL,"updated_at" timestamp with time zone DEFAULT now() NOT NULL);
ALTER TABLE "public"."vip_proposals" OWNER TO "postgres";
CREATE TABLE "private"."user_security_profiles"("user_id" uuid NOT NULL,"password_enabled" boolean DEFAULT false NOT NULL,"created_at" timestamp with time zone DEFAULT now() NOT NULL,"updated_at" timestamp with time zone DEFAULT now() NOT NULL);
ALTER TABLE "private"."user_security_profiles" OWNER TO "postgres";
CREATE TABLE "public"."retention_policies"("organization_id" uuid NOT NULL,"temporary_frame_days" smallint DEFAULT 3 NOT NULL,"keyframe_days" smallint DEFAULT 365 NOT NULL,"metadata_days" smallint DEFAULT 365 NOT NULL,"preserved_clip_days" smallint DEFAULT 30,"updated_at" timestamp with time zone DEFAULT now() NOT NULL);
ALTER TABLE "public"."retention_policies" OWNER TO "postgres";
ALTER TABLE "auth"."users" ADD CONSTRAINT "users_email_change_confirm_status_check" CHECK (email_change_confirm_status >= 0 AND email_change_confirm_status <= 2);
ALTER TABLE "auth"."users" ADD CONSTRAINT "users_phone_key" UNIQUE (phone);
ALTER TABLE "auth"."users" ADD CONSTRAINT "users_pkey" PRIMARY KEY (id);
ALTER TABLE "private"."organization_auth_policies" ADD CONSTRAINT "organization_auth_policies_mfa_policy_check" CHECK (mfa_policy = ANY (ARRAY['optional'::text, 'admins'::text, 'all'::text]));
ALTER TABLE "private"."organization_auth_policies" ADD CONSTRAINT "organization_auth_policies_pkey" PRIMARY KEY (organization_id);
ALTER TABLE "private"."user_auth_preferences" ADD CONSTRAINT "user_auth_preferences_pkey" PRIMARY KEY (user_id);
ALTER TABLE "private"."user_auth_preferences" ADD CONSTRAINT "user_auth_preferences_preferred_method_check" CHECK (preferred_method = ANY (ARRAY['password'::text, 'magic_link'::text, 'google'::text, 'passkey'::text]));
ALTER TABLE "public"."addon_catalog" ADD CONSTRAINT "addon_catalog_amount_cents_check" CHECK (amount_cents IS NULL OR amount_cents >= 0);
ALTER TABLE "public"."addon_catalog" ADD CONSTRAINT "addon_catalog_billing_scope_check" CHECK (billing_scope = ANY (ARRAY['organization'::text, 'camera'::text, 'usage'::text]));
ALTER TABLE "public"."addon_catalog" ADD CONSTRAINT "addon_catalog_code_check" CHECK (code ~ '^[a-z0-9_]+$'::text);
ALTER TABLE "public"."addon_catalog" ADD CONSTRAINT "addon_catalog_configuration_check" CHECK (jsonb_typeof(configuration) = 'object'::text);
ALTER TABLE "public"."addon_catalog" ADD CONSTRAINT "addon_catalog_currency_check" CHECK (currency = 'BRL'::text);
ALTER TABLE "public"."addon_catalog" ADD CONSTRAINT "addon_catalog_pkey" PRIMARY KEY (code);
ALTER TABLE "public"."agents" ADD CONSTRAINT "agents_name_check" CHECK (char_length(name) >= 1 AND char_length(name) <= 160);
ALTER TABLE "public"."agents" ADD CONSTRAINT "agents_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."assistant_allowances" ADD CONSTRAINT "assistant_allowances_check" CHECK (period_end > period_start);
ALTER TABLE "public"."assistant_allowances" ADD CONSTRAINT "assistant_allowances_check1" CHECK (expires_at >= period_end);
ALTER TABLE "public"."assistant_allowances" ADD CONSTRAINT "assistant_allowances_check2" CHECK (used_interactions <= included_interactions);
ALTER TABLE "public"."assistant_allowances" ADD CONSTRAINT "assistant_allowances_included_interactions_check" CHECK (included_interactions >= 0);
ALTER TABLE "public"."assistant_allowances" ADD CONSTRAINT "assistant_allowances_organization_id_source_period_start_key" UNIQUE (organization_id, source, period_start);
ALTER TABLE "public"."assistant_allowances" ADD CONSTRAINT "assistant_allowances_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."assistant_allowances" ADD CONSTRAINT "assistant_allowances_used_interactions_check" CHECK (used_interactions >= 0);
ALTER TABLE "public"."assistant_credit_ledger" ADD CONSTRAINT "assistant_credit_ledger_delta_interactions_check" CHECK (delta_interactions <> 0);
ALTER TABLE "public"."assistant_credit_ledger" ADD CONSTRAINT "assistant_credit_ledger_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."assistant_credit_purchases" ADD CONSTRAINT "assistant_credit_purchases_amount_cents_check" CHECK (amount_cents IS NULL OR amount_cents > 0);
ALTER TABLE "public"."assistant_credit_purchases" ADD CONSTRAINT "assistant_credit_purchases_check" CHECK (remaining_interactions <= purchased_interactions);
ALTER TABLE "public"."assistant_credit_purchases" ADD CONSTRAINT "assistant_credit_purchases_metadata_check" CHECK (jsonb_typeof(metadata) = 'object'::text);
ALTER TABLE "public"."assistant_credit_purchases" ADD CONSTRAINT "assistant_credit_purchases_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."assistant_credit_purchases" ADD CONSTRAINT "assistant_credit_purchases_purchased_interactions_check" CHECK (purchased_interactions > 0);
ALTER TABLE "public"."assistant_credit_purchases" ADD CONSTRAINT "assistant_credit_purchases_remaining_interactions_check" CHECK (remaining_interactions >= 0);
ALTER TABLE "public"."assistant_credit_purchases" ADD CONSTRAINT "assistant_credit_purchases_status_check" CHECK (status = ANY (ARRAY['pending_payment'::text, 'active'::text, 'consumed'::text, 'expired'::text, 'cancelled'::text]));
ALTER TABLE "public"."assistant_messages" ADD CONSTRAINT "assistant_messages_content_check" CHECK (char_length(content) >= 1 AND char_length(content) <= 12000);
ALTER TABLE "public"."assistant_messages" ADD CONSTRAINT "assistant_messages_evidence_event_ids_check" CHECK (cardinality(evidence_event_ids) <= 24);
ALTER TABLE "public"."assistant_messages" ADD CONSTRAINT "assistant_messages_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."assistant_messages" ADD CONSTRAINT "assistant_messages_query_plan_check" CHECK (jsonb_typeof(query_plan) = 'object'::text);
ALTER TABLE "public"."assistant_messages" ADD CONSTRAINT "assistant_messages_role_check" CHECK (role = ANY (ARRAY['user'::text, 'assistant'::text]));
ALTER TABLE "public"."assistant_messages" ADD CONSTRAINT "assistant_messages_usage_check" CHECK (jsonb_typeof(usage) = 'object'::text);
ALTER TABLE "public"."assistant_threads" ADD CONSTRAINT "assistant_threads_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."assistant_threads" ADD CONSTRAINT "assistant_threads_title_check" CHECK (char_length(title) >= 1 AND char_length(title) <= 120);
ALTER TABLE "public"."assistant_usage_events" ADD CONSTRAINT "assistant_usage_events_consumption_source_check" CHECK (consumption_source IS NULL OR (consumption_source = ANY (ARRAY['legacy'::text, 'trial'::text, 'subscription'::text, 'purchase'::text, 'manual'::text])));
ALTER TABLE "public"."assistant_usage_events" ADD CONSTRAINT "assistant_usage_events_metadata_check" CHECK (jsonb_typeof(metadata) = 'object'::text);
ALTER TABLE "public"."assistant_usage_events" ADD CONSTRAINT "assistant_usage_events_organization_id_request_key_key" UNIQUE (organization_id, request_key);
ALTER TABLE "public"."assistant_usage_events" ADD CONSTRAINT "assistant_usage_events_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."assistant_usage_events" ADD CONSTRAINT "assistant_usage_events_status_check" CHECK (status = ANY (ARRAY['reserved'::text, 'completed'::text, 'released'::text, 'failed'::text]));
ALTER TABLE "public"."billing_accounts" ADD CONSTRAINT "billing_accounts_check" CHECK (current_period_end IS NULL OR current_period_start IS NULL OR current_period_end > current_period_start);
ALTER TABLE "public"."billing_accounts" ADD CONSTRAINT "billing_accounts_currency_check" CHECK (currency = 'BRL'::text);
ALTER TABLE "public"."billing_accounts" ADD CONSTRAINT "billing_accounts_grace_period_days_check" CHECK (grace_period_days >= 0 AND grace_period_days <= 30);
ALTER TABLE "public"."billing_accounts" ADD CONSTRAINT "billing_accounts_metadata_check" CHECK (jsonb_typeof(metadata) = 'object'::text);
ALTER TABLE "public"."billing_accounts" ADD CONSTRAINT "billing_accounts_monthly_assistant_allowance_check" CHECK (monthly_assistant_allowance >= 0 AND monthly_assistant_allowance <= 1000000);
ALTER TABLE "public"."billing_accounts" ADD CONSTRAINT "billing_accounts_pkey" PRIMARY KEY (organization_id);
ALTER TABLE "public"."billing_accounts" ADD CONSTRAINT "billing_accounts_status_check" CHECK (status = ANY (ARRAY['active'::text, 'suspended'::text, 'closed'::text]));
ALTER TABLE "public"."billing_invoice_items" ADD CONSTRAINT "billing_invoice_items_base_amount_cents_check" CHECK (base_amount_cents >= 0);
ALTER TABLE "public"."billing_invoice_items" ADD CONSTRAINT "billing_invoice_items_billing_position_check" CHECK (billing_position IS NULL OR billing_position >= 1);
ALTER TABLE "public"."billing_invoice_items" ADD CONSTRAINT "billing_invoice_items_discount_amount_cents_check" CHECK (discount_amount_cents >= 0);
ALTER TABLE "public"."billing_invoice_items" ADD CONSTRAINT "billing_invoice_items_discount_basis_points_check" CHECK (discount_basis_points >= 0 AND discount_basis_points <= 10000);
ALTER TABLE "public"."billing_invoice_items" ADD CONSTRAINT "billing_invoice_items_item_type_check" CHECK (item_type = ANY (ARRAY['camera_subscription'::text, 'camera_upgrade'::text, 'assistant_package'::text, 'addon'::text, 'adjustment'::text, 'vip_contract_base'::text, 'vip_contract_excess'::text]));
ALTER TABLE "public"."billing_invoice_items" ADD CONSTRAINT "billing_invoice_items_metadata_check" CHECK (jsonb_typeof(metadata) = 'object'::text);
ALTER TABLE "public"."billing_invoice_items" ADD CONSTRAINT "billing_invoice_items_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."billing_invoice_items" ADD CONSTRAINT "billing_invoice_items_quantity_check" CHECK (quantity > 0);
ALTER TABLE "public"."billing_invoice_items" ADD CONSTRAINT "billing_invoice_items_total_amount_cents_check" CHECK (total_amount_cents >= 0);
ALTER TABLE "public"."billing_invoices" ADD CONSTRAINT "billing_invoices_check" CHECK (service_period_end > service_period_start);
ALTER TABLE "public"."billing_invoices" ADD CONSTRAINT "billing_invoices_check1" CHECK (discount_cents <= (subtotal_cents + GREATEST(adjustment_cents, 0)));
ALTER TABLE "public"."billing_invoices" ADD CONSTRAINT "billing_invoices_currency_check" CHECK (currency = 'BRL'::text);
ALTER TABLE "public"."billing_invoices" ADD CONSTRAINT "billing_invoices_discount_cents_check" CHECK (discount_cents >= 0);
ALTER TABLE "public"."billing_invoices" ADD CONSTRAINT "billing_invoices_invoice_number_key" UNIQUE (invoice_number);
ALTER TABLE "public"."billing_invoices" ADD CONSTRAINT "billing_invoices_metadata_check" CHECK (jsonb_typeof(metadata) = 'object'::text);
ALTER TABLE "public"."billing_invoices" ADD CONSTRAINT "billing_invoices_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."billing_invoices" ADD CONSTRAINT "billing_invoices_subtotal_cents_check" CHECK (subtotal_cents >= 0);
ALTER TABLE "public"."billing_invoices" ADD CONSTRAINT "billing_invoices_total_cents_check" CHECK (total_cents >= 0);
ALTER TABLE "public"."billing_pix_payments" ADD CONSTRAINT "billing_pix_payments_amount_cents_check" CHECK (amount_cents > 0);
ALTER TABLE "public"."billing_pix_payments" ADD CONSTRAINT "billing_pix_payments_check_attempts_check" CHECK (check_attempts >= 0);
ALTER TABLE "public"."billing_pix_payments" ADD CONSTRAINT "billing_pix_payments_metadata_check" CHECK (jsonb_typeof(metadata) = 'object'::text);
ALTER TABLE "public"."billing_pix_payments" ADD CONSTRAINT "billing_pix_payments_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."billing_pix_payments" ADD CONSTRAINT "billing_pix_payments_txid_key" UNIQUE (txid);
ALTER TABLE "public"."billing_pix_payments" ADD CONSTRAINT "billing_pix_provider_last_response_object_check" CHECK (jsonb_typeof(provider_last_response) = 'object'::text);
ALTER TABLE "public"."billing_pix_payments" ADD CONSTRAINT "billing_pix_provider_payload_object_check" CHECK (jsonb_typeof(provider_payload) = 'object'::text);
ALTER TABLE "public"."camera_plan_catalog" ADD CONSTRAINT "camera_plan_catalog_clip_duration_seconds_check" CHECK (clip_duration_seconds IS NULL OR clip_duration_seconds >= 5 AND clip_duration_seconds <= 310);
ALTER TABLE "public"."camera_plan_catalog" ADD CONSTRAINT "camera_plan_catalog_clip_retention_days_check" CHECK (clip_retention_days IS NULL OR clip_retention_days >= 1 AND clip_retention_days <= 3650);
ALTER TABLE "public"."camera_plan_catalog" ADD CONSTRAINT "camera_plan_catalog_code_check" CHECK (code = ANY (ARRAY['basic'::text, 'standard'::text, 'intensive'::text]));
ALTER TABLE "public"."camera_plan_catalog" ADD CONSTRAINT "camera_plan_catalog_display_name_check" CHECK (char_length(display_name) >= 2 AND char_length(display_name) <= 80);
ALTER TABLE "public"."camera_plan_catalog" ADD CONSTRAINT "camera_plan_catalog_features_check" CHECK (jsonb_typeof(features) = 'object'::text);
ALTER TABLE "public"."camera_plan_catalog" ADD CONSTRAINT "camera_plan_catalog_long_term_keyframes_check" CHECK (long_term_keyframes >= 1 AND long_term_keyframes <= 10);
ALTER TABLE "public"."camera_plan_catalog" ADD CONSTRAINT "camera_plan_catalog_maximum_analysis_frames_check" CHECK (maximum_analysis_frames >= 1 AND maximum_analysis_frames <= 10);
ALTER TABLE "public"."camera_plan_catalog" ADD CONSTRAINT "camera_plan_catalog_maximum_escalation_percent_check" CHECK (maximum_escalation_percent >= 0 AND maximum_escalation_percent <= 100);
ALTER TABLE "public"."camera_plan_catalog" ADD CONSTRAINT "camera_plan_catalog_metadata_retention_days_check" CHECK (metadata_retention_days >= 1 AND metadata_retention_days <= 3650);
ALTER TABLE "public"."camera_plan_catalog" ADD CONSTRAINT "camera_plan_catalog_pkey" PRIMARY KEY (code);
ALTER TABLE "public"."camera_plan_catalog" ADD CONSTRAINT "camera_plan_catalog_temporary_frame_days_check" CHECK (temporary_frame_days >= 1 AND temporary_frame_days <= 30);
ALTER TABLE "public"."camera_plan_price_versions" ADD CONSTRAINT "camera_plan_price_versions_amount_cents_check" CHECK (amount_cents > 0);
ALTER TABLE "public"."camera_plan_price_versions" ADD CONSTRAINT "camera_plan_price_versions_billing_period_days_check" CHECK (billing_period_days >= 1 AND billing_period_days <= 366);
ALTER TABLE "public"."camera_plan_price_versions" ADD CONSTRAINT "camera_plan_price_versions_check" CHECK (valid_to IS NULL OR valid_to > valid_from);
ALTER TABLE "public"."camera_plan_price_versions" ADD CONSTRAINT "camera_plan_price_versions_currency_check" CHECK (currency = 'BRL'::text);
ALTER TABLE "public"."camera_plan_price_versions" ADD CONSTRAINT "camera_plan_price_versions_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."camera_subscriptions" ADD CONSTRAINT "camera_subscriptions_check" CHECK (current_period_end IS NULL OR current_period_start IS NULL OR current_period_end > current_period_start);
ALTER TABLE "public"."camera_subscriptions" ADD CONSTRAINT "camera_subscriptions_metadata_check" CHECK (jsonb_typeof(metadata) = 'object'::text);
ALTER TABLE "public"."camera_subscriptions" ADD CONSTRAINT "camera_subscriptions_organization_id_camera_id_key" UNIQUE (organization_id, camera_id);
ALTER TABLE "public"."camera_subscriptions" ADD CONSTRAINT "camera_subscriptions_pkey" PRIMARY KEY (camera_id);
ALTER TABLE "public"."cameras" ADD CONSTRAINT "cameras_analysis_plan_code_check" CHECK (analysis_plan_code = ANY (ARRAY['basic'::text, 'standard'::text, 'intensive'::text]));
ALTER TABLE "public"."cameras" ADD CONSTRAINT "cameras_capture_interval_seconds_check" CHECK (capture_interval_seconds >= 0.2 AND capture_interval_seconds <= 3600::numeric);
ALTER TABLE "public"."cameras" ADD CONSTRAINT "cameras_complexity_strong_threshold_check" CHECK (complexity_strong_threshold >= 35 AND complexity_strong_threshold <= 95);
ALTER TABLE "public"."cameras" ADD CONSTRAINT "cameras_consolidation_interval_seconds_check" CHECK (consolidation_interval_seconds >= 1 AND consolidation_interval_seconds <= 3600);
ALTER TABLE "public"."cameras" ADD CONSTRAINT "cameras_continuity_similarity_check" CHECK (continuity_min_similarity >= 0.5 AND continuity_min_similarity <= 1::numeric);
ALTER TABLE "public"."cameras" ADD CONSTRAINT "cameras_customer_memory_hours_check" CHECK (customer_memory_hours >= 1 AND customer_memory_hours <= 48);
ALTER TABLE "public"."cameras" ADD CONSTRAINT "cameras_event_close_after_seconds_check" CHECK (event_close_after_seconds >= 1 AND event_close_after_seconds <= 3600);
ALTER TABLE "public"."cameras" ADD CONSTRAINT "cameras_health_interval_check" CHECK (health_observation_interval_seconds >= 60 AND health_observation_interval_seconds <= 3600);
ALTER TABLE "public"."cameras" ADD CONSTRAINT "cameras_health_stale_multiplier_check" CHECK (health_stale_multiplier >= 1.5 AND health_stale_multiplier <= 12::numeric);
ALTER TABLE "public"."cameras" ADD CONSTRAINT "cameras_health_status_check" CHECK (health_status = ANY (ARRAY['unknown'::text, 'learning'::text, 'healthy'::text, 'degraded'::text, 'critical'::text, 'offline'::text]));
ALTER TABLE "public"."cameras" ADD CONSTRAINT "cameras_health_thresholds_object_check" CHECK (jsonb_typeof(health_thresholds) = 'object'::text);
ALTER TABLE "public"."cameras" ADD CONSTRAINT "cameras_intelligence_mode_check" CHECK (intelligence_mode = ANY (ARRAY['auto'::text, 'general'::text, 'entrance'::text, 'service_counter'::text, 'checkout'::text, 'parking'::text, 'warehouse'::text, 'corridor'::text, 'production'::text, 'restricted_area'::text, 'crowd'::text]));
ALTER TABLE "public"."cameras" ADD CONSTRAINT "cameras_interaction_gap_check" CHECK (interaction_gap_minutes >= 1 AND interaction_gap_minutes <= 120);
ALTER TABLE "public"."cameras" ADD CONSTRAINT "cameras_monitoring_schedule_object_check" CHECK (jsonb_typeof(monitoring_schedule) = 'object'::text);
ALTER TABLE "public"."cameras" ADD CONSTRAINT "cameras_motion_calibration_object_check" CHECK (jsonb_typeof(motion_calibration) = 'object'::text);
ALTER TABLE "public"."cameras" ADD CONSTRAINT "cameras_motion_continue_threshold_check" CHECK (motion_continue_threshold >= 0::numeric);
ALTER TABLE "public"."cameras" ADD CONSTRAINT "cameras_motion_cooldown_seconds_check" CHECK (motion_cooldown_seconds >= 0 AND motion_cooldown_seconds <= 3600);
ALTER TABLE "public"."cameras" ADD CONSTRAINT "cameras_motion_end_consecutive_frames_check" CHECK (motion_end_consecutive_frames >= 2 AND motion_end_consecutive_frames <= 120);
ALTER TABLE "public"."cameras" ADD CONSTRAINT "cameras_motion_overlay_mask_check" CHECK (motion_overlay_mask = ANY (ARRAY['auto'::text, 'none'::text, 'top-left'::text, 'top-right'::text, 'bottom-left'::text, 'bottom-right'::text]));
ALTER TABLE "public"."cameras" ADD CONSTRAINT "cameras_motion_start_consecutive_frames_check" CHECK (motion_start_consecutive_frames >= 1 AND motion_start_consecutive_frames <= 20);
ALTER TABLE "public"."cameras" ADD CONSTRAINT "cameras_motion_start_threshold_check" CHECK (motion_start_threshold >= 0::numeric);
ALTER TABLE "public"."cameras" ADD CONSTRAINT "cameras_name_check" CHECK (char_length(name) >= 1 AND char_length(name) <= 160);
ALTER TABLE "public"."cameras" ADD CONSTRAINT "cameras_organization_id_id_key" UNIQUE (organization_id, id);
ALTER TABLE "public"."cameras" ADD CONSTRAINT "cameras_pairing_status_check" CHECK (pairing_status = ANY (ARRAY['unpaired'::text, 'pairing'::text, 'paired'::text]));
ALTER TABLE "public"."cameras" ADD CONSTRAINT "cameras_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."cameras" ADD CONSTRAINT "cameras_process_max_unexpected_steps_check" CHECK (process_max_unexpected_steps >= 0 AND process_max_unexpected_steps <= 50);
ALTER TABLE "public"."cameras" ADD CONSTRAINT "cameras_process_min_confidence_check" CHECK (process_min_confidence >= 0.4 AND process_min_confidence <= 1::numeric);
ALTER TABLE "public"."cameras" ADD CONSTRAINT "cameras_process_stall_minutes_check" CHECK (process_stall_minutes >= 2 AND process_stall_minutes <= 1440);
ALTER TABLE "public"."cameras" ADD CONSTRAINT "cameras_routine_grace_check" CHECK (routine_grace_minutes >= 0 AND routine_grace_minutes <= 180);
ALTER TABLE "public"."cameras" ADD CONSTRAINT "cameras_routine_learning_window_check" CHECK (routine_learning_window_days >= 14 AND routine_learning_window_days <= 180);
ALTER TABLE "public"."cameras" ADD CONSTRAINT "cameras_routine_minimum_days_check" CHECK (routine_minimum_days >= 3 AND routine_minimum_days <= 60);
ALTER TABLE "public"."cameras" ADD CONSTRAINT "cameras_routine_sensitivity_check" CHECK (routine_deviation_sensitivity = ANY (ARRAY['conservative'::text, 'balanced'::text, 'sensitive'::text]));
ALTER TABLE "public"."cameras" ADD CONSTRAINT "cameras_scene_density_check" CHECK (scene_density = ANY (ARRAY['low'::text, 'normal'::text, 'high'::text]));
ALTER TABLE "public"."cameras" ADD CONSTRAINT "cameras_session_idle_close_check" CHECK (session_idle_close_minutes >= 2 AND session_idle_close_minutes <= 180);
ALTER TABLE "public"."cameras" ADD CONSTRAINT "cameras_session_max_duration_check" CHECK (session_max_duration_minutes >= 5 AND session_max_duration_minutes <= 1440);
ALTER TABLE "public"."cameras" ADD CONSTRAINT "cameras_session_min_confidence_check" CHECK (session_min_confidence >= 0.4 AND session_min_confidence <= 1::numeric);
ALTER TABLE "public"."cameras" ADD CONSTRAINT "cameras_short_memory_window_check" CHECK (short_memory_window_minutes >= 2 AND short_memory_window_minutes <= 120);
ALTER TABLE "public"."cameras" ADD CONSTRAINT "cameras_site_id_id_key" UNIQUE (site_id, id);
ALTER TABLE "public"."cameras" ADD CONSTRAINT "cameras_source_kind_check" CHECK (source_kind = ANY (ARRAY['live_camera'::text, 'local_recording'::text]));
ALTER TABLE "public"."cameras" ADD CONSTRAINT "cameras_staff_memory_hours_check" CHECK (staff_memory_hours >= 1 AND staff_memory_hours <= 48);
ALTER TABLE "public"."cameras" ADD CONSTRAINT "cameras_staff_profile_candidate_days_check" CHECK (staff_profile_candidate_min_days >= 1 AND staff_profile_candidate_min_days <= 30);
ALTER TABLE "public"."cameras" ADD CONSTRAINT "cameras_staff_profile_candidate_observations_check" CHECK (staff_profile_candidate_min_observations >= 2 AND staff_profile_candidate_min_observations <= 100);
ALTER TABLE "public"."cameras" ADD CONSTRAINT "cameras_staff_profile_candidate_retention_check" CHECK (staff_profile_candidate_retention_days >= 7 AND staff_profile_candidate_retention_days <= 90);
ALTER TABLE "public"."cameras" ADD CONSTRAINT "cameras_staff_profile_context_confidence_check" CHECK (staff_profile_context_min_confidence >= 0.5 AND staff_profile_context_min_confidence <= 1::numeric);
ALTER TABLE "public"."cameras" ADD CONSTRAINT "cameras_staff_similarity_check" CHECK (staff_match_min_similarity >= 0.5 AND staff_match_min_similarity <= 1::numeric);
ALTER TABLE "public"."cameras" ADD CONSTRAINT "cameras_vehicle_memory_window_check" CHECK (vehicle_memory_window_minutes >= 5 AND vehicle_memory_window_minutes <= 720);
ALTER TABLE "public"."cameras" ADD CONSTRAINT "cameras_vehicle_similarity_threshold_check" CHECK (vehicle_similarity_threshold >= 0.5 AND vehicle_similarity_threshold <= 1::numeric);
ALTER TABLE "public"."cameras" ADD CONSTRAINT "cameras_verification_threshold_check" CHECK (verification_threshold >= 45 AND verification_threshold <= 100);
ALTER TABLE "public"."intelligent_alerts" ADD CONSTRAINT "intelligent_alerts_alert_code_check" CHECK (alert_code = ANY (ARRAY['opening_late'::text, 'closing_missing'::text, 'reopened_activity'::text, 'restricted_access'::text, 'object_removed'::text, 'equipment_after_hours'::text, 'queue_excessive'::text, 'session_long'::text, 'camera_obstructed'::text, 'camera_drift'::text, 'camera_low_quality'::text, 'process_incomplete'::text]));
ALTER TABLE "public"."intelligent_alerts" ADD CONSTRAINT "intelligent_alerts_condition_check" CHECK (jsonb_typeof(condition) = 'object'::text);
ALTER TABLE "public"."intelligent_alerts" ADD CONSTRAINT "intelligent_alerts_confidence_check" CHECK (confidence >= 0::numeric AND confidence <= 1::numeric);
ALTER TABLE "public"."intelligent_alerts" ADD CONSTRAINT "intelligent_alerts_dedupe_key_check" CHECK (char_length(dedupe_key) >= 3 AND char_length(dedupe_key) <= 240);
ALTER TABLE "public"."intelligent_alerts" ADD CONSTRAINT "intelligent_alerts_occurrence_count_check" CHECK (occurrence_count > 0);
ALTER TABLE "public"."intelligent_alerts" ADD CONSTRAINT "intelligent_alerts_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."intelligent_alerts" ADD CONSTRAINT "intelligent_alerts_reason_check" CHECK (char_length(reason) >= 3 AND char_length(reason) <= 600);
ALTER TABLE "public"."intelligent_alerts" ADD CONSTRAINT "intelligent_alerts_recommendation_check" CHECK (char_length(recommendation) >= 3 AND char_length(recommendation) <= 600);
ALTER TABLE "public"."intelligent_alerts" ADD CONSTRAINT "intelligent_alerts_severity_check" CHECK (severity = ANY (ARRAY['info'::text, 'warning'::text, 'critical'::text]));
ALTER TABLE "public"."intelligent_alerts" ADD CONSTRAINT "intelligent_alerts_status_check" CHECK (status = ANY (ARRAY['open'::text, 'acknowledged'::text, 'resolved'::text]));
ALTER TABLE "public"."intelligent_alerts" ADD CONSTRAINT "intelligent_alerts_summary_check" CHECK (char_length(summary) >= 3 AND char_length(summary) <= 1200);
ALTER TABLE "public"."intelligent_alerts" ADD CONSTRAINT "intelligent_alerts_threshold_check" CHECK (jsonb_typeof(threshold) = 'object'::text);
ALTER TABLE "public"."intelligent_alerts" ADD CONSTRAINT "intelligent_alerts_title_check" CHECK (char_length(title) >= 3 AND char_length(title) <= 180);
ALTER TABLE "public"."mcp_oauth_grants" ADD CONSTRAINT "mcp_oauth_grants_client_check" CHECK (length(client_id) >= 3 AND length(client_id) <= 300);
ALTER TABLE "public"."mcp_oauth_grants" ADD CONSTRAINT "mcp_oauth_grants_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."mcp_oauth_grants" ADD CONSTRAINT "mcp_oauth_grants_scopes_check" CHECK (cardinality(approved_scopes) <= 20);
ALTER TABLE "public"."operational_alerts" ADD CONSTRAINT "operational_alerts_alert_code_check" CHECK (alert_code = ANY (ARRAY['agent_offline'::text, 'camera_offline'::text, 'queue_accumulated'::text, 'analysis_failing'::text, 'clip_failing'::text, 'high_cost'::text, 'storage_pressure'::text, 'purge_delayed'::text, 'pix_pending'::text, 'payment_divergent'::text, 'trial_overdue'::text, 'outdated_agent'::text, 'assistant_unavailable'::text]));
ALTER TABLE "public"."operational_alerts" ADD CONSTRAINT "operational_alerts_dedupe_key_check" CHECK (char_length(dedupe_key) >= 3 AND char_length(dedupe_key) <= 240);
ALTER TABLE "public"."operational_alerts" ADD CONSTRAINT "operational_alerts_occurrence_count_check" CHECK (occurrence_count > 0);
ALTER TABLE "public"."operational_alerts" ADD CONSTRAINT "operational_alerts_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."operational_alerts" ADD CONSTRAINT "operational_alerts_severity_check" CHECK (severity = ANY (ARRAY['info'::text, 'warning'::text, 'critical'::text]));
ALTER TABLE "public"."operational_alerts" ADD CONSTRAINT "operational_alerts_status_check" CHECK (status = ANY (ARRAY['open'::text, 'acknowledged'::text, 'resolved'::text]));
ALTER TABLE "public"."operational_alerts" ADD CONSTRAINT "operational_alerts_summary_check" CHECK (char_length(summary) >= 3 AND char_length(summary) <= 1200);
ALTER TABLE "public"."operational_alerts" ADD CONSTRAINT "operational_alerts_title_check" CHECK (char_length(title) >= 3 AND char_length(title) <= 180);
ALTER TABLE "public"."operational_insights" ADD CONSTRAINT "operational_insights_confidence_check" CHECK (confidence >= 0::numeric AND confidence <= 1::numeric);
ALTER TABLE "public"."operational_insights" ADD CONSTRAINT "operational_insights_data_check" CHECK (jsonb_typeof(data) = 'object'::text);
ALTER TABLE "public"."operational_insights" ADD CONSTRAINT "operational_insights_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."operational_insights" ADD CONSTRAINT "operational_insights_severity_check" CHECK (severity = ANY (ARRAY['info'::text, 'low'::text, 'medium'::text, 'high'::text, 'critical'::text]));
ALTER TABLE "public"."operational_insights" ADD CONSTRAINT "operational_insights_status_check" CHECK (status = ANY (ARRAY['active'::text, 'resolved'::text, 'expired'::text, 'dismissed'::text, 'informational'::text]));
ALTER TABLE "public"."operational_insights" ADD CONSTRAINT "operational_insights_time_check" CHECK (valid_until IS NULL OR valid_until >= observed_at);
ALTER TABLE "public"."operational_insights" ADD CONSTRAINT "operational_insights_type_check" CHECK (insight_type = ANY (ARRAY['routine'::text, 'deviation'::text, 'process'::text, 'camera_health'::text, 'alert'::text, 'other'::text]));
ALTER TABLE "public"."organization_members" ADD CONSTRAINT "organization_members_pkey" PRIMARY KEY (organization_id, user_id);
ALTER TABLE "public"."organizations" ADD CONSTRAINT "organizations_name_check" CHECK (char_length(name) >= 2 AND char_length(name) <= 160);
ALTER TABLE "public"."organizations" ADD CONSTRAINT "organizations_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."organizations" ADD CONSTRAINT "organizations_slug_check" CHECK (slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'::text);
ALTER TABLE "public"."organizations" ADD CONSTRAINT "organizations_slug_key" UNIQUE (slug);
ALTER TABLE "public"."sales_operators" ADD CONSTRAINT "sales_operators_email_check" CHECK (email = lower(btrim(email)));
ALTER TABLE "public"."sales_operators" ADD CONSTRAINT "sales_operators_email_key" UNIQUE (email);
ALTER TABLE "public"."sales_operators" ADD CONSTRAINT "sales_operators_name_check" CHECK (char_length(btrim(name)) >= 2 AND char_length(btrim(name)) <= 120);
ALTER TABLE "public"."sales_operators" ADD CONSTRAINT "sales_operators_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."sales_trial_invites" ADD CONSTRAINT "sales_trial_invites_check" CHECK (expires_at > created_at);
ALTER TABLE "public"."sales_trial_invites" ADD CONSTRAINT "sales_trial_invites_check1" CHECK (redeemed_at IS NULL OR revoked_at IS NULL OR redeemed_at <= revoked_at);
ALTER TABLE "public"."sales_trial_invites" ADD CONSTRAINT "sales_trial_invites_commercial_contract_check" CHECK (duration_minutes = 60 AND max_cameras >= 1 AND max_cameras <= 6);
ALTER TABLE "public"."sales_trial_invites" ADD CONSTRAINT "sales_trial_invites_duration_minutes_check" CHECK (duration_minutes >= 15 AND duration_minutes <= 1440);
ALTER TABLE "public"."sales_trial_invites" ADD CONSTRAINT "sales_trial_invites_max_cameras_check" CHECK (max_cameras >= 1 AND max_cameras <= 12);
ALTER TABLE "public"."sales_trial_invites" ADD CONSTRAINT "sales_trial_invites_metadata_check" CHECK (jsonb_typeof(metadata) = 'object'::text);
ALTER TABLE "public"."sales_trial_invites" ADD CONSTRAINT "sales_trial_invites_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."sales_trial_invites" ADD CONSTRAINT "sales_trial_invites_token_hash_check" CHECK (token_hash ~ '^[0-9a-f]{64}$'::text);
ALTER TABLE "public"."sales_trial_invites" ADD CONSTRAINT "sales_trial_invites_token_hash_key" UNIQUE (token_hash);
ALTER TABLE "public"."sales_trial_invites" ADD CONSTRAINT "sales_trial_invites_vip_contract_check" CHECK (vip_project_id IS NULL OR selected_plan_code = 'intensive'::text AND duration_minutes = 60 AND max_cameras >= 1 AND max_cameras <= 6 AND sales_operator_id IS NOT NULL);
ALTER TABLE "public"."sites" ADD CONSTRAINT "sites_name_check" CHECK (char_length(name) >= 1 AND char_length(name) <= 160);
ALTER TABLE "public"."sites" ADD CONSTRAINT "sites_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."trial_runs" ADD CONSTRAINT "trial_runs_check" CHECK (interactions_used >= 0 AND interactions_used <= interaction_limit);
ALTER TABLE "public"."trial_runs" ADD CONSTRAINT "trial_runs_check1" CHECK (capture_ends_at IS NULL OR capture_started_at IS NULL OR capture_ends_at > capture_started_at);
ALTER TABLE "public"."trial_runs" ADD CONSTRAINT "trial_runs_duration_minutes_check" CHECK (duration_minutes >= 15 AND duration_minutes <= 1440);
ALTER TABLE "public"."trial_runs" ADD CONSTRAINT "trial_runs_interaction_limit_check" CHECK (interaction_limit >= 0 AND interaction_limit <= 100000);
ALTER TABLE "public"."trial_runs" ADD CONSTRAINT "trial_runs_max_cameras_check" CHECK (max_cameras >= 1 AND max_cameras <= 12);
ALTER TABLE "public"."trial_runs" ADD CONSTRAINT "trial_runs_metadata_check" CHECK (jsonb_typeof(metadata) = 'object'::text);
ALTER TABLE "public"."trial_runs" ADD CONSTRAINT "trial_runs_mode_contract_check" CHECK (trial_mode = 'self_service'::text AND duration_minutes = 1440 AND max_cameras = 1 OR trial_mode = 'sales_assisted'::text AND duration_minutes = 60 AND max_cameras >= 1 AND max_cameras <= 6);
ALTER TABLE "public"."trial_runs" ADD CONSTRAINT "trial_runs_organization_id_key" UNIQUE (organization_id);
ALTER TABLE "public"."trial_runs" ADD CONSTRAINT "trial_runs_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."trial_runs" ADD CONSTRAINT "trial_runs_standard_multicamera_contract_v1" CHECK ((metadata ->> 'standardTrial'::text) IS DISTINCT FROM 'multicamera_60m'::text OR trial_mode = 'sales_assisted'::text AND duration_minutes = 60 AND max_cameras = 6 AND selected_plan_code = 'intensive'::text AND sales_invite_id IS NULL AND vip_project_id IS NULL AND (capture_started_at IS NULL OR capture_ends_at IS NULL OR capture_ends_at = (capture_started_at + '01:00:00'::interval)));
ALTER TABLE "public"."trial_runs" ADD CONSTRAINT "trial_runs_trial_mode_check" CHECK (trial_mode = ANY (ARRAY['self_service'::text, 'sales_assisted'::text]));
ALTER TABLE "public"."trial_runs" ADD CONSTRAINT "trial_runs_trial_version_check" CHECK (trial_version >= 1 AND trial_version <= 1000);
ALTER TABLE "public"."trial_runs" ADD CONSTRAINT "trial_runs_vip_contract_check" CHECK (vip_project_id IS NULL OR trial_mode = 'sales_assisted'::text AND selected_plan_code = 'intensive'::text AND duration_minutes = 60 AND max_cameras >= 1 AND max_cameras <= 6);
ALTER TABLE "public"."vip_contracts" ADD CONSTRAINT "vip_contract_camera_math_check" CHECK (excess_camera_count = GREATEST(contracted_camera_count - included_cameras, 0));
ALTER TABLE "public"."vip_contracts" ADD CONSTRAINT "vip_contracts_base_amount_cents_check" CHECK (base_amount_cents > 0);
ALTER TABLE "public"."vip_contracts" ADD CONSTRAINT "vip_contracts_billing_cycle_check" CHECK (billing_cycle = ANY (ARRAY['monthly'::text, 'annual'::text]));
ALTER TABLE "public"."vip_contracts" ADD CONSTRAINT "vip_contracts_contracted_camera_count_check" CHECK (contracted_camera_count >= 10);
ALTER TABLE "public"."vip_contracts" ADD CONSTRAINT "vip_contracts_estimated_first_year_total_cents_check" CHECK (estimated_first_year_total_cents > 0);
ALTER TABLE "public"."vip_contracts" ADD CONSTRAINT "vip_contracts_excess_camera_count_check" CHECK (excess_camera_count >= 0);
ALTER TABLE "public"."vip_contracts" ADD CONSTRAINT "vip_contracts_excess_camera_monthly_cents_check" CHECK (excess_camera_monthly_cents > 0);
ALTER TABLE "public"."vip_contracts" ADD CONSTRAINT "vip_contracts_included_cameras_check" CHECK (included_cameras >= 10);
ALTER TABLE "public"."vip_contracts" ADD CONSTRAINT "vip_contracts_initial_excess_amount_cents_check" CHECK (initial_excess_amount_cents >= 0);
ALTER TABLE "public"."vip_contracts" ADD CONSTRAINT "vip_contracts_initial_invoice_total_cents_check" CHECK (initial_invoice_total_cents > 0);
ALTER TABLE "public"."vip_contracts" ADD CONSTRAINT "vip_contracts_invoice_id_key" UNIQUE (invoice_id);
ALTER TABLE "public"."vip_contracts" ADD CONSTRAINT "vip_contracts_metadata_check" CHECK (jsonb_typeof(metadata) = 'object'::text);
ALTER TABLE "public"."vip_contracts" ADD CONSTRAINT "vip_contracts_payment_id_key" UNIQUE (payment_id);
ALTER TABLE "public"."vip_contracts" ADD CONSTRAINT "vip_contracts_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."vip_contracts" ADD CONSTRAINT "vip_contracts_status_check" CHECK (status = ANY (ARRAY['awaiting_payment'::text, 'paid_pending_activation'::text, 'active'::text, 'grace_period'::text, 'suspended'::text, 'cancelled'::text]));
ALTER TABLE "public"."vip_plan_catalog" ADD CONSTRAINT "vip_plan_catalog_annual_amount_cents_check" CHECK (annual_amount_cents > 0);
ALTER TABLE "public"."vip_plan_catalog" ADD CONSTRAINT "vip_plan_catalog_annual_discount_check" CHECK (annual_amount_cents <= (monthly_amount_cents * 12));
ALTER TABLE "public"."vip_plan_catalog" ADD CONSTRAINT "vip_plan_catalog_code_check" CHECK (code ~ '^vip[0-9]+$'::text);
ALTER TABLE "public"."vip_plan_catalog" ADD CONSTRAINT "vip_plan_catalog_display_name_check" CHECK (char_length(btrim(display_name)) >= 3 AND char_length(btrim(display_name)) <= 80);
ALTER TABLE "public"."vip_plan_catalog" ADD CONSTRAINT "vip_plan_catalog_excess_camera_monthly_cents_check" CHECK (excess_camera_monthly_cents > 0);
ALTER TABLE "public"."vip_plan_catalog" ADD CONSTRAINT "vip_plan_catalog_features_check" CHECK (jsonb_typeof(features) = 'object'::text);
ALTER TABLE "public"."vip_plan_catalog" ADD CONSTRAINT "vip_plan_catalog_included_cameras_check" CHECK (included_cameras >= 10 AND included_cameras <= 10000);
ALTER TABLE "public"."vip_plan_catalog" ADD CONSTRAINT "vip_plan_catalog_intensive_only_check" CHECK (technical_plan_code = 'intensive'::text);
ALTER TABLE "public"."vip_plan_catalog" ADD CONSTRAINT "vip_plan_catalog_monthly_amount_cents_check" CHECK (monthly_amount_cents > 0);
ALTER TABLE "public"."vip_plan_catalog" ADD CONSTRAINT "vip_plan_catalog_pkey" PRIMARY KEY (code);
ALTER TABLE "public"."vip_plan_catalog" ADD CONSTRAINT "vip_plan_catalog_trial_duration_minutes_check" CHECK (trial_duration_minutes = 60);
ALTER TABLE "public"."vip_plan_catalog" ADD CONSTRAINT "vip_plan_catalog_trial_max_cameras_check" CHECK (trial_max_cameras = 6);
ALTER TABLE "public"."vip_projects" ADD CONSTRAINT "vip_projects_billing_cycle_check" CHECK (billing_cycle IS NULL OR (billing_cycle = ANY (ARRAY['monthly'::text, 'annual'::text])));
ALTER TABLE "public"."vip_projects" ADD CONSTRAINT "vip_projects_company_name_check" CHECK (char_length(btrim(company_name)) >= 2 AND char_length(btrim(company_name)) <= 160);
ALTER TABLE "public"."vip_projects" ADD CONSTRAINT "vip_projects_expected_camera_count_check" CHECK (expected_camera_count >= 10 AND expected_camera_count <= 100000);
ALTER TABLE "public"."vip_projects" ADD CONSTRAINT "vip_projects_intensive_only_check" CHECK (technical_plan_code = 'intensive'::text);
ALTER TABLE "public"."vip_projects" ADD CONSTRAINT "vip_projects_lead_email_check" CHECK (lead_email = lower(btrim(lead_email)) AND lead_email ~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$'::text);
ALTER TABLE "public"."vip_projects" ADD CONSTRAINT "vip_projects_lead_name_check" CHECK (char_length(btrim(lead_name)) >= 2 AND char_length(btrim(lead_name)) <= 160);
ALTER TABLE "public"."vip_projects" ADD CONSTRAINT "vip_projects_metadata_check" CHECK (jsonb_typeof(metadata) = 'object'::text);
ALTER TABLE "public"."vip_projects" ADD CONSTRAINT "vip_projects_name_check" CHECK (char_length(btrim(name)) >= 3 AND char_length(btrim(name)) <= 160);
ALTER TABLE "public"."vip_projects" ADD CONSTRAINT "vip_projects_objective_check" CHECK (objective IS NULL OR char_length(objective) <= 4000);
ALTER TABLE "public"."vip_projects" ADD CONSTRAINT "vip_projects_onboarding_snapshot_check" CHECK (jsonb_typeof(onboarding_snapshot) = 'object'::text);
ALTER TABLE "public"."vip_projects" ADD CONSTRAINT "vip_projects_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."vip_projects" ADD CONSTRAINT "vip_projects_project_kind_check" CHECK (project_kind = ANY (ARRAY['enterprise'::text, 'large_monitoring'::text, 'scientific'::text, 'other'::text]));
ALTER TABLE "public"."vip_projects" ADD CONSTRAINT "vip_projects_status_check" CHECK (status = ANY (ARRAY['lead'::text, 'invited'::text, 'project_setup'::text, 'installing'::text, 'calibrating'::text, 'ready_for_trial'::text, 'trial_running'::text, 'trial_completed'::text, 'proposal'::text, 'payment_pending'::text, 'active'::text, 'cancelled'::text]));
ALTER TABLE "public"."vip_projects" ADD CONSTRAINT "vip_projects_trial_duration_minutes_check" CHECK (trial_duration_minutes = 60);
ALTER TABLE "public"."vip_projects" ADD CONSTRAINT "vip_projects_trial_max_cameras_check" CHECK (trial_max_cameras = 6);
ALTER TABLE "public"."vip_proposals" ADD CONSTRAINT "vip_proposals_camera_count_check" CHECK (camera_count >= 10 AND camera_count <= 100000);
ALTER TABLE "public"."vip_proposals" ADD CONSTRAINT "vip_proposals_metadata_check" CHECK (jsonb_typeof(metadata) = 'object'::text);
ALTER TABLE "public"."vip_proposals" ADD CONSTRAINT "vip_proposals_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."vip_proposals" ADD CONSTRAINT "vip_proposals_pricing_snapshot_check" CHECK (jsonb_typeof(pricing_snapshot) = 'object'::text);
ALTER TABLE "public"."vip_proposals" ADD CONSTRAINT "vip_proposals_project_id_version_key" UNIQUE (project_id, version);
ALTER TABLE "public"."vip_proposals" ADD CONSTRAINT "vip_proposals_proof_snapshot_check" CHECK (jsonb_typeof(proof_snapshot) = 'object'::text);
ALTER TABLE "public"."vip_proposals" ADD CONSTRAINT "vip_proposals_selected_billing_cycle_check" CHECK (selected_billing_cycle IS NULL OR (selected_billing_cycle = ANY (ARRAY['monthly'::text, 'annual'::text])));
ALTER TABLE "public"."vip_proposals" ADD CONSTRAINT "vip_proposals_status_check" CHECK (status = ANY (ARRAY['presented'::text, 'accepted'::text, 'superseded'::text, 'cancelled'::text]));
ALTER TABLE "public"."vip_proposals" ADD CONSTRAINT "vip_proposals_version_check" CHECK (version >= 1);
ALTER TABLE "private"."user_security_profiles" ADD CONSTRAINT "user_security_profiles_pkey" PRIMARY KEY (user_id);
ALTER TABLE "public"."retention_policies" ADD CONSTRAINT "retention_policies_keyframe_days_check" CHECK (keyframe_days >= 1 AND keyframe_days <= 3650);
ALTER TABLE "public"."retention_policies" ADD CONSTRAINT "retention_policies_metadata_days_check" CHECK (metadata_days >= 1 AND metadata_days <= 3650);
ALTER TABLE "public"."retention_policies" ADD CONSTRAINT "retention_policies_pkey" PRIMARY KEY (organization_id);
ALTER TABLE "public"."retention_policies" ADD CONSTRAINT "retention_policies_preserved_clip_days_check" CHECK (preserved_clip_days IS NULL OR preserved_clip_days >= 1 AND preserved_clip_days <= 3650);
ALTER TABLE "public"."retention_policies" ADD CONSTRAINT "retention_policies_temporary_frame_days_check" CHECK (temporary_frame_days >= 1 AND temporary_frame_days <= 30);
ALTER TABLE "private"."organization_auth_policies" ADD CONSTRAINT "organization_auth_policies_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE;
ALTER TABLE "private"."organization_auth_policies" ADD CONSTRAINT "organization_auth_policies_updated_by_fkey" FOREIGN KEY (updated_by) REFERENCES auth.users(id) ON DELETE SET NULL;
ALTER TABLE "private"."user_auth_preferences" ADD CONSTRAINT "user_auth_preferences_user_id_fkey" FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE "public"."agents" ADD CONSTRAINT "agents_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE;
ALTER TABLE "public"."agents" ADD CONSTRAINT "agents_site_id_fkey" FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE;
ALTER TABLE "public"."assistant_allowances" ADD CONSTRAINT "assistant_allowances_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE;
ALTER TABLE "public"."assistant_credit_ledger" ADD CONSTRAINT "assistant_credit_ledger_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE;
ALTER TABLE "public"."assistant_credit_ledger" ADD CONSTRAINT "assistant_credit_ledger_purchase_id_fkey" FOREIGN KEY (purchase_id) REFERENCES assistant_credit_purchases(id) ON DELETE SET NULL;
ALTER TABLE "public"."assistant_credit_ledger" ADD CONSTRAINT "assistant_credit_ledger_usage_event_id_fkey" FOREIGN KEY (usage_event_id) REFERENCES assistant_usage_events(id) ON DELETE SET NULL;
ALTER TABLE "public"."assistant_credit_purchases" ADD CONSTRAINT "assistant_credit_purchases_invoice_id_fkey" FOREIGN KEY (invoice_id) REFERENCES billing_invoices(id) ON DELETE SET NULL;
ALTER TABLE "public"."assistant_credit_purchases" ADD CONSTRAINT "assistant_credit_purchases_invoice_item_id_fkey" FOREIGN KEY (invoice_item_id) REFERENCES billing_invoice_items(id) ON DELETE SET NULL;
ALTER TABLE "public"."assistant_credit_purchases" ADD CONSTRAINT "assistant_credit_purchases_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE;
ALTER TABLE "public"."assistant_credit_purchases" ADD CONSTRAINT "assistant_credit_purchases_package_code_fkey" FOREIGN KEY (package_code) REFERENCES addon_catalog(code) ON DELETE SET NULL;
ALTER TABLE "public"."assistant_messages" ADD CONSTRAINT "assistant_messages_created_by_fkey" FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL;
ALTER TABLE "public"."assistant_messages" ADD CONSTRAINT "assistant_messages_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE;
ALTER TABLE "public"."assistant_messages" ADD CONSTRAINT "assistant_messages_thread_id_fkey" FOREIGN KEY (thread_id) REFERENCES assistant_threads(id) ON DELETE CASCADE;
ALTER TABLE "public"."assistant_threads" ADD CONSTRAINT "assistant_threads_created_by_fkey" FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE "public"."assistant_threads" ADD CONSTRAINT "assistant_threads_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE;
ALTER TABLE "public"."assistant_usage_events" ADD CONSTRAINT "assistant_usage_events_allowance_id_fkey" FOREIGN KEY (allowance_id) REFERENCES assistant_allowances(id) ON DELETE SET NULL;
ALTER TABLE "public"."assistant_usage_events" ADD CONSTRAINT "assistant_usage_events_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE;
ALTER TABLE "public"."assistant_usage_events" ADD CONSTRAINT "assistant_usage_events_purchase_id_fkey" FOREIGN KEY (purchase_id) REFERENCES assistant_credit_purchases(id) ON DELETE SET NULL;
ALTER TABLE "public"."assistant_usage_events" ADD CONSTRAINT "assistant_usage_events_response_message_id_fkey" FOREIGN KEY (response_message_id) REFERENCES assistant_messages(id) ON DELETE SET NULL;
ALTER TABLE "public"."billing_accounts" ADD CONSTRAINT "billing_accounts_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE;
ALTER TABLE "public"."billing_invoice_items" ADD CONSTRAINT "billing_invoice_items_camera_id_fkey" FOREIGN KEY (camera_id) REFERENCES cameras(id) ON DELETE SET NULL;
ALTER TABLE "public"."billing_invoice_items" ADD CONSTRAINT "billing_invoice_items_invoice_id_fkey" FOREIGN KEY (invoice_id) REFERENCES billing_invoices(id) ON DELETE CASCADE;
ALTER TABLE "public"."billing_invoice_items" ADD CONSTRAINT "billing_invoice_items_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE;
ALTER TABLE "public"."billing_invoice_items" ADD CONSTRAINT "billing_invoice_items_plan_code_fkey" FOREIGN KEY (plan_code) REFERENCES camera_plan_catalog(code) ON DELETE RESTRICT;
ALTER TABLE "public"."billing_invoice_items" ADD CONSTRAINT "billing_invoice_items_price_version_id_fkey" FOREIGN KEY (price_version_id) REFERENCES camera_plan_price_versions(id) ON DELETE RESTRICT;
ALTER TABLE "public"."billing_invoices" ADD CONSTRAINT "billing_invoices_created_by_fkey" FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL;
ALTER TABLE "public"."billing_invoices" ADD CONSTRAINT "billing_invoices_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE;
ALTER TABLE "public"."billing_pix_payments" ADD CONSTRAINT "billing_pix_payments_created_by_fkey" FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL;
ALTER TABLE "public"."billing_pix_payments" ADD CONSTRAINT "billing_pix_payments_invoice_id_fkey" FOREIGN KEY (invoice_id) REFERENCES billing_invoices(id) ON DELETE CASCADE;
ALTER TABLE "public"."billing_pix_payments" ADD CONSTRAINT "billing_pix_payments_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE;
ALTER TABLE "public"."camera_plan_price_versions" ADD CONSTRAINT "camera_plan_price_versions_plan_code_fkey" FOREIGN KEY (plan_code) REFERENCES camera_plan_catalog(code) ON DELETE RESTRICT;
ALTER TABLE "public"."camera_subscriptions" ADD CONSTRAINT "camera_subscriptions_camera_id_fkey" FOREIGN KEY (camera_id) REFERENCES cameras(id) ON DELETE CASCADE;
ALTER TABLE "public"."camera_subscriptions" ADD CONSTRAINT "camera_subscriptions_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE;
ALTER TABLE "public"."camera_subscriptions" ADD CONSTRAINT "camera_subscriptions_plan_code_fkey" FOREIGN KEY (plan_code) REFERENCES camera_plan_catalog(code) ON DELETE RESTRICT;
ALTER TABLE "public"."camera_subscriptions" ADD CONSTRAINT "camera_subscriptions_price_version_id_fkey" FOREIGN KEY (price_version_id) REFERENCES camera_plan_price_versions(id) ON DELETE RESTRICT;
ALTER TABLE "public"."cameras" ADD CONSTRAINT "cameras_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE;
ALTER TABLE "public"."cameras" ADD CONSTRAINT "cameras_site_id_fkey" FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE;
ALTER TABLE "public"."intelligent_alerts" ADD CONSTRAINT "intelligent_alerts_acknowledged_by_fkey" FOREIGN KEY (acknowledged_by) REFERENCES auth.users(id) ON DELETE SET NULL;
ALTER TABLE "public"."intelligent_alerts" ADD CONSTRAINT "intelligent_alerts_camera_id_fkey" FOREIGN KEY (camera_id) REFERENCES cameras(id) ON DELETE CASCADE;
ALTER TABLE "public"."intelligent_alerts" ADD CONSTRAINT "intelligent_alerts_insight_id_fkey" FOREIGN KEY (insight_id) REFERENCES operational_insights(id) ON DELETE SET NULL;
ALTER TABLE "public"."intelligent_alerts" ADD CONSTRAINT "intelligent_alerts_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE;
ALTER TABLE "public"."intelligent_alerts" ADD CONSTRAINT "intelligent_alerts_site_id_fkey" FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE;
ALTER TABLE "public"."mcp_oauth_grants" ADD CONSTRAINT "mcp_oauth_grants_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE;
ALTER TABLE "public"."mcp_oauth_grants" ADD CONSTRAINT "mcp_oauth_grants_user_id_fkey" FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE "public"."operational_alerts" ADD CONSTRAINT "operational_alerts_acknowledged_by_fkey" FOREIGN KEY (acknowledged_by) REFERENCES auth.users(id) ON DELETE SET NULL;
ALTER TABLE "public"."operational_alerts" ADD CONSTRAINT "operational_alerts_agent_id_fkey" FOREIGN KEY (agent_id) REFERENCES agents(id) ON DELETE CASCADE;
ALTER TABLE "public"."operational_alerts" ADD CONSTRAINT "operational_alerts_camera_id_fkey" FOREIGN KEY (camera_id) REFERENCES cameras(id) ON DELETE CASCADE;
ALTER TABLE "public"."operational_alerts" ADD CONSTRAINT "operational_alerts_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE;
ALTER TABLE "public"."operational_alerts" ADD CONSTRAINT "operational_alerts_site_id_fkey" FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE;
ALTER TABLE "public"."operational_insights" ADD CONSTRAINT "operational_insights_camera_id_fkey" FOREIGN KEY (camera_id) REFERENCES cameras(id) ON DELETE CASCADE;
ALTER TABLE "public"."operational_insights" ADD CONSTRAINT "operational_insights_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE;
ALTER TABLE "public"."operational_insights" ADD CONSTRAINT "operational_insights_site_id_fkey" FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE;
ALTER TABLE "public"."organization_members" ADD CONSTRAINT "organization_members_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE;
ALTER TABLE "public"."organization_members" ADD CONSTRAINT "organization_members_user_id_fkey" FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE "public"."organizations" ADD CONSTRAINT "organizations_created_by_fkey" FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE RESTRICT;
ALTER TABLE "public"."sales_operators" ADD CONSTRAINT "sales_operators_created_by_fkey" FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL;
ALTER TABLE "public"."sales_operators" ADD CONSTRAINT "sales_operators_user_id_fkey" FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE SET NULL;
ALTER TABLE "public"."sales_trial_invites" ADD CONSTRAINT "sales_trial_invites_created_by_fkey" FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL;
ALTER TABLE "public"."sales_trial_invites" ADD CONSTRAINT "sales_trial_invites_redeemed_by_fkey" FOREIGN KEY (redeemed_by) REFERENCES auth.users(id) ON DELETE SET NULL;
ALTER TABLE "public"."sales_trial_invites" ADD CONSTRAINT "sales_trial_invites_redeemed_organization_id_fkey" FOREIGN KEY (redeemed_organization_id) REFERENCES organizations(id) ON DELETE SET NULL;
ALTER TABLE "public"."sales_trial_invites" ADD CONSTRAINT "sales_trial_invites_sales_operator_id_fkey" FOREIGN KEY (sales_operator_id) REFERENCES sales_operators(id) ON DELETE SET NULL;
ALTER TABLE "public"."sales_trial_invites" ADD CONSTRAINT "sales_trial_invites_selected_plan_code_fkey" FOREIGN KEY (selected_plan_code) REFERENCES camera_plan_catalog(code) ON DELETE RESTRICT;
ALTER TABLE "public"."sales_trial_invites" ADD CONSTRAINT "sales_trial_invites_trial_run_id_fkey" FOREIGN KEY (trial_run_id) REFERENCES trial_runs(id) ON DELETE SET NULL;
ALTER TABLE "public"."sales_trial_invites" ADD CONSTRAINT "sales_trial_invites_vip_project_id_fkey" FOREIGN KEY (vip_project_id) REFERENCES vip_projects(id) ON DELETE SET NULL;
ALTER TABLE "public"."sites" ADD CONSTRAINT "sites_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE;
ALTER TABLE "public"."trial_runs" ADD CONSTRAINT "trial_runs_agent_id_fkey" FOREIGN KEY (agent_id) REFERENCES agents(id) ON DELETE SET NULL;
ALTER TABLE "public"."trial_runs" ADD CONSTRAINT "trial_runs_camera_id_fkey" FOREIGN KEY (camera_id) REFERENCES cameras(id) ON DELETE SET NULL;
ALTER TABLE "public"."trial_runs" ADD CONSTRAINT "trial_runs_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE;
ALTER TABLE "public"."trial_runs" ADD CONSTRAINT "trial_runs_sales_invite_id_fkey" FOREIGN KEY (sales_invite_id) REFERENCES sales_trial_invites(id) ON DELETE SET NULL;
ALTER TABLE "public"."trial_runs" ADD CONSTRAINT "trial_runs_selected_plan_code_fkey" FOREIGN KEY (selected_plan_code) REFERENCES camera_plan_catalog(code) ON DELETE RESTRICT;
ALTER TABLE "public"."trial_runs" ADD CONSTRAINT "trial_runs_started_by_fkey" FOREIGN KEY (started_by) REFERENCES auth.users(id) ON DELETE SET NULL;
ALTER TABLE "public"."trial_runs" ADD CONSTRAINT "trial_runs_vip_project_id_fkey" FOREIGN KEY (vip_project_id) REFERENCES vip_projects(id) ON DELETE SET NULL;
ALTER TABLE "public"."vip_contracts" ADD CONSTRAINT "vip_contracts_invoice_id_fkey" FOREIGN KEY (invoice_id) REFERENCES billing_invoices(id) ON DELETE SET NULL;
ALTER TABLE "public"."vip_contracts" ADD CONSTRAINT "vip_contracts_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE RESTRICT;
ALTER TABLE "public"."vip_contracts" ADD CONSTRAINT "vip_contracts_payment_id_fkey" FOREIGN KEY (payment_id) REFERENCES billing_pix_payments(id) ON DELETE SET NULL;
ALTER TABLE "public"."vip_contracts" ADD CONSTRAINT "vip_contracts_plan_code_fkey" FOREIGN KEY (plan_code) REFERENCES vip_plan_catalog(code) ON DELETE RESTRICT;
ALTER TABLE "public"."vip_contracts" ADD CONSTRAINT "vip_contracts_project_id_fkey" FOREIGN KEY (project_id) REFERENCES vip_projects(id) ON DELETE RESTRICT;
ALTER TABLE "public"."vip_contracts" ADD CONSTRAINT "vip_contracts_proposal_id_fkey" FOREIGN KEY (proposal_id) REFERENCES vip_proposals(id) ON DELETE RESTRICT;
ALTER TABLE "public"."vip_plan_catalog" ADD CONSTRAINT "vip_plan_catalog_technical_plan_code_fkey" FOREIGN KEY (technical_plan_code) REFERENCES camera_plan_catalog(code) ON DELETE RESTRICT;
ALTER TABLE "public"."vip_projects" ADD CONSTRAINT "vip_projects_created_by_fkey" FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL;
ALTER TABLE "public"."vip_projects" ADD CONSTRAINT "vip_projects_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE SET NULL;
ALTER TABLE "public"."vip_projects" ADD CONSTRAINT "vip_projects_sales_operator_id_fkey" FOREIGN KEY (sales_operator_id) REFERENCES sales_operators(id) ON DELETE RESTRICT;
ALTER TABLE "public"."vip_projects" ADD CONSTRAINT "vip_projects_selected_plan_code_fkey" FOREIGN KEY (selected_plan_code) REFERENCES vip_plan_catalog(code) ON DELETE RESTRICT;
ALTER TABLE "public"."vip_projects" ADD CONSTRAINT "vip_projects_technical_plan_code_fkey" FOREIGN KEY (technical_plan_code) REFERENCES camera_plan_catalog(code) ON DELETE RESTRICT;
ALTER TABLE "public"."vip_proposals" ADD CONSTRAINT "vip_proposals_accepted_by_fkey" FOREIGN KEY (accepted_by) REFERENCES auth.users(id) ON DELETE SET NULL;
ALTER TABLE "public"."vip_proposals" ADD CONSTRAINT "vip_proposals_created_by_sales_operator_id_fkey" FOREIGN KEY (created_by_sales_operator_id) REFERENCES sales_operators(id) ON DELETE SET NULL;
ALTER TABLE "public"."vip_proposals" ADD CONSTRAINT "vip_proposals_created_by_user_id_fkey" FOREIGN KEY (created_by_user_id) REFERENCES auth.users(id) ON DELETE SET NULL;
ALTER TABLE "public"."vip_proposals" ADD CONSTRAINT "vip_proposals_plan_code_fkey" FOREIGN KEY (plan_code) REFERENCES vip_plan_catalog(code) ON DELETE RESTRICT;
ALTER TABLE "public"."vip_proposals" ADD CONSTRAINT "vip_proposals_project_id_fkey" FOREIGN KEY (project_id) REFERENCES vip_projects(id) ON DELETE CASCADE;
ALTER TABLE "public"."vip_proposals" ADD CONSTRAINT "vip_proposals_recommended_annual_plan_code_fkey" FOREIGN KEY (recommended_annual_plan_code) REFERENCES vip_plan_catalog(code) ON DELETE RESTRICT;
ALTER TABLE "public"."vip_proposals" ADD CONSTRAINT "vip_proposals_recommended_monthly_plan_code_fkey" FOREIGN KEY (recommended_monthly_plan_code) REFERENCES vip_plan_catalog(code) ON DELETE RESTRICT;
ALTER TABLE "private"."user_security_profiles" ADD CONSTRAINT "user_security_profiles_user_id_fkey" FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE "public"."retention_policies" ADD CONSTRAINT "retention_policies_organization_id_fkey" FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE;
CREATE INDEX idx_users_created_at_desc ON auth.users USING btree (created_at DESC);
CREATE INDEX users_is_anonymous_idx ON auth.users USING btree (is_anonymous);
CREATE UNIQUE INDEX reauthentication_token_idx ON auth.users USING btree (reauthentication_token) WHERE ((reauthentication_token)::text !~ '^[0-9 ]*$'::text);
CREATE INDEX users_instance_id_email_idx ON auth.users USING btree (instance_id, lower((email)::text));
CREATE INDEX idx_users_name ON auth.users USING btree (((raw_user_meta_data ->> 'name'::text))) WHERE ((raw_user_meta_data ->> 'name'::text) IS NOT NULL);
CREATE UNIQUE INDEX users_email_partial_key ON auth.users USING btree (email) WHERE (is_sso_user = false);
CREATE UNIQUE INDEX email_change_token_current_idx ON auth.users USING btree (email_change_token_current) WHERE ((email_change_token_current)::text !~ '^[0-9 ]*$'::text);
CREATE INDEX idx_users_last_sign_in_at_desc ON auth.users USING btree (last_sign_in_at DESC);
CREATE UNIQUE INDEX email_change_token_new_idx ON auth.users USING btree (email_change_token_new) WHERE ((email_change_token_new)::text !~ '^[0-9 ]*$'::text);
CREATE UNIQUE INDEX confirmation_token_idx ON auth.users USING btree (confirmation_token) WHERE ((confirmation_token)::text !~ '^[0-9 ]*$'::text);
CREATE UNIQUE INDEX recovery_token_idx ON auth.users USING btree (recovery_token) WHERE ((recovery_token)::text !~ '^[0-9 ]*$'::text);
CREATE INDEX users_instance_id_idx ON auth.users USING btree (instance_id);
CREATE INDEX idx_users_email ON auth.users USING btree (email);
ALTER TABLE "auth"."users" ENABLE ROW LEVEL SECURITY;
CREATE TRIGGER user_auth_preferences_after_insert AFTER INSERT ON auth.users FOR EACH ROW EXECUTE FUNCTION private.sync_user_auth_preferences();
CREATE TRIGGER user_security_profile_after_insert AFTER INSERT ON auth.users FOR EACH ROW EXECUTE FUNCTION private.sync_user_security_profile();
CREATE TRIGGER user_security_profile_after_password_update AFTER UPDATE OF encrypted_password ON auth.users FOR EACH ROW EXECUTE FUNCTION private.sync_user_security_profile();
ALTER TABLE "private"."organization_auth_policies" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "private"."user_auth_preferences" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "addon_catalog_read" ON "public"."addon_catalog" AS PERMISSIVE FOR SELECT TO "authenticated" USING (is_active);
ALTER TABLE "public"."addon_catalog" ENABLE ROW LEVEL SECURITY;
CREATE TRIGGER trg_addon_catalog_updated_at BEFORE UPDATE ON addon_catalog FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE INDEX agents_site_idx ON public.agents USING btree (site_id);
CREATE UNIQUE INDEX agents_token_hash_unique_idx ON public.agents USING btree (agent_token_hash) WHERE (agent_token_hash IS NOT NULL);
CREATE INDEX agents_org_site_idx ON public.agents USING btree (organization_id, site_id);
CREATE POLICY "agents_delete_admin" ON "public"."agents" AS PERMISSIVE FOR DELETE TO "authenticated" USING (private.has_org_role(organization_id, ARRAY['owner'::organization_role, 'admin'::organization_role]));
CREATE POLICY "agents_insert_admin" ON "public"."agents" AS PERMISSIVE FOR INSERT TO "authenticated" WITH CHECK (private.has_org_role(organization_id, ARRAY['owner'::organization_role, 'admin'::organization_role]));
CREATE POLICY "agents_select_member" ON "public"."agents" AS PERMISSIVE FOR SELECT TO "authenticated" USING (private.is_org_member(organization_id));
CREATE POLICY "agents_update_admin" ON "public"."agents" AS PERMISSIVE FOR UPDATE TO "authenticated" USING (private.has_org_role(organization_id, ARRAY['owner'::organization_role, 'admin'::organization_role])) WITH CHECK (private.has_org_role(organization_id, ARRAY['owner'::organization_role, 'admin'::organization_role]));
CREATE POLICY "monitoria_require_mfa" ON "public"."agents" AS RESTRICTIVE FOR ALL TO "authenticated" USING (( SELECT current_session_meets_mfa_policy() AS current_session_meets_mfa_policy)) WITH CHECK (( SELECT current_session_meets_mfa_policy() AS current_session_meets_mfa_policy));
ALTER TABLE "public"."agents" ENABLE ROW LEVEL SECURITY;
CREATE TRIGGER agents_set_updated_at BEFORE UPDATE ON agents FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE INDEX assistant_allowances_active_idx ON public.assistant_allowances USING btree (organization_id, period_end) WHERE (used_interactions < included_interactions);
CREATE POLICY "assistant_allowances_select_member" ON "public"."assistant_allowances" AS PERMISSIVE FOR SELECT TO "authenticated" USING (private.is_org_member(organization_id));
CREATE POLICY "monitoria_require_mfa" ON "public"."assistant_allowances" AS RESTRICTIVE FOR ALL TO "authenticated" USING (( SELECT current_session_meets_mfa_policy() AS current_session_meets_mfa_policy)) WITH CHECK (( SELECT current_session_meets_mfa_policy() AS current_session_meets_mfa_policy));
ALTER TABLE "public"."assistant_allowances" ENABLE ROW LEVEL SECURITY;
CREATE TRIGGER trg_assistant_allowances_updated_at BEFORE UPDATE ON assistant_allowances FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE INDEX assistant_credit_ledger_usage_idx ON public.assistant_credit_ledger USING btree (usage_event_id, created_at DESC) WHERE (usage_event_id IS NOT NULL);
CREATE INDEX assistant_credit_ledger_org_time_idx ON public.assistant_credit_ledger USING btree (organization_id, created_at DESC);
CREATE INDEX assistant_credit_ledger_purchase_idx ON public.assistant_credit_ledger USING btree (purchase_id, created_at DESC) WHERE (purchase_id IS NOT NULL);
CREATE POLICY "assistant_credit_ledger_select_admin" ON "public"."assistant_credit_ledger" AS PERMISSIVE FOR SELECT TO "authenticated" USING (private.has_org_role(organization_id, ARRAY['owner'::organization_role, 'admin'::organization_role]));
CREATE POLICY "monitoria_require_mfa" ON "public"."assistant_credit_ledger" AS RESTRICTIVE FOR ALL TO "authenticated" USING (( SELECT current_session_meets_mfa_policy() AS current_session_meets_mfa_policy)) WITH CHECK (( SELECT current_session_meets_mfa_policy() AS current_session_meets_mfa_policy));
ALTER TABLE "public"."assistant_credit_ledger" ENABLE ROW LEVEL SECURITY;
CREATE INDEX assistant_credit_purchases_invoice_idx ON public.assistant_credit_purchases USING btree (invoice_id) WHERE (invoice_id IS NOT NULL);
CREATE INDEX assistant_credit_purchases_package_idx ON public.assistant_credit_purchases USING btree (package_code, created_at DESC);
CREATE UNIQUE INDEX assistant_credit_purchases_invoice_item_unique_idx ON public.assistant_credit_purchases USING btree (invoice_item_id) WHERE (invoice_item_id IS NOT NULL);
CREATE INDEX assistant_credit_purchases_active_org_expiry_idx ON public.assistant_credit_purchases USING btree (organization_id, valid_until, created_at) WHERE ((status = 'active'::text) AND (remaining_interactions > 0));
CREATE POLICY "assistant_credit_purchases_select_admin" ON "public"."assistant_credit_purchases" AS PERMISSIVE FOR SELECT TO "authenticated" USING (private.has_org_role(organization_id, ARRAY['owner'::organization_role, 'admin'::organization_role]));
CREATE POLICY "monitoria_require_mfa" ON "public"."assistant_credit_purchases" AS RESTRICTIVE FOR ALL TO "authenticated" USING (( SELECT current_session_meets_mfa_policy() AS current_session_meets_mfa_policy)) WITH CHECK (( SELECT current_session_meets_mfa_policy() AS current_session_meets_mfa_policy));
ALTER TABLE "public"."assistant_credit_purchases" ENABLE ROW LEVEL SECURITY;
CREATE TRIGGER assistant_credit_purchases_touch_updated_at BEFORE UPDATE ON assistant_credit_purchases FOR EACH ROW EXECUTE FUNCTION private.touch_assistant_credit_purchase_updated_at();
CREATE INDEX assistant_messages_thread_time_idx ON public.assistant_messages USING btree (thread_id, created_at);
CREATE INDEX assistant_messages_org_time_idx ON public.assistant_messages USING btree (organization_id, created_at DESC);
CREATE POLICY "assistant_messages_select" ON "public"."assistant_messages" AS PERMISSIVE FOR SELECT TO "authenticated" USING ((private.is_org_member(organization_id) AND (EXISTS ( SELECT 1
   FROM assistant_threads thread
  WHERE ((thread.id = assistant_messages.thread_id) AND (thread.organization_id = assistant_messages.organization_id) AND (thread.created_by = ( SELECT auth.uid() AS uid)))))));
CREATE POLICY "monitoria_require_mfa" ON "public"."assistant_messages" AS RESTRICTIVE FOR ALL TO "authenticated" USING (( SELECT current_session_meets_mfa_policy() AS current_session_meets_mfa_policy)) WITH CHECK (( SELECT current_session_meets_mfa_policy() AS current_session_meets_mfa_policy));
ALTER TABLE "public"."assistant_messages" ENABLE ROW LEVEL SECURITY;
CREATE TRIGGER assistant_message_quota_complete_after_insert AFTER INSERT ON assistant_messages FOR EACH ROW EXECUTE FUNCTION private.complete_assistant_message_after_insert();
CREATE TRIGGER assistant_message_quota_release_after_delete AFTER DELETE ON assistant_messages FOR EACH ROW EXECUTE FUNCTION private.release_assistant_message_after_delete();
CREATE TRIGGER assistant_message_quota_reserve_before_insert BEFORE INSERT ON assistant_messages FOR EACH ROW EXECUTE FUNCTION private.reserve_assistant_message_before_insert();
CREATE INDEX assistant_threads_org_time_idx ON public.assistant_threads USING btree (organization_id, last_message_at DESC) WHERE (archived_at IS NULL);
CREATE POLICY "assistant_threads_select" ON "public"."assistant_threads" AS PERMISSIVE FOR SELECT TO "authenticated" USING ((private.is_org_member(organization_id) AND (created_by = ( SELECT auth.uid() AS uid))));
CREATE POLICY "monitoria_require_mfa" ON "public"."assistant_threads" AS RESTRICTIVE FOR ALL TO "authenticated" USING (( SELECT current_session_meets_mfa_policy() AS current_session_meets_mfa_policy)) WITH CHECK (( SELECT current_session_meets_mfa_policy() AS current_session_meets_mfa_policy));
ALTER TABLE "public"."assistant_threads" ENABLE ROW LEVEL SECURITY;
CREATE INDEX assistant_usage_events_response_message_idx ON public.assistant_usage_events USING btree (response_message_id) WHERE (response_message_id IS NOT NULL);
CREATE INDEX assistant_usage_events_purchase_status_idx ON public.assistant_usage_events USING btree (purchase_id, status) WHERE (purchase_id IS NOT NULL);
CREATE INDEX assistant_usage_events_message_idx ON public.assistant_usage_events USING btree (message_id) WHERE (message_id IS NOT NULL);
CREATE INDEX assistant_usage_events_org_time_idx ON public.assistant_usage_events USING btree (organization_id, created_at DESC);
CREATE INDEX assistant_usage_events_allowance_status_idx ON public.assistant_usage_events USING btree (allowance_id, status) WHERE (allowance_id IS NOT NULL);
CREATE INDEX assistant_usage_events_reserved_expiry_idx ON public.assistant_usage_events USING btree (reservation_expires_at) WHERE (status = 'reserved'::text);
CREATE UNIQUE INDEX assistant_usage_events_reserved_thread_unique_idx ON public.assistant_usage_events USING btree (organization_id, thread_id) WHERE ((status = 'reserved'::text) AND (thread_id IS NOT NULL));
CREATE POLICY "assistant_usage_events_select_member" ON "public"."assistant_usage_events" AS PERMISSIVE FOR SELECT TO "authenticated" USING (private.is_org_member(organization_id));
CREATE POLICY "monitoria_require_mfa" ON "public"."assistant_usage_events" AS RESTRICTIVE FOR ALL TO "authenticated" USING (( SELECT current_session_meets_mfa_policy() AS current_session_meets_mfa_policy)) WITH CHECK (( SELECT current_session_meets_mfa_policy() AS current_session_meets_mfa_policy));
ALTER TABLE "public"."assistant_usage_events" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "billing_accounts_select_admin" ON "public"."billing_accounts" AS PERMISSIVE FOR SELECT TO "authenticated" USING (private.has_org_role(organization_id, ARRAY['owner'::organization_role, 'admin'::organization_role]));
CREATE POLICY "monitoria_require_mfa" ON "public"."billing_accounts" AS RESTRICTIVE FOR ALL TO "authenticated" USING (( SELECT current_session_meets_mfa_policy() AS current_session_meets_mfa_policy)) WITH CHECK (( SELECT current_session_meets_mfa_policy() AS current_session_meets_mfa_policy));
ALTER TABLE "public"."billing_accounts" ENABLE ROW LEVEL SECURITY;
CREATE TRIGGER trg_billing_accounts_updated_at BEFORE UPDATE ON billing_accounts FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE INDEX billing_invoice_items_camera_idx ON public.billing_invoice_items USING btree (camera_id, created_at DESC);
CREATE INDEX billing_invoice_items_invoice_idx ON public.billing_invoice_items USING btree (invoice_id, billing_position);
CREATE POLICY "billing_invoice_items_select_admin" ON "public"."billing_invoice_items" AS PERMISSIVE FOR SELECT TO "authenticated" USING (private.has_org_role(organization_id, ARRAY['owner'::organization_role, 'admin'::organization_role]));
CREATE POLICY "monitoria_require_mfa" ON "public"."billing_invoice_items" AS RESTRICTIVE FOR ALL TO "authenticated" USING (( SELECT current_session_meets_mfa_policy() AS current_session_meets_mfa_policy)) WITH CHECK (( SELECT current_session_meets_mfa_policy() AS current_session_meets_mfa_policy));
ALTER TABLE "public"."billing_invoice_items" ENABLE ROW LEVEL SECURITY;
CREATE INDEX billing_invoices_org_time_idx ON public.billing_invoices USING btree (organization_id, created_at DESC);
CREATE INDEX billing_invoices_open_idx ON public.billing_invoices USING btree (status, due_at) WHERE (status = ANY (ARRAY['open'::billing_invoice_status, 'pending_payment'::billing_invoice_status]));
CREATE POLICY "billing_invoices_select_admin" ON "public"."billing_invoices" AS PERMISSIVE FOR SELECT TO "authenticated" USING (private.has_org_role(organization_id, ARRAY['owner'::organization_role, 'admin'::organization_role]));
CREATE POLICY "monitoria_require_mfa" ON "public"."billing_invoices" AS RESTRICTIVE FOR ALL TO "authenticated" USING (( SELECT current_session_meets_mfa_policy() AS current_session_meets_mfa_policy)) WITH CHECK (( SELECT current_session_meets_mfa_policy() AS current_session_meets_mfa_policy));
ALTER TABLE "public"."billing_invoices" ENABLE ROW LEVEL SECURITY;
CREATE TRIGGER trg_billing_invoices_updated_at BEFORE UPDATE ON billing_invoices FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE INDEX billing_pix_org_created_idx ON public.billing_pix_payments USING btree (organization_id, created_at DESC);
CREATE INDEX billing_pix_pending_idx ON public.billing_pix_payments USING btree (status, expires_at) WHERE (status = 'pending'::billing_pix_status);
CREATE UNIQUE INDEX billing_pix_one_pending_per_invoice_idx ON public.billing_pix_payments USING btree (invoice_id) WHERE (status = 'pending'::billing_pix_status);
CREATE POLICY "billing_pix_payments_select_admin" ON "public"."billing_pix_payments" AS PERMISSIVE FOR SELECT TO "authenticated" USING (private.has_org_role(organization_id, ARRAY['owner'::organization_role, 'admin'::organization_role]));
CREATE POLICY "monitoria_require_mfa" ON "public"."billing_pix_payments" AS RESTRICTIVE FOR ALL TO "authenticated" USING (( SELECT current_session_meets_mfa_policy() AS current_session_meets_mfa_policy)) WITH CHECK (( SELECT current_session_meets_mfa_policy() AS current_session_meets_mfa_policy));
ALTER TABLE "public"."billing_pix_payments" ENABLE ROW LEVEL SECURITY;
CREATE TRIGGER trg_billing_pix_payments_updated_at BEFORE UPDATE ON billing_pix_payments FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE POLICY "camera_plan_catalog_read" ON "public"."camera_plan_catalog" AS PERMISSIVE FOR SELECT TO "anon","authenticated" USING (is_active);
ALTER TABLE "public"."camera_plan_catalog" ENABLE ROW LEVEL SECURITY;
CREATE TRIGGER trg_camera_plan_catalog_updated_at BEFORE UPDATE ON camera_plan_catalog FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE UNIQUE INDEX camera_plan_price_one_current_idx ON public.camera_plan_price_versions USING btree (plan_code) WHERE (valid_to IS NULL);
CREATE INDEX camera_plan_price_history_idx ON public.camera_plan_price_versions USING btree (plan_code, valid_from DESC);
CREATE POLICY "camera_plan_prices_read" ON "public"."camera_plan_price_versions" AS PERMISSIVE FOR SELECT TO "anon","authenticated" USING (((valid_from <= now()) AND ((valid_to IS NULL) OR (valid_to > now()))));
ALTER TABLE "public"."camera_plan_price_versions" ENABLE ROW LEVEL SECURITY;
CREATE INDEX camera_subscriptions_org_status_idx ON public.camera_subscriptions USING btree (organization_id, status, current_period_end);
CREATE POLICY "camera_subscriptions_select_member" ON "public"."camera_subscriptions" AS PERMISSIVE FOR SELECT TO "authenticated" USING (private.is_org_member(organization_id));
CREATE POLICY "monitoria_require_mfa" ON "public"."camera_subscriptions" AS RESTRICTIVE FOR ALL TO "authenticated" USING (( SELECT current_session_meets_mfa_policy() AS current_session_meets_mfa_policy)) WITH CHECK (( SELECT current_session_meets_mfa_policy() AS current_session_meets_mfa_policy));
ALTER TABLE "public"."camera_subscriptions" ENABLE ROW LEVEL SECURITY;
CREATE TRIGGER trg_camera_subscriptions_enable_enforcement AFTER INSERT OR UPDATE OF status ON camera_subscriptions FOR EACH ROW EXECUTE FUNCTION private.enable_monitoria_commercial_enforcement();
CREATE TRIGGER trg_camera_subscriptions_updated_at BEFORE UPDATE ON camera_subscriptions FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE INDEX cameras_org_site_idx ON public.cameras USING btree (organization_id, site_id);
CREATE UNIQUE INDEX cameras_one_operational_access_per_site_uidx ON public.cameras USING btree (site_id) WHERE operational_access_enabled;
CREATE INDEX cameras_status_idx ON public.cameras USING btree (status, last_seen_at);
CREATE POLICY "cameras_delete_admin" ON "public"."cameras" AS PERMISSIVE FOR DELETE TO "authenticated" USING (private.has_org_role(organization_id, ARRAY['owner'::organization_role, 'admin'::organization_role]));
CREATE POLICY "cameras_insert_admin" ON "public"."cameras" AS PERMISSIVE FOR INSERT TO "authenticated" WITH CHECK (private.has_org_role(organization_id, ARRAY['owner'::organization_role, 'admin'::organization_role]));
CREATE POLICY "cameras_mcp_select_granted" ON "public"."cameras" AS PERMISSIVE FOR SELECT TO "monitoria_mcp_readonly" USING (private.mcp_org_granted(organization_id));
CREATE POLICY "cameras_select_member" ON "public"."cameras" AS PERMISSIVE FOR SELECT TO "authenticated" USING ((organization_id = ANY (( SELECT private.assistant_accessible_orgs_v3() AS assistant_accessible_orgs_v3)::uuid[])));
CREATE POLICY "cameras_update_admin" ON "public"."cameras" AS PERMISSIVE FOR UPDATE TO "authenticated" USING (private.has_org_role(organization_id, ARRAY['owner'::organization_role, 'admin'::organization_role])) WITH CHECK (private.has_org_role(organization_id, ARRAY['owner'::organization_role, 'admin'::organization_role]));
CREATE POLICY "monitoria_require_mfa" ON "public"."cameras" AS RESTRICTIVE FOR ALL TO "authenticated" USING (( SELECT current_session_meets_mfa_policy() AS current_session_meets_mfa_policy)) WITH CHECK (( SELECT current_session_meets_mfa_policy() AS current_session_meets_mfa_policy));
ALTER TABLE "public"."cameras" ENABLE ROW LEVEL SECURITY;
CREATE TRIGGER cameras_apply_included_intelligence BEFORE INSERT OR UPDATE OF analysis_plan_code ON cameras FOR EACH ROW EXECUTE FUNCTION private.apply_monitoria_included_intelligence_v1();
CREATE TRIGGER cameras_set_updated_at BEFORE UPDATE ON cameras FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER cameras_source_kind_immutable BEFORE UPDATE OF source_kind ON cameras FOR EACH ROW EXECUTE FUNCTION private.monitoria_source_kind_immutable_v1();
CREATE TRIGGER cameras_sync_operational_access_opt_in_v1 AFTER UPDATE OF operational_access_enabled ON cameras FOR EACH ROW EXECUTE FUNCTION private.monitoria_operational_access_camera_trigger_v1();
CREATE TRIGGER trg_cameras_recording_environment_limit BEFORE INSERT OR UPDATE OF organization_id, source_kind ON cameras FOR EACH ROW EXECUTE FUNCTION private.enforce_recording_environment_limit();
CREATE TRIGGER trg_cameras_recording_plan_defaults BEFORE INSERT OR UPDATE OF analysis_plan_code, source_kind ON cameras FOR EACH ROW EXECUTE FUNCTION private.apply_recording_source_plan_defaults();
CREATE TRIGGER trg_cameras_sync_plan_operational_defaults BEFORE UPDATE OF analysis_plan_code ON cameras FOR EACH ROW EXECUTE FUNCTION private.sync_camera_plan_operational_defaults();
CREATE INDEX intelligent_alerts_source_idx ON public.intelligent_alerts USING btree (source_entity_type, source_entity_id);
CREATE INDEX intelligent_alerts_org_status_time_idx ON public.intelligent_alerts USING btree (organization_id, status, last_observed_at DESC);
CREATE UNIQUE INDEX intelligent_alerts_active_dedupe_idx ON public.intelligent_alerts USING btree (organization_id, dedupe_key) WHERE (status = ANY (ARRAY['open'::text, 'acknowledged'::text]));
CREATE POLICY "intelligent_alerts_member_select" ON "public"."intelligent_alerts" AS PERMISSIVE FOR SELECT TO "authenticated" USING (private.is_org_member(organization_id));
ALTER TABLE "public"."intelligent_alerts" ENABLE ROW LEVEL SECURITY;
CREATE TRIGGER intelligent_alerts_set_updated_at BEFORE UPDATE ON intelligent_alerts FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE UNIQUE INDEX mcp_oauth_grants_identity_uidx ON public.mcp_oauth_grants USING btree (user_id, client_id, organization_id);
CREATE INDEX mcp_oauth_grants_active_idx ON public.mcp_oauth_grants USING btree (user_id, client_id, organization_id) WHERE (revoked_at IS NULL);
CREATE INDEX idx_mcp_oauth_grants_fk_0695b0a0 ON public.mcp_oauth_grants USING btree (organization_id);
CREATE POLICY "mcp_oauth_grants_delete_own" ON "public"."mcp_oauth_grants" AS PERMISSIVE FOR DELETE TO "authenticated" USING (((user_id = ( SELECT auth.uid() AS uid)) AND (NULLIF((( SELECT auth.jwt() AS jwt) ->> 'client_id'::text), ''::text) IS NULL)));
CREATE POLICY "mcp_oauth_grants_insert_own" ON "public"."mcp_oauth_grants" AS PERMISSIVE FOR INSERT TO "authenticated" WITH CHECK (((user_id = ( SELECT auth.uid() AS uid)) AND (NULLIF((( SELECT auth.jwt() AS jwt) ->> 'client_id'::text), ''::text) IS NULL) AND (EXISTS ( SELECT 1
   FROM organization_members membership
  WHERE ((membership.organization_id = mcp_oauth_grants.organization_id) AND (membership.user_id = ( SELECT auth.uid() AS uid)))))));
CREATE POLICY "mcp_oauth_grants_select_own" ON "public"."mcp_oauth_grants" AS PERMISSIVE FOR SELECT TO "authenticated" USING (((user_id = ( SELECT auth.uid() AS uid)) AND ((NULLIF((( SELECT auth.jwt() AS jwt) ->> 'client_id'::text), ''::text) IS NULL) OR (client_id = NULLIF((( SELECT auth.jwt() AS jwt) ->> 'client_id'::text), ''::text)))));
CREATE POLICY "mcp_oauth_grants_select_token_client" ON "public"."mcp_oauth_grants" AS PERMISSIVE FOR SELECT TO "monitoria_mcp_readonly" USING (((user_id = ( SELECT auth.uid() AS uid)) AND (client_id = ( SELECT private.mcp_client_id() AS mcp_client_id)) AND (revoked_at IS NULL)));
CREATE POLICY "mcp_oauth_grants_update_own" ON "public"."mcp_oauth_grants" AS PERMISSIVE FOR UPDATE TO "authenticated" USING (((user_id = ( SELECT auth.uid() AS uid)) AND (NULLIF((( SELECT auth.jwt() AS jwt) ->> 'client_id'::text), ''::text) IS NULL))) WITH CHECK (((user_id = ( SELECT auth.uid() AS uid)) AND (NULLIF((( SELECT auth.jwt() AS jwt) ->> 'client_id'::text), ''::text) IS NULL) AND (EXISTS ( SELECT 1
   FROM organization_members membership
  WHERE ((membership.organization_id = mcp_oauth_grants.organization_id) AND (membership.user_id = ( SELECT auth.uid() AS uid)))))));
CREATE POLICY "monitoria_require_mfa" ON "public"."mcp_oauth_grants" AS RESTRICTIVE FOR ALL TO "authenticated" USING (( SELECT current_session_meets_mfa_policy() AS current_session_meets_mfa_policy)) WITH CHECK (( SELECT current_session_meets_mfa_policy() AS current_session_meets_mfa_policy));
ALTER TABLE "public"."mcp_oauth_grants" ENABLE ROW LEVEL SECURITY;
CREATE UNIQUE INDEX operational_alerts_active_dedupe_idx ON public.operational_alerts USING btree (organization_id, dedupe_key) WHERE (status = ANY (ARRAY['open'::text, 'acknowledged'::text]));
CREATE INDEX operational_alerts_camera_idx ON public.operational_alerts USING btree (camera_id, last_observed_at DESC) WHERE (camera_id IS NOT NULL);
CREATE INDEX operational_alerts_org_status_severity_idx ON public.operational_alerts USING btree (organization_id, status, severity, last_observed_at DESC);
CREATE POLICY "operational_alerts_member_select" ON "public"."operational_alerts" AS PERMISSIVE FOR SELECT TO "authenticated" USING (private.is_org_member(organization_id));
ALTER TABLE "public"."operational_alerts" ENABLE ROW LEVEL SECURITY;
CREATE TRIGGER operational_alerts_set_updated_at BEFORE UPDATE ON operational_alerts FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE INDEX idx_operational_insights_fk_02c8f458 ON public.operational_insights USING btree (camera_id);
CREATE INDEX operational_insights_camera_time_idx ON public.operational_insights USING btree (camera_id, observed_at DESC) WHERE (camera_id IS NOT NULL);
CREATE INDEX idx_operational_insights_fk_69fda48f ON public.operational_insights USING btree (site_id);
CREATE INDEX operational_insights_org_time_idx ON public.operational_insights USING btree (organization_id, observed_at DESC);
CREATE INDEX operational_insights_evidence_gin ON public.operational_insights USING gin (evidence_event_ids);
CREATE UNIQUE INDEX operational_insights_camera_health_source_unique_idx ON public.operational_insights USING btree (source_entity_type, source_entity_id) WHERE ((insight_type = 'camera_health'::text) AND (source_entity_id IS NOT NULL));
CREATE INDEX operational_insights_type_status_idx ON public.operational_insights USING btree (organization_id, insight_type, status, observed_at DESC);
CREATE POLICY "monitoria_require_mfa" ON "public"."operational_insights" AS RESTRICTIVE FOR ALL TO "authenticated" USING (( SELECT current_session_meets_mfa_policy() AS current_session_meets_mfa_policy)) WITH CHECK (( SELECT current_session_meets_mfa_policy() AS current_session_meets_mfa_policy));
CREATE POLICY "operational_insights_mcp_select" ON "public"."operational_insights" AS PERMISSIVE FOR SELECT TO "monitoria_mcp_readonly" USING (private.mcp_org_granted(organization_id));
CREATE POLICY "operational_insights_select" ON "public"."operational_insights" AS PERMISSIVE FOR SELECT TO "authenticated" USING (private.is_org_member(organization_id));
ALTER TABLE "public"."operational_insights" ENABLE ROW LEVEL SECURITY;
CREATE INDEX organization_members_user_idx ON public.organization_members USING btree (user_id);
CREATE POLICY "monitoria_require_mfa" ON "public"."organization_members" AS RESTRICTIVE FOR ALL TO "authenticated" USING (( SELECT current_session_meets_mfa_policy() AS current_session_meets_mfa_policy)) WITH CHECK (( SELECT current_session_meets_mfa_policy() AS current_session_meets_mfa_policy));
CREATE POLICY "organization_members_delete_admin" ON "public"."organization_members" AS PERMISSIVE FOR DELETE TO "authenticated" USING (private.has_org_role(organization_id, ARRAY['owner'::organization_role, 'admin'::organization_role]));
CREATE POLICY "organization_members_insert_admin" ON "public"."organization_members" AS PERMISSIVE FOR INSERT TO "authenticated" WITH CHECK (private.has_org_role(organization_id, ARRAY['owner'::organization_role, 'admin'::organization_role]));
CREATE POLICY "organization_members_mcp_select_own" ON "public"."organization_members" AS PERMISSIVE FOR SELECT TO "monitoria_mcp_readonly" USING (((user_id = ( SELECT auth.uid() AS uid)) AND private.mcp_org_granted(organization_id)));
CREATE POLICY "organization_members_select_member" ON "public"."organization_members" AS PERMISSIVE FOR SELECT TO "authenticated" USING (private.is_org_member(organization_id));
CREATE POLICY "organization_members_update_admin" ON "public"."organization_members" AS PERMISSIVE FOR UPDATE TO "authenticated" USING (private.has_org_role(organization_id, ARRAY['owner'::organization_role, 'admin'::organization_role])) WITH CHECK (private.has_org_role(organization_id, ARRAY['owner'::organization_role, 'admin'::organization_role]));
ALTER TABLE "public"."organization_members" ENABLE ROW LEVEL SECURITY;
CREATE INDEX organizations_created_by_idx ON public.organizations USING btree (created_by);
CREATE POLICY "organizations_insert_self" ON "public"."organizations" AS PERMISSIVE FOR INSERT TO "authenticated" WITH CHECK ((created_by = ( SELECT auth.uid() AS uid)));
CREATE POLICY "organizations_mcp_select_granted" ON "public"."organizations" AS PERMISSIVE FOR SELECT TO "monitoria_mcp_readonly" USING (private.mcp_org_granted(id));
CREATE POLICY "organizations_select_member" ON "public"."organizations" AS PERMISSIVE FOR SELECT TO "authenticated" USING (((created_by = ( SELECT auth.uid() AS uid)) OR private.is_org_member(id)));
CREATE POLICY "organizations_update_admin" ON "public"."organizations" AS PERMISSIVE FOR UPDATE TO "authenticated" USING (private.has_org_role(id, ARRAY['owner'::organization_role, 'admin'::organization_role])) WITH CHECK (private.has_org_role(id, ARRAY['owner'::organization_role, 'admin'::organization_role]));
ALTER TABLE "public"."organizations" ENABLE ROW LEVEL SECURITY;
CREATE TRIGGER organizations_bootstrap_defaults AFTER INSERT ON organizations FOR EACH ROW EXECUTE FUNCTION private.bootstrap_organization_defaults();
CREATE TRIGGER organizations_set_updated_at BEFORE UPDATE ON organizations FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_organizations_ensure_billing_account AFTER INSERT ON organizations FOR EACH ROW EXECUTE FUNCTION private.ensure_monitoria_billing_account();
CREATE INDEX sales_operators_user_id_idx ON public.sales_operators USING btree (user_id) WHERE (user_id IS NOT NULL);
CREATE INDEX sales_operators_active_idx ON public.sales_operators USING btree (active, created_at DESC);
ALTER TABLE "public"."sales_operators" ENABLE ROW LEVEL SECURITY;
CREATE UNIQUE INDEX sales_trial_invites_trial_once_idx ON public.sales_trial_invites USING btree (trial_run_id) WHERE (trial_run_id IS NOT NULL);
CREATE INDEX sales_trial_invites_sales_operator_idx ON public.sales_trial_invites USING btree (sales_operator_id, created_at DESC);
CREATE INDEX sales_trial_invites_active_idx ON public.sales_trial_invites USING btree (expires_at) WHERE ((redeemed_at IS NULL) AND (revoked_at IS NULL));
CREATE INDEX sales_trial_invites_lead_email_idx ON public.sales_trial_invites USING btree (lower(lead_email)) WHERE (lead_email IS NOT NULL);
CREATE INDEX sales_trial_invites_vip_project_idx ON public.sales_trial_invites USING btree (vip_project_id, created_at DESC) WHERE (vip_project_id IS NOT NULL);
ALTER TABLE "public"."sales_trial_invites" ENABLE ROW LEVEL SECURITY;
CREATE TRIGGER sales_trial_invites_vip_contract_guard BEFORE INSERT OR UPDATE OF vip_project_id, sales_operator_id, selected_plan_code, duration_minutes, max_cameras, redeemed_at ON sales_trial_invites FOR EACH ROW EXECUTE FUNCTION private.validate_vip_sales_invite();
CREATE TRIGGER sales_trial_invites_vip_redeemed_sync AFTER UPDATE OF redeemed_at, redeemed_organization_id, trial_run_id ON sales_trial_invites FOR EACH ROW WHEN (new.vip_project_id IS NOT NULL) EXECUTE FUNCTION private.sync_vip_project_from_sales_invite();
CREATE INDEX sites_org_idx ON public.sites USING btree (organization_id);
CREATE POLICY "monitoria_require_mfa" ON "public"."sites" AS RESTRICTIVE FOR ALL TO "authenticated" USING (( SELECT current_session_meets_mfa_policy() AS current_session_meets_mfa_policy)) WITH CHECK (( SELECT current_session_meets_mfa_policy() AS current_session_meets_mfa_policy));
CREATE POLICY "sites_delete_admin" ON "public"."sites" AS PERMISSIVE FOR DELETE TO "authenticated" USING (private.has_org_role(organization_id, ARRAY['owner'::organization_role, 'admin'::organization_role]));
CREATE POLICY "sites_insert_admin" ON "public"."sites" AS PERMISSIVE FOR INSERT TO "authenticated" WITH CHECK (private.has_org_role(organization_id, ARRAY['owner'::organization_role, 'admin'::organization_role]));
CREATE POLICY "sites_mcp_select_granted" ON "public"."sites" AS PERMISSIVE FOR SELECT TO "monitoria_mcp_readonly" USING (private.mcp_org_granted(organization_id));
CREATE POLICY "sites_select_member" ON "public"."sites" AS PERMISSIVE FOR SELECT TO "authenticated" USING ((organization_id = ANY (( SELECT private.assistant_accessible_orgs_v3() AS assistant_accessible_orgs_v3)::uuid[])));
CREATE POLICY "sites_update_admin" ON "public"."sites" AS PERMISSIVE FOR UPDATE TO "authenticated" USING (private.has_org_role(organization_id, ARRAY['owner'::organization_role, 'admin'::organization_role])) WITH CHECK (private.has_org_role(organization_id, ARRAY['owner'::organization_role, 'admin'::organization_role]));
ALTER TABLE "public"."sites" ENABLE ROW LEVEL SECURITY;
CREATE TRIGGER sites_set_updated_at BEFORE UPDATE ON sites FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE UNIQUE INDEX trial_runs_camera_once_idx ON public.trial_runs USING btree (camera_id) WHERE (camera_id IS NOT NULL);
CREATE UNIQUE INDEX trial_runs_agent_once_idx ON public.trial_runs USING btree (agent_id) WHERE (agent_id IS NOT NULL);
CREATE UNIQUE INDEX trial_runs_vip_project_once_idx ON public.trial_runs USING btree (vip_project_id) WHERE (vip_project_id IS NOT NULL);
CREATE INDEX trial_runs_status_idx ON public.trial_runs USING btree (status, capture_ends_at, exploration_ends_at);
CREATE INDEX trial_runs_purge_due_idx ON public.trial_runs USING btree (status, purge_after) WHERE (status = 'expired'::trial_run_status);
CREATE UNIQUE INDEX trial_runs_sales_invite_once_idx ON public.trial_runs USING btree (sales_invite_id) WHERE (sales_invite_id IS NOT NULL);
CREATE UNIQUE INDEX trial_runs_user_once_idx ON public.trial_runs USING btree (started_by) WHERE (started_by IS NOT NULL);
CREATE INDEX trial_runs_plan_code_idx ON public.trial_runs USING btree (selected_plan_code);
CREATE POLICY "monitoria_require_mfa" ON "public"."trial_runs" AS RESTRICTIVE FOR ALL TO "authenticated" USING (( SELECT current_session_meets_mfa_policy() AS current_session_meets_mfa_policy)) WITH CHECK (( SELECT current_session_meets_mfa_policy() AS current_session_meets_mfa_policy));
CREATE POLICY "trial_runs_select_member" ON "public"."trial_runs" AS PERMISSIVE FOR SELECT TO "authenticated" USING (private.is_org_member(organization_id));
ALTER TABLE "public"."trial_runs" ENABLE ROW LEVEL SECURITY;
CREATE TRIGGER trg_trial_runs_promote_converted AFTER UPDATE OF status ON trial_runs FOR EACH ROW EXECUTE FUNCTION private.promote_converted_monitoria_trial();
CREATE TRIGGER trg_trial_runs_register_fingerprint AFTER UPDATE OF status ON trial_runs FOR EACH ROW EXECUTE FUNCTION private.register_monitoria_trial_fingerprint();
CREATE TRIGGER trg_trial_runs_updated_at BEFORE UPDATE ON trial_runs FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trial_runs_sync_vip_project_state_v1 AFTER UPDATE OF status, capture_started_at, capture_ends_at, capture_completed_at ON trial_runs FOR EACH ROW WHEN (new.vip_project_id IS NOT NULL) EXECUTE FUNCTION private.sync_vip_project_from_trial_state_v1();
CREATE INDEX vip_contracts_plan_code_idx ON public.vip_contracts USING btree (plan_code);
CREATE INDEX vip_contracts_org_status_idx ON public.vip_contracts USING btree (organization_id, status, created_at DESC);
CREATE INDEX vip_contracts_project_all_idx ON public.vip_contracts USING btree (project_id);
CREATE UNIQUE INDEX vip_contracts_one_open_proposal_idx ON public.vip_contracts USING btree (proposal_id) WHERE (status = ANY (ARRAY['awaiting_payment'::text, 'paid_pending_activation'::text, 'active'::text, 'grace_period'::text, 'suspended'::text]));
CREATE INDEX vip_contracts_proposal_all_idx ON public.vip_contracts USING btree (proposal_id);
CREATE INDEX vip_contracts_invoice_idx ON public.vip_contracts USING btree (invoice_id) WHERE (invoice_id IS NOT NULL);
CREATE UNIQUE INDEX vip_contracts_one_open_project_idx ON public.vip_contracts USING btree (project_id) WHERE (status = ANY (ARRAY['awaiting_payment'::text, 'paid_pending_activation'::text, 'active'::text, 'grace_period'::text, 'suspended'::text]));
ALTER TABLE "public"."vip_contracts" ENABLE ROW LEVEL SECURITY;
CREATE INDEX vip_plan_catalog_technical_plan_idx ON public.vip_plan_catalog USING btree (technical_plan_code);
CREATE POLICY "vip_plan_catalog_public_read" ON "public"."vip_plan_catalog" AS PERMISSIVE FOR SELECT TO "anon","authenticated" USING (is_active);
ALTER TABLE "public"."vip_plan_catalog" ENABLE ROW LEVEL SECURITY;
CREATE INDEX vip_projects_organization_idx ON public.vip_projects USING btree (organization_id, created_at DESC) WHERE (organization_id IS NOT NULL);
CREATE INDEX vip_projects_created_by_idx ON public.vip_projects USING btree (created_by) WHERE (created_by IS NOT NULL);
CREATE INDEX vip_projects_lead_email_idx ON public.vip_projects USING btree (lead_email, created_at DESC);
CREATE INDEX vip_projects_selected_plan_idx ON public.vip_projects USING btree (selected_plan_code);
CREATE INDEX vip_projects_status_idx ON public.vip_projects USING btree (status, updated_at DESC);
CREATE INDEX vip_projects_technical_plan_idx ON public.vip_projects USING btree (technical_plan_code);
CREATE INDEX vip_projects_operator_status_idx ON public.vip_projects USING btree (sales_operator_id, status, created_at DESC);
ALTER TABLE "public"."vip_projects" ENABLE ROW LEVEL SECURITY;
CREATE TRIGGER vip_projects_insert_history AFTER INSERT ON vip_projects FOR EACH ROW EXECUTE FUNCTION private.vip_project_insert_history();
CREATE TRIGGER vip_projects_status_transition_guard BEFORE UPDATE OF status ON vip_projects FOR EACH ROW EXECUTE FUNCTION private.guard_vip_project_status_transition();
CREATE INDEX vip_proposals_sales_operator_idx ON public.vip_proposals USING btree (created_by_sales_operator_id, created_at DESC) WHERE (created_by_sales_operator_id IS NOT NULL);
CREATE UNIQUE INDEX vip_proposals_one_open_idx ON public.vip_proposals USING btree (project_id) WHERE (status = ANY (ARRAY['presented'::text, 'accepted'::text]));
CREATE INDEX vip_proposals_created_by_user_idx ON public.vip_proposals USING btree (created_by_user_id) WHERE (created_by_user_id IS NOT NULL);
CREATE INDEX vip_proposals_recommended_monthly_plan_idx ON public.vip_proposals USING btree (recommended_monthly_plan_code);
CREATE INDEX vip_proposals_accepted_by_idx ON public.vip_proposals USING btree (accepted_by) WHERE (accepted_by IS NOT NULL);
CREATE INDEX vip_proposals_plan_code_idx ON public.vip_proposals USING btree (plan_code);
CREATE INDEX vip_proposals_recommended_annual_plan_idx ON public.vip_proposals USING btree (recommended_annual_plan_code);
CREATE INDEX vip_proposals_project_created_idx ON public.vip_proposals USING btree (project_id, created_at DESC);
ALTER TABLE "public"."vip_proposals" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "private"."user_security_profiles" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "monitoria_require_mfa" ON "public"."retention_policies" AS RESTRICTIVE FOR ALL TO "authenticated" USING (( SELECT current_session_meets_mfa_policy() AS current_session_meets_mfa_policy)) WITH CHECK (( SELECT current_session_meets_mfa_policy() AS current_session_meets_mfa_policy));
CREATE POLICY "retention_delete_admin" ON "public"."retention_policies" AS PERMISSIVE FOR DELETE TO "authenticated" USING (private.has_org_role(organization_id, ARRAY['owner'::organization_role, 'admin'::organization_role]));
CREATE POLICY "retention_insert_admin" ON "public"."retention_policies" AS PERMISSIVE FOR INSERT TO "authenticated" WITH CHECK (private.has_org_role(organization_id, ARRAY['owner'::organization_role, 'admin'::organization_role]));
CREATE POLICY "retention_select_member" ON "public"."retention_policies" AS PERMISSIVE FOR SELECT TO "authenticated" USING (private.is_org_member(organization_id));
CREATE POLICY "retention_update_admin" ON "public"."retention_policies" AS PERMISSIVE FOR UPDATE TO "authenticated" USING (private.has_org_role(organization_id, ARRAY['owner'::organization_role, 'admin'::organization_role])) WITH CHECK (private.has_org_role(organization_id, ARRAY['owner'::organization_role, 'admin'::organization_role]));
ALTER TABLE "public"."retention_policies" ENABLE ROW LEVEL SECURITY;
CREATE TRIGGER retention_policies_set_updated_at BEFORE UPDATE ON retention_policies FOR EACH ROW EXECUTE FUNCTION set_updated_at();
REVOKE ALL ON TABLE "auth"."users" FROM PUBLIC;
GRANT INSERT ON TABLE "auth"."users" TO "supabase_auth_admin";
GRANT SELECT ON TABLE "auth"."users" TO "supabase_auth_admin";
GRANT UPDATE ON TABLE "auth"."users" TO "supabase_auth_admin";
GRANT DELETE ON TABLE "auth"."users" TO "supabase_auth_admin";
GRANT TRUNCATE ON TABLE "auth"."users" TO "supabase_auth_admin";
GRANT REFERENCES ON TABLE "auth"."users" TO "supabase_auth_admin";
GRANT TRIGGER ON TABLE "auth"."users" TO "supabase_auth_admin";
GRANT MAINTAIN ON TABLE "auth"."users" TO "supabase_auth_admin";
GRANT INSERT ON TABLE "auth"."users" TO "dashboard_user";
GRANT SELECT ON TABLE "auth"."users" TO "dashboard_user";
GRANT UPDATE ON TABLE "auth"."users" TO "dashboard_user";
GRANT DELETE ON TABLE "auth"."users" TO "dashboard_user";
GRANT TRUNCATE ON TABLE "auth"."users" TO "dashboard_user";
GRANT REFERENCES ON TABLE "auth"."users" TO "dashboard_user";
GRANT TRIGGER ON TABLE "auth"."users" TO "dashboard_user";
GRANT MAINTAIN ON TABLE "auth"."users" TO "dashboard_user";
GRANT INSERT ON TABLE "auth"."users" TO "postgres";
GRANT SELECT ON TABLE "auth"."users" TO "postgres" WITH GRANT OPTION;
GRANT UPDATE ON TABLE "auth"."users" TO "postgres";
GRANT DELETE ON TABLE "auth"."users" TO "postgres";
GRANT TRUNCATE ON TABLE "auth"."users" TO "postgres";
GRANT REFERENCES ON TABLE "auth"."users" TO "postgres";
GRANT TRIGGER ON TABLE "auth"."users" TO "postgres";
GRANT MAINTAIN ON TABLE "auth"."users" TO "postgres";
REVOKE ALL ON TABLE "private"."organization_auth_policies" FROM PUBLIC;
GRANT INSERT ON TABLE "private"."organization_auth_policies" TO "postgres";
GRANT SELECT ON TABLE "private"."organization_auth_policies" TO "postgres";
GRANT UPDATE ON TABLE "private"."organization_auth_policies" TO "postgres";
GRANT DELETE ON TABLE "private"."organization_auth_policies" TO "postgres";
GRANT TRUNCATE ON TABLE "private"."organization_auth_policies" TO "postgres";
GRANT REFERENCES ON TABLE "private"."organization_auth_policies" TO "postgres";
GRANT TRIGGER ON TABLE "private"."organization_auth_policies" TO "postgres";
GRANT MAINTAIN ON TABLE "private"."organization_auth_policies" TO "postgres";
REVOKE ALL ON TABLE "private"."user_auth_preferences" FROM PUBLIC;
GRANT INSERT ON TABLE "private"."user_auth_preferences" TO "postgres";
GRANT SELECT ON TABLE "private"."user_auth_preferences" TO "postgres";
GRANT UPDATE ON TABLE "private"."user_auth_preferences" TO "postgres";
GRANT DELETE ON TABLE "private"."user_auth_preferences" TO "postgres";
GRANT TRUNCATE ON TABLE "private"."user_auth_preferences" TO "postgres";
GRANT REFERENCES ON TABLE "private"."user_auth_preferences" TO "postgres";
GRANT TRIGGER ON TABLE "private"."user_auth_preferences" TO "postgres";
GRANT MAINTAIN ON TABLE "private"."user_auth_preferences" TO "postgres";
REVOKE ALL ON TABLE "public"."addon_catalog" FROM PUBLIC;
GRANT INSERT ON TABLE "public"."addon_catalog" TO "postgres";
GRANT SELECT ON TABLE "public"."addon_catalog" TO "postgres";
GRANT UPDATE ON TABLE "public"."addon_catalog" TO "postgres";
GRANT DELETE ON TABLE "public"."addon_catalog" TO "postgres";
GRANT TRUNCATE ON TABLE "public"."addon_catalog" TO "postgres";
GRANT REFERENCES ON TABLE "public"."addon_catalog" TO "postgres";
GRANT TRIGGER ON TABLE "public"."addon_catalog" TO "postgres";
GRANT MAINTAIN ON TABLE "public"."addon_catalog" TO "postgres";
GRANT INSERT ON TABLE "public"."addon_catalog" TO "service_role";
GRANT SELECT ON TABLE "public"."addon_catalog" TO "service_role";
GRANT UPDATE ON TABLE "public"."addon_catalog" TO "service_role";
GRANT DELETE ON TABLE "public"."addon_catalog" TO "service_role";
GRANT TRUNCATE ON TABLE "public"."addon_catalog" TO "service_role";
GRANT REFERENCES ON TABLE "public"."addon_catalog" TO "service_role";
GRANT TRIGGER ON TABLE "public"."addon_catalog" TO "service_role";
GRANT MAINTAIN ON TABLE "public"."addon_catalog" TO "service_role";
GRANT SELECT ON TABLE "public"."addon_catalog" TO "authenticated";
REVOKE ALL ON TABLE "public"."agents" FROM PUBLIC;
GRANT INSERT ON TABLE "public"."agents" TO "postgres";
GRANT SELECT ON TABLE "public"."agents" TO "postgres";
GRANT UPDATE ON TABLE "public"."agents" TO "postgres";
GRANT DELETE ON TABLE "public"."agents" TO "postgres";
GRANT TRUNCATE ON TABLE "public"."agents" TO "postgres";
GRANT REFERENCES ON TABLE "public"."agents" TO "postgres";
GRANT TRIGGER ON TABLE "public"."agents" TO "postgres";
GRANT MAINTAIN ON TABLE "public"."agents" TO "postgres";
GRANT INSERT ON TABLE "public"."agents" TO "service_role";
GRANT SELECT ON TABLE "public"."agents" TO "service_role";
GRANT UPDATE ON TABLE "public"."agents" TO "service_role";
GRANT DELETE ON TABLE "public"."agents" TO "service_role";
GRANT TRUNCATE ON TABLE "public"."agents" TO "service_role";
GRANT REFERENCES ON TABLE "public"."agents" TO "service_role";
GRANT TRIGGER ON TABLE "public"."agents" TO "service_role";
GRANT MAINTAIN ON TABLE "public"."agents" TO "service_role";
GRANT INSERT ON TABLE "public"."agents" TO "authenticated";
GRANT SELECT ON TABLE "public"."agents" TO "authenticated";
GRANT UPDATE ON TABLE "public"."agents" TO "authenticated";
GRANT DELETE ON TABLE "public"."agents" TO "authenticated";
REVOKE ALL ON TABLE "public"."assistant_allowances" FROM PUBLIC;
GRANT INSERT ON TABLE "public"."assistant_allowances" TO "postgres";
GRANT SELECT ON TABLE "public"."assistant_allowances" TO "postgres";
GRANT UPDATE ON TABLE "public"."assistant_allowances" TO "postgres";
GRANT DELETE ON TABLE "public"."assistant_allowances" TO "postgres";
GRANT TRUNCATE ON TABLE "public"."assistant_allowances" TO "postgres";
GRANT REFERENCES ON TABLE "public"."assistant_allowances" TO "postgres";
GRANT TRIGGER ON TABLE "public"."assistant_allowances" TO "postgres";
GRANT MAINTAIN ON TABLE "public"."assistant_allowances" TO "postgres";
GRANT INSERT ON TABLE "public"."assistant_allowances" TO "service_role";
GRANT SELECT ON TABLE "public"."assistant_allowances" TO "service_role";
GRANT UPDATE ON TABLE "public"."assistant_allowances" TO "service_role";
GRANT DELETE ON TABLE "public"."assistant_allowances" TO "service_role";
GRANT TRUNCATE ON TABLE "public"."assistant_allowances" TO "service_role";
GRANT REFERENCES ON TABLE "public"."assistant_allowances" TO "service_role";
GRANT TRIGGER ON TABLE "public"."assistant_allowances" TO "service_role";
GRANT MAINTAIN ON TABLE "public"."assistant_allowances" TO "service_role";
GRANT SELECT ON TABLE "public"."assistant_allowances" TO "authenticated";
REVOKE ALL ON TABLE "public"."assistant_credit_ledger" FROM PUBLIC;
GRANT INSERT ON TABLE "public"."assistant_credit_ledger" TO "postgres";
GRANT SELECT ON TABLE "public"."assistant_credit_ledger" TO "postgres";
GRANT UPDATE ON TABLE "public"."assistant_credit_ledger" TO "postgres";
GRANT DELETE ON TABLE "public"."assistant_credit_ledger" TO "postgres";
GRANT TRUNCATE ON TABLE "public"."assistant_credit_ledger" TO "postgres";
GRANT REFERENCES ON TABLE "public"."assistant_credit_ledger" TO "postgres";
GRANT TRIGGER ON TABLE "public"."assistant_credit_ledger" TO "postgres";
GRANT MAINTAIN ON TABLE "public"."assistant_credit_ledger" TO "postgres";
GRANT INSERT ON TABLE "public"."assistant_credit_ledger" TO "service_role";
GRANT SELECT ON TABLE "public"."assistant_credit_ledger" TO "service_role";
GRANT UPDATE ON TABLE "public"."assistant_credit_ledger" TO "service_role";
GRANT DELETE ON TABLE "public"."assistant_credit_ledger" TO "service_role";
GRANT TRUNCATE ON TABLE "public"."assistant_credit_ledger" TO "service_role";
GRANT REFERENCES ON TABLE "public"."assistant_credit_ledger" TO "service_role";
GRANT TRIGGER ON TABLE "public"."assistant_credit_ledger" TO "service_role";
GRANT MAINTAIN ON TABLE "public"."assistant_credit_ledger" TO "service_role";
GRANT SELECT ON TABLE "public"."assistant_credit_ledger" TO "authenticated";
REVOKE ALL ON TABLE "public"."assistant_credit_purchases" FROM PUBLIC;
GRANT INSERT ON TABLE "public"."assistant_credit_purchases" TO "postgres";
GRANT SELECT ON TABLE "public"."assistant_credit_purchases" TO "postgres";
GRANT UPDATE ON TABLE "public"."assistant_credit_purchases" TO "postgres";
GRANT DELETE ON TABLE "public"."assistant_credit_purchases" TO "postgres";
GRANT TRUNCATE ON TABLE "public"."assistant_credit_purchases" TO "postgres";
GRANT REFERENCES ON TABLE "public"."assistant_credit_purchases" TO "postgres";
GRANT TRIGGER ON TABLE "public"."assistant_credit_purchases" TO "postgres";
GRANT MAINTAIN ON TABLE "public"."assistant_credit_purchases" TO "postgres";
GRANT INSERT ON TABLE "public"."assistant_credit_purchases" TO "service_role";
GRANT SELECT ON TABLE "public"."assistant_credit_purchases" TO "service_role";
GRANT UPDATE ON TABLE "public"."assistant_credit_purchases" TO "service_role";
GRANT DELETE ON TABLE "public"."assistant_credit_purchases" TO "service_role";
GRANT TRUNCATE ON TABLE "public"."assistant_credit_purchases" TO "service_role";
GRANT REFERENCES ON TABLE "public"."assistant_credit_purchases" TO "service_role";
GRANT TRIGGER ON TABLE "public"."assistant_credit_purchases" TO "service_role";
GRANT MAINTAIN ON TABLE "public"."assistant_credit_purchases" TO "service_role";
GRANT SELECT ON TABLE "public"."assistant_credit_purchases" TO "authenticated";
REVOKE ALL ON TABLE "public"."assistant_messages" FROM PUBLIC;
GRANT INSERT ON TABLE "public"."assistant_messages" TO "postgres";
GRANT SELECT ON TABLE "public"."assistant_messages" TO "postgres";
GRANT UPDATE ON TABLE "public"."assistant_messages" TO "postgres";
GRANT DELETE ON TABLE "public"."assistant_messages" TO "postgres";
GRANT TRUNCATE ON TABLE "public"."assistant_messages" TO "postgres";
GRANT REFERENCES ON TABLE "public"."assistant_messages" TO "postgres";
GRANT TRIGGER ON TABLE "public"."assistant_messages" TO "postgres";
GRANT MAINTAIN ON TABLE "public"."assistant_messages" TO "postgres";
GRANT INSERT ON TABLE "public"."assistant_messages" TO "service_role";
GRANT SELECT ON TABLE "public"."assistant_messages" TO "service_role";
GRANT UPDATE ON TABLE "public"."assistant_messages" TO "service_role";
GRANT DELETE ON TABLE "public"."assistant_messages" TO "service_role";
GRANT TRUNCATE ON TABLE "public"."assistant_messages" TO "service_role";
GRANT REFERENCES ON TABLE "public"."assistant_messages" TO "service_role";
GRANT TRIGGER ON TABLE "public"."assistant_messages" TO "service_role";
GRANT MAINTAIN ON TABLE "public"."assistant_messages" TO "service_role";
GRANT SELECT ON TABLE "public"."assistant_messages" TO "authenticated";
REVOKE ALL ON TABLE "public"."assistant_threads" FROM PUBLIC;
GRANT INSERT ON TABLE "public"."assistant_threads" TO "postgres";
GRANT SELECT ON TABLE "public"."assistant_threads" TO "postgres";
GRANT UPDATE ON TABLE "public"."assistant_threads" TO "postgres";
GRANT DELETE ON TABLE "public"."assistant_threads" TO "postgres";
GRANT TRUNCATE ON TABLE "public"."assistant_threads" TO "postgres";
GRANT REFERENCES ON TABLE "public"."assistant_threads" TO "postgres";
GRANT TRIGGER ON TABLE "public"."assistant_threads" TO "postgres";
GRANT MAINTAIN ON TABLE "public"."assistant_threads" TO "postgres";
GRANT INSERT ON TABLE "public"."assistant_threads" TO "service_role";
GRANT SELECT ON TABLE "public"."assistant_threads" TO "service_role";
GRANT UPDATE ON TABLE "public"."assistant_threads" TO "service_role";
GRANT DELETE ON TABLE "public"."assistant_threads" TO "service_role";
GRANT TRUNCATE ON TABLE "public"."assistant_threads" TO "service_role";
GRANT REFERENCES ON TABLE "public"."assistant_threads" TO "service_role";
GRANT TRIGGER ON TABLE "public"."assistant_threads" TO "service_role";
GRANT MAINTAIN ON TABLE "public"."assistant_threads" TO "service_role";
GRANT SELECT ON TABLE "public"."assistant_threads" TO "authenticated";
REVOKE ALL ON TABLE "public"."assistant_usage_events" FROM PUBLIC;
GRANT INSERT ON TABLE "public"."assistant_usage_events" TO "postgres";
GRANT SELECT ON TABLE "public"."assistant_usage_events" TO "postgres";
GRANT UPDATE ON TABLE "public"."assistant_usage_events" TO "postgres";
GRANT DELETE ON TABLE "public"."assistant_usage_events" TO "postgres";
GRANT TRUNCATE ON TABLE "public"."assistant_usage_events" TO "postgres";
GRANT REFERENCES ON TABLE "public"."assistant_usage_events" TO "postgres";
GRANT TRIGGER ON TABLE "public"."assistant_usage_events" TO "postgres";
GRANT MAINTAIN ON TABLE "public"."assistant_usage_events" TO "postgres";
GRANT INSERT ON TABLE "public"."assistant_usage_events" TO "service_role";
GRANT SELECT ON TABLE "public"."assistant_usage_events" TO "service_role";
GRANT UPDATE ON TABLE "public"."assistant_usage_events" TO "service_role";
GRANT DELETE ON TABLE "public"."assistant_usage_events" TO "service_role";
GRANT TRUNCATE ON TABLE "public"."assistant_usage_events" TO "service_role";
GRANT REFERENCES ON TABLE "public"."assistant_usage_events" TO "service_role";
GRANT TRIGGER ON TABLE "public"."assistant_usage_events" TO "service_role";
GRANT MAINTAIN ON TABLE "public"."assistant_usage_events" TO "service_role";
GRANT SELECT ON TABLE "public"."assistant_usage_events" TO "authenticated";
REVOKE ALL ON TABLE "public"."billing_accounts" FROM PUBLIC;
GRANT INSERT ON TABLE "public"."billing_accounts" TO "postgres";
GRANT SELECT ON TABLE "public"."billing_accounts" TO "postgres";
GRANT UPDATE ON TABLE "public"."billing_accounts" TO "postgres";
GRANT DELETE ON TABLE "public"."billing_accounts" TO "postgres";
GRANT TRUNCATE ON TABLE "public"."billing_accounts" TO "postgres";
GRANT REFERENCES ON TABLE "public"."billing_accounts" TO "postgres";
GRANT TRIGGER ON TABLE "public"."billing_accounts" TO "postgres";
GRANT MAINTAIN ON TABLE "public"."billing_accounts" TO "postgres";
GRANT INSERT ON TABLE "public"."billing_accounts" TO "service_role";
GRANT SELECT ON TABLE "public"."billing_accounts" TO "service_role";
GRANT UPDATE ON TABLE "public"."billing_accounts" TO "service_role";
GRANT DELETE ON TABLE "public"."billing_accounts" TO "service_role";
GRANT TRUNCATE ON TABLE "public"."billing_accounts" TO "service_role";
GRANT REFERENCES ON TABLE "public"."billing_accounts" TO "service_role";
GRANT TRIGGER ON TABLE "public"."billing_accounts" TO "service_role";
GRANT MAINTAIN ON TABLE "public"."billing_accounts" TO "service_role";
GRANT SELECT ON TABLE "public"."billing_accounts" TO "authenticated";
REVOKE ALL ON TABLE "public"."billing_invoice_items" FROM PUBLIC;
GRANT INSERT ON TABLE "public"."billing_invoice_items" TO "postgres";
GRANT SELECT ON TABLE "public"."billing_invoice_items" TO "postgres";
GRANT UPDATE ON TABLE "public"."billing_invoice_items" TO "postgres";
GRANT DELETE ON TABLE "public"."billing_invoice_items" TO "postgres";
GRANT TRUNCATE ON TABLE "public"."billing_invoice_items" TO "postgres";
GRANT REFERENCES ON TABLE "public"."billing_invoice_items" TO "postgres";
GRANT TRIGGER ON TABLE "public"."billing_invoice_items" TO "postgres";
GRANT MAINTAIN ON TABLE "public"."billing_invoice_items" TO "postgres";
GRANT INSERT ON TABLE "public"."billing_invoice_items" TO "service_role";
GRANT SELECT ON TABLE "public"."billing_invoice_items" TO "service_role";
GRANT UPDATE ON TABLE "public"."billing_invoice_items" TO "service_role";
GRANT DELETE ON TABLE "public"."billing_invoice_items" TO "service_role";
GRANT TRUNCATE ON TABLE "public"."billing_invoice_items" TO "service_role";
GRANT REFERENCES ON TABLE "public"."billing_invoice_items" TO "service_role";
GRANT TRIGGER ON TABLE "public"."billing_invoice_items" TO "service_role";
GRANT MAINTAIN ON TABLE "public"."billing_invoice_items" TO "service_role";
GRANT SELECT ON TABLE "public"."billing_invoice_items" TO "authenticated";
REVOKE ALL ON TABLE "public"."billing_invoices" FROM PUBLIC;
GRANT INSERT ON TABLE "public"."billing_invoices" TO "postgres";
GRANT SELECT ON TABLE "public"."billing_invoices" TO "postgres";
GRANT UPDATE ON TABLE "public"."billing_invoices" TO "postgres";
GRANT DELETE ON TABLE "public"."billing_invoices" TO "postgres";
GRANT TRUNCATE ON TABLE "public"."billing_invoices" TO "postgres";
GRANT REFERENCES ON TABLE "public"."billing_invoices" TO "postgres";
GRANT TRIGGER ON TABLE "public"."billing_invoices" TO "postgres";
GRANT MAINTAIN ON TABLE "public"."billing_invoices" TO "postgres";
GRANT INSERT ON TABLE "public"."billing_invoices" TO "service_role";
GRANT SELECT ON TABLE "public"."billing_invoices" TO "service_role";
GRANT UPDATE ON TABLE "public"."billing_invoices" TO "service_role";
GRANT DELETE ON TABLE "public"."billing_invoices" TO "service_role";
GRANT TRUNCATE ON TABLE "public"."billing_invoices" TO "service_role";
GRANT REFERENCES ON TABLE "public"."billing_invoices" TO "service_role";
GRANT TRIGGER ON TABLE "public"."billing_invoices" TO "service_role";
GRANT MAINTAIN ON TABLE "public"."billing_invoices" TO "service_role";
GRANT SELECT ON TABLE "public"."billing_invoices" TO "authenticated";
REVOKE ALL ON TABLE "public"."billing_pix_payments" FROM PUBLIC;
GRANT INSERT ON TABLE "public"."billing_pix_payments" TO "postgres";
GRANT SELECT ON TABLE "public"."billing_pix_payments" TO "postgres";
GRANT UPDATE ON TABLE "public"."billing_pix_payments" TO "postgres";
GRANT DELETE ON TABLE "public"."billing_pix_payments" TO "postgres";
GRANT TRUNCATE ON TABLE "public"."billing_pix_payments" TO "postgres";
GRANT REFERENCES ON TABLE "public"."billing_pix_payments" TO "postgres";
GRANT TRIGGER ON TABLE "public"."billing_pix_payments" TO "postgres";
GRANT MAINTAIN ON TABLE "public"."billing_pix_payments" TO "postgres";
GRANT INSERT ON TABLE "public"."billing_pix_payments" TO "service_role";
GRANT SELECT ON TABLE "public"."billing_pix_payments" TO "service_role";
GRANT UPDATE ON TABLE "public"."billing_pix_payments" TO "service_role";
GRANT DELETE ON TABLE "public"."billing_pix_payments" TO "service_role";
GRANT TRUNCATE ON TABLE "public"."billing_pix_payments" TO "service_role";
GRANT REFERENCES ON TABLE "public"."billing_pix_payments" TO "service_role";
GRANT TRIGGER ON TABLE "public"."billing_pix_payments" TO "service_role";
GRANT MAINTAIN ON TABLE "public"."billing_pix_payments" TO "service_role";
REVOKE ALL ON TABLE "public"."camera_plan_catalog" FROM PUBLIC;
GRANT INSERT ON TABLE "public"."camera_plan_catalog" TO "postgres";
GRANT SELECT ON TABLE "public"."camera_plan_catalog" TO "postgres";
GRANT UPDATE ON TABLE "public"."camera_plan_catalog" TO "postgres";
GRANT DELETE ON TABLE "public"."camera_plan_catalog" TO "postgres";
GRANT TRUNCATE ON TABLE "public"."camera_plan_catalog" TO "postgres";
GRANT REFERENCES ON TABLE "public"."camera_plan_catalog" TO "postgres";
GRANT TRIGGER ON TABLE "public"."camera_plan_catalog" TO "postgres";
GRANT MAINTAIN ON TABLE "public"."camera_plan_catalog" TO "postgres";
GRANT INSERT ON TABLE "public"."camera_plan_catalog" TO "service_role";
GRANT SELECT ON TABLE "public"."camera_plan_catalog" TO "service_role";
GRANT UPDATE ON TABLE "public"."camera_plan_catalog" TO "service_role";
GRANT DELETE ON TABLE "public"."camera_plan_catalog" TO "service_role";
GRANT TRUNCATE ON TABLE "public"."camera_plan_catalog" TO "service_role";
GRANT REFERENCES ON TABLE "public"."camera_plan_catalog" TO "service_role";
GRANT TRIGGER ON TABLE "public"."camera_plan_catalog" TO "service_role";
GRANT MAINTAIN ON TABLE "public"."camera_plan_catalog" TO "service_role";
GRANT SELECT ON TABLE "public"."camera_plan_catalog" TO "anon";
GRANT SELECT ON TABLE "public"."camera_plan_catalog" TO "authenticated";
REVOKE ALL ON TABLE "public"."camera_plan_price_versions" FROM PUBLIC;
GRANT INSERT ON TABLE "public"."camera_plan_price_versions" TO "postgres";
GRANT SELECT ON TABLE "public"."camera_plan_price_versions" TO "postgres";
GRANT UPDATE ON TABLE "public"."camera_plan_price_versions" TO "postgres";
GRANT DELETE ON TABLE "public"."camera_plan_price_versions" TO "postgres";
GRANT TRUNCATE ON TABLE "public"."camera_plan_price_versions" TO "postgres";
GRANT REFERENCES ON TABLE "public"."camera_plan_price_versions" TO "postgres";
GRANT TRIGGER ON TABLE "public"."camera_plan_price_versions" TO "postgres";
GRANT MAINTAIN ON TABLE "public"."camera_plan_price_versions" TO "postgres";
GRANT INSERT ON TABLE "public"."camera_plan_price_versions" TO "service_role";
GRANT SELECT ON TABLE "public"."camera_plan_price_versions" TO "service_role";
GRANT UPDATE ON TABLE "public"."camera_plan_price_versions" TO "service_role";
GRANT DELETE ON TABLE "public"."camera_plan_price_versions" TO "service_role";
GRANT TRUNCATE ON TABLE "public"."camera_plan_price_versions" TO "service_role";
GRANT REFERENCES ON TABLE "public"."camera_plan_price_versions" TO "service_role";
GRANT TRIGGER ON TABLE "public"."camera_plan_price_versions" TO "service_role";
GRANT MAINTAIN ON TABLE "public"."camera_plan_price_versions" TO "service_role";
GRANT SELECT ON TABLE "public"."camera_plan_price_versions" TO "anon";
GRANT SELECT ON TABLE "public"."camera_plan_price_versions" TO "authenticated";
REVOKE ALL ON TABLE "public"."camera_subscriptions" FROM PUBLIC;
GRANT INSERT ON TABLE "public"."camera_subscriptions" TO "postgres";
GRANT SELECT ON TABLE "public"."camera_subscriptions" TO "postgres";
GRANT UPDATE ON TABLE "public"."camera_subscriptions" TO "postgres";
GRANT DELETE ON TABLE "public"."camera_subscriptions" TO "postgres";
GRANT TRUNCATE ON TABLE "public"."camera_subscriptions" TO "postgres";
GRANT REFERENCES ON TABLE "public"."camera_subscriptions" TO "postgres";
GRANT TRIGGER ON TABLE "public"."camera_subscriptions" TO "postgres";
GRANT MAINTAIN ON TABLE "public"."camera_subscriptions" TO "postgres";
GRANT INSERT ON TABLE "public"."camera_subscriptions" TO "service_role";
GRANT SELECT ON TABLE "public"."camera_subscriptions" TO "service_role";
GRANT UPDATE ON TABLE "public"."camera_subscriptions" TO "service_role";
GRANT DELETE ON TABLE "public"."camera_subscriptions" TO "service_role";
GRANT TRUNCATE ON TABLE "public"."camera_subscriptions" TO "service_role";
GRANT REFERENCES ON TABLE "public"."camera_subscriptions" TO "service_role";
GRANT TRIGGER ON TABLE "public"."camera_subscriptions" TO "service_role";
GRANT MAINTAIN ON TABLE "public"."camera_subscriptions" TO "service_role";
GRANT SELECT ON TABLE "public"."camera_subscriptions" TO "authenticated";
REVOKE ALL ON TABLE "public"."cameras" FROM PUBLIC;
GRANT INSERT ON TABLE "public"."cameras" TO "postgres";
GRANT SELECT ON TABLE "public"."cameras" TO "postgres";
GRANT UPDATE ON TABLE "public"."cameras" TO "postgres";
GRANT DELETE ON TABLE "public"."cameras" TO "postgres";
GRANT TRUNCATE ON TABLE "public"."cameras" TO "postgres";
GRANT REFERENCES ON TABLE "public"."cameras" TO "postgres";
GRANT TRIGGER ON TABLE "public"."cameras" TO "postgres";
GRANT MAINTAIN ON TABLE "public"."cameras" TO "postgres";
GRANT INSERT ON TABLE "public"."cameras" TO "service_role";
GRANT SELECT ON TABLE "public"."cameras" TO "service_role";
GRANT UPDATE ON TABLE "public"."cameras" TO "service_role";
GRANT DELETE ON TABLE "public"."cameras" TO "service_role";
GRANT TRUNCATE ON TABLE "public"."cameras" TO "service_role";
GRANT REFERENCES ON TABLE "public"."cameras" TO "service_role";
GRANT TRIGGER ON TABLE "public"."cameras" TO "service_role";
GRANT MAINTAIN ON TABLE "public"."cameras" TO "service_role";
GRANT INSERT ON TABLE "public"."cameras" TO "authenticated";
GRANT SELECT ON TABLE "public"."cameras" TO "authenticated";
GRANT UPDATE ON TABLE "public"."cameras" TO "authenticated";
GRANT DELETE ON TABLE "public"."cameras" TO "authenticated";
GRANT SELECT ON TABLE "public"."cameras" TO "monitoria_mcp_readonly";
REVOKE ALL ON TABLE "public"."intelligent_alerts" FROM PUBLIC;
GRANT INSERT ON TABLE "public"."intelligent_alerts" TO "postgres";
GRANT SELECT ON TABLE "public"."intelligent_alerts" TO "postgres";
GRANT UPDATE ON TABLE "public"."intelligent_alerts" TO "postgres";
GRANT DELETE ON TABLE "public"."intelligent_alerts" TO "postgres";
GRANT TRUNCATE ON TABLE "public"."intelligent_alerts" TO "postgres";
GRANT REFERENCES ON TABLE "public"."intelligent_alerts" TO "postgres";
GRANT TRIGGER ON TABLE "public"."intelligent_alerts" TO "postgres";
GRANT MAINTAIN ON TABLE "public"."intelligent_alerts" TO "postgres";
GRANT INSERT ON TABLE "public"."intelligent_alerts" TO "service_role";
GRANT SELECT ON TABLE "public"."intelligent_alerts" TO "service_role";
GRANT UPDATE ON TABLE "public"."intelligent_alerts" TO "service_role";
GRANT DELETE ON TABLE "public"."intelligent_alerts" TO "service_role";
GRANT TRUNCATE ON TABLE "public"."intelligent_alerts" TO "service_role";
GRANT REFERENCES ON TABLE "public"."intelligent_alerts" TO "service_role";
GRANT TRIGGER ON TABLE "public"."intelligent_alerts" TO "service_role";
GRANT MAINTAIN ON TABLE "public"."intelligent_alerts" TO "service_role";
GRANT SELECT ON TABLE "public"."intelligent_alerts" TO "authenticated";
REVOKE ALL ON TABLE "public"."mcp_oauth_grants" FROM PUBLIC;
GRANT INSERT ON TABLE "public"."mcp_oauth_grants" TO "postgres";
GRANT SELECT ON TABLE "public"."mcp_oauth_grants" TO "postgres";
GRANT UPDATE ON TABLE "public"."mcp_oauth_grants" TO "postgres";
GRANT DELETE ON TABLE "public"."mcp_oauth_grants" TO "postgres";
GRANT TRUNCATE ON TABLE "public"."mcp_oauth_grants" TO "postgres";
GRANT REFERENCES ON TABLE "public"."mcp_oauth_grants" TO "postgres";
GRANT TRIGGER ON TABLE "public"."mcp_oauth_grants" TO "postgres";
GRANT MAINTAIN ON TABLE "public"."mcp_oauth_grants" TO "postgres";
GRANT INSERT ON TABLE "public"."mcp_oauth_grants" TO "anon";
GRANT SELECT ON TABLE "public"."mcp_oauth_grants" TO "anon";
GRANT UPDATE ON TABLE "public"."mcp_oauth_grants" TO "anon";
GRANT DELETE ON TABLE "public"."mcp_oauth_grants" TO "anon";
GRANT TRUNCATE ON TABLE "public"."mcp_oauth_grants" TO "anon";
GRANT REFERENCES ON TABLE "public"."mcp_oauth_grants" TO "anon";
GRANT TRIGGER ON TABLE "public"."mcp_oauth_grants" TO "anon";
GRANT MAINTAIN ON TABLE "public"."mcp_oauth_grants" TO "anon";
GRANT INSERT ON TABLE "public"."mcp_oauth_grants" TO "authenticated";
GRANT SELECT ON TABLE "public"."mcp_oauth_grants" TO "authenticated";
GRANT UPDATE ON TABLE "public"."mcp_oauth_grants" TO "authenticated";
GRANT DELETE ON TABLE "public"."mcp_oauth_grants" TO "authenticated";
GRANT TRUNCATE ON TABLE "public"."mcp_oauth_grants" TO "authenticated";
GRANT REFERENCES ON TABLE "public"."mcp_oauth_grants" TO "authenticated";
GRANT TRIGGER ON TABLE "public"."mcp_oauth_grants" TO "authenticated";
GRANT MAINTAIN ON TABLE "public"."mcp_oauth_grants" TO "authenticated";
GRANT INSERT ON TABLE "public"."mcp_oauth_grants" TO "service_role";
GRANT SELECT ON TABLE "public"."mcp_oauth_grants" TO "service_role";
GRANT UPDATE ON TABLE "public"."mcp_oauth_grants" TO "service_role";
GRANT DELETE ON TABLE "public"."mcp_oauth_grants" TO "service_role";
GRANT TRUNCATE ON TABLE "public"."mcp_oauth_grants" TO "service_role";
GRANT REFERENCES ON TABLE "public"."mcp_oauth_grants" TO "service_role";
GRANT TRIGGER ON TABLE "public"."mcp_oauth_grants" TO "service_role";
GRANT MAINTAIN ON TABLE "public"."mcp_oauth_grants" TO "service_role";
GRANT SELECT ON TABLE "public"."mcp_oauth_grants" TO "monitoria_mcp_readonly";
REVOKE ALL ON TABLE "public"."operational_alerts" FROM PUBLIC;
GRANT INSERT ON TABLE "public"."operational_alerts" TO "postgres";
GRANT SELECT ON TABLE "public"."operational_alerts" TO "postgres";
GRANT UPDATE ON TABLE "public"."operational_alerts" TO "postgres";
GRANT DELETE ON TABLE "public"."operational_alerts" TO "postgres";
GRANT TRUNCATE ON TABLE "public"."operational_alerts" TO "postgres";
GRANT REFERENCES ON TABLE "public"."operational_alerts" TO "postgres";
GRANT TRIGGER ON TABLE "public"."operational_alerts" TO "postgres";
GRANT MAINTAIN ON TABLE "public"."operational_alerts" TO "postgres";
GRANT INSERT ON TABLE "public"."operational_alerts" TO "service_role";
GRANT SELECT ON TABLE "public"."operational_alerts" TO "service_role";
GRANT UPDATE ON TABLE "public"."operational_alerts" TO "service_role";
GRANT DELETE ON TABLE "public"."operational_alerts" TO "service_role";
GRANT TRUNCATE ON TABLE "public"."operational_alerts" TO "service_role";
GRANT REFERENCES ON TABLE "public"."operational_alerts" TO "service_role";
GRANT TRIGGER ON TABLE "public"."operational_alerts" TO "service_role";
GRANT MAINTAIN ON TABLE "public"."operational_alerts" TO "service_role";
GRANT SELECT ON TABLE "public"."operational_alerts" TO "authenticated";
REVOKE ALL ON TABLE "public"."operational_insights" FROM PUBLIC;
GRANT INSERT ON TABLE "public"."operational_insights" TO "postgres";
GRANT SELECT ON TABLE "public"."operational_insights" TO "postgres";
GRANT UPDATE ON TABLE "public"."operational_insights" TO "postgres";
GRANT DELETE ON TABLE "public"."operational_insights" TO "postgres";
GRANT TRUNCATE ON TABLE "public"."operational_insights" TO "postgres";
GRANT REFERENCES ON TABLE "public"."operational_insights" TO "postgres";
GRANT TRIGGER ON TABLE "public"."operational_insights" TO "postgres";
GRANT MAINTAIN ON TABLE "public"."operational_insights" TO "postgres";
GRANT INSERT ON TABLE "public"."operational_insights" TO "anon";
GRANT SELECT ON TABLE "public"."operational_insights" TO "anon";
GRANT UPDATE ON TABLE "public"."operational_insights" TO "anon";
GRANT DELETE ON TABLE "public"."operational_insights" TO "anon";
GRANT TRUNCATE ON TABLE "public"."operational_insights" TO "anon";
GRANT REFERENCES ON TABLE "public"."operational_insights" TO "anon";
GRANT TRIGGER ON TABLE "public"."operational_insights" TO "anon";
GRANT MAINTAIN ON TABLE "public"."operational_insights" TO "anon";
GRANT INSERT ON TABLE "public"."operational_insights" TO "authenticated";
GRANT SELECT ON TABLE "public"."operational_insights" TO "authenticated";
GRANT UPDATE ON TABLE "public"."operational_insights" TO "authenticated";
GRANT DELETE ON TABLE "public"."operational_insights" TO "authenticated";
GRANT TRUNCATE ON TABLE "public"."operational_insights" TO "authenticated";
GRANT REFERENCES ON TABLE "public"."operational_insights" TO "authenticated";
GRANT TRIGGER ON TABLE "public"."operational_insights" TO "authenticated";
GRANT MAINTAIN ON TABLE "public"."operational_insights" TO "authenticated";
GRANT INSERT ON TABLE "public"."operational_insights" TO "service_role";
GRANT SELECT ON TABLE "public"."operational_insights" TO "service_role";
GRANT UPDATE ON TABLE "public"."operational_insights" TO "service_role";
GRANT DELETE ON TABLE "public"."operational_insights" TO "service_role";
GRANT TRUNCATE ON TABLE "public"."operational_insights" TO "service_role";
GRANT REFERENCES ON TABLE "public"."operational_insights" TO "service_role";
GRANT TRIGGER ON TABLE "public"."operational_insights" TO "service_role";
GRANT MAINTAIN ON TABLE "public"."operational_insights" TO "service_role";
GRANT SELECT ON TABLE "public"."operational_insights" TO "monitoria_mcp_readonly";
REVOKE ALL ON TABLE "public"."organization_members" FROM PUBLIC;
GRANT INSERT ON TABLE "public"."organization_members" TO "postgres";
GRANT SELECT ON TABLE "public"."organization_members" TO "postgres";
GRANT UPDATE ON TABLE "public"."organization_members" TO "postgres";
GRANT DELETE ON TABLE "public"."organization_members" TO "postgres";
GRANT TRUNCATE ON TABLE "public"."organization_members" TO "postgres";
GRANT REFERENCES ON TABLE "public"."organization_members" TO "postgres";
GRANT TRIGGER ON TABLE "public"."organization_members" TO "postgres";
GRANT MAINTAIN ON TABLE "public"."organization_members" TO "postgres";
GRANT INSERT ON TABLE "public"."organization_members" TO "service_role";
GRANT SELECT ON TABLE "public"."organization_members" TO "service_role";
GRANT UPDATE ON TABLE "public"."organization_members" TO "service_role";
GRANT DELETE ON TABLE "public"."organization_members" TO "service_role";
GRANT TRUNCATE ON TABLE "public"."organization_members" TO "service_role";
GRANT REFERENCES ON TABLE "public"."organization_members" TO "service_role";
GRANT TRIGGER ON TABLE "public"."organization_members" TO "service_role";
GRANT MAINTAIN ON TABLE "public"."organization_members" TO "service_role";
GRANT INSERT ON TABLE "public"."organization_members" TO "authenticated";
GRANT SELECT ON TABLE "public"."organization_members" TO "authenticated";
GRANT UPDATE ON TABLE "public"."organization_members" TO "authenticated";
GRANT DELETE ON TABLE "public"."organization_members" TO "authenticated";
GRANT SELECT ON TABLE "public"."organization_members" TO "monitoria_mcp_readonly";
REVOKE ALL ON TABLE "public"."organizations" FROM PUBLIC;
GRANT INSERT ON TABLE "public"."organizations" TO "postgres";
GRANT SELECT ON TABLE "public"."organizations" TO "postgres";
GRANT UPDATE ON TABLE "public"."organizations" TO "postgres";
GRANT DELETE ON TABLE "public"."organizations" TO "postgres";
GRANT TRUNCATE ON TABLE "public"."organizations" TO "postgres";
GRANT REFERENCES ON TABLE "public"."organizations" TO "postgres";
GRANT TRIGGER ON TABLE "public"."organizations" TO "postgres";
GRANT MAINTAIN ON TABLE "public"."organizations" TO "postgres";
GRANT INSERT ON TABLE "public"."organizations" TO "service_role";
GRANT SELECT ON TABLE "public"."organizations" TO "service_role";
GRANT UPDATE ON TABLE "public"."organizations" TO "service_role";
GRANT DELETE ON TABLE "public"."organizations" TO "service_role";
GRANT TRUNCATE ON TABLE "public"."organizations" TO "service_role";
GRANT REFERENCES ON TABLE "public"."organizations" TO "service_role";
GRANT TRIGGER ON TABLE "public"."organizations" TO "service_role";
GRANT MAINTAIN ON TABLE "public"."organizations" TO "service_role";
GRANT SELECT ON TABLE "public"."organizations" TO "authenticated";
GRANT SELECT ON TABLE "public"."organizations" TO "monitoria_mcp_readonly";
REVOKE ALL ON TABLE "public"."sales_operators" FROM PUBLIC;
GRANT INSERT ON TABLE "public"."sales_operators" TO "postgres";
GRANT SELECT ON TABLE "public"."sales_operators" TO "postgres";
GRANT UPDATE ON TABLE "public"."sales_operators" TO "postgres";
GRANT DELETE ON TABLE "public"."sales_operators" TO "postgres";
GRANT TRUNCATE ON TABLE "public"."sales_operators" TO "postgres";
GRANT REFERENCES ON TABLE "public"."sales_operators" TO "postgres";
GRANT TRIGGER ON TABLE "public"."sales_operators" TO "postgres";
GRANT MAINTAIN ON TABLE "public"."sales_operators" TO "postgres";
GRANT INSERT ON TABLE "public"."sales_operators" TO "service_role";
GRANT SELECT ON TABLE "public"."sales_operators" TO "service_role";
GRANT UPDATE ON TABLE "public"."sales_operators" TO "service_role";
GRANT DELETE ON TABLE "public"."sales_operators" TO "service_role";
GRANT TRUNCATE ON TABLE "public"."sales_operators" TO "service_role";
GRANT REFERENCES ON TABLE "public"."sales_operators" TO "service_role";
GRANT TRIGGER ON TABLE "public"."sales_operators" TO "service_role";
GRANT MAINTAIN ON TABLE "public"."sales_operators" TO "service_role";
REVOKE ALL ON TABLE "public"."sales_trial_invites" FROM PUBLIC;
GRANT INSERT ON TABLE "public"."sales_trial_invites" TO "postgres";
GRANT SELECT ON TABLE "public"."sales_trial_invites" TO "postgres";
GRANT UPDATE ON TABLE "public"."sales_trial_invites" TO "postgres";
GRANT DELETE ON TABLE "public"."sales_trial_invites" TO "postgres";
GRANT TRUNCATE ON TABLE "public"."sales_trial_invites" TO "postgres";
GRANT REFERENCES ON TABLE "public"."sales_trial_invites" TO "postgres";
GRANT TRIGGER ON TABLE "public"."sales_trial_invites" TO "postgres";
GRANT MAINTAIN ON TABLE "public"."sales_trial_invites" TO "postgres";
GRANT INSERT ON TABLE "public"."sales_trial_invites" TO "service_role";
GRANT SELECT ON TABLE "public"."sales_trial_invites" TO "service_role";
GRANT UPDATE ON TABLE "public"."sales_trial_invites" TO "service_role";
GRANT DELETE ON TABLE "public"."sales_trial_invites" TO "service_role";
GRANT TRUNCATE ON TABLE "public"."sales_trial_invites" TO "service_role";
GRANT REFERENCES ON TABLE "public"."sales_trial_invites" TO "service_role";
GRANT TRIGGER ON TABLE "public"."sales_trial_invites" TO "service_role";
GRANT MAINTAIN ON TABLE "public"."sales_trial_invites" TO "service_role";
REVOKE ALL ON TABLE "public"."sites" FROM PUBLIC;
GRANT INSERT ON TABLE "public"."sites" TO "postgres";
GRANT SELECT ON TABLE "public"."sites" TO "postgres";
GRANT UPDATE ON TABLE "public"."sites" TO "postgres";
GRANT DELETE ON TABLE "public"."sites" TO "postgres";
GRANT TRUNCATE ON TABLE "public"."sites" TO "postgres";
GRANT REFERENCES ON TABLE "public"."sites" TO "postgres";
GRANT TRIGGER ON TABLE "public"."sites" TO "postgres";
GRANT MAINTAIN ON TABLE "public"."sites" TO "postgres";
GRANT INSERT ON TABLE "public"."sites" TO "service_role";
GRANT SELECT ON TABLE "public"."sites" TO "service_role";
GRANT UPDATE ON TABLE "public"."sites" TO "service_role";
GRANT DELETE ON TABLE "public"."sites" TO "service_role";
GRANT TRUNCATE ON TABLE "public"."sites" TO "service_role";
GRANT REFERENCES ON TABLE "public"."sites" TO "service_role";
GRANT TRIGGER ON TABLE "public"."sites" TO "service_role";
GRANT MAINTAIN ON TABLE "public"."sites" TO "service_role";
GRANT INSERT ON TABLE "public"."sites" TO "authenticated";
GRANT SELECT ON TABLE "public"."sites" TO "authenticated";
GRANT UPDATE ON TABLE "public"."sites" TO "authenticated";
GRANT DELETE ON TABLE "public"."sites" TO "authenticated";
GRANT SELECT ON TABLE "public"."sites" TO "monitoria_mcp_readonly";
REVOKE ALL ON TABLE "public"."trial_runs" FROM PUBLIC;
GRANT INSERT ON TABLE "public"."trial_runs" TO "postgres";
GRANT SELECT ON TABLE "public"."trial_runs" TO "postgres";
GRANT UPDATE ON TABLE "public"."trial_runs" TO "postgres";
GRANT DELETE ON TABLE "public"."trial_runs" TO "postgres";
GRANT TRUNCATE ON TABLE "public"."trial_runs" TO "postgres";
GRANT REFERENCES ON TABLE "public"."trial_runs" TO "postgres";
GRANT TRIGGER ON TABLE "public"."trial_runs" TO "postgres";
GRANT MAINTAIN ON TABLE "public"."trial_runs" TO "postgres";
GRANT INSERT ON TABLE "public"."trial_runs" TO "service_role";
GRANT SELECT ON TABLE "public"."trial_runs" TO "service_role";
GRANT UPDATE ON TABLE "public"."trial_runs" TO "service_role";
GRANT DELETE ON TABLE "public"."trial_runs" TO "service_role";
GRANT TRUNCATE ON TABLE "public"."trial_runs" TO "service_role";
GRANT REFERENCES ON TABLE "public"."trial_runs" TO "service_role";
GRANT TRIGGER ON TABLE "public"."trial_runs" TO "service_role";
GRANT MAINTAIN ON TABLE "public"."trial_runs" TO "service_role";
GRANT SELECT ON TABLE "public"."trial_runs" TO "authenticated";
REVOKE ALL ON TABLE "public"."vip_contracts" FROM PUBLIC;
GRANT INSERT ON TABLE "public"."vip_contracts" TO "postgres";
GRANT SELECT ON TABLE "public"."vip_contracts" TO "postgres";
GRANT UPDATE ON TABLE "public"."vip_contracts" TO "postgres";
GRANT DELETE ON TABLE "public"."vip_contracts" TO "postgres";
GRANT TRUNCATE ON TABLE "public"."vip_contracts" TO "postgres";
GRANT REFERENCES ON TABLE "public"."vip_contracts" TO "postgres";
GRANT TRIGGER ON TABLE "public"."vip_contracts" TO "postgres";
GRANT MAINTAIN ON TABLE "public"."vip_contracts" TO "postgres";
GRANT INSERT ON TABLE "public"."vip_contracts" TO "service_role";
GRANT SELECT ON TABLE "public"."vip_contracts" TO "service_role";
GRANT UPDATE ON TABLE "public"."vip_contracts" TO "service_role";
GRANT DELETE ON TABLE "public"."vip_contracts" TO "service_role";
GRANT TRUNCATE ON TABLE "public"."vip_contracts" TO "service_role";
GRANT REFERENCES ON TABLE "public"."vip_contracts" TO "service_role";
GRANT TRIGGER ON TABLE "public"."vip_contracts" TO "service_role";
GRANT MAINTAIN ON TABLE "public"."vip_contracts" TO "service_role";
REVOKE ALL ON TABLE "public"."vip_plan_catalog" FROM PUBLIC;
GRANT INSERT ON TABLE "public"."vip_plan_catalog" TO "postgres";
GRANT SELECT ON TABLE "public"."vip_plan_catalog" TO "postgres";
GRANT UPDATE ON TABLE "public"."vip_plan_catalog" TO "postgres";
GRANT DELETE ON TABLE "public"."vip_plan_catalog" TO "postgres";
GRANT TRUNCATE ON TABLE "public"."vip_plan_catalog" TO "postgres";
GRANT REFERENCES ON TABLE "public"."vip_plan_catalog" TO "postgres";
GRANT TRIGGER ON TABLE "public"."vip_plan_catalog" TO "postgres";
GRANT MAINTAIN ON TABLE "public"."vip_plan_catalog" TO "postgres";
GRANT INSERT ON TABLE "public"."vip_plan_catalog" TO "service_role";
GRANT SELECT ON TABLE "public"."vip_plan_catalog" TO "service_role";
GRANT UPDATE ON TABLE "public"."vip_plan_catalog" TO "service_role";
GRANT DELETE ON TABLE "public"."vip_plan_catalog" TO "service_role";
GRANT TRUNCATE ON TABLE "public"."vip_plan_catalog" TO "service_role";
GRANT REFERENCES ON TABLE "public"."vip_plan_catalog" TO "service_role";
GRANT TRIGGER ON TABLE "public"."vip_plan_catalog" TO "service_role";
GRANT MAINTAIN ON TABLE "public"."vip_plan_catalog" TO "service_role";
GRANT SELECT ON TABLE "public"."vip_plan_catalog" TO "anon";
GRANT SELECT ON TABLE "public"."vip_plan_catalog" TO "authenticated";
REVOKE ALL ON TABLE "public"."vip_projects" FROM PUBLIC;
GRANT INSERT ON TABLE "public"."vip_projects" TO "postgres";
GRANT SELECT ON TABLE "public"."vip_projects" TO "postgres";
GRANT UPDATE ON TABLE "public"."vip_projects" TO "postgres";
GRANT DELETE ON TABLE "public"."vip_projects" TO "postgres";
GRANT TRUNCATE ON TABLE "public"."vip_projects" TO "postgres";
GRANT REFERENCES ON TABLE "public"."vip_projects" TO "postgres";
GRANT TRIGGER ON TABLE "public"."vip_projects" TO "postgres";
GRANT MAINTAIN ON TABLE "public"."vip_projects" TO "postgres";
GRANT INSERT ON TABLE "public"."vip_projects" TO "service_role";
GRANT SELECT ON TABLE "public"."vip_projects" TO "service_role";
GRANT UPDATE ON TABLE "public"."vip_projects" TO "service_role";
GRANT DELETE ON TABLE "public"."vip_projects" TO "service_role";
GRANT TRUNCATE ON TABLE "public"."vip_projects" TO "service_role";
GRANT REFERENCES ON TABLE "public"."vip_projects" TO "service_role";
GRANT TRIGGER ON TABLE "public"."vip_projects" TO "service_role";
GRANT MAINTAIN ON TABLE "public"."vip_projects" TO "service_role";
REVOKE ALL ON TABLE "public"."vip_proposals" FROM PUBLIC;
GRANT INSERT ON TABLE "public"."vip_proposals" TO "postgres";
GRANT SELECT ON TABLE "public"."vip_proposals" TO "postgres";
GRANT UPDATE ON TABLE "public"."vip_proposals" TO "postgres";
GRANT DELETE ON TABLE "public"."vip_proposals" TO "postgres";
GRANT TRUNCATE ON TABLE "public"."vip_proposals" TO "postgres";
GRANT REFERENCES ON TABLE "public"."vip_proposals" TO "postgres";
GRANT TRIGGER ON TABLE "public"."vip_proposals" TO "postgres";
GRANT MAINTAIN ON TABLE "public"."vip_proposals" TO "postgres";
GRANT INSERT ON TABLE "public"."vip_proposals" TO "service_role";
GRANT SELECT ON TABLE "public"."vip_proposals" TO "service_role";
GRANT UPDATE ON TABLE "public"."vip_proposals" TO "service_role";
GRANT DELETE ON TABLE "public"."vip_proposals" TO "service_role";
GRANT TRUNCATE ON TABLE "public"."vip_proposals" TO "service_role";
GRANT REFERENCES ON TABLE "public"."vip_proposals" TO "service_role";
GRANT TRIGGER ON TABLE "public"."vip_proposals" TO "service_role";
GRANT MAINTAIN ON TABLE "public"."vip_proposals" TO "service_role";
REVOKE ALL ON TABLE "private"."user_security_profiles" FROM PUBLIC;
GRANT INSERT ON TABLE "private"."user_security_profiles" TO "postgres";
GRANT SELECT ON TABLE "private"."user_security_profiles" TO "postgres";
GRANT UPDATE ON TABLE "private"."user_security_profiles" TO "postgres";
GRANT DELETE ON TABLE "private"."user_security_profiles" TO "postgres";
GRANT TRUNCATE ON TABLE "private"."user_security_profiles" TO "postgres";
GRANT REFERENCES ON TABLE "private"."user_security_profiles" TO "postgres";
GRANT TRIGGER ON TABLE "private"."user_security_profiles" TO "postgres";
GRANT MAINTAIN ON TABLE "private"."user_security_profiles" TO "postgres";
REVOKE ALL ON TABLE "public"."retention_policies" FROM PUBLIC;
GRANT INSERT ON TABLE "public"."retention_policies" TO "postgres";
GRANT SELECT ON TABLE "public"."retention_policies" TO "postgres";
GRANT UPDATE ON TABLE "public"."retention_policies" TO "postgres";
GRANT DELETE ON TABLE "public"."retention_policies" TO "postgres";
GRANT TRUNCATE ON TABLE "public"."retention_policies" TO "postgres";
GRANT REFERENCES ON TABLE "public"."retention_policies" TO "postgres";
GRANT TRIGGER ON TABLE "public"."retention_policies" TO "postgres";
GRANT MAINTAIN ON TABLE "public"."retention_policies" TO "postgres";
GRANT INSERT ON TABLE "public"."retention_policies" TO "service_role";
GRANT SELECT ON TABLE "public"."retention_policies" TO "service_role";
GRANT UPDATE ON TABLE "public"."retention_policies" TO "service_role";
GRANT DELETE ON TABLE "public"."retention_policies" TO "service_role";
GRANT TRUNCATE ON TABLE "public"."retention_policies" TO "service_role";
GRANT REFERENCES ON TABLE "public"."retention_policies" TO "service_role";
GRANT TRIGGER ON TABLE "public"."retention_policies" TO "service_role";
GRANT MAINTAIN ON TABLE "public"."retention_policies" TO "service_role";
GRANT INSERT ON TABLE "public"."retention_policies" TO "authenticated";
GRANT SELECT ON TABLE "public"."retention_policies" TO "authenticated";
GRANT UPDATE ON TABLE "public"."retention_policies" TO "authenticated";
GRANT DELETE ON TABLE "public"."retention_policies" TO "authenticated";
ALTER FUNCTION auth.jwt() OWNER TO "supabase_auth_admin";
REVOKE ALL ON FUNCTION auth.jwt() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth.jwt() TO PUBLIC;
GRANT EXECUTE ON FUNCTION auth.jwt() TO "postgres";
GRANT EXECUTE ON FUNCTION auth.jwt() TO "supabase_auth_admin";
GRANT EXECUTE ON FUNCTION auth.jwt() TO "dashboard_user";
ALTER FUNCTION auth.uid() OWNER TO "supabase_auth_admin";
REVOKE ALL ON FUNCTION auth.uid() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth.uid() TO PUBLIC;
GRANT EXECUTE ON FUNCTION auth.uid() TO "supabase_auth_admin";
GRANT EXECUTE ON FUNCTION auth.uid() TO "dashboard_user";
ALTER FUNCTION private.assistant_balance_snapshot(p_organization_id uuid) OWNER TO "postgres";
REVOKE ALL ON FUNCTION private.assistant_balance_snapshot(p_organization_id uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.assistant_balance_snapshot(p_organization_id uuid) TO "postgres";
GRANT EXECUTE ON FUNCTION private.assistant_balance_snapshot(p_organization_id uuid) TO "service_role";
ALTER FUNCTION private.assistant_commercial_enforcement_enabled(p_organization_id uuid) OWNER TO "postgres";
REVOKE ALL ON FUNCTION private.assistant_commercial_enforcement_enabled(p_organization_id uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.assistant_commercial_enforcement_enabled(p_organization_id uuid) TO "postgres";
GRANT EXECUTE ON FUNCTION private.assistant_commercial_enforcement_enabled(p_organization_id uuid) TO "service_role";
ALTER FUNCTION private.assistant_service_access_allowed(p_organization_id uuid) OWNER TO "postgres";
REVOKE ALL ON FUNCTION private.assistant_service_access_allowed(p_organization_id uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.assistant_service_access_allowed(p_organization_id uuid) TO "postgres";
GRANT EXECUTE ON FUNCTION private.assistant_service_access_allowed(p_organization_id uuid) TO "service_role";
ALTER FUNCTION private.complete_assistant_interaction(p_usage_event_id uuid, p_response_message_id uuid, p_model text, p_input_tokens integer, p_output_tokens integer, p_estimated_cost_usd numeric, p_metadata jsonb) OWNER TO "postgres";
REVOKE ALL ON FUNCTION private.complete_assistant_interaction(p_usage_event_id uuid, p_response_message_id uuid, p_model text, p_input_tokens integer, p_output_tokens integer, p_estimated_cost_usd numeric, p_metadata jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.complete_assistant_interaction(p_usage_event_id uuid, p_response_message_id uuid, p_model text, p_input_tokens integer, p_output_tokens integer, p_estimated_cost_usd numeric, p_metadata jsonb) TO "postgres";
GRANT EXECUTE ON FUNCTION private.complete_assistant_interaction(p_usage_event_id uuid, p_response_message_id uuid, p_model text, p_input_tokens integer, p_output_tokens integer, p_estimated_cost_usd numeric, p_metadata jsonb) TO "service_role";
ALTER FUNCTION private.ensure_vip_assistant_allowance_internal(p_organization_id uuid) OWNER TO "postgres";
REVOKE ALL ON FUNCTION private.ensure_vip_assistant_allowance_internal(p_organization_id uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.ensure_vip_assistant_allowance_internal(p_organization_id uuid) TO "postgres";
GRANT EXECUTE ON FUNCTION private.ensure_vip_assistant_allowance_internal(p_organization_id uuid) TO "service_role";
ALTER FUNCTION private.has_org_role(target_organization_id uuid, allowed_roles organization_role[]) OWNER TO "postgres";
REVOKE ALL ON FUNCTION private.has_org_role(target_organization_id uuid, allowed_roles organization_role[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.has_org_role(target_organization_id uuid, allowed_roles organization_role[]) TO "postgres";
GRANT EXECUTE ON FUNCTION private.has_org_role(target_organization_id uuid, allowed_roles organization_role[]) TO "service_role";
GRANT EXECUTE ON FUNCTION private.has_org_role(target_organization_id uuid, allowed_roles organization_role[]) TO "authenticated";
ALTER FUNCTION private.is_org_member(target_organization_id uuid) OWNER TO "postgres";
REVOKE ALL ON FUNCTION private.is_org_member(target_organization_id uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.is_org_member(target_organization_id uuid) TO "postgres";
GRANT EXECUTE ON FUNCTION private.is_org_member(target_organization_id uuid) TO "service_role";
GRANT EXECUTE ON FUNCTION private.is_org_member(target_organization_id uuid) TO "authenticated";
ALTER FUNCTION private.mcp_client_id() OWNER TO "postgres";
REVOKE ALL ON FUNCTION private.mcp_client_id() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.mcp_client_id() TO "postgres";
GRANT EXECUTE ON FUNCTION private.mcp_client_id() TO "monitoria_mcp_readonly";
ALTER FUNCTION private.mcp_org_granted(target_organization_id uuid) OWNER TO "postgres";
REVOKE ALL ON FUNCTION private.mcp_org_granted(target_organization_id uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.mcp_org_granted(target_organization_id uuid) TO "postgres";
GRANT EXECUTE ON FUNCTION private.mcp_org_granted(target_organization_id uuid) TO "monitoria_mcp_readonly";
ALTER FUNCTION private.release_assistant_interaction(p_usage_event_id uuid, p_reason text, p_metadata jsonb) OWNER TO "postgres";
REVOKE ALL ON FUNCTION private.release_assistant_interaction(p_usage_event_id uuid, p_reason text, p_metadata jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.release_assistant_interaction(p_usage_event_id uuid, p_reason text, p_metadata jsonb) TO "postgres";
GRANT EXECUTE ON FUNCTION private.release_assistant_interaction(p_usage_event_id uuid, p_reason text, p_metadata jsonb) TO "service_role";
ALTER FUNCTION private.reserve_assistant_interaction(p_organization_id uuid, p_request_key text, p_thread_id uuid, p_message_id uuid, p_actor_user_id uuid, p_metadata jsonb) OWNER TO "postgres";
REVOKE ALL ON FUNCTION private.reserve_assistant_interaction(p_organization_id uuid, p_request_key text, p_thread_id uuid, p_message_id uuid, p_actor_user_id uuid, p_metadata jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.reserve_assistant_interaction(p_organization_id uuid, p_request_key text, p_thread_id uuid, p_message_id uuid, p_actor_user_id uuid, p_metadata jsonb) TO "postgres";
GRANT EXECUTE ON FUNCTION private.reserve_assistant_interaction(p_organization_id uuid, p_request_key text, p_thread_id uuid, p_message_id uuid, p_actor_user_id uuid, p_metadata jsonb) TO "service_role";
ALTER FUNCTION private.user_effective_mfa_required(p_user_id uuid) OWNER TO "postgres";
ALTER FUNCTION public.current_session_meets_mfa_policy() OWNER TO "postgres";
REVOKE ALL ON FUNCTION public.current_session_meets_mfa_policy() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.current_session_meets_mfa_policy() TO "postgres";
GRANT EXECUTE ON FUNCTION public.current_session_meets_mfa_policy() TO "authenticated";
GRANT EXECUTE ON FUNCTION public.current_session_meets_mfa_policy() TO "service_role";
ALTER FUNCTION private.apply_monitoria_included_intelligence_v1() OWNER TO "postgres";
ALTER FUNCTION private.apply_recording_source_plan_defaults() OWNER TO "postgres";
REVOKE ALL ON FUNCTION private.apply_recording_source_plan_defaults() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.apply_recording_source_plan_defaults() TO "postgres";
GRANT EXECUTE ON FUNCTION private.apply_recording_source_plan_defaults() TO "service_role";
ALTER FUNCTION private.bootstrap_organization_defaults() OWNER TO "postgres";
REVOKE ALL ON FUNCTION private.bootstrap_organization_defaults() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.bootstrap_organization_defaults() TO "postgres";
ALTER FUNCTION private.complete_assistant_message_after_insert() OWNER TO "postgres";
REVOKE ALL ON FUNCTION private.complete_assistant_message_after_insert() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.complete_assistant_message_after_insert() TO "postgres";
ALTER FUNCTION private.enable_monitoria_commercial_enforcement() OWNER TO "postgres";
REVOKE ALL ON FUNCTION private.enable_monitoria_commercial_enforcement() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.enable_monitoria_commercial_enforcement() TO "postgres";
GRANT EXECUTE ON FUNCTION private.enable_monitoria_commercial_enforcement() TO "service_role";
ALTER FUNCTION private.enforce_recording_environment_limit() OWNER TO "postgres";
ALTER FUNCTION private.ensure_monitoria_billing_account() OWNER TO "postgres";
ALTER FUNCTION private.guard_vip_project_status_transition() OWNER TO "postgres";
REVOKE ALL ON FUNCTION private.guard_vip_project_status_transition() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.guard_vip_project_status_transition() TO "postgres";
ALTER FUNCTION private.monitoria_operational_access_camera_trigger_v1() OWNER TO "postgres";
REVOKE ALL ON FUNCTION private.monitoria_operational_access_camera_trigger_v1() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.monitoria_operational_access_camera_trigger_v1() TO "postgres";
GRANT EXECUTE ON FUNCTION private.monitoria_operational_access_camera_trigger_v1() TO "service_role";
ALTER FUNCTION private.monitoria_source_kind_immutable_v1() OWNER TO "postgres";
ALTER FUNCTION private.promote_converted_monitoria_trial() OWNER TO "postgres";
REVOKE ALL ON FUNCTION private.promote_converted_monitoria_trial() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.promote_converted_monitoria_trial() TO "postgres";
GRANT EXECUTE ON FUNCTION private.promote_converted_monitoria_trial() TO "service_role";
ALTER FUNCTION private.register_monitoria_trial_fingerprint() OWNER TO "postgres";
REVOKE ALL ON FUNCTION private.register_monitoria_trial_fingerprint() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.register_monitoria_trial_fingerprint() TO "postgres";
GRANT EXECUTE ON FUNCTION private.register_monitoria_trial_fingerprint() TO "service_role";
ALTER FUNCTION private.release_assistant_message_after_delete() OWNER TO "postgres";
REVOKE ALL ON FUNCTION private.release_assistant_message_after_delete() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.release_assistant_message_after_delete() TO "postgres";
ALTER FUNCTION private.require_monitoria_service_role() OWNER TO "postgres";
REVOKE ALL ON FUNCTION private.require_monitoria_service_role() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.require_monitoria_service_role() TO "postgres";
GRANT EXECUTE ON FUNCTION private.require_monitoria_service_role() TO "service_role";
ALTER FUNCTION private.reserve_assistant_message_before_insert() OWNER TO "postgres";
REVOKE ALL ON FUNCTION private.reserve_assistant_message_before_insert() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.reserve_assistant_message_before_insert() TO "postgres";
ALTER FUNCTION private.sync_camera_plan_operational_defaults() OWNER TO "postgres";
REVOKE ALL ON FUNCTION private.sync_camera_plan_operational_defaults() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.sync_camera_plan_operational_defaults() TO "postgres";
ALTER FUNCTION private.sync_user_auth_preferences() OWNER TO "postgres";
ALTER FUNCTION private.sync_user_security_profile() OWNER TO "postgres";
ALTER FUNCTION private.sync_vip_project_from_sales_invite() OWNER TO "postgres";
REVOKE ALL ON FUNCTION private.sync_vip_project_from_sales_invite() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.sync_vip_project_from_sales_invite() TO "postgres";
ALTER FUNCTION private.sync_vip_project_from_trial_state_v1() OWNER TO "postgres";
REVOKE ALL ON FUNCTION private.sync_vip_project_from_trial_state_v1() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.sync_vip_project_from_trial_state_v1() TO "postgres";
ALTER FUNCTION private.touch_assistant_credit_purchase_updated_at() OWNER TO "postgres";
REVOKE ALL ON FUNCTION private.touch_assistant_credit_purchase_updated_at() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.touch_assistant_credit_purchase_updated_at() TO "postgres";
ALTER FUNCTION private.validate_vip_sales_invite() OWNER TO "postgres";
REVOKE ALL ON FUNCTION private.validate_vip_sales_invite() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.validate_vip_sales_invite() TO "postgres";
ALTER FUNCTION private.vip_project_insert_history() OWNER TO "postgres";
REVOKE ALL ON FUNCTION private.vip_project_insert_history() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.vip_project_insert_history() TO "postgres";
ALTER FUNCTION public.set_updated_at() OWNER TO "postgres";
REVOKE ALL ON FUNCTION public.set_updated_at() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.set_updated_at() TO "postgres";
GRANT EXECUTE ON FUNCTION public.set_updated_at() TO "service_role";
ALTER FUNCTION auth.role() OWNER TO "supabase_auth_admin";
REVOKE ALL ON FUNCTION auth.role() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth.role() TO PUBLIC;
GRANT EXECUTE ON FUNCTION auth.role() TO "supabase_auth_admin";
GRANT EXECUTE ON FUNCTION auth.role() TO "dashboard_user";
ALTER FUNCTION private.assistant_accessible_orgs_v3() OWNER TO "postgres";
REVOKE ALL ON FUNCTION private.assistant_accessible_orgs_v3() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.assistant_accessible_orgs_v3() TO "postgres";
GRANT EXECUTE ON FUNCTION private.assistant_accessible_orgs_v3() TO "authenticated";
REVOKE ALL ON SCHEMA "auth" FROM PUBLIC;
GRANT USAGE ON SCHEMA "auth" TO "supabase_admin";
GRANT CREATE ON SCHEMA "auth" TO "supabase_admin";
GRANT USAGE ON SCHEMA "auth" TO "anon";
GRANT USAGE ON SCHEMA "auth" TO "authenticated";
GRANT USAGE ON SCHEMA "auth" TO "service_role";
GRANT USAGE ON SCHEMA "auth" TO "supabase_auth_admin";
GRANT CREATE ON SCHEMA "auth" TO "supabase_auth_admin";
GRANT USAGE ON SCHEMA "auth" TO "dashboard_user";
GRANT CREATE ON SCHEMA "auth" TO "dashboard_user";
GRANT USAGE ON SCHEMA "auth" TO "postgres";
REVOKE ALL ON SCHEMA "private" FROM PUBLIC;
GRANT USAGE ON SCHEMA "private" TO "postgres";
GRANT CREATE ON SCHEMA "private" TO "postgres";
GRANT USAGE ON SCHEMA "private" TO "authenticated";
GRANT USAGE ON SCHEMA "private" TO "service_role";
GRANT USAGE ON SCHEMA "private" TO "monitoria_mcp_readonly";
REVOKE ALL ON SCHEMA "public" FROM PUBLIC;
GRANT USAGE ON SCHEMA "public" TO "pg_database_owner";
GRANT CREATE ON SCHEMA "public" TO "pg_database_owner";
GRANT USAGE ON SCHEMA "public" TO PUBLIC;
GRANT USAGE ON SCHEMA "public" TO "postgres";
GRANT USAGE ON SCHEMA "public" TO "anon";
GRANT USAGE ON SCHEMA "public" TO "authenticated";
GRANT USAGE ON SCHEMA "public" TO "service_role";
GRANT USAGE ON SCHEMA "public" TO "monitoria_mcp_readonly";
GRANT USAGE ON SCHEMA "public" TO "supabase_auth_admin";
CREATE SCHEMA IF NOT EXISTS "auth";
CREATE SCHEMA IF NOT EXISTS "extensions";
CREATE SCHEMA IF NOT EXISTS "graphql";
CREATE SCHEMA IF NOT EXISTS "graphql_public";
CREATE SCHEMA IF NOT EXISTS "public";
CREATE SCHEMA IF NOT EXISTS "realtime";
CREATE SCHEMA IF NOT EXISTS "storage";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT SELECT ON SEQUENCES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT UPDATE ON SEQUENCES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT USAGE ON SEQUENCES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT SELECT ON SEQUENCES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT UPDATE ON SEQUENCES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT USAGE ON SEQUENCES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT SELECT ON SEQUENCES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT UPDATE ON SEQUENCES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT USAGE ON SEQUENCES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT SELECT ON SEQUENCES TO "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT UPDATE ON SEQUENCES TO "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT USAGE ON SEQUENCES TO "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT EXECUTE ON FUNCTIONS TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT EXECUTE ON FUNCTIONS TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT EXECUTE ON FUNCTIONS TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT EXECUTE ON FUNCTIONS TO "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT INSERT ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT SELECT ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT UPDATE ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT DELETE ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT TRUNCATE ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT REFERENCES ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT TRIGGER ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT MAINTAIN ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT INSERT ON TABLES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT SELECT ON TABLES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT UPDATE ON TABLES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT DELETE ON TABLES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT TRUNCATE ON TABLES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT REFERENCES ON TABLES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT TRIGGER ON TABLES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT MAINTAIN ON TABLES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT INSERT ON TABLES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT SELECT ON TABLES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT UPDATE ON TABLES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT DELETE ON TABLES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT TRUNCATE ON TABLES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT REFERENCES ON TABLES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT TRIGGER ON TABLES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT MAINTAIN ON TABLES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT INSERT ON TABLES TO "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT SELECT ON TABLES TO "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT UPDATE ON TABLES TO "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT DELETE ON TABLES TO "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT TRUNCATE ON TABLES TO "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT REFERENCES ON TABLES TO "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT TRIGGER ON TABLES TO "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT MAINTAIN ON TABLES TO "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "storage" GRANT SELECT ON SEQUENCES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "storage" GRANT UPDATE ON SEQUENCES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "storage" GRANT USAGE ON SEQUENCES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "storage" GRANT SELECT ON SEQUENCES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "storage" GRANT UPDATE ON SEQUENCES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "storage" GRANT USAGE ON SEQUENCES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "storage" GRANT SELECT ON SEQUENCES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "storage" GRANT UPDATE ON SEQUENCES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "storage" GRANT USAGE ON SEQUENCES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "storage" GRANT SELECT ON SEQUENCES TO "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "storage" GRANT UPDATE ON SEQUENCES TO "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "storage" GRANT USAGE ON SEQUENCES TO "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "storage" GRANT EXECUTE ON FUNCTIONS TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "storage" GRANT EXECUTE ON FUNCTIONS TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "storage" GRANT EXECUTE ON FUNCTIONS TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "storage" GRANT EXECUTE ON FUNCTIONS TO "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "storage" GRANT INSERT ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "storage" GRANT SELECT ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "storage" GRANT UPDATE ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "storage" GRANT DELETE ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "storage" GRANT TRUNCATE ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "storage" GRANT REFERENCES ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "storage" GRANT TRIGGER ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "storage" GRANT MAINTAIN ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "storage" GRANT INSERT ON TABLES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "storage" GRANT SELECT ON TABLES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "storage" GRANT UPDATE ON TABLES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "storage" GRANT DELETE ON TABLES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "storage" GRANT TRUNCATE ON TABLES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "storage" GRANT REFERENCES ON TABLES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "storage" GRANT TRIGGER ON TABLES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "storage" GRANT MAINTAIN ON TABLES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "storage" GRANT INSERT ON TABLES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "storage" GRANT SELECT ON TABLES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "storage" GRANT UPDATE ON TABLES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "storage" GRANT DELETE ON TABLES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "storage" GRANT TRUNCATE ON TABLES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "storage" GRANT REFERENCES ON TABLES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "storage" GRANT TRIGGER ON TABLES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "storage" GRANT MAINTAIN ON TABLES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "storage" GRANT INSERT ON TABLES TO "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "storage" GRANT SELECT ON TABLES TO "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "storage" GRANT UPDATE ON TABLES TO "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "storage" GRANT DELETE ON TABLES TO "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "storage" GRANT TRUNCATE ON TABLES TO "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "storage" GRANT REFERENCES ON TABLES TO "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "storage" GRANT TRIGGER ON TABLES TO "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "storage" GRANT MAINTAIN ON TABLES TO "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "extensions" GRANT SELECT ON SEQUENCES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "extensions" GRANT UPDATE ON SEQUENCES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "extensions" GRANT USAGE ON SEQUENCES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "extensions" GRANT EXECUTE ON FUNCTIONS TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "extensions" GRANT INSERT ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "extensions" GRANT SELECT ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "extensions" GRANT UPDATE ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "extensions" GRANT DELETE ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "extensions" GRANT TRUNCATE ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "extensions" GRANT REFERENCES ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "extensions" GRANT TRIGGER ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "extensions" GRANT MAINTAIN ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql" GRANT SELECT ON SEQUENCES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql" GRANT UPDATE ON SEQUENCES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql" GRANT USAGE ON SEQUENCES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql" GRANT SELECT ON SEQUENCES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql" GRANT UPDATE ON SEQUENCES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql" GRANT USAGE ON SEQUENCES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql" GRANT SELECT ON SEQUENCES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql" GRANT UPDATE ON SEQUENCES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql" GRANT USAGE ON SEQUENCES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql" GRANT SELECT ON SEQUENCES TO "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql" GRANT UPDATE ON SEQUENCES TO "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql" GRANT USAGE ON SEQUENCES TO "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql" GRANT EXECUTE ON FUNCTIONS TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql" GRANT EXECUTE ON FUNCTIONS TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql" GRANT EXECUTE ON FUNCTIONS TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql" GRANT EXECUTE ON FUNCTIONS TO "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql" GRANT INSERT ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql" GRANT SELECT ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql" GRANT UPDATE ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql" GRANT DELETE ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql" GRANT TRUNCATE ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql" GRANT REFERENCES ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql" GRANT TRIGGER ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql" GRANT MAINTAIN ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql" GRANT INSERT ON TABLES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql" GRANT SELECT ON TABLES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql" GRANT UPDATE ON TABLES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql" GRANT DELETE ON TABLES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql" GRANT TRUNCATE ON TABLES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql" GRANT REFERENCES ON TABLES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql" GRANT TRIGGER ON TABLES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql" GRANT MAINTAIN ON TABLES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql" GRANT INSERT ON TABLES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql" GRANT SELECT ON TABLES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql" GRANT UPDATE ON TABLES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql" GRANT DELETE ON TABLES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql" GRANT TRUNCATE ON TABLES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql" GRANT REFERENCES ON TABLES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql" GRANT TRIGGER ON TABLES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql" GRANT MAINTAIN ON TABLES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql" GRANT INSERT ON TABLES TO "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql" GRANT SELECT ON TABLES TO "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql" GRANT UPDATE ON TABLES TO "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql" GRANT DELETE ON TABLES TO "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql" GRANT TRUNCATE ON TABLES TO "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql" GRANT REFERENCES ON TABLES TO "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql" GRANT TRIGGER ON TABLES TO "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql" GRANT MAINTAIN ON TABLES TO "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql_public" GRANT SELECT ON SEQUENCES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql_public" GRANT UPDATE ON SEQUENCES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql_public" GRANT USAGE ON SEQUENCES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql_public" GRANT SELECT ON SEQUENCES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql_public" GRANT UPDATE ON SEQUENCES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql_public" GRANT USAGE ON SEQUENCES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql_public" GRANT SELECT ON SEQUENCES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql_public" GRANT UPDATE ON SEQUENCES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql_public" GRANT USAGE ON SEQUENCES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql_public" GRANT SELECT ON SEQUENCES TO "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql_public" GRANT UPDATE ON SEQUENCES TO "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql_public" GRANT USAGE ON SEQUENCES TO "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql_public" GRANT EXECUTE ON FUNCTIONS TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql_public" GRANT EXECUTE ON FUNCTIONS TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql_public" GRANT EXECUTE ON FUNCTIONS TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql_public" GRANT EXECUTE ON FUNCTIONS TO "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql_public" GRANT INSERT ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql_public" GRANT SELECT ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql_public" GRANT UPDATE ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql_public" GRANT DELETE ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql_public" GRANT TRUNCATE ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql_public" GRANT REFERENCES ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql_public" GRANT TRIGGER ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql_public" GRANT MAINTAIN ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql_public" GRANT INSERT ON TABLES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql_public" GRANT SELECT ON TABLES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql_public" GRANT UPDATE ON TABLES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql_public" GRANT DELETE ON TABLES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql_public" GRANT TRUNCATE ON TABLES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql_public" GRANT REFERENCES ON TABLES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql_public" GRANT TRIGGER ON TABLES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql_public" GRANT MAINTAIN ON TABLES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql_public" GRANT INSERT ON TABLES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql_public" GRANT SELECT ON TABLES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql_public" GRANT UPDATE ON TABLES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql_public" GRANT DELETE ON TABLES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql_public" GRANT TRUNCATE ON TABLES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql_public" GRANT REFERENCES ON TABLES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql_public" GRANT TRIGGER ON TABLES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql_public" GRANT MAINTAIN ON TABLES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql_public" GRANT INSERT ON TABLES TO "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql_public" GRANT SELECT ON TABLES TO "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql_public" GRANT UPDATE ON TABLES TO "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql_public" GRANT DELETE ON TABLES TO "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql_public" GRANT TRUNCATE ON TABLES TO "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql_public" GRANT REFERENCES ON TABLES TO "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql_public" GRANT TRIGGER ON TABLES TO "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "graphql_public" GRANT MAINTAIN ON TABLES TO "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "public" GRANT SELECT ON SEQUENCES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "public" GRANT UPDATE ON SEQUENCES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "public" GRANT USAGE ON SEQUENCES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "public" GRANT SELECT ON SEQUENCES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "public" GRANT UPDATE ON SEQUENCES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "public" GRANT USAGE ON SEQUENCES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "public" GRANT SELECT ON SEQUENCES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "public" GRANT UPDATE ON SEQUENCES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "public" GRANT USAGE ON SEQUENCES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "public" GRANT SELECT ON SEQUENCES TO "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "public" GRANT UPDATE ON SEQUENCES TO "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "public" GRANT USAGE ON SEQUENCES TO "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "public" GRANT EXECUTE ON FUNCTIONS TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "public" GRANT EXECUTE ON FUNCTIONS TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "public" GRANT EXECUTE ON FUNCTIONS TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "public" GRANT EXECUTE ON FUNCTIONS TO "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "public" GRANT INSERT ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "public" GRANT SELECT ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "public" GRANT UPDATE ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "public" GRANT DELETE ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "public" GRANT TRUNCATE ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "public" GRANT REFERENCES ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "public" GRANT TRIGGER ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "public" GRANT MAINTAIN ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "public" GRANT INSERT ON TABLES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "public" GRANT SELECT ON TABLES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "public" GRANT UPDATE ON TABLES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "public" GRANT DELETE ON TABLES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "public" GRANT TRUNCATE ON TABLES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "public" GRANT REFERENCES ON TABLES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "public" GRANT TRIGGER ON TABLES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "public" GRANT MAINTAIN ON TABLES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "public" GRANT INSERT ON TABLES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "public" GRANT SELECT ON TABLES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "public" GRANT UPDATE ON TABLES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "public" GRANT DELETE ON TABLES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "public" GRANT TRUNCATE ON TABLES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "public" GRANT REFERENCES ON TABLES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "public" GRANT TRIGGER ON TABLES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "public" GRANT MAINTAIN ON TABLES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "public" GRANT INSERT ON TABLES TO "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "public" GRANT SELECT ON TABLES TO "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "public" GRANT UPDATE ON TABLES TO "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "public" GRANT DELETE ON TABLES TO "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "public" GRANT TRUNCATE ON TABLES TO "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "public" GRANT REFERENCES ON TABLES TO "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "public" GRANT TRIGGER ON TABLES TO "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "public" GRANT MAINTAIN ON TABLES TO "service_role";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "realtime" GRANT SELECT ON SEQUENCES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "realtime" GRANT UPDATE ON SEQUENCES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "realtime" GRANT USAGE ON SEQUENCES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "realtime" GRANT SELECT ON SEQUENCES TO "dashboard_user";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "realtime" GRANT UPDATE ON SEQUENCES TO "dashboard_user";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "realtime" GRANT USAGE ON SEQUENCES TO "dashboard_user";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "realtime" GRANT EXECUTE ON FUNCTIONS TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "realtime" GRANT EXECUTE ON FUNCTIONS TO "dashboard_user";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "realtime" GRANT INSERT ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "realtime" GRANT SELECT ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "realtime" GRANT UPDATE ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "realtime" GRANT DELETE ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "realtime" GRANT TRUNCATE ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "realtime" GRANT REFERENCES ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "realtime" GRANT TRIGGER ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "realtime" GRANT MAINTAIN ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "realtime" GRANT INSERT ON TABLES TO "dashboard_user";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "realtime" GRANT SELECT ON TABLES TO "dashboard_user";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "realtime" GRANT UPDATE ON TABLES TO "dashboard_user";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "realtime" GRANT DELETE ON TABLES TO "dashboard_user";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "realtime" GRANT TRUNCATE ON TABLES TO "dashboard_user";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "realtime" GRANT REFERENCES ON TABLES TO "dashboard_user";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "realtime" GRANT TRIGGER ON TABLES TO "dashboard_user";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin" IN SCHEMA "realtime" GRANT MAINTAIN ON TABLES TO "dashboard_user";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_auth_admin" IN SCHEMA "auth" GRANT SELECT ON SEQUENCES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_auth_admin" IN SCHEMA "auth" GRANT UPDATE ON SEQUENCES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_auth_admin" IN SCHEMA "auth" GRANT USAGE ON SEQUENCES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_auth_admin" IN SCHEMA "auth" GRANT SELECT ON SEQUENCES TO "dashboard_user";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_auth_admin" IN SCHEMA "auth" GRANT UPDATE ON SEQUENCES TO "dashboard_user";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_auth_admin" IN SCHEMA "auth" GRANT USAGE ON SEQUENCES TO "dashboard_user";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_auth_admin" IN SCHEMA "auth" GRANT EXECUTE ON FUNCTIONS TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_auth_admin" IN SCHEMA "auth" GRANT EXECUTE ON FUNCTIONS TO "dashboard_user";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_auth_admin" IN SCHEMA "auth" GRANT INSERT ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_auth_admin" IN SCHEMA "auth" GRANT SELECT ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_auth_admin" IN SCHEMA "auth" GRANT UPDATE ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_auth_admin" IN SCHEMA "auth" GRANT DELETE ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_auth_admin" IN SCHEMA "auth" GRANT TRUNCATE ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_auth_admin" IN SCHEMA "auth" GRANT REFERENCES ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_auth_admin" IN SCHEMA "auth" GRANT TRIGGER ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_auth_admin" IN SCHEMA "auth" GRANT MAINTAIN ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_auth_admin" IN SCHEMA "auth" GRANT INSERT ON TABLES TO "dashboard_user";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_auth_admin" IN SCHEMA "auth" GRANT SELECT ON TABLES TO "dashboard_user";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_auth_admin" IN SCHEMA "auth" GRANT UPDATE ON TABLES TO "dashboard_user";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_auth_admin" IN SCHEMA "auth" GRANT DELETE ON TABLES TO "dashboard_user";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_auth_admin" IN SCHEMA "auth" GRANT TRUNCATE ON TABLES TO "dashboard_user";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_auth_admin" IN SCHEMA "auth" GRANT REFERENCES ON TABLES TO "dashboard_user";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_auth_admin" IN SCHEMA "auth" GRANT TRIGGER ON TABLES TO "dashboard_user";
ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_auth_admin" IN SCHEMA "auth" GRANT MAINTAIN ON TABLES TO "dashboard_user";

CREATE OR REPLACE FUNCTION public.expire_assistant_reservations()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_released integer;
begin
  perform private.require_monitoria_service_role();
  update public.assistant_usage_events set status='released',released_at=now(),release_reason='reservation_timeout',reservation_expires_at=null
  where status='reserved' and reservation_expires_at<=now();
  get diagnostics v_released=row_count;
  return jsonb_build_object('success',true,'releasedReservations',v_released);
end;
$function$
;
CREATE OR REPLACE FUNCTION public.process_assistant_credit_expirations()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_purchase public.assistant_credit_purchases%rowtype;
  v_expired integer:=0;
  v_consumed integer:=0;
begin
  perform private.require_monitoria_service_role();
  for v_purchase in select p.* from public.assistant_credit_purchases p where p.status='active' and p.valid_until<=now() for update
  loop
    if v_purchase.remaining_interactions>0 then
      insert into public.assistant_credit_ledger(organization_id,purchase_id,delta_interactions,reason,balance_after)
      values(v_purchase.organization_id,v_purchase.id,-v_purchase.remaining_interactions,'assistant_credit_pack_expired',0);
    end if;
    update public.assistant_credit_purchases set remaining_interactions=0,status='expired',expired_at=now() where id=v_purchase.id;
    v_expired:=v_expired+1;
  end loop;
  update public.assistant_credit_purchases set status='consumed',consumed_at=coalesce(consumed_at,now()) where status='active' and remaining_interactions=0;
  get diagnostics v_consumed=row_count;
  return jsonb_build_object('success',true,'expiredPurchases',v_expired,'consumedPurchases',v_consumed);
end;
$function$
;

revoke all on function public.expire_assistant_reservations() from public,anon,authenticated;grant execute on function public.expire_assistant_reservations() to service_role;
revoke all on function public.process_assistant_credit_expirations() from public,anon,authenticated;grant execute on function public.process_assistant_credit_expirations() to service_role;
