-- Candidate for the existing shared BigCorps partner hub (minhAi, NOT MonitorIA).
-- Based on PRs #267/#272/#273; never apply automatically or to MonitorIA DB.
-- The existing monitoria_vip product key is the historical hub identifier.
-- Activate only after verifying schema, isolated preview, and explicit approval.
BEGIN;
CREATE TABLE public.monitoria_partner_applications (
    monitoria_user uuid NOT NULL,
    organization_id uuid NOT NULL UNIQUE,
    PRIMARY KEY (monitoria_user,organization_id),
    organization_name text NOT NULL CHECK(length(trim(organization_name)) BETWEEN 1 AND 160),
    email text NOT NULL CHECK(length(email) BETWEEN 3 AND 254),
    status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','declined')),
    requested_at timestamptz NOT NULL DEFAULT now(),
    decided_at timestamptz,
    decided_by uuid,
    CHECK ((status='pending' AND decided_at IS NULL AND decided_by IS NULL)
        OR (status<>'pending' AND decided_at IS NOT NULL AND decided_by IS NOT NULL))
);
CREATE INDEX monitoria_partner_applications_pending_idx ON public.monitoria_partner_applications(requested_at) WHERE status='pending';
ALTER TABLE public.monitoria_partner_applications ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.monitoria_partner_applications FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.monitoria_partner_applications TO service_role;
GRANT UPDATE (status, decided_at, decided_by) ON public.monitoria_partner_applications TO service_role;

CREATE FUNCTION public.monitoria_request_partner_application(p_monitoria_user uuid,p_organization uuid,p_organization_name text,p_email text)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
  IF p_monitoria_user IS NULL OR p_organization IS NULL OR p_email IS NULL OR
     length(p_email) NOT BETWEEN 3 AND 254 OR p_organization_name IS NULL OR
     length(trim(p_organization_name)) NOT BETWEEN 1 AND 160 THEN RETURN false; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.partner_programs WHERE product='monitoria_vip' AND status='active') THEN RETURN false; END IF;
  INSERT INTO public.monitoria_partner_applications(monitoria_user,organization_id,organization_name,email)
    VALUES(p_monitoria_user,p_organization,trim(p_organization_name),lower(trim(p_email))) ON CONFLICT DO NOTHING;
  RETURN EXISTS(SELECT 1 FROM public.monitoria_partner_applications WHERE monitoria_user=p_monitoria_user AND organization_id=p_organization AND status='pending');
END;
$$;

