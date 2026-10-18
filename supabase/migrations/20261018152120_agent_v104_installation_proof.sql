-- MonitorIA Agent 1.0.4: private installation identity and atomic replay control.
-- Versioned in draft PR #68; never automatically applied to production.
BEGIN;

CREATE TABLE IF NOT EXISTS public.agent_installation_keys (
  agent_id uuid PRIMARY KEY REFERENCES public.agents(id) ON DELETE CASCADE,
  key_id text NOT NULL UNIQUE CHECK (key_id ~ '^[a-f0-9]{64}$'),
  public_key_pem text NOT NULL CHECK (
    length(public_key_pem) BETWEEN 80 AND 1024
    AND public_key_pem LIKE '-----BEGIN PUBLIC KEY-----%'
  ),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- A copied legacy bearer cannot claim a new permanent key without a grant.
CREATE TABLE IF NOT EXISTS public.agent_installation_enrollment_grants (
  agent_id uuid PRIMARY KEY REFERENCES public.agents(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT agent_enrollment_grant_validity CHECK (expires_at > created_at)
);
CREATE INDEX IF NOT EXISTS agent_installation_enrollment_grants_expiry_idx
  ON public.agent_installation_enrollment_grants(expires_at);

-- Lost-key recovery requires a different short-lived, previous-key-bound grant.
CREATE TABLE IF NOT EXISTS public.agent_installation_recovery_grants (
  agent_id uuid PRIMARY KEY REFERENCES public.agents(id) ON DELETE CASCADE,
  prior_key_id text NOT NULL CHECK (prior_key_id ~ '^[a-f0-9]{64}$'),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT agent_recovery_grant_validity CHECK (expires_at > created_at)
);
CREATE INDEX IF NOT EXISTS agent_installation_recovery_expiry_idx
  ON public.agent_installation_recovery_grants(expires_at);

-- Primary key gives an atomic once-only nonce claim.
CREATE TABLE IF NOT EXISTS public.agent_installation_nonces (
  agent_id uuid NOT NULL REFERENCES public.agents(id) ON DELETE CASCADE,
  nonce text NOT NULL CHECK (nonce ~ '^[A-Za-z0-9_-]{22,86}$'),
  timestamp_ms bigint NOT NULL,
  accepted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (agent_id, nonce)
);
CREATE INDEX IF NOT EXISTS agent_installation_nonces_accepted_idx
  ON public.agent_installation_nonces(accepted_at);

ALTER TABLE public.agent_installation_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agent_installation_enrollment_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agent_installation_recovery_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agent_installation_nonces ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.agent_installation_keys FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.agent_installation_enrollment_grants FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.agent_installation_recovery_grants FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.agent_installation_nonces FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.agent_installation_keys TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.agent_installation_enrollment_grants TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.agent_installation_recovery_grants TO service_role;
GRANT SELECT, INSERT, DELETE ON public.agent_installation_nonces TO service_role;

COMMENT ON TABLE public.agent_installation_keys IS
  'Authoritative Agent PoP: a key row requires a valid signature on every authenticated Agent API request.';
COMMENT ON TABLE public.agent_installation_enrollment_grants IS
  'One-agent first enrollment authorization, only service_role may issue, 30-minute expiration.';
COMMENT ON TABLE public.agent_installation_recovery_grants IS
  'Owner-admin-approved recovery authorization bound to the registered prior key, 15-minute expiration.';
COMMENT ON TABLE public.agent_installation_nonces IS
  'Atomic PoP replay nonce claims; periodically purge entries older than 24 hours.';

-- Called ONLY after the server has verified bearer, grant and signed
-- possession of the replacement Ed25519 private key.
-- SECURITY INVOKER + service_role only; compare-and-swap and grant
-- consumption execute within the same database transaction.
CREATE OR REPLACE FUNCTION public.rotate_agent_installation_key(
  p_agent_id uuid,
  p_prior_key_id text,
  p_new_key_id text,
  p_new_public_key_pem text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $monitoria_v104_rotation$
DECLARE
  v_rotated uuid;
BEGIN
  IF p_prior_key_id = p_new_key_id
    OR p_prior_key_id !~ '^[a-f0-9]{64}$'
    OR p_new_key_id !~ '^[a-f0-9]{64}$'
    OR length(p_new_public_key_pem) NOT BETWEEN 80 AND 1024
    OR p_new_public_key_pem NOT LIKE '-----BEGIN PUBLIC KEY-----%'
  THEN
    RETURN false;
  END IF;

  WITH approved AS (
    SELECT g.agent_id
    FROM public.agent_installation_recovery_grants AS g
    WHERE g.agent_id = p_agent_id
      AND g.prior_key_id = p_prior_key_id
      AND g.expires_at > now()
    FOR UPDATE
  ), updated AS (
    UPDATE public.agent_installation_keys AS k
    SET key_id = p_new_key_id,
        public_key_pem = p_new_public_key_pem
    FROM approved AS a
    WHERE k.agent_id = a.agent_id
      AND k.key_id = p_prior_key_id
    RETURNING k.agent_id
  )
  SELECT agent_id INTO v_rotated FROM updated;

  IF v_rotated IS NULL THEN
    RETURN false;
  END IF;
  DELETE FROM public.agent_installation_recovery_grants AS g
  WHERE g.agent_id = p_agent_id;
  RETURN true;
END;
$monitoria_v104_rotation$;

REVOKE ALL ON FUNCTION public.rotate_agent_installation_key(uuid,text,text,text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rotate_agent_installation_key(uuid,text,text,text)
  TO service_role;

-- Existing CRON_SECRET-protected retention job performs a bounded purge.
CREATE OR REPLACE FUNCTION public.purge_expired_agent_installation_nonces(
  p_limit integer DEFAULT 500
)
RETURNS integer
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $monitoria_v104_retention$
DECLARE
  v_deleted integer := 0;
BEGIN
  WITH candidates AS (
    SELECT n.agent_id, n.nonce
    FROM public.agent_installation_nonces AS n
    WHERE n.accepted_at < now() - interval '1 day'
    ORDER BY n.accepted_at
    LIMIT LEAST(GREATEST(COALESCE(p_limit, 500), 1), 1000)
    FOR UPDATE SKIP LOCKED
  ), removed AS (
    DELETE FROM public.agent_installation_nonces AS n
    USING candidates AS c
    WHERE n.agent_id = c.agent_id AND n.nonce = c.nonce
    RETURNING n.nonce
  )
  SELECT count(*)::integer INTO v_deleted FROM removed;
  RETURN v_deleted;
END;
$monitoria_v104_retention$;

REVOKE ALL ON FUNCTION public.purge_expired_agent_installation_nonces(integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.purge_expired_agent_installation_nonces(integer)
  TO service_role;

COMMIT;
