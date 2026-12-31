-- Restore the v1 web client first. Disable only its successor, preserving the
-- shared validator, audit history, expiration and the legacy write guard.
set local lock_timeout='2s';
revoke execute on function public.rubi_period_human_review_v2(uuid,uuid,uuid,uuid,uuid,text,uuid,uuid,uuid,date,timestamptz,timestamptz,text,text,integer,text,integer,integer,integer) from service_role;
