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

-- Durable first-touch journal, independent of the delivery queue and its RPCs.
-- Reserved before the ordinary authenticated INSERT, with a preallocated UUID.
-- No FK to organizations: the exact reserved organization may not exist yet.
CREATE TABLE public.monitoria_referral_intents (
 -- Each historical reservation has its own ID. Expired reservations may
 -- share the stable initial workspace ID, but only one can be active.
 intent_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 organization_id uuid NOT NULL,
 owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
 referral_reference text NOT NULL CHECK (referral_reference ~ '^[a-f0-9]{24}$' OR referral_reference ~ '^pending:[a-z0-9][a-z0-9-]{2,63}$'),
 source text NOT NULL CHECK (source IN ('direct','seller_invite')),
 reserved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 expires_at timestamptz NOT NULL,
 state text NOT NULL DEFAULT 'reserved' CHECK (state IN ('reserved','queued','conflict','expired')),
 CHECK(expires_at>reserved_at AND expires_at<=reserved_at+interval '30 days')
);
ALTER TABLE public.monitoria_referral_intents ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.monitoria_referral_intents FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT ON public.monitoria_referral_intents TO service_role;
GRANT UPDATE (state,referral_reference) ON public.monitoria_referral_intents TO service_role;
CREATE UNIQUE INDEX monitoria_referral_intents_owner_active ON public.monitoria_referral_intents(owner_id) WHERE state<>'expired';
CREATE UNIQUE INDEX monitoria_referral_intents_workspace_active ON public.monitoria_referral_intents(organization_id) WHERE state<>'expired';
CREATE INDEX monitoria_referral_intents_reserved ON public.monitoria_referral_intents(reserved_at) WHERE state='reserved';

-- Internal service-only reservation; independently enforce first-workspace
-- eligibility and verified email, without changing organization INSERT RLS.
CREATE FUNCTION private.monitoria_check_referral_intent() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('monitoria-referral:'||NEW.owner_id::text,0));
 IF NOT EXISTS (SELECT 1 FROM auth.users WHERE id=NEW.owner_id AND email_confirmed_at IS NOT NULL)
 OR EXISTS (SELECT 1 FROM public.organizations WHERE created_by=NEW.owner_id)
 OR EXISTS (SELECT 1 FROM public.organization_members WHERE user_id=NEW.owner_id)
 OR NEW.state<>'reserved' THEN RAISE EXCEPTION 'referral_intent_not_eligible' USING ERRCODE='42501'; END IF;
 -- Server timestamps cannot be backdated by a caller.
 NEW.reserved_at:=clock_timestamp();
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.monitoria_check_referral_intent() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER monitoria_check_referral_intent BEFORE INSERT ON public.monitoria_referral_intents
FOR EACH ROW EXECUTE FUNCTION private.monitoria_check_referral_intent();

CREATE FUNCTION private.monitoria_expire_referral_intent() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF NEW.state='expired' AND (OLD.state<>'reserved' OR OLD.expires_at>clock_timestamp()
    OR EXISTS(SELECT 1 FROM public.organizations WHERE id=OLD.organization_id))
 THEN RAISE EXCEPTION 'referral_intent_not_expirable' USING ERRCODE='42501'; END IF;
 IF NEW.referral_reference IS DISTINCT FROM OLD.referral_reference AND (
    OLD.state<>'reserved' OR NEW.state<>'reserved' OR OLD.expires_at<=clock_timestamp()
    OR OLD.referral_reference NOT LIKE 'pending:%' OR NEW.referral_reference !~ '^[a-f0-9]{24}$'
    OR EXISTS(SELECT 1 FROM public.organizations WHERE id=OLD.organization_id))
 THEN RAISE EXCEPTION 'referral_intent_reference_immutable' USING ERRCODE='42501'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.monitoria_expire_referral_intent() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER monitoria_expire_referral_intent BEFORE UPDATE OF state,referral_reference ON public.monitoria_referral_intents
