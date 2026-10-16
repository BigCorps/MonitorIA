-- Keep one verified SMS/WhatsApp phone per Auth user across organizations.
-- No credit, notification, RLS or runtime flag changes. Existing consents remain intact.
CREATE OR REPLACE FUNCTION private.aviso_phone_one_number_per_login()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET lock_timeout='2s'
AS $$
BEGIN
  IF NEW.revoked_at IS NOT NULL OR NEW.channel NOT IN ('sms', 'whatsapp') THEN
    RETURN NEW;
  END IF;
  PERFORM private.require_monitoria_service_role();
  -- Serialize concurrent enrollments for the same login. The enrollment RPC
  -- already takes this lock; the trigger is the authoritative final guard.
  PERFORM pg_advisory_xact_lock(hashtextextended('aviso-phone-user:' || NEW.user_id::text, 0));
  IF EXISTS (
    SELECT 1 FROM public.aviso_recipient_consents existing
    WHERE existing.user_id = NEW.user_id
      AND existing.id IS DISTINCT FROM NEW.id
      AND existing.revoked_at IS NULL
      AND existing.channel IN ('sms', 'whatsapp')
      AND existing.phone_e164 <> NEW.phone_e164
  ) THEN
    RAISE EXCEPTION 'aviso_phone_change_requires_revocation' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.aviso_phone_one_number_per_login()
  FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS aviso_phone_one_number_per_login
  ON public.aviso_recipient_consents;
CREATE TRIGGER aviso_phone_one_number_per_login
BEFORE INSERT OR UPDATE OF phone_e164, revoked_at, channel
ON public.aviso_recipient_consents
FOR EACH ROW EXECUTE FUNCTION private.aviso_phone_one_number_per_login();
