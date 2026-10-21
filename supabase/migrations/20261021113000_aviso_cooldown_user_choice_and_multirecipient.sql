-- General-availability duplicate safety:
-- Allow an owner to choose 0 minutes when distinct legitimate events are frequent.
-- Do not prevent multiple separately opted-in recipients receiving the SAME event.
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='45s';
ALTER TABLE public.aviso_rules DROP CONSTRAINT IF EXISTS aviso_rules_cooldown_minutes_check;
ALTER TABLE public.aviso_rules ADD CONSTRAINT aviso_rules_cooldown_minutes_check
  CHECK (cooldown_minutes BETWEEN 0 AND 1440);
DO $fix$
DECLARE src text; from_token text; to_token text;
BEGIN
 SELECT pg_get_functiondef('public.aviso_enqueue(uuid,uuid,uuid)'::regprocedure) INTO src;
 from_token:='if NOT (r.alert_code=''probable_child'' AND r.channel=''push'')';
 to_token:='if r.cooldown_minutes>0 AND NOT (r.alert_code=''probable_child'' AND r.channel=''push'')';
 IF strpos(src,from_token)>0 THEN
   src:=replace(src,from_token,to_token);
 ELSIF strpos(src,to_token)=0 THEN
   RAISE EXCEPTION 'cooldown_conditional_source_drift';
 END IF;
 from_token:='and created_at>clock_timestamp()-make_interval(mins=>r.cooldown_minutes)';
 to_token:='and created_at>clock_timestamp()-make_interval(mins=>r.cooldown_minutes)
   and NOT (source_kind=r.source_kind AND source_id=p_source)';
 IF strpos(src,'and NOT (source_kind=r.source_kind AND source_id=p_source)')=0 THEN
   IF strpos(src,from_token)=0 THEN RAISE EXCEPTION 'recipient_cooldown_source_drift'; END IF;
   src:=replace(src,from_token,to_token);
 END IF;
 EXECUTE src;
END $fix$;
COMMIT;