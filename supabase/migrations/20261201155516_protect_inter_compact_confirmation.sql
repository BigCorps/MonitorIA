-- Accept the authenticated bridge's unique completed charge reference, not a fabricated E2E ID.
CREATE OR REPLACE FUNCTION public.protect_settle_verified_pix(p_org uuid, p_order uuid, p_token uuid, p_txid text, p_amount_cents integer, p_payment_id text, p_paid_at timestamp with time zone)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  v_order public.protect_orders%rowtype;
  v_charge public.protect_pix_charges%rowtype;
begin
  select * into v_order from public.protect_orders where id=p_order and organization_id=p_org for update;
  if not found or v_order.amount_cents is distinct from p_amount_cents then return false; end if;
  select * into v_charge from public.protect_pix_charges where order_id=p_order for update;
  if not found or v_charge.txid is null or v_charge.txid is distinct from p_txid then return false; end if;
  if v_order.paid_at is not null then
    return v_charge.status='paid' and v_order.provider='pix' and v_order.provider_payment_id=p_payment_id and v_order.paid_at=p_paid_at;
  end if;
  if v_charge.status<>'pending' or p_token is null or v_charge.check_token is distinct from p_token
    or coalesce(v_charge.check_lease_until<=clock_timestamp(),true) then return false; end if;
  if p_payment_id is null or (p_payment_id !~ '^E[a-zA-Z0-9]{31}$' and not (p_txid ~ '^[a-zA-Z0-9]{26,35}$' and p_payment_id = 'inter-txid:' || p_txid)) or p_paid_at is null
    or p_paid_at<v_charge.created_at-interval '2 minutes' then raise exception 'protect_invalid_payment'; end if;
  if v_order.purpose='credits' then
    perform public.protect_apply_credit_payment(p_order,'pix',p_payment_id,p_amount_cents,p_paid_at);
  else
    perform public.protect_apply_confirmed_payment(p_order,'pix',p_payment_id,p_amount_cents,p_paid_at);
  end if;
  update public.protect_pix_charges set status='paid',copy_code=null,check_token=null,check_lease_until=null,review_reason=null
    where order_id=p_order;
  return true;
end;
$function$;

CREATE OR REPLACE FUNCTION public.protect_finish_pix_check(p_org uuid, p_order uuid, p_token uuid, p_result text)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
  if p_result is null or p_result not in ('pending','bank_unavailable','bank_mismatch','settlement_conflict','closed_unpaid') then return false; end if;
  update public.protect_pix_charges c set check_token=null,check_lease_until=null,
    check_failures=case when p_result='bank_unavailable' then least(c.check_failures+1,10) else 0 end,
    next_check_at=clock_timestamp()+case when p_result='bank_unavailable' then make_interval(mins=>least(30, 2 << least(c.check_failures,4)))
      when c.expires_at<=clock_timestamp() then interval '15 minutes' when p_result='pending' then interval '30 seconds' else interval '5 minutes' end,
    status=case when p_result='closed_unpaid' then 'closed_unpaid'
      when p_result in ('bank_mismatch','settlement_conflict') then 'review' else c.status end,
    copy_code=case when p_result='closed_unpaid' then null else c.copy_code end,
    review_reason=case when p_result in ('bank_mismatch','settlement_conflict') then p_result else null end
  from public.protect_orders o where c.order_id=p_order and o.id=c.order_id and o.organization_id=p_org
    and o.paid_at is null and c.status='pending' and c.check_token=p_token and c.check_lease_until>clock_timestamp();
  return found;
end;
$function$;
