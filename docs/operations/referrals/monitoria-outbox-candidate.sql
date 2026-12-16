-- MonitorIA database only. Candidate for a separately reviewed migration.
-- No billing/entitlement/trial changes. Install before enabling attribution.
CREATE TABLE public.monitoria_referral_outbox (
 organization_id uuid PRIMARY KEY REFERENCES public.organizations(id) ON DELETE CASCADE,
 owner_id uuid NOT NULL UNIQUE,
 source text NOT NULL DEFAULT 'direct' CHECK (source IN ('direct','seller_invite')),
 verified_business_root text CHECK (verified_business_root ~ '^[0-9A-Z]{8}$'),
 identity_verified_by uuid,
 identity_verified_at timestamptz,
 referral_reference text NOT NULL CHECK (referral_reference ~ '^[a-f0-9]{24}$' OR referral_reference ~ '^pending:[a-z0-9][a-z0-9-]{2,63}$'),
 state text NOT NULL DEFAULT 'review_required' CHECK (state IN ('queued','delivered','review_required','dismissed')),
 created_at timestamptz NOT NULL DEFAULT now(),
 next_attempt_at timestamptz NOT NULL DEFAULT now(),
 attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
 lease_id uuid,
 lease_until timestamptz,
 hub_referral_id uuid,
 last_error text CHECK (last_error IN ('hub_unavailable','hub_declined','link_unverified','identity_unverified','seller_conflict')),
 CHECK ((lease_id IS NULL) = (lease_until IS NULL)),
 CHECK ((verified_business_root IS NULL) = (identity_verified_by IS NULL)),
 CHECK ((identity_verified_at IS NULL) = (identity_verified_by IS NULL)),
 CHECK (state NOT IN ('queued','delivered') OR (verified_business_root IS NOT NULL AND referral_reference ~ '^[a-f0-9]{24}$')),
 CHECK ((state = 'delivered') = (hub_referral_id IS NOT NULL))
);
ALTER TABLE public.monitoria_referral_outbox ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.monitoria_referral_outbox FROM PUBLIC, anon, authenticated;
GRANT SELECT, UPDATE ON public.monitoria_referral_outbox TO service_role;
CREATE INDEX monitoria_referral_outbox_due ON public.monitoria_referral_outbox(next_attempt_at,created_at) WHERE state='queued';

-- Trigger only receives a reference in the same transaction as the authenticated
-- workspace RPC below. The ordinary INSERT and existing triggers are untouched.
CREATE FUNCTION private.monitoria_enqueue_created_referral() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE reference text := current_setting('monitoria.referral_reference',true);
  source_kind text := current_setting('monitoria.referral_source',true);
BEGIN
 IF reference IS NULL OR reference='' THEN RETURN NEW; END IF;
 IF auth.uid() IS NULL OR NEW.created_by IS DISTINCT FROM auth.uid() OR
    NOT EXISTS (SELECT 1 FROM auth.users WHERE id=auth.uid() AND email_confirmed_at IS NOT NULL)
 THEN RAISE EXCEPTION 'referral_identity_not_verified' USING ERRCODE='42501'; END IF;
 INSERT INTO public.monitoria_referral_outbox(organization_id,owner_id,referral_reference,source,state,last_error)
 VALUES(NEW.id,NEW.created_by,reference,coalesce(nullif(source_kind,''),'direct'),'review_required',
        CASE WHEN source_kind='seller_invite' THEN 'seller_conflict' WHEN reference LIKE 'pending:%' THEN 'link_unverified' ELSE 'identity_unverified' END);
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.monitoria_enqueue_created_referral() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER monitoria_enqueue_created_referral AFTER INSERT ON public.organizations
FOR EACH ROW EXECUTE FUNCTION private.monitoria_enqueue_created_referral();

CREATE FUNCTION public.monitoria_create_referred_workspace(p_name text,p_slug text,p_reference text,p_source text DEFAULT 'direct')
RETURNS TABLE(id uuid) LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE actor uuid := auth.uid();
BEGIN
 IF actor IS NULL OR p_source IS NULL OR p_source NOT IN ('direct','seller_invite') OR p_reference IS NULL OR NOT (p_reference ~ '^[a-f0-9]{24}$' OR p_reference ~ '^pending:[a-z0-9][a-z0-9-]{2,63}$')
 THEN RAISE EXCEPTION 'invalid_referral_workspace' USING ERRCODE='42501'; END IF;
 -- Same role and INSERT RLS as the established onboarding path. No entitlement
 -- bypass: all existing organization triggers still execute.
 PERFORM pg_advisory_xact_lock(hashtextextended('monitoria-referral:'||actor::text,0));
 IF EXISTS (SELECT 1 FROM public.organizations o WHERE o.created_by=actor)
 OR EXISTS (SELECT 1 FROM public.organization_members m WHERE m.user_id=actor)
 THEN RAISE EXCEPTION 'referral_workspace_already_exists' USING ERRCODE='42501'; END IF;
 PERFORM set_config('monitoria.referral_reference',p_reference,true);
 PERFORM set_config('monitoria.referral_source',p_source,true);
 RETURN QUERY INSERT INTO public.organizations AS o(name,slug,created_by)
 VALUES(p_name,p_slug,actor) RETURNING o.id;
 PERFORM set_config('monitoria.referral_reference','',true);
 PERFORM set_config('monitoria.referral_source','',true);