FOR EACH ROW EXECUTE FUNCTION private.monitoria_expire_referral_intent();

-- No trigger on organizations and no outbox dependency on registration.
-- After successful registration, materialize only the exact pre-reserved org
-- and owner, within the original cookie lifetime. Missing orgs are never
-- attached to a different or pre-existing organization.
GRANT INSERT ON public.monitoria_referral_outbox TO service_role;
CREATE FUNCTION public.monitoria_materialize_referral_intents(p_limit integer DEFAULT 10)
RETURNS integer LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE intent record; processed integer:=0;
BEGIN
 FOR intent IN
  SELECT j.* FROM public.monitoria_referral_intents j
  JOIN public.organizations o ON o.id=j.organization_id
  WHERE j.state='reserved'
  ORDER BY j.reserved_at LIMIT greatest(0,least(coalesce(p_limit,0),20))
  FOR UPDATE OF j SKIP LOCKED
 LOOP
  IF EXISTS(SELECT 1 FROM public.organizations o WHERE o.id=intent.organization_id AND o.created_by=intent.owner_id
       AND o.created_at>=intent.reserved_at AND o.created_at<intent.expires_at)
     AND EXISTS(SELECT 1 FROM public.organization_members m WHERE m.organization_id=intent.organization_id AND m.user_id=intent.owner_id)
     AND NOT EXISTS(SELECT 1 FROM public.organizations other JOIN public.organizations own ON own.id=intent.organization_id
                    WHERE other.created_by=intent.owner_id AND other.id<>own.id AND other.created_at<=own.created_at)
  THEN
   INSERT INTO public.monitoria_referral_outbox(organization_id,owner_id,referral_reference,source,state,last_error,created_at)
   VALUES(intent.organization_id,intent.owner_id,intent.referral_reference,intent.source,'review_required',
     CASE WHEN intent.source='seller_invite' THEN 'seller_conflict' WHEN intent.referral_reference LIKE 'pending:%' THEN 'link_unverified' ELSE 'identity_unverified' END,intent.reserved_at)
   ON CONFLICT DO NOTHING;
  END IF;
  UPDATE public.monitoria_referral_intents j SET state=CASE WHEN EXISTS(
   SELECT 1 FROM public.monitoria_referral_outbox o WHERE o.organization_id=intent.organization_id AND o.owner_id=intent.owner_id
    AND (o.referral_reference=intent.referral_reference OR EXISTS(
      SELECT 1 FROM public.monitoria_referral_outbox_reviews v WHERE v.organization_id=o.organization_id AND v.previous_reference=intent.referral_reference))
    AND o.source=intent.source
  ) THEN 'queued' ELSE 'conflict' END WHERE j.intent_id=intent.intent_id;
  processed:=processed+1;
 END LOOP;
 RETURN processed;
