-- MonitorIA Avisos: prepare an empty, service-only SMS/WhatsApp consent registry.
-- Does NOT verify telephone ownership, send messages, enable rules, change wallet
-- functions or unlock any provider. Proof of a verified phone must be supplied
-- by a separately reviewed challenge/response endpoint before insertion.
CREATE TABLE IF NOT EXISTS public.aviso_recipient_consents (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
 user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
 channel text NOT NULL CHECK (channel IN ('sms','whatsapp')),
 phone_e164 text NOT NULL CHECK (phone_e164 ~ '^55[1-9][0-9]{9,10}$'),
 consent_version integer NOT NULL CHECK (consent_version > 0),
 consent_source text NOT NULL CHECK (length(consent_source) BETWEEN 4 AND 100),
 consented_at timestamptz NOT NULL,
 phone_verified_at timestamptz NOT NULL,
 revoked_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE (organization_id,user_id,channel,phone_e164)
);
CREATE INDEX IF NOT EXISTS aviso_recipient_consents_lookup_idx
 ON public.aviso_recipient_consents(organization_id,user_id,channel)
 WHERE revoked_at IS NULL;
ALTER TABLE public.aviso_recipient_consents ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.aviso_recipient_consents FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE ON public.aviso_recipient_consents TO service_role;

-- No clients can supply consent claims; only a trusted backend can record
-- a confirmed challenge. Membership and immutable identity are rechecked in DB.
CREATE OR REPLACE FUNCTION private.aviso_verified_recipient_integrity()
RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
 IF TG_OP='UPDATE' AND OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL
    AND (to_jsonb(NEW)-'revoked_at')=(to_jsonb(OLD)-'revoked_at')
 THEN RETURN NEW; END IF;
 IF TG_OP='UPDATE' AND (
     NEW.organization_id IS DISTINCT FROM OLD.organization_id
     OR NEW.user_id IS DISTINCT FROM OLD.user_id
     OR NEW.channel IS DISTINCT FROM OLD.channel
     OR NEW.phone_e164 IS DISTINCT FROM OLD.phone_e164
     OR NEW.phone_verified_at IS DISTINCT FROM OLD.phone_verified_at
     OR NEW.consented_at IS DISTINCT FROM OLD.consented_at
     OR NEW.consent_source IS DISTINCT FROM OLD.consent_source
 ) THEN RAISE EXCEPTION 'aviso_consent_identity_immutable' USING ERRCODE='23514'; END IF;
 IF NOT EXISTS (SELECT 1 FROM public.organization_members
     WHERE organization_id=NEW.organization_id AND user_id=NEW.user_id)
 THEN RAISE EXCEPTION 'aviso_consent_outside_organization' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END; $$;
DROP TRIGGER IF EXISTS aviso_verified_recipient_integrity ON public.aviso_recipient_consents;
CREATE TRIGGER aviso_verified_recipient_integrity
 BEFORE INSERT OR UPDATE ON public.aviso_recipient_consents
 FOR EACH ROW EXECUTE FUNCTION private.aviso_verified_recipient_integrity();
REVOKE ALL ON FUNCTION private.aviso_verified_recipient_integrity() FROM PUBLIC,anon,authenticated;
