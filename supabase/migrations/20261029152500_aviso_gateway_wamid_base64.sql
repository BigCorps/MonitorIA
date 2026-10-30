BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='20s';
-- Signed gateway proof must accept real WhatsApp wamid including base64 = + /.
-- The external gateway already enforces idempotent provider posting.
DO $patch$
DECLARE definition text; old_pattern text:='^[A-Za-z0-9._:-]{1,200}$';
 new_pattern text:='^[A-Za-z0-9._:/+=-]{1,200}$';
BEGIN
 SELECT pg_get_functiondef(p.oid) INTO definition FROM pg_proc p
 JOIN pg_namespace n ON n.oid=p.pronamespace
 WHERE n.nspname='public' AND p.proname='aviso_gateway_apply_result';
 IF definition IS NULL OR (length(definition)-length(replace(definition,old_pattern,'')))/length(old_pattern)<>1
 THEN RAISE EXCEPTION 'aviso_gateway_apply_result_wamid_source_drift'; END IF;
 EXECUTE replace(definition,old_pattern,new_pattern);
END $patch$;
COMMIT;