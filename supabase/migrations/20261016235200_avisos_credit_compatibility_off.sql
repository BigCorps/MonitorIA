-- Install audited compatibility between Avalos notification holds and the existing Pesquisa IA wallet.
-- No new wallet, credit purchase, runtime switch, cron or customer message.
-- This change is conditional on the exact original financial function digests
-- checked in the following source preflight; unexpected function versions fail closed.
DO $off$
BEGIN
 IF to_regclass('public.aviso_dispatches') IS NULL
 OR to_regclass('private.aviso_outbox') IS NULL
 OR to_regprocedure('public.aviso_claim()') IS NULL
 THEN RAISE EXCEPTION 'aviso_credit_backend_missing'; END IF;
 IF (SELECT count(*) FROM public.aviso_dispatches)>0
 THEN RAISE EXCEPTION 'aviso_existing_receipts_review_required'; END IF;
 IF COALESCE((SELECT delivery_enabled OR paid_enabled OR global_daily_limit<>0 FROM private.aviso_runtime WHERE singleton),true)
 THEN RAISE EXCEPTION 'aviso_delivery_not_off'; END IF;
END $off$;


-- Selective ledger guard: existing assistant reservations are unaffected.
-- Never lock a dispatch from this trigger: dispatch validation locks the ledger
-- after its own row, so taking the inverse lock order would deadlock.
create or replace function private.guard_aviso_credit_transition()
returns trigger language plpgsql set search_path='' as $$
declare receipt public.aviso_dispatches%rowtype;
begin
 select * into receipt from public.aviso_dispatches where credit_usage_event_id=old.id;
 if not found then return new; end if;
 if new.id is distinct from old.id or new.organization_id is distinct from old.organization_id or
    new.request_key is distinct from old.request_key or
    new.allowance_id is distinct from old.allowance_id or new.purchase_id is distinct from old.purchase_id or
    new.consumption_source is distinct from old.consumption_source or
    (old.status in ('completed','released') and new.status is distinct from old.status)
 then raise exception 'aviso_credit_history_immutable' using errcode='23514'; end if;
 -- Unknown provider acknowledgement is never refunded by reservation expiry.
 if new.status='released' and receipt.status in ('sending','accepted','delivered','manual_review') then
   raise exception 'aviso_credit_reconciliation_required' using errcode='23514';
 end if;
 if new.status='completed' and old.status='reserved' and
    (receipt.financial_hold_at is null or receipt.status not in ('sending','manual_review')) then
   raise exception 'aviso_completion_requires_send_hold' using errcode='23514'; end if;
 return new;
end; $$;
drop trigger if exists guard_aviso_credit_transition on public.assistant_usage_events;
create trigger guard_aviso_credit_transition before update on public.assistant_usage_events
 for each row execute function private.guard_aviso_credit_transition();
revoke all on function private.guard_aviso_credit_transition() from public,anon,authenticated;

-- Refuse to overwrite a shared contract that advanced since this review.
-- Reapplication accepts the exact corrected bodies; permissions stay unchanged.
do $preflight$
begin
 if not exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='private' and p.proname='reserve_assistant_interaction' and p.oid=to_regprocedure('private.reserve_assistant_interaction(uuid,text,uuid,uuid,uuid,jsonb)') and p.prosecdef and p.provolatile='v' and md5(p.prosrc) in ('b71e378c33fa90d233eccc5907eccd55','ab0205df4e7c65fe09320f8e54245c26')) then raise exception 'assistant_contract_drift:private.reserve_assistant_interaction' using errcode='23514'; end if;
 if not exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='private' and p.proname='assistant_balance_snapshot' and p.oid=to_regprocedure('private.assistant_balance_snapshot(uuid)') and p.prosecdef and p.provolatile='s' and md5(p.prosrc) in ('223654649897263e00233088d826a33f','a994e94abdc1e007b450fbd1e6ec15af')) then raise exception 'assistant_contract_drift:private.assistant_balance_snapshot' using errcode='23514'; end if;
 if not exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='private' and p.proname='complete_assistant_interaction' and p.oid=to_regprocedure('private.complete_assistant_interaction(uuid,uuid,text,integer,integer,numeric,jsonb)') and p.prosecdef and p.provolatile='v' and md5(p.prosrc) in ('b2d6e64ea4698bf676a41dbd4bc74cb2','bd9d27139dd52ab60bc2ae91fde27042')) then raise exception 'assistant_contract_drift:private.complete_assistant_interaction' using errcode='23514'; end if;
 if not exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='private' and p.proname='release_assistant_interaction' and p.oid=to_regprocedure('private.release_assistant_interaction(uuid,text,jsonb)') and p.prosecdef and p.provolatile='v' and md5(p.prosrc) in ('d4e699e5120f06c39d41146eb55df1db','0579051fb7a8be8e4780c92a0429d243')) then raise exception 'assistant_contract_drift:private.release_assistant_interaction' using errcode='23514'; end if;
 if not exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='expire_assistant_reservations' and p.oid=to_regprocedure('public.expire_assistant_reservations()') and p.prosecdef and p.provolatile='v' and md5(p.prosrc) in ('a5da8df21d55d8b1b71d08180a61aad6','3c75a7b966548d96f1f70c60745ac896')) then raise exception 'assistant_contract_drift:public.expire_assistant_reservations' using errcode='23514'; end if;
 if not exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='process_assistant_credit_expirations' and p.oid=to_regprocedure('public.process_assistant_credit_expirations()') and p.prosecdef and p.provolatile='v' and md5(p.prosrc) in ('9f6c927cf77bf6d1f0a263c2f788c8b8','59ed25ce487c6326e667b1f9550d1c5e')) then raise exception 'assistant_contract_drift:public.process_assistant_credit_expirations' using errcode='23514'; end if;