END $$;
REVOKE ALL ON FUNCTION public.monitoria_materialize_referral_intents(integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.monitoria_materialize_referral_intents(integer) TO service_role;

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

-- Mirrors src/lib/managed-assisted-setup.ts; test parity against the actual
-- canonical validator. A known active trial additionally needs valid dates.
-- This is a read-only indicator, never an authorization or billing decision.
CREATE FUNCTION public.monitoria_referral_managed_trial(p_metadata jsonb,p_status text)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE m jsonb; a jsonb; n numeric; locations numeric; amount numeric;
        started timestamptz; ended timestamptz;
BEGIN
 IF p_status IS DISTINCT FROM 'active' OR jsonb_typeof(p_metadata) IS DISTINCT FROM 'object'
    OR p_metadata->'managedOperationalDashboard' IS DISTINCT FROM 'true'::jsonb
    OR p_metadata->'source' IS DISTINCT FROM '"managed_monthly"'::jsonb THEN RETURN NULL; END IF;
 m:=p_metadata->'managedMonthly'; a:=p_metadata->'managedAssistedSetup';
 IF jsonb_typeof(m) IS DISTINCT FROM 'object' OR jsonb_typeof(a) IS DISTINCT FROM 'object'
    OR m->'version' IS DISTINCT FROM '1'::jsonb
    OR a->'version' IS DISTINCT FROM '1'::jsonb
    OR a->'enabled' IS DISTINCT FROM 'true'::jsonb
    OR a->'trialHours' IS DISTINCT FROM '24'::jsonb
    OR jsonb_typeof(m->'cameraCount') IS DISTINCT FROM 'number'
    OR jsonb_typeof(m->'siteCount') IS DISTINCT FROM 'number'
    OR jsonb_typeof(m->'monthlyAmountCents') IS DISTINCT FROM 'number'
    OR jsonb_typeof(m->'cameraIds') IS DISTINCT FROM 'array'
    OR p_metadata->'max_cameras' IS DISTINCT FROM m->'cameraCount'
 THEN RETURN NULL; END IF;
 n:=(m->>'cameraCount')::numeric; locations:=(m->>'siteCount')::numeric; amount:=(m->>'monthlyAmountCents')::numeric;
 IF n<1 OR n>9007199254740991 OR trunc(n)<>n
    OR locations<1 OR locations>n OR trunc(locations)<>locations
    OR amount<1 OR amount>9007199254740991 OR trunc(amount)<>amount
    OR jsonb_array_length(m->'cameraIds')<>n THEN RETURN NULL; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(m->'cameraIds') AS item(value)
     WHERE jsonb_typeof(item.value)<>'string' OR (item.value#>>'{}') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
    OR (SELECT count(DISTINCT lower(value)) FROM jsonb_array_elements_text(m->'cameraIds') AS item(value))<>n
 THEN RETURN NULL; END IF;
 IF a->>'state' IN ('waiting_connection','awaiting_payment') THEN RETURN false; END IF;
 IF a->>'state' IS DISTINCT FROM 'trial_active'
    OR jsonb_typeof(a->'trialStartedAt') IS DISTINCT FROM 'string'
    OR jsonb_typeof(a->'trialEndsAt') IS DISTINCT FROM 'string'
    OR (a->>'trialStartedAt') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]{1,6})?(Z|[+-](0[0-9]|1[0-5]):[0-5][0-9])$'
    OR (a->>'trialEndsAt') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]{1,6})?(Z|[+-](0[0-9]|1[0-5]):[0-5][0-9])$'
 THEN RETURN NULL; END IF;
 started:=(a->>'trialStartedAt')::timestamptz; ended:=(a->>'trialEndsAt')::timestamptz;
 IF ended-started<>interval '24 hours' THEN RETURN NULL; END IF;
 RETURN started<=now() AND ended>now();
