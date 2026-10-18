-- MonitorIA Agent 1.0.4 — isolamento de identidade e nonce.
-- Arquivo SOMENTE versionado nesta PR; NÃO aplicado em produção.
-- Instalações 1.0.3 continuam sem chave cadastrada até migração explícita.
BEGIN;

CREATE TABLE IF NOT EXISTS public.agent_installation_keys (
  agent_id uuid PRIMARY KEY REFERENCES public.agents(id) ON DELETE CASCADE,
  key_id text NOT NULL UNIQUE CHECK (key_id ~ '^[a-f0-9]{64}$'),
  public_key_pem text NOT NULL CHECK (
    length(public_key_pem) BETWEEN 80 AND 1024 AND
    public_key_pem LIKE '-----BEGIN PUBLIC KEY-----%'
  ),
  created_at timestamptz NOT NULL DEFAULT now()
);
-- A bearer 1.0.3 roubado NÃO deve poder fixar uma chave nova
-- sem que o servidor tenha autorizado especificamente essa instalação.
-- A concessão expira e só o service_role pode emiti-la (no pareamento
-- legítimo 1.0.4 ou durante rollout administrado da versão anterior).
CREATE TABLE IF NOT EXISTS public.agent_installation_enrollment_grants (
  agent_id uuid PRIMARY KEY REFERENCES public.agents(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (expires_at > created_at)
);
CREATE INDEX IF NOT EXISTS agent_installation_enrollment_grants_expiry_idx
  ON public.agent_installation_enrollment_grants(expires_at);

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
ALTER TABLE public.agent_installation_nonces ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.agent_installation_keys FROM public, anon, authenticated;
REVOKE ALL ON TABLE public.agent_installation_enrollment_grants FROM public, anon, authenticated;
REVOKE ALL ON TABLE public.agent_installation_nonces FROM public, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.agent_installation_keys TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.agent_installation_enrollment_grants TO service_role;
GRANT SELECT, INSERT, DELETE ON public.agent_installation_nonces TO service_role;

COMMENT ON TABLE public.agent_installation_keys IS
  'Servidor controla identidade PoP v1.0.4. Existência da linha exige assinatura em TODAS as chamadas de Agent autenticadas. Nunca cadastrar por metadata auto declarada.';
COMMENT ON TABLE public.agent_installation_enrollment_grants IS
  'Grant curta e específica por Agent para a PRIMEIRA matrícula PoP; expira e jamais é criada a partir de metadata editável pelo Agent.';
COMMENT ON TABLE public.agent_installation_nonces IS
  'Nonces de prova de posse; conflito da chave primaria rejeita replay de forma atomica. Limpeza programada deve remover nonces com accepted_at anterior a 24h.';


-- Bounded cleanup called by the existing CRON_SECRET-protected retention job.
-- SECURITY INVOKER: only service_role, which already owns the nonce rows,
-- can delete; no privileged SECURITY DEFINER endpoint is exposed.
CREATE OR REPLACE FUNCTION public.purge_expired_agent_installation_nonces(
  p_limit integer DEFAULT 500
)
RETURNS integer
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $monitoria_v104$
DECLARE
  v_deleted integer := 0;
BEGIN
  WITH candidates AS (
    SELECT nonce.agent_id, nonce.nonce
    FROM public.agent_installation_nonces AS nonce
    WHERE nonce.accepted_at < now() - interval '1 day'
    ORDER BY nonce.accepted_at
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
$monitoria_v104$;
REVOKE ALL ON FUNCTION public.purge_expired_agent_installation_nonces(integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.purge_expired_agent_installation_nonces(integer)
  TO service_role;

COMMIT;