end; $preflight$;

-- Current shared contracts retained; only linked Avisos send holds change expiry semantics.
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
      and (usage_event.reservation_expires_at > now() or private.aviso_credit_is_held(usage_event.id));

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
      and (usage_event.reservation_expires_at > now() or private.aviso_credit_is_held(usage_event.id));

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
        and (usage_event.reservation_expires_at > now() or private.aviso_credit_is_held(usage_event.id))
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
        and (usage_event.reservation_expires_at > now() or private.aviso_credit_is_held(usage_event.id))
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
  v_aviso_hold_at timestamptz;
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

  -- Only an existing server-validated send hold may settle after its original expiry.
  select d.financial_hold_at into v_aviso_hold_at from public.aviso_dispatches d
   where d.credit_usage_event_id=v_usage.id and d.status in ('sending','manual_review');
  if v_usage.reservation_expires_at <= now() and v_aviso_hold_at is null then
    v_release_reason := 'reservation_expired';
  elsif v_usage.allowance_id is not null then
    select allowance.*
      into v_allowance
    from public.assistant_allowances allowance
    where allowance.id = v_usage.allowance_id
    for update;

    if not found
       or v_allowance.period_end <= coalesce(v_aviso_hold_at, now())
       or v_allowance.expires_at <= coalesce(v_aviso_hold_at, now())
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
       or v_purchase.valid_until <= coalesce(v_aviso_hold_at, now())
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

    if not found then raise exception 'assistant_release_not_persisted' using errcode='23514'; end if;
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

  if not found then raise exception 'assistant_completion_not_persisted' using errcode='23514'; end if;
  return jsonb_build_object(
    'success', true,
    'usageEventId', v_usage.id,
    'duplicate', false,
    'balance', private.assistant_balance_snapshot(v_usage.organization_id)
  );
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
  -- Serialize with send claim/completion, then inspect the committed receipt.
  perform 1 from public.assistant_usage_events where id=p_usage_event_id for update;
  if private.aviso_credit_is_held(p_usage_event_id) then return false; end if;
  update public.assistant_usage_events set status='released',released_at=now(),release_reason=left(coalesce(p_reason,'request_failed'),160),reservation_expires_at=null,metadata=metadata||coalesce(p_metadata,'{}'::jsonb)
  where id=p_usage_event_id and status='reserved';
  return found;
end;
$function$
;
CREATE OR REPLACE FUNCTION public.expire_assistant_reservations()
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
declare v_id uuid; v_changed integer; v_released integer:=0;
begin
 perform private.require_monitoria_service_role();
 -- Lock each reservation, then re-read its hold in a fresh statement. A claim
 -- committed while this worker waited must not be released by an old snapshot.
 for v_id in select id from public.assistant_usage_events
   where status='reserved' and reservation_expires_at<=now() order by id for update
 loop
   if private.aviso_credit_is_held(v_id) then continue; end if;
   update public.assistant_usage_events set status='released',released_at=now(),
     release_reason='reservation_timeout',reservation_expires_at=null
    where id=v_id and status='reserved' and reservation_expires_at<=now();
   get diagnostics v_changed=row_count;
   v_released:=v_released+v_changed;
 end loop;
 return jsonb_build_object('success',true,'releasedReservations',v_released);
end;
$function$;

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
    -- Fresh check AFTER obtaining the funding lock, not a stale candidate predicate.
    -- Expired funds remain unavailable to new reservations; only the old hold can settle.
    if exists(select 1 from public.assistant_usage_events u where u.purchase_id=v_purchase.id
      and u.status='reserved' and private.aviso_credit_is_held(u.id)) then continue; end if;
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
