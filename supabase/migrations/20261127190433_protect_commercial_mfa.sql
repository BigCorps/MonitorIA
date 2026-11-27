-- The earlier MFA migration only applied to tables present at the time.
create policy protect_subscriptions_mfa_read on public.protect_subscriptions
  as restrictive for select to authenticated using ((select public.current_session_meets_mfa_policy()));
create policy protect_orders_mfa_read on public.protect_orders
  as restrictive for select to authenticated using ((select public.current_session_meets_mfa_policy()));
create policy protect_order_sites_mfa_read on public.protect_order_sites
  as restrictive for select to authenticated using ((select public.current_session_meets_mfa_policy()));