END $$;
REVOKE ALL ON FUNCTION public.monitoria_create_referred_workspace(text,text,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.monitoria_create_referred_workspace(text,text,text,text) TO authenticated;

CREATE FUNCTION public.monitoria_claim_referral_outbox(p_limit integer DEFAULT 5)
RETURNS TABLE(organization_id uuid,owner_id uuid,referral_reference text,lease_id uuid,verified_business_root text,identity_verified_by uuid)
LANGUAGE sql SECURITY INVOKER SET search_path='' AS $$
 WITH due AS (
  SELECT o.organization_id FROM public.monitoria_referral_outbox o
  WHERE o.state='queued' AND o.next_attempt_at<=now()
    AND (o.lease_until IS NULL OR o.lease_until<=now())
  ORDER BY o.next_attempt_at,o.created_at
  LIMIT greatest(0,least(coalesce(p_limit,0),10)) FOR UPDATE SKIP LOCKED
 ), claimed AS (
  UPDATE public.monitoria_referral_outbox o SET lease_id=gen_random_uuid(),
     lease_until=now()+interval '2 minutes',attempts=o.attempts+1
    FROM due WHERE o.organization_id=due.organization_id
    RETURNING o.organization_id,o.owner_id,o.referral_reference,o.lease_id,o.verified_business_root,o.identity_verified_by
 ) SELECT * FROM claimed
$$;
REVOKE ALL ON FUNCTION public.monitoria_claim_referral_outbox(integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.monitoria_claim_referral_outbox(integer) TO service_role;

CREATE FUNCTION public.monitoria_finish_referral_outbox(p_organization uuid,p_lease uuid,p_result text,p_hub_referral uuid DEFAULT NULL)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
 IF p_result NOT IN ('delivered','hub_declined','hub_unavailable') OR p_result IS NULL
 OR ((p_result='delivered') IS DISTINCT FROM (p_hub_referral IS NOT NULL))
 THEN RAISE EXCEPTION 'invalid_referral_outbox_result'; END IF;
 UPDATE public.monitoria_referral_outbox o SET
  state=CASE p_result WHEN 'delivered' THEN 'delivered' WHEN 'hub_declined' THEN 'review_required' ELSE 'queued' END,
  hub_referral_id=p_hub_referral,
  last_error=CASE WHEN p_result='delivered' THEN NULL ELSE p_result END,
  next_attempt_at=now()+make_interval(mins=>least(60,5*power(2,least(o.attempts-1,4)))::integer),
  lease_id=NULL,lease_until=NULL
 WHERE o.organization_id=p_organization AND o.lease_id=p_lease
 AND o.state='queued' AND o.lease_until>now();
 RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION public.monitoria_finish_referral_outbox(uuid,uuid,text,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.monitoria_finish_referral_outbox(uuid,uuid,text,uuid) TO service_role;

-- Explicit review for a previously unvalidated click or rejected delivery.
CREATE TABLE public.monitoria_referral_outbox_reviews (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 organization_id uuid NOT NULL REFERENCES public.monitoria_referral_outbox(organization_id) ON DELETE CASCADE,
 actor_id uuid NOT NULL, reviewed_at timestamptz NOT NULL DEFAULT now(),
 previous_reference text NOT NULL, approved_code text CHECK (approved_code ~ '^[a-f0-9]{24}$'),
 verified_business_root text CHECK (verified_business_root ~ '^[0-9A-Z]{8}$'),
 reason text NOT NULL CHECK (length(trim(reason)) BETWEEN 10 AND 500)
);
ALTER TABLE public.monitoria_referral_outbox_reviews ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.monitoria_referral_outbox_reviews FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT ON public.monitoria_referral_outbox_reviews TO service_role;
CREATE FUNCTION public.monitoria_review_referral_outbox(p_organization uuid,p_actor uuid,p_expected_reference text,p_approved_code text,p_reason text,p_business_root text DEFAULT NULL)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
 IF p_actor IS NULL OR p_reason IS NULL OR length(trim(p_reason)) NOT BETWEEN 10 AND 500
 OR (p_approved_code IS NOT NULL AND (p_approved_code !~ '^[a-f0-9]{24}$' OR p_business_root IS NULL OR p_business_root !~ '^[0-9A-Z]{8}$'))
 OR (p_approved_code IS NULL AND p_business_root IS NOT NULL)
 THEN RAISE EXCEPTION 'invalid_referral_review'; END IF;
 UPDATE public.monitoria_referral_outbox o SET
   state=CASE WHEN p_approved_code IS NULL THEN 'dismissed' ELSE 'queued' END,
   referral_reference=coalesce(p_approved_code,o.referral_reference),
   verified_business_root=p_business_root,identity_verified_by=CASE WHEN p_business_root IS NOT NULL THEN p_actor END,
   identity_verified_at=CASE WHEN p_business_root IS NOT NULL THEN now() END,
   next_attempt_at=now(),last_error=NULL
 WHERE o.organization_id=p_organization AND o.state='review_required' AND o.referral_reference=p_expected_reference
 AND (p_approved_code IS NULL OR o.referral_reference LIKE 'pending:%' OR o.referral_reference=p_approved_code);
 IF NOT FOUND THEN RETURN false; END IF;
 INSERT INTO public.monitoria_referral_outbox_reviews(organization_id,actor_id,previous_reference,approved_code,verified_business_root,reason)
 VALUES(p_organization,p_actor,p_expected_reference,p_approved_code,p_business_root,trim(p_reason));
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.monitoria_review_referral_outbox(uuid,uuid,text,text,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.monitoria_review_referral_outbox(uuid,uuid,text,text,text,text) TO service_role;
