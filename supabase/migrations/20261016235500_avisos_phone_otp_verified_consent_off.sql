-- Avisos: service-only verified mobile contact, opt-in and immediate revoke.
-- No new customer notifications/credits: enrollment only, delivery and paid remain OFF.
CREATE TABLE IF NOT EXISTS private.aviso_phone_challenges (
 id uuid PRIMARY KEY,
 organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
 user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
 phone_e164 text NOT NULL CHECK(phone_e164 ~ '^55[1-9][0-9]{9,10}$'),
 channels text[] NOT NULL CHECK(array_length(channels,1) BETWEEN 1 AND 2 AND channels <@ ARRAY['sms','whatsapp']::text[]),
 code_digest text NOT NULL CHECK(code_digest ~ '^[a-f0-9]{64}$'),
 created_at timestamptz NOT NULL DEFAULT now(),
 expires_at timestamptz NOT NULL,
 attempted_at timestamptz NOT NULL DEFAULT now(),
 verified_at timestamptz,
 attempts integer NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 5)
);
CREATE INDEX IF NOT EXISTS aviso_phone_challenges_user_recent ON private.aviso_phone_challenges(organization_id,user_id,created_at DESC);
CREATE INDEX IF NOT EXISTS aviso_phone_challenges_phone_recent ON private.aviso_phone_challenges(phone_e164,created_at DESC);
ALTER TABLE private.aviso_phone_challenges ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.aviso_phone_challenges FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.aviso_phone_begin(p_id uuid,p_org uuid,p_user uuid,p_phone text,p_channels text[],p_digest text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET lock_timeout='2s' AS $$
DECLARE v_now timestamptz:=clock_timestamp();
BEGIN
 PERFORM private.require_monitoria_service_role();
 IF p_id IS NULL OR p_org IS NULL OR p_user IS NULL OR p_phone !~ '^55[1-9][0-9]{9,10}$'
 OR p_digest !~ '^[a-f0-9]{64}$' OR array_length(p_channels,1) NOT BETWEEN 1 AND 2
 OR NOT p_channels <@ ARRAY['sms','whatsapp']::text[]
 OR array_length(ARRAY(SELECT DISTINCT x FROM unnest(p_channels) x),1) IS DISTINCT FROM array_length(p_channels,1)
 THEN RAISE EXCEPTION 'aviso_phone_invalid'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('aviso-phone-user:'||p_user::text,0));
 PERFORM pg_advisory_xact_lock(hashtextextended('aviso-phone-number:'||p_phone,0));
 IF NOT EXISTS (SELECT 1 FROM public.organization_members WHERE organization_id=p_org AND user_id=p_user)
 THEN RAISE EXCEPTION 'aviso_phone_membership_invalid'; END IF;
 IF (SELECT count(*) FROM private.aviso_phone_challenges WHERE user_id=p_user AND created_at>v_now-interval '20 minutes')>=3
 OR (SELECT count(*) FROM private.aviso_phone_challenges WHERE phone_e164=p_phone AND created_at>v_now-interval '1 day')>=8
 OR EXISTS(SELECT 1 FROM private.aviso_phone_challenges WHERE user_id=p_user AND created_at>v_now-interval '60 seconds')
 THEN RAISE EXCEPTION 'aviso_phone_rate_limited'; END IF;
 INSERT INTO private.aviso_phone_challenges(id,organization_id,user_id,phone_e164,channels,code_digest,expires_at)
 VALUES(p_id,p_org,p_user,p_phone,p_channels,p_digest,v_now+interval '10 minutes');
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.aviso_phone_begin(uuid,uuid,uuid,text,text[],text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.aviso_phone_begin(uuid,uuid,uuid,text,text[],text) TO service_role;

CREATE OR REPLACE FUNCTION public.aviso_phone_verify(p_id uuid,p_org uuid,p_user uuid,p_digest text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET lock_timeout='2s' AS $$
DECLARE v private.aviso_phone_challenges%rowtype; ch text;
BEGIN
 PERFORM private.require_monitoria_service_role();
 IF p_id IS NULL OR p_org IS NULL OR p_user IS NULL OR p_digest !~ '^[a-f0-9]{64}$' THEN RETURN false; END IF;
 SELECT * INTO v FROM private.aviso_phone_challenges WHERE id=p_id AND organization_id=p_org AND user_id=p_user FOR UPDATE;
 IF NOT FOUND OR v.verified_at IS NOT NULL OR v.expires_at<=clock_timestamp() OR v.attempts>=5
 OR NOT EXISTS(SELECT 1 FROM public.organization_members WHERE organization_id=p_org AND user_id=p_user) THEN RETURN false; END IF;
 UPDATE private.aviso_phone_challenges SET attempts=attempts+1 WHERE id=v.id;
 IF v.code_digest<>p_digest THEN RETURN false; END IF;
 UPDATE private.aviso_phone_challenges SET verified_at=clock_timestamp() WHERE id=v.id;
 FOREACH ch IN ARRAY v.channels LOOP
   UPDATE public.aviso_recipient_consents SET revoked_at=clock_timestamp()
    WHERE organization_id=p_org AND user_id=p_user AND channel=ch AND revoked_at IS NULL;
   INSERT INTO public.aviso_recipient_consents
    (organization_id,user_id,channel,phone_e164,consent_version,consent_source,consented_at,phone_verified_at,revoked_at)
    VALUES(p_org,p_user,ch,v.phone_e164,1,'avisos_phone_otp_v1',clock_timestamp(),clock_timestamp(),NULL)
    ON CONFLICT (organization_id,user_id,channel,phone_e164) DO UPDATE SET
      consent_version=EXCLUDED.consent_version,consent_source=EXCLUDED.consent_source,
      consented_at=EXCLUDED.consented_at,phone_verified_at=EXCLUDED.phone_verified_at,revoked_at=NULL;
 END LOOP;
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.aviso_phone_verify(uuid,uuid,uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.aviso_phone_verify(uuid,uuid,uuid,text) TO service_role;

CREATE OR REPLACE FUNCTION public.aviso_phone_revoke(p_org uuid,p_user uuid,p_channel text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET lock_timeout='2s' AS $$
BEGIN
 PERFORM private.require_monitoria_service_role();
 IF p_channel NOT IN ('sms','whatsapp') OR p_org IS NULL OR p_user IS NULL
 OR NOT EXISTS(SELECT 1 FROM public.organization_members WHERE organization_id=p_org AND user_id=p_user)
 THEN RETURN false; END IF;
 UPDATE public.aviso_recipient_consents SET revoked_at=clock_timestamp()
 WHERE organization_id=p_org AND user_id=p_user AND channel=p_channel AND revoked_at IS NULL;
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.aviso_phone_revoke(uuid,uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.aviso_phone_revoke(uuid,uuid,text) TO service_role;
