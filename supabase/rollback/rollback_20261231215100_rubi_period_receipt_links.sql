-- Restore the v2 web client first. Keep the version ledger, current reservations,
-- legacy write guards and expiry cascades. No fiscal records are changed.
set local lock_timeout='2s';
revoke execute on function public.rubi_period_human_review_v3(uuid,uuid,uuid,uuid,uuid,text,uuid,uuid,uuid,date,timestamptz,timestamptz,text,text,integer,text,integer,integer,integer,text[],boolean) from service_role;
