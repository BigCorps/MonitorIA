BEGIN;
CREATE TABLE public.monitoria_referral_contacts(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 organization_id uuid NOT NULL REFERENCES public.organizations(id),
 requested_by uuid NOT NULL,
 referrer_email text NOT NULL CHECK(length(referrer_email) BETWEEN 3 AND 254),
 organization_name text NOT NULL CHECK(length(organization_name) BETWEEN 1 AND 160),
 contact_email text NOT NULL CHECK(length(contact_email) BETWEEN 3 AND 254),
 contact_phone text NOT NULL CHECK(contact_phone ~ '^\+[1-9][0-9]{9,14}$'),
 created_at timestamptz NOT NULL DEFAULT now(),
 email_status text NOT NULL DEFAULT 'pending' CHECK(email_status IN ('pending','sending','failed','sent')),
 email_claimed_at timestamptz,
 email_sent_at timestamptz,
 email_last_error text,
 UNIQUE(organization_id,contact_email), UNIQUE(organization_id,contact_phone)
);
ALTER TABLE public.monitoria_referral_contacts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.monitoria_referral_contacts FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT ON public.monitoria_referral_contacts TO service_role;
GRANT UPDATE(email_status,email_claimed_at,email_sent_at,email_last_error) ON public.monitoria_referral_contacts TO service_role;
CREATE INDEX monitoria_referral_contacts_email_queue ON public.monitoria_referral_contacts(created_at) WHERE email_status<>'sent';
CREATE FUNCTION public.monitoria_register_referral_contact(p_org uuid,p_user uuid,p_referrer_email text,p_org_name text,p_email text,p_phone text)
RETURNS uuid LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE result uuid;
BEGIN
 IF p_org IS NULL OR p_user IS NULL OR p_email IS NULL OR p_phone IS NULL OR p_referrer_email IS NULL OR p_org_name IS NULL
 OR lower(trim(p_email))=lower(trim(p_referrer_email)) OR p_phone !~ '^\+[1-9][0-9]{9,14}$' THEN RETURN NULL; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.organization_members WHERE organization_id=p_org AND user_id=p_user AND role IN ('owner','admin')) THEN RETURN NULL; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('monitoria:referral-contact:'||p_org::text,0));
 SELECT id INTO result FROM public.monitoria_referral_contacts WHERE organization_id=p_org AND (contact_email=lower(trim(p_email)) OR contact_phone=p_phone) ORDER BY created_at LIMIT 1;
 IF FOUND THEN RETURN result; END IF;
 IF (SELECT count(*) FROM public.monitoria_referral_contacts WHERE organization_id=p_org AND created_at>now()-interval '24 hours')>=10 THEN RETURN NULL; END IF;
 INSERT INTO public.monitoria_referral_contacts(organization_id,requested_by,referrer_email,organization_name,contact_email,contact_phone)
 VALUES(p_org,p_user,lower(trim(p_referrer_email)),trim(p_org_name),lower(trim(p_email)),p_phone) RETURNING id INTO result;
 RETURN result;
END;
$$;
REVOKE ALL ON FUNCTION public.monitoria_register_referral_contact(uuid,uuid,text,text,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.monitoria_register_referral_contact(uuid,uuid,text,text,text,text) TO service_role;
COMMIT;
