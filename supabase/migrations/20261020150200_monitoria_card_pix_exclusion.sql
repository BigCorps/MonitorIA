-- Prevent two simultaneously payable methods for the same MonitorIA invoice.
-- The checkout creator already rejects active Pix; this also protects the existing
-- Pix creation path when a card checkout was opened first.
create or replace function private.prevent_monitoria_pix_when_card_pending()
returns trigger language plpgsql security definer set search_path='' as $$
begin
 if new.status = 'pending'
  and exists (
    select 1 from public.billing_card_payments card
    where card.invoice_id = new.invoice_id
      and card.status in ('pending','manual_review','reconciliation_required')
      and (card.transaction_nsu is not null or card.expires_at > now())
  ) then
  raise exception 'card_payment_in_progress';
 end if;
 return new;
end;
$$;
drop trigger if exists monitoria_pix_card_exclusion on public.billing_pix_payments;
create trigger monitoria_pix_card_exclusion
before insert or update of status on public.billing_pix_payments
for each row execute function private.prevent_monitoria_pix_when_card_pending();
revoke all on function private.prevent_monitoria_pix_when_card_pending() from public,anon,authenticated;

-- Late Banco Inter settlement must not extend camera entitlement after the same
-- invoice was paid through InfinitePay. Raising rolls back all Pix side effects
-- in the same transaction; finance can reconcile/refund the duplicate externally.
create or replace function private.prevent_monitoria_pix_confirmation_after_card()
returns trigger language plpgsql security definer set search_path='' as $$
begin
 if new.status = 'confirmed' and old.status is distinct from 'confirmed'
   and exists (
     select 1 from public.billing_card_payments card
     join public.billing_invoices invoice on invoice.id=card.invoice_id
     where card.invoice_id=new.invoice_id
       and card.status='confirmed'
       and invoice.status='paid'
   ) then
   raise exception 'invoice_already_paid_by_card';
 end if;
 return new;
end;
$$;
drop trigger if exists monitoria_pix_late_card_confirmation on public.billing_pix_payments;
create trigger monitoria_pix_late_card_confirmation
before update of status on public.billing_pix_payments
for each row execute function private.prevent_monitoria_pix_confirmation_after_card();
revoke all on function private.prevent_monitoria_pix_confirmation_after_card() from public,anon,authenticated;