CREATE FUNCTION public.monitoria_decline_partner_application(p_monitoria_user uuid,p_organization uuid,p_actor uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
  IF p_actor IS NULL THEN RETURN false; END IF;
  UPDATE public.monitoria_partner_applications SET status='declined',decided_by=p_actor,decided_at=now()
    WHERE monitoria_user=p_monitoria_user AND organization_id=p_organization AND status='pending';
  RETURN FOUND;
END;
$$;
REVOKE ALL ON FUNCTION public.monitoria_request_partner_application(uuid,uuid,text,text),
  public.monitoria_decline_partner_application(uuid,uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.monitoria_request_partner_application(uuid,uuid,text,text),
  public.monitoria_decline_partner_application(uuid,uuid,uuid) TO service_role;

CREATE TABLE public.monitoria_partner_principals (
    monitoria_user uuid NOT NULL,
    organization_id uuid NOT NULL,
    PRIMARY KEY (monitoria_user,organization_id),
    FOREIGN KEY (monitoria_user,organization_id) REFERENCES public.monitoria_partner_applications(monitoria_user,organization_id),
    membership_id uuid NOT NULL REFERENCES public.partner_memberships(id),
    approved_by uuid NOT NULL,
    approved_at timestamptz NOT NULL DEFAULT now(),
    revoked_at timestamptz
);
CREATE UNIQUE INDEX monitoria_partner_principals_active_org ON public.monitoria_partner_principals(organization_id) WHERE revoked_at IS NULL;
CREATE UNIQUE INDEX monitoria_partner_principals_active_membership ON public.monitoria_partner_principals(membership_id) WHERE revoked_at IS NULL;
CREATE TABLE public.monitoria_partner_agreements (
    membership_id uuid NOT NULL REFERENCES public.partner_memberships(id),
    starts_at date NOT NULL,
    basis_points integer NOT NULL CHECK (basis_points BETWEEN 500 AND 4000),
    agreed_by uuid NOT NULL,
    agreed_at timestamptz NOT NULL DEFAULT now(),
    reason text NOT NULL CHECK (length(trim(reason)) BETWEEN 10 AND 500),
    PRIMARY KEY (membership_id, starts_at)
);
CREATE TABLE public.monitoria_partner_payment_entries (
    receipt_line_id uuid PRIMARY KEY,
    payment_id uuid NOT NULL,
    referral_id uuid NOT NULL REFERENCES public.partner_referrals(id),
    received_at timestamptz NOT NULL,
    kind text NOT NULL CHECK (kind IN ('recurring','guided_installation')),
    eligible_received_cents bigint NOT NULL CHECK (eligible_received_cents > 0),
    refunded_cents bigint NOT NULL DEFAULT 0 CHECK (refunded_cents >= 0 AND refunded_cents <= eligible_received_cents),
    basis_points integer NOT NULL CHECK (basis_points BETWEEN 500 AND 4000 OR (kind='guided_installation' AND basis_points=10000)),
    state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','available','paid','reversed')),
    payout_id uuid,
    paid_cents bigint CHECK (paid_cents>=0),
    CHECK ((state='paid') = (payout_id IS NOT NULL AND paid_cents IS NOT NULL)),
    -- BLOCKED until the installation evidence contract is homologated.
    CHECK (kind <> 'guided_installation')
);
CREATE TABLE public.monitoria_partner_refund_entries (
    refund_id uuid PRIMARY KEY,
    receipt_line_id uuid NOT NULL REFERENCES public.monitoria_partner_payment_entries(receipt_line_id),
    cents bigint NOT NULL CHECK (cents>0),
    recorded_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.monitoria_partner_principals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.monitoria_partner_agreements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.monitoria_partner_payment_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.monitoria_partner_refund_entries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.monitoria_partner_principals, public.monitoria_partner_agreements, public.monitoria_partner_payment_entries,
  public.monitoria_partner_refund_entries FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.monitoria_partner_principals, public.monitoria_partner_agreements, public.monitoria_partner_payment_entries,
  public.monitoria_partner_refund_entries TO service_role;
GRANT INSERT ON public.monitoria_partner_principals, public.monitoria_partner_agreements, public.monitoria_partner_payment_entries, public.monitoria_partner_refund_entries TO service_role;
GRANT UPDATE (refunded_cents, state, payout_id, paid_cents) ON public.monitoria_partner_payment_entries TO service_role;

CREATE FUNCTION public.monitoria_partner_link(p_slug text) RETURNS text
LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
SELECT l.code FROM public.partner_links l
JOIN public.partner_memberships m ON (m.id,m.program_id)=(l.membership_id,l.program_id)
JOIN public.partner_programs p ON p.id=l.program_id
WHERE p.product='monitoria_vip' AND p.status='active' AND m.status='active' AND l.status='active' AND l.slug=p_slug
  AND EXISTS (SELECT 1 FROM public.monitoria_partner_principals principal WHERE principal.membership_id=m.id AND principal.revoked_at IS NULL)
$$;

-- A legal identity is confirmed by a human reviewer before attribution.
-- Store only the independently checked business root, never a full document.
CREATE TABLE public.monitoria_partner_referral_identities (
  referral_id uuid PRIMARY KEY REFERENCES public.partner_referrals(id),
  organization_id uuid NOT NULL UNIQUE,
  owner_id uuid NOT NULL,
  business_root text NOT NULL UNIQUE CHECK (business_root ~ '^[0-9A-Z]{8}$'),
  verified_by uuid NOT NULL,
  verified_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.monitoria_partner_referral_identities ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.monitoria_partner_referral_identities FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT ON public.monitoria_partner_referral_identities TO service_role;

CREATE FUNCTION public.monitoria_capture_partner_referral(p_code text,p_organization uuid,p_owner uuid,p_business_root text,p_verified_by uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE target_membership uuid; target_link uuid; target_partner uuid; partner_tax text;
  existing_referral uuid; recorded_id uuid; target_program uuid;
BEGIN
    IF p_code IS NULL OR p_code !~ '^[a-f0-9]{24}$' OR p_organization IS NULL OR p_owner IS NULL
       OR p_business_root IS NULL OR p_business_root !~ '^[0-9A-Z]{8}$' OR p_verified_by IS NULL THEN RETURN NULL; END IF;
    -- Serialize by workspace and legal company; do not lock unrelated programs.
    PERFORM pg_advisory_xact_lock(hashtextextended('monitoria:referral:org:'||p_organization::text,0));
    PERFORM pg_advisory_xact_lock(hashtextextended('monitoria:referral:root:'||p_business_root,0));
    SELECT l.id,l.membership_id,l.program_id,m.partner_id,upper(regexp_replace(coalesce(partner.cnpj,''),'[^0-9A-Za-z]','','g'))
      INTO target_link,target_membership,target_program,target_partner,partner_tax
      FROM public.partner_links l
      JOIN public.partner_memberships m ON (m.id,m.program_id)=(l.membership_id,l.program_id)
      JOIN public.partner_programs p ON p.id=l.program_id
      JOIN public.partners partner ON partner.id=m.partner_id
      WHERE l.code=p_code AND p.product='monitoria_vip';
    IF NOT FOUND THEN RETURN NULL; END IF;
    SELECT r.id INTO existing_referral FROM public.partner_referrals r
      WHERE r.program_id=target_program AND r.referred_reference='monitoria:organization:'||p_organization::text;
    IF FOUND THEN
      -- Same exact link AND original verified customer. A different code or
      -- unverified legacy referral is a conflict, never a positive ACK.
      IF EXISTS (SELECT 1 FROM public.partner_referrals r JOIN public.monitoria_partner_referral_identities i ON i.referral_id=r.id
        WHERE r.id=existing_referral AND r.link_id=target_link AND r.membership_id=target_membership
          AND i.organization_id=p_organization AND i.owner_id=p_owner AND i.business_root=p_business_root)
      THEN RETURN existing_referral; END IF;
      RETURN NULL;
    END IF;
    -- The partner's legal identifier must also be known. Name/domain similarity
    -- never suffices. The same CNPJ root (including branches) is self-referral.
    IF partner_tax !~ '^[0-9A-Z]{12}[0-9]{2}$' OR left(partner_tax,8)=p_business_root
       OR EXISTS(SELECT 1 FROM public.partner_identity_keys k WHERE k.partner_id=target_partner AND k.key LIKE 'cnpj:%' AND upper(left(substr(k.key,6),8))=p_business_root)
       OR EXISTS(SELECT 1 FROM public.monitoria_partner_referral_identities i WHERE i.business_root=p_business_root)
       OR EXISTS(SELECT 1 FROM public.monitoria_partner_principals p WHERE p.membership_id=target_membership
              AND (p.monitoria_user=p_owner OR p.organization_id=p_organization))
       THEN RETURN NULL; END IF;
    PERFORM 1 FROM public.partner_links l JOIN public.partner_memberships m ON (m.id,m.program_id)=(l.membership_id,l.program_id)
      JOIN public.partner_programs p ON p.id=l.program_id
      WHERE l.id=target_link AND l.code=p_code AND l.status='active' AND m.status='active' AND p.status='active'
        AND EXISTS(SELECT 1 FROM public.monitoria_partner_principals principal WHERE principal.membership_id=m.id AND principal.revoked_at IS NULL)
      FOR UPDATE OF l;
    IF NOT FOUND THEN RETURN NULL; END IF;
    recorded_id:=public.partner_record_referral(p_code,'monitoria:organization:'||p_organization::text);
    -- Even if the legacy RPC hit a concurrent conflicting row, never ACK it.
    IF NOT EXISTS(SELECT 1 FROM public.partner_referrals r WHERE r.id=recorded_id AND r.program_id=target_program
        AND r.link_id=target_link AND r.membership_id=target_membership AND r.referred_reference='monitoria:organization:'||p_organization::text)
    THEN RETURN NULL; END IF;
    INSERT INTO public.monitoria_partner_referral_identities(referral_id,organization_id,owner_id,business_root,verified_by)
      VALUES(recorded_id,p_organization,p_owner,p_business_root,p_verified_by);
    RETURN recorded_id;
END;
$$;

-- Only the trusted MonitorIA owner endpoint may call these administrative functions.
CREATE FUNCTION public.monitoria_partner_admin_list() RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
SELECT coalesce(jsonb_agg(jsonb_build_object('membershipId',q.id,'companyName',q.company_name,'slug',q.slug,
 'linkedUser',q.monitoria_user,'currentRate',q.current_rate,
 'balances',jsonb_build_object('pending',q.pending,'available',q.available,'paid',q.paid,'refundDebits',q.refund_debits)) ORDER BY q.company_name,q.id),'[]'::jsonb)
FROM (
 SELECT m.id, partner.company_name,l.slug,principal.monitoria_user,
   (SELECT a.basis_points FROM public.monitoria_partner_agreements a WHERE a.membership_id=m.id
     AND a.starts_at<=(now() AT TIME ZONE 'America/Sao_Paulo')::date ORDER BY a.starts_at DESC LIMIT 1) AS current_rate,
   coalesce(ledger.pending,0) AS pending,coalesce(ledger.available,0) AS available,coalesce(ledger.paid,0) AS paid,coalesce(ledger.refund_debits,0) AS refund_debits
 FROM public.partner_memberships m JOIN public.partner_programs p ON p.id=m.program_id
 JOIN public.partners partner ON partner.id=m.partner_id
 JOIN public.partner_links l ON (l.membership_id,l.program_id)=(m.id,p.id) AND l.status='active'
 LEFT JOIN public.monitoria_partner_principals principal ON principal.membership_id=m.id AND principal.revoked_at IS NULL
 LEFT JOIN LATERAL (
   SELECT sum(round((e.eligible_received_cents-e.refunded_cents)::numeric*e.basis_points/10000)) FILTER(WHERE e.state='pending') AS pending,
      sum(round((e.eligible_received_cents-e.refunded_cents)::numeric*e.basis_points/10000)) FILTER(WHERE e.state='available') AS available,
      sum(e.paid_cents) AS paid,
      sum(greatest(e.paid_cents-round((e.eligible_received_cents-e.refunded_cents)::numeric*e.basis_points/10000),0)) FILTER(WHERE e.state='paid') AS refund_debits
   FROM public.monitoria_partner_payment_entries e
   JOIN public.partner_referrals r ON r.id=e.referral_id
   WHERE (r.membership_id,r.program_id)=(m.id,m.program_id)
 ) ledger ON true
 WHERE p.product='monitoria_vip' AND p.status='active' AND m.status='active'
 ORDER BY partner.company_name,m.id LIMIT 200
) q;
$$;

CREATE FUNCTION public.monitoria_approve_partner_principal(p_membership uuid,p_monitoria_user uuid,p_organization uuid,p_actor uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE application_status text;
BEGIN
 IF p_monitoria_user IS NULL OR p_actor IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.partner_memberships m JOIN public.partner_programs p ON p.id=m.program_id
    JOIN public.partner_links l ON (l.membership_id,l.program_id)=(m.id,p.id)
    WHERE m.id=p_membership AND m.status='active' AND p.product='monitoria_vip'
      AND p.status='active' AND l.status='active'
 ) THEN RETURN false; END IF;
 SELECT status INTO application_status FROM public.monitoria_partner_applications
  WHERE monitoria_user=p_monitoria_user AND organization_id=p_organization FOR UPDATE;
 IF application_status IS NULL OR application_status='declined' THEN RETURN false; END IF;
 IF application_status='approved' THEN
    RETURN EXISTS(SELECT 1 FROM public.monitoria_partner_principals
      WHERE monitoria_user=p_monitoria_user AND organization_id=p_organization AND membership_id=p_membership AND revoked_at IS NULL);
 END IF;
 INSERT INTO public.monitoria_partner_principals(monitoria_user,organization_id,membership_id,approved_by)
 VALUES(p_monitoria_user,p_organization,p_membership,p_actor) ON CONFLICT DO NOTHING;
 IF NOT EXISTS(SELECT 1 FROM public.monitoria_partner_principals
    WHERE monitoria_user=p_monitoria_user AND organization_id=p_organization AND membership_id=p_membership AND revoked_at IS NULL) THEN RETURN false; END IF;
 UPDATE public.monitoria_partner_applications SET status='approved',decided_by=p_actor,decided_at=now()
 WHERE monitoria_user=p_monitoria_user AND organization_id=p_organization AND status='pending';
 RETURN FOUND;
END;
$$;

CREATE FUNCTION public.monitoria_set_partner_agreement(p_membership uuid,p_actor uuid,p_basis_points integer,p_starts_at date,p_reason text)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
    IF p_actor IS NULL OR p_starts_at IS NULL OR p_basis_points IS NULL OR p_reason IS NULL OR NOT EXISTS (
        SELECT 1 FROM public.partner_memberships m JOIN public.partner_programs p ON p.id=m.program_id
        WHERE m.id=p_membership AND m.status='active' AND p.product='monitoria_vip' AND p.status='active'
        AND EXISTS(SELECT 1 FROM public.monitoria_partner_principals principal WHERE principal.membership_id=m.id AND principal.revoked_at IS NULL)
    ) OR p_starts_at < (now() AT TIME ZONE 'America/Sao_Paulo')::date THEN
        RAISE EXCEPTION 'partner_agreement_scope' USING ERRCODE='22023';
    END IF;
    INSERT INTO public.monitoria_partner_agreements(membership_id,starts_at,basis_points,agreed_by,reason)
      VALUES(p_membership,p_starts_at,p_basis_points,p_actor,trim(p_reason));
END;
$$;

CREATE FUNCTION public.monitoria_record_partner_receipt(p_line uuid,p_payment uuid,p_referral uuid,p_received_at timestamptz,
                                                       p_kind text,p_eligible_received_cents bigint)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE owner_membership uuid;
        rate integer;
BEGIN
    -- Trusted backend only: supply net eligible cents from confirmed payment lines.
    IF p_kind IS NULL OR p_received_at IS NULL OR p_line IS NULL OR p_payment IS NULL OR p_referral IS NULL OR p_eligible_received_cents IS NULL OR p_kind NOT IN ('recurring','guided_installation') OR p_eligible_received_cents NOT BETWEEN 1 AND 100000000000
       OR p_received_at>now()+interval '5 minutes' THEN RETURN false; END IF;
    SELECT m.id INTO owner_membership FROM public.partner_referrals r
      JOIN public.partner_memberships m ON m.id=r.membership_id AND m.program_id=r.program_id
      JOIN public.partner_programs p ON p.id=m.program_id
      WHERE r.id=p_referral AND EXISTS(SELECT 1 FROM public.monitoria_partner_referral_identities i WHERE i.referral_id=r.id) AND r.status IN ('qualified','converted') AND m.status='active' AND p.product='monitoria_vip' AND p.status='active';
    IF NOT FOUND THEN RETURN false; END IF;
    -- A completion marked by a client/admin is not proof of execution by the
    -- authorized partner. Until an independently verified source contract exists,
    -- this candidate never registers a 100% installation receipt.
    IF p_kind='guided_installation' THEN RETURN false;
    ELSE SELECT basis_points INTO rate FROM public.monitoria_partner_agreements WHERE membership_id=owner_membership
         AND agreed_at<=p_received_at
         AND starts_at<=(p_received_at AT TIME ZONE 'America/Sao_Paulo')::date ORDER BY starts_at DESC LIMIT 1;
    END IF;
    IF rate IS NULL THEN RETURN false; END IF;
    INSERT INTO public.monitoria_partner_payment_entries(receipt_line_id,payment_id,referral_id,received_at,kind,eligible_received_cents,basis_points)
       VALUES (p_line,p_payment,p_referral,p_received_at,p_kind,p_eligible_received_cents,rate) ON CONFLICT DO NOTHING;
    RETURN FOUND;
END;
$$;

CREATE FUNCTION public.monitoria_confirm_partner_payout(p_line uuid,p_payout uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
    UPDATE public.monitoria_partner_payment_entries SET state='paid',payout_id=p_payout,
      paid_cents=round((eligible_received_cents-refunded_cents)::numeric*basis_points/10000)
    WHERE receipt_line_id=p_line AND state='available' AND p_payout IS NOT NULL;
    RETURN FOUND;
END;
$$;

CREATE FUNCTION public.monitoria_record_partner_refund(p_refund uuid,p_line uuid,p_cents bigint)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE received public.monitoria_partner_payment_entries%ROWTYPE;
BEGIN
    SELECT * INTO received FROM public.monitoria_partner_payment_entries WHERE receipt_line_id=p_line FOR UPDATE;
    IF NOT FOUND OR p_refund IS NULL OR p_cents IS NULL OR p_cents NOT BETWEEN 1 AND received.eligible_received_cents-received.refunded_cents THEN RETURN false; END IF;
    INSERT INTO public.monitoria_partner_refund_entries(refund_id,receipt_line_id,cents) VALUES(p_refund,p_line,p_cents)
       ON CONFLICT DO NOTHING;
    IF NOT FOUND THEN RETURN false; END IF;
    UPDATE public.monitoria_partner_payment_entries SET refunded_cents=refunded_cents+p_cents,
        state=CASE WHEN state<>'paid' AND refunded_cents+p_cents=eligible_received_cents THEN 'reversed' ELSE state END
       WHERE receipt_line_id=p_line;
    RETURN true;
END;
$$;

-- Server-only scoped bridge for current business figures. Never send customer
-- identifiers to the partner browser. Limit is deliberately 501: the caller
-- declines partial results above 500.
CREATE FUNCTION public.monitoria_partner_metric_scope(p_monitoria_user uuid,p_organization uuid)
RETURNS TABLE(organization_id uuid,referral_id uuid)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT i.organization_id,i.referral_id
 FROM public.monitoria_partner_principals principal
 JOIN public.partner_memberships m ON m.id=principal.membership_id AND m.status='active'
 JOIN public.partner_programs p ON p.id=m.program_id AND p.product='monitoria_vip' AND p.status='active'
 JOIN public.partner_referrals r ON (r.membership_id,r.program_id)=(m.id,p.id) AND r.status<>'cancelled'
 JOIN public.monitoria_partner_referral_identities i ON i.referral_id=r.id
 WHERE principal.monitoria_user=p_monitoria_user AND principal.organization_id=p_organization
   AND principal.revoked_at IS NULL
   AND EXISTS (SELECT 1 FROM public.partner_links l WHERE (l.membership_id,l.program_id)=(m.id,p.id) AND l.status='active')
 ORDER BY i.organization_id LIMIT 501
$$;
REVOKE ALL ON FUNCTION public.monitoria_partner_metric_scope(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.monitoria_partner_metric_scope(uuid,uuid) TO service_role;

CREATE FUNCTION public.monitoria_partner_dashboard(p_monitoria_user uuid,p_organization uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
WITH member AS (
    SELECT m.id,p.id AS program_id,l.slug FROM public.monitoria_partner_principals principal
      JOIN public.partner_memberships m ON m.id=principal.membership_id
      JOIN public.partner_programs p ON p.id=m.program_id
      JOIN public.partner_links l ON (l.membership_id,l.program_id)=(m.id,p.id)
     WHERE principal.monitoria_user=p_monitoria_user AND principal.organization_id=p_organization AND principal.revoked_at IS NULL
       AND m.status='active' AND p.product='monitoria_vip' AND p.status='active' AND l.status='active'
), refs AS (
    SELECT r.id,r.status,r.referred_at FROM public.partner_referrals r JOIN member m ON (m.id,m.program_id)=(r.membership_id,r.program_id) JOIN public.monitoria_partner_referral_identities i ON i.referral_id=r.id
), payments AS (
    SELECT e.*, round((e.eligible_received_cents-e.refunded_cents)::numeric * e.basis_points/10000)::bigint AS amount
    FROM public.monitoria_partner_payment_entries e JOIN refs r ON r.id=e.referral_id
), agreements AS (
    SELECT a.* FROM public.monitoria_partner_agreements a JOIN member m ON m.id=a.membership_id
    ORDER BY starts_at DESC LIMIT 20
)
SELECT jsonb_build_object(
  'status','active','slug',m.slug,'referred',(SELECT count(*) FROM refs WHERE status<>'cancelled'),
  'commissionBasisPoints',(SELECT basis_points FROM public.monitoria_partner_agreements a WHERE a.membership_id=m.id
     AND starts_at <= (now() AT TIME ZONE 'America/Sao_Paulo')::date ORDER BY starts_at DESC LIMIT 1),
  'trial',NULL,'paidCustomers',NULL,'contractedCameras',NULL,
  'referrals',(SELECT coalesce(jsonb_agg(jsonb_build_object('status',status,'referredAt',referred_at) ORDER BY referred_at DESC,id),'[]')
    FROM (SELECT * FROM refs ORDER BY referred_at DESC,id LIMIT 50) recent),
  'balances',(SELECT jsonb_build_object('pending',coalesce(sum(amount) FILTER(WHERE state='pending'),0),
    'available',coalesce(sum(amount) FILTER(WHERE state='available'),0),
    'paid',coalesce(sum(paid_cents),0),
    'refundDebits',coalesce(sum(greatest(paid_cents-amount,0)) FILTER (WHERE state='paid'),0)) FROM payments),
  'payments',(SELECT coalesce(jsonb_agg(jsonb_build_object('type',kind,'amountCents',coalesce(paid_cents,amount),'refundDebitCents',greatest(coalesce(paid_cents,amount)-amount,0),'status',state,'receivedAt',received_at) ORDER BY received_at DESC),'[]')
    FROM (SELECT * FROM payments ORDER BY received_at DESC LIMIT 50) last),
  'agreements',(SELECT coalesce(jsonb_agg(jsonb_build_object('agreedAt',agreed_at,'effectiveAt',starts_at::timestamp AT TIME ZONE 'America/Sao_Paulo','basisPoints',basis_points) ORDER BY starts_at DESC),'[]') FROM agreements)
)
FROM member m;
$$;

REVOKE EXECUTE ON FUNCTION public.monitoria_partner_admin_list(), public.monitoria_approve_partner_principal(uuid,uuid,uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.monitoria_partner_admin_list(), public.monitoria_approve_partner_principal(uuid,uuid,uuid,uuid) TO service_role;

REVOKE EXECUTE ON FUNCTION public.monitoria_partner_link(text), public.monitoria_partner_dashboard(uuid,uuid), public.monitoria_capture_partner_referral(text,uuid,uuid,text,uuid),
 public.monitoria_set_partner_agreement(uuid,uuid,integer,date,text),
 public.monitoria_record_partner_receipt(uuid,uuid,uuid,timestamptz,text,bigint), public.monitoria_confirm_partner_payout(uuid,uuid),
 public.monitoria_record_partner_refund(uuid,uuid,bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.monitoria_partner_link(text), public.monitoria_partner_dashboard(uuid,uuid), public.monitoria_capture_partner_referral(text,uuid,uuid,text,uuid),
 public.monitoria_set_partner_agreement(uuid,uuid,integer,date,text),
 public.monitoria_record_partner_receipt(uuid,uuid,uuid,timestamptz,text,bigint), public.monitoria_confirm_partner_payout(uuid,uuid),
 public.monitoria_record_partner_refund(uuid,uuid,bigint) TO service_role;
COMMIT;

