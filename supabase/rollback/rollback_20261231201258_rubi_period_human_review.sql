-- Disable the feature, keeping the audit rows and their deletion cascades.
-- Restore the previous web revision first. No changes to events or receipts.
set local lock_timeout='2s';
revoke execute on function public.rubi_period_human_review_v1(uuid,uuid,uuid,uuid,uuid,text,uuid,uuid,uuid,date,timestamptz,timestamptz,text,text,integer,text,integer) from service_role;
revoke all on private.rubi_period_human_reviews from service_role;
