-- Offer probable-child triage via WhatsApp only after a VERIFIED recipient opt-in.
-- No recipient creation, consent backfill, credit adjustment, or retroactive dispatch.
-- One item per eligible analyzed EVENT; human review remains mandatory.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '45s';

-- Previously push-only. SMS remains prohibited; all existing push rules stay valid.
ALTER TABLE public.aviso_rules
  DROP CONSTRAINT aviso_probable_child_push_only;
ALTER TABLE public.aviso_rules
  ADD CONSTRAINT aviso_probable_child_push_or_whatsapp
  CHECK (alert_code <> 'probable_child' OR channel IN ('push', 'whatsapp'));

-- Patch the installed RPCs with exact semantic anchors and fail closed on drift.
-- CREATE OR REPLACE retains the functions' existing grants, role checks,
-- SECURITY DEFINER and search_path settings; do not loosen these invariants.
DO $migration$
DECLARE
  definition text;
  needle text;
  replacement text;
BEGIN
  definition := pg_get_functiondef(
    'public.aviso_create_and_activate_self(uuid,text,text,text,uuid,text,text,integer,integer)'::regprocedure
  );
  needle := $needle$(p_code='probable_child' AND p_channel<>'push')$needle$;
  replacement := $replacement$(p_code='probable_child' AND p_channel='sms')$replacement$;
  IF (length(definition) - length(replace(definition, needle, ''))) / length(needle) <> 1
  THEN RAISE EXCEPTION 'aviso_child_whatsapp_create_guard_mismatch'; END IF;
  EXECUTE replace(definition, needle, replacement);

  definition := pg_get_functiondef(
    'private.aviso_materialize_probable_children(integer)'::regprocedure
  );
  needle := $needle$r.channel='push' AND r.status='active'$needle$;
  replacement := $replacement$r.channel IN ('push','whatsapp') AND r.status='active'$replacement$;
  IF (length(definition) - length(replace(definition, needle, ''))) / length(needle) <> 1
  THEN RAISE EXCEPTION 'aviso_child_whatsapp_materializer_guard_mismatch'; END IF;
  EXECUTE replace(definition, needle, replacement);
END $migration$;

-- Deliberately retain the installed `aviso_enqueue` consent, membership,
-- purchased-credit, organization budget, daily cap, freshness, evidence,
-- channel and deduplication guards. WhatsApp child rules use cooldown=0
-- to consider each NEW qualified event; paid budgets still bound actual sends.
COMMIT;