-- Invalid zone displacements raise SQLSTATE 22009, independently of 22007/22008.
-- Keep an invalid record unknown without aborting the entire scoped aggregate.
EXCEPTION WHEN invalid_datetime_format OR datetime_field_overflow OR invalid_parameter_value
 OR SQLSTATE '22009' THEN RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.monitoria_referral_managed_trial(jsonb,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.monitoria_referral_managed_trial(jsonb,text) TO service_role;

-- Current operational figures, restricted to the exact delivered scope sent by
-- the hub. Read only, no qualification, entitlement or financial side effects.
-- Unknown coverage (e.g. manually negotiated managed account without a paid
-- invoice) returns NULL rather than inventing a zero or a confirmed payment.
CREATE FUNCTION public.monitoria_referral_business_metrics(p_scope jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE total integer; result jsonb;
BEGIN
 IF p_scope IS NULL OR jsonb_typeof(p_scope)<>'array' THEN RETURN NULL; END IF;
 total:=jsonb_array_length(p_scope);
 IF total>500 THEN RETURN NULL; END IF;
 IF (SELECT count(*) FROM jsonb_to_recordset(p_scope) AS q(organization_id uuid,referral_id uuid)
     JOIN public.monitoria_referral_outbox o ON o.organization_id=q.organization_id AND o.hub_referral_id=q.referral_id AND o.state='delivered')<>total
 OR (SELECT count(DISTINCT q.organization_id) FROM jsonb_to_recordset(p_scope) AS q(organization_id uuid,referral_id uuid))<>total
 THEN RETURN NULL; END IF;
 WITH scope AS (
   SELECT q.organization_id FROM jsonb_to_recordset(p_scope) AS q(organization_id uuid,referral_id uuid)
 ), base AS (
   SELECT s.organization_id,b.status AS account_status,b.metadata,
    EXISTS(SELECT 1 FROM public.trial_runs t WHERE t.organization_id=s.organization_id AND t.status='running'
      AND t.capture_started_at<=now() AND t.capture_ends_at>now()) AS running_trial,
    (coalesce(b.metadata ? 'managedMonthly',false) OR coalesce(b.metadata ? 'managedAssistedSetup',false)
      OR coalesce(b.metadata->>'source'='managed_monthly',false)) AS managed,
    (SELECT count(*) FROM public.camera_subscriptions c WHERE c.organization_id=s.organization_id
       AND c.status IN ('active','change_scheduled','cancel_at_period_end')
       AND c.current_period_start<=now() AND c.current_period_end>now()) AS active_subscriptions,
    (SELECT count(*) FROM public.camera_subscriptions c WHERE c.organization_id=s.organization_id
       AND c.status IN ('active','change_scheduled','cancel_at_period_end')
       AND c.current_period_start<=now() AND c.current_period_end>now()
       AND EXISTS(SELECT 1 FROM public.billing_invoice_items it JOIN public.billing_invoices i ON i.id=it.invoice_id AND i.organization_id=it.organization_id
         WHERE it.organization_id=c.organization_id AND it.camera_id=c.camera_id AND it.item_type='camera_subscription'
           AND it.total_amount_cents>0 AND it.quantity>0
           AND i.status='paid' AND i.paid_at<=now() AND i.total_cents>0
           AND coalesce(it.service_start,i.service_period_start)<=now() AND coalesce(it.service_end,i.service_period_end)>now())) AS paid_subscriptions,
    (SELECT count(*) FROM public.vip_contracts v WHERE v.organization_id=s.organization_id AND v.status='active'
      AND v.paid_at<=now() AND v.base_period_start<=now() AND v.base_period_end>now()) AS active_vip,
    (SELECT max(v.contracted_camera_count) FROM public.vip_contracts v WHERE v.organization_id=s.organization_id AND v.status='active'
      AND v.paid_at<=now() AND v.base_period_start<=now() AND v.base_period_end>now()) AS vip_cameras
   FROM scope s LEFT JOIN public.billing_accounts b ON b.organization_id=s.organization_id
 ), classified AS (
  SELECT *,
    CASE WHEN running_trial THEN true
     WHEN managed THEN public.monitoria_referral_managed_trial(metadata,account_status)
     ELSE false END AS in_trial,
    -- No direct-payment origin has been homologated, including waiting states.
    CASE WHEN managed THEN NULL
      WHEN active_vip>1 OR (active_vip>0 AND active_subscriptions>0) THEN NULL
      WHEN active_vip=1 THEN vip_cameras
      WHEN active_subscriptions=paid_subscriptions THEN paid_subscriptions::integer
      ELSE NULL END AS paid_cameras
  FROM base
 )
 SELECT jsonb_build_object(
   'trial',CASE WHEN count(*) FILTER(WHERE in_trial IS NULL)>0 THEN NULL ELSE count(*) FILTER(WHERE in_trial) END,
   'paidCustomers',CASE WHEN count(*) FILTER(WHERE paid_cameras IS NULL)>0 THEN NULL ELSE count(*) FILTER(WHERE paid_cameras>0) END,
   'contractedCameras',CASE WHEN count(*) FILTER(WHERE paid_cameras IS NULL)>0 THEN NULL ELSE coalesce(sum(paid_cameras),0) END
 ) INTO result FROM classified;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.monitoria_referral_business_metrics(jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.monitoria_referral_business_metrics(jsonb) TO service_role;
